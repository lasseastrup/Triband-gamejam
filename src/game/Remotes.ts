import * as THREE from 'three';
import { packExtra } from '../skate/mirror.js';
import type { PlayerInfo, SnapshotMsg } from '../shared/protocol';
import { RemoteSkater } from '../rider/RemoteSkater';
import { frameMatrix } from '../world/FrameGroup';
import type { Frame } from '../shared/frame';
import { applyBoardLook, colourOf } from './looks';

/** A remote's head over its board, metres up its flat frame (where the bear has no Head bone). */
const HEAD_METRES = 1.9;
/** The top of the helmet over the Head bone, metres up the flat frame: a name tag sits there. */
export const OVER_HEAD_BONE = 0.22;

interface Remote {
  id: string;
  skater: RemoteSkater;
  /** Under `app.planet.spin`; its matrix is the sender's frame at the playout time. */
  holder: THREE.Group;
  board: string | null;
  /** The bear's Head bone (the name tag goes just over it). */
  head: THREE.Object3D | null;
}

const _frame: Frame = { q: [0, 0, 0, 1], c: [0, 0, 0] };
const _inverse = new THREE.Matrix4();

/**
 * The other players who send a board (players with an empty pack, the server's bots, are the gameplay layer's
 * stand-ins): a `RemoteSkater` each, fed the packs from every snapshot and drawn in the sender's flat frame under a
 * group of its own. Packs are stamped with the sender's own tick clock (`packBoard`'s `extra`, see Match), so a pack
 * that comes again in the next snapshot (reports are 15 Hz, snapshots 10 Hz, so some do) is a repeat, not a stall;
 * playback runs on this page's clock.
 */
export class Remotes {
  private readonly list = new Map<string, Remote>();
  private readonly pending = new Set<string>();
  private disposed = false;
  private radius = 1;
  /** Each remote's board events (ollie, land, grind...) as its playback reaches them. */
  onBoardEvent: ((id: string, e: { type: string; [key: string]: unknown }) => void) | null = null;

  constructor(private readonly parent: THREE.Object3D) {}

  /** The round's planet radius (metres): the frames are drawn at its scale. */
  setRadius(R: number): void {
    this.radius = R;
  }

  /** Every snapshot: each other player's pack, with their frame from the report. `you` is skipped. */
  onSnap(msg: SnapshotMsg, you: string | null, now: number, players: ReadonlyMap<string, PlayerInfo>): void {
    for (const row of msg.p) {
      const id = row[0];
      if (id === you) continue;
      const pack = row[5];
      if (!Array.isArray(pack) || pack.length === 0) continue;
      const r = this.list.get(id);
      if (!r) {
        this.create(id, players.get(id)?.board ?? null);
        continue;
      }
      const stamp = packExtra(pack);
      const t = typeof stamp === 'number' && Number.isFinite(stamp) ? stamp : msg.time;
      const d = row[4];
      // The frame is kept by the skater's buffer: a copy of the report's numbers, not the message's array.
      const frame = Array.isArray(d) && d.length >= 11 ? [d[4], d[5], d[6], d[7], d[8], d[9], d[10]] : null;
      r.skater.push(t, pack, frame, now);
    }
  }

  private create(id: string, board: string | null): void {
    if (this.pending.has(id)) return;
    this.pending.add(id);
    const holder = new THREE.Group();
    holder.name = `Remote ${id}`;
    holder.matrixAutoUpdate = false;
    RemoteSkater.create({ parent: holder, helmet: colourOf(id) }).then(
      (skater) => {
        this.pending.delete(id);
        if (this.disposed || this.list.has(id)) {
          skater.dispose();
          return;
        }
        this.parent.add(holder);
        applyBoardLook(skater.boardModel, board);
        skater.onEvent((e) => this.onBoardEvent?.(id, e as unknown as { type: string }));
        this.list.set(id, { id, skater, holder, board, head: skater.avatar.model.getObjectByName('Head') ?? null });
      },
      () => this.pending.delete(id),
    );
  }

  /** Per frame: playback, the frame groups, who shows (not the dead), the boards' looks. */
  render(now: number, dt: number, players: ReadonlyMap<string, PlayerInfo>): void {
    for (const r of this.list.values()) {
      const info = players.get(r.id);
      const alive = info ? info.alive : false;
      r.skater.render(now, dt);
      const f = r.skater.frame;
      r.holder.visible = alive && !!f && r.skater.seen;
      if (f) {
        _frame.q[0] = f.quaternion.x;
        _frame.q[1] = f.quaternion.y;
        _frame.q[2] = f.quaternion.z;
        _frame.q[3] = f.quaternion.w;
        _frame.c[0] = f.offset.x;
        _frame.c[1] = f.offset.y;
        _frame.c[2] = f.offset.z;
        frameMatrix(_frame, this.radius, r.holder.matrix);
        r.holder.matrixWorldNeedsUpdate = true;
      }
      const board = info?.board ?? null;
      if (board !== r.board) {
        r.board = board;
        applyBoardLook(r.skater.boardModel, board);
      }
    }
  }

  /** A remote's head in world space into `out`; false when it is not drawn. */
  headOf(id: string, out: THREE.Vector3): boolean {
    const r = this.list.get(id);
    if (!r || !r.holder.visible) return false;
    r.holder.updateMatrixWorld();
    if (r.head) {
      // Just over the helmet, as the bear is posed (crouched, airborne or upright): the bone into the frame, up there.
      r.head.getWorldPosition(out).applyMatrix4(_inverse.copy(r.holder.matrixWorld).invert());
      out.y += OVER_HEAD_BONE;
    } else {
      const p = r.skater.ghost.chassis.position;
      out.set(p.x, p.y + HEAD_METRES, p.z);
    }
    out.applyMatrix4(r.holder.matrixWorld);
    return true;
  }

  has(id: string): boolean {
    return this.list.has(id);
  }

  get count(): number {
    return this.list.size;
  }

  /** For tests: each remote's state. */
  describe(): Array<{ id: string; seen: boolean; visible: boolean; state: string; starved: number; speed: number }> {
    return [...this.list.values()].map((r) => ({
      id: r.id,
      seen: r.skater.seen,
      visible: r.holder.visible,
      state: r.skater.riderState,
      starved: Math.round(r.skater.starved * 1000) / 1000,
      speed: Math.round(r.skater.speed * 100) / 100,
    }));
  }

  remove(id: string): void {
    const r = this.list.get(id);
    if (!r) return;
    r.skater.dispose();
    r.holder.removeFromParent();
    this.list.delete(id);
  }

  clear(): void {
    for (const id of [...this.list.keys()]) this.remove(id);
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }
}
