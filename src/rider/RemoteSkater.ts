import * as THREE from 'three';
import { loadBoardModel, makeBoard, spinBoardWheels } from '../skate/look.js';
import { GhostBoard, packEvents } from '../skate/mirror.js';
import { Rider } from '../skate/rider.js';
import { BearAvatar, loadBear } from './bear';
import { riderStateOf } from './SkaterRig';
import { SnapshotBuffer } from './SnapshotBuffer';

/**
 * Another player's skater, drawn here from the board packs their screen sends (`packBoard`, skate/mirror.js): a
 * `GhostBoard` stands in for their Skateboard and the very same `Rider` poses a bear on it, as upstream's
 * `together/skaters.js` draws other devices' boards. Nothing is simulated: the pack carries the board's pose and the
 * dozen things the rider's state machine reads, and the clips run at this screen's frame rate on top.
 *
 * The packs go through a snapshot buffer (`SnapshotBuffer`) that draws them a little in the past, blending between
 * the two around the playout time, and holds on the newest when they stop.
 *
 * A remote skater is drawn in the sender's flat frame (docs/ARCHITECTURE.md, "Frames"): everything here goes under
 * `group`, in the sender's flat-frame coordinates. Each pack may carry the sender's frame `(q, c)`; it is blended with
 * the same timing as the pack and handed out as `frame`, for the owner to set `group`'s transform from. Without one
 * (the yard) `frame` stays null and `group` is left alone.
 *
 * The board's events (ollie, push, grind start, land, ...) arrive inside the packs and are handed to `onEvent` as the
 * playout passes them, for the owner's sounds and effects; nothing is played here.
 */

/** A sender's flat frame on the wire: `[qx, qy, qz, qw, cx, cy, cz]`, `x_F = q · x_PM + c`. */
export type FrameArray = readonly [number, number, number, number, number, number, number] | readonly number[];

/** A board pack as `packBoard` makes it (a flat JSON array). */
export type BoardPack = unknown[];

export interface RemoteFrame {
  /** q: planet metres to the sender's flat frame. */
  readonly quaternion: THREE.Quaternion;
  /** c: the flat frame's offset. */
  readonly offset: THREE.Vector3;
}

export interface RemoteEvent {
  /** The board event's type (`ollie`, `push`, `grindStart`, `land`, ...). */
  type: string;
  /** The stamp of the pack that carried it. */
  t: number;
}

export interface RemoteSkaterOptions {
  /** `group` goes under this. */
  parent: THREE.Object3D;
  /** The helmet's colour (`playerColor(index)`). */
  helmet: THREE.ColorRepresentation;
  /** Seconds of cushion on top of the measured pack interval and jitter (default 0.03; see SnapshotBuffer). */
  margin?: number;
}

interface Snapshot {
  pack: BoardPack;
  frame: FrameArray | null;
}

const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();

export class RemoteSkater {
  /** Holds the board and the bear, in the sender's flat frame. */
  readonly group = new THREE.Group();
  readonly ghost: GhostBoard;
  readonly rider: Rider;
  readonly avatar: BearAvatar;
  readonly boardModel: THREE.Group;
  private readonly buffer: SnapshotBuffer<Snapshot>;
  private readonly queue: RemoteEvent[] = [];
  private readonly listeners = new Set<(e: RemoteEvent) => void>();
  private readonly frameNow = { quaternion: new THREE.Quaternion(), offset: new THREE.Vector3() };
  private hasFrame = false;
  private shownOnce = false;

  /** Loads the board model and the bear (each once per page) and makes the skater. */
  static async create(options: RemoteSkaterOptions): Promise<RemoteSkater> {
    const [boardSrc, bear] = await Promise.all([loadBoardModel(), loadBear()]);
    return new RemoteSkater(options, makeBoard(boardSrc), new BearAvatar(bear, options.helmet), bear.clips);
  }

  private constructor(options: RemoteSkaterOptions, boardModel: THREE.Group, avatar: BearAvatar, clips: THREE.AnimationClip[]) {
    this.group.name = 'RemoteSkater';
    this.group.visible = false; // until the first pack is drawn
    options.parent.add(this.group);
    this.boardModel = boardModel;
    this.avatar = avatar;
    this.group.add(boardModel, avatar.root);
    this.ghost = new GhostBoard();
    this.rider = new Rider({ avatar, board: this.ghost, boardModel, clips });
    this.buffer = new SnapshotBuffer<Snapshot>(options.margin);
  }

  /**
   * A pack from the sender, stamped `time` (seconds on the sender's clock, or the room's: any clock that runs at the
   * real rate and is the same for one sender's packs), with the sender's flat frame when it has one. `arrival` is
   * this screen's clock (`render`'s `now`) when it came in; by default the `now` of the last render. Packs that
   * arrive out of order are dropped.
   */
  push(time: number, pack: BoardPack, frame?: FrameArray | null, arrival?: number): void {
    if (!Array.isArray(pack) || !this.buffer.push(time, { pack, frame: frame && frame.length >= 7 ? frame : null }, arrival)) return;
    for (const type of packEvents(pack) as unknown[]) if (typeof type === 'string') this.queue.push({ type, t: time });
    // A sender that floods events (or a long stall) cannot grow this without bound.
    if (this.queue.length > 64) this.queue.splice(0, this.queue.length - 64);
  }

  /** Per frame (`now`: this screen's clock in seconds): the packs at the playout time onto the ghost board, the events
   * passed, the rider and board posed. */
  render(now: number, frameDt: number): void {
    const s = this.buffer.sample(now, frameDt);
    if (!s) return;
    const G = this.ghost;
    G.apply(s.a.pack, s.b.pack, s.k);
    this.blendFrame(s.a.frame, s.b.frame, s.k);
    const playT = this.buffer.playT ?? now;
    while (this.queue.length && this.queue[0].t <= playT) {
      const e = this.queue.shift()!;
      for (const fn of this.listeners) fn(e);
    }
    if (G.riding || G.mounting) this.rider.attach();
    else this.rider.detach();
    this.rider.render(1, frameDt);
    // The wheels roll as on the local board (SkaterRig.render), from the state the packs carry.
    const st = G.state;
    spinBoardWheels(this.boardModel, st.forwardSpeed, frameDt, st.anyProbeGrounded && !st.isGrinding);
    this.boardModel.visible = G.shown;
    this.avatar.root.visible = G.shown;
    if (!this.shownOnce) {
      this.shownOnce = true;
      this.group.visible = true;
    }
  }

  private blendFrame(a: FrameArray | null, b: FrameArray | null, k: number): void {
    if (!a && !b) return;
    const from = a ?? b!;
    const to = b ?? a!;
    _qa.set(from[0], from[1], from[2], from[3]).normalize();
    _qb.set(to[0], to[1], to[2], to[3]).normalize();
    this.frameNow.quaternion.slerpQuaternions(_qa, _qb, k);
    this.frameNow.offset.set(from[4] + (to[4] - from[4]) * k, from[5] + (to[5] - from[5]) * k, from[6] + (to[6] - from[6]) * k);
    this.hasFrame = true;
  }

  /** The sender's flat frame at the playout time (null until a pack has carried one). */
  get frame(): RemoteFrame | null {
    return this.hasFrame ? this.frameNow : null;
  }

  /** The board events as the playout passes them; returns the unsubscribe. */
  onEvent(fn: (e: RemoteEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** A pack has been drawn. */
  get seen(): boolean {
    return this.shownOnce;
  }

  /** Seconds the drawing has been holding on the newest pack for want of a newer one. */
  get starved(): number {
    return this.buffer.starved;
  }

  /** The playout time, on the packs' clock: what is drawn now. */
  get playTime(): number {
    return this.buffer.playT ?? -Infinity;
  }

  /** How far behind the fastest pack arrival it draws (seconds): the interval, the jitter and the margin. */
  get delay(): number {
    return this.buffer.delay;
  }

  /** The newest pack's stamp. */
  get latest(): number {
    return this.buffer.latest;
  }

  /** The board's signed speed along its length at the playout time (m/s, negative riding fakie): for spinning wheels. */
  get speed(): number {
    return this.ghost.state.forwardSpeed;
  }

  /** The rider's animator state, as on the sender's screen a moment ago. */
  get riderState(): string {
    return riderStateOf(this.rider);
  }

  setHelmetColor(color: THREE.ColorRepresentation): void {
    this.avatar.setHelmetColor(color);
  }

  dispose(): void {
    this.rider.detach();
    this.listeners.clear();
    this.avatar.dispose();
    // Each board has materials and deck pictures of its own (look.js makeBoard); its geometry is shared.
    this.boardModel.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
        (mat as THREE.MeshToonMaterial).map?.dispose();
        mat.dispose();
      }
    });
    this.group.removeFromParent();
  }
}
