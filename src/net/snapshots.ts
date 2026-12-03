/**
 * Snapshots arrive about 100 ms apart; drawing other players, enemies and blobs straight from the latest one would
 * stutter. The buffer keeps the last couple of seconds and samples them at a render time a little in the past,
 * between the two snapshots that bracket it.
 *
 * - Enemies and blobs travel as unit directions: they are interpolated on the sphere (slerp), never along the chord.
 * - Players travel as PM positions; the position is slerped by direction and lerped by radius (they jump). Their
 *   12-number reports and board packs are not blended here: the sample hands out both bracketing ones and the blend
 *   factor, so the caller interpolates them its own way (a frame's quaternion, a board pack's own fields).
 * - Outside the buffer the sample holds at the end (the first or the newest snapshot): no extrapolation.
 * - Something that jumps (a respawn, a knock-back across the map) is not slid across the planet: past
 *   `TELEPORT_METRES` between two snapshots, the nearer snapshot is taken as it is.
 */
import type { Vec3 } from '../shared/math';
import type { EnemyRow, PlayerRow, Report, ShotRow, SnapshotMsg } from '../shared/protocol';

/** Further than this between two snapshots is a jump, not travel (100 ms at 150 m/s). */
export const TELEPORT_METRES = 15;

export interface PlayerSample {
  id: string;
  /** `PLAYER_STATUS` bits, hp share 0..1 and level, from the nearer snapshot. */
  status: number;
  hp: number;
  level: number;
  /** Interpolated PM position. */
  pos: Vec3;
  /** The reports and packs of the two bracketing snapshots, and how far between them (0 = `from`, 1 = `to`). */
  from: Report;
  to: Report;
  packFrom: unknown[];
  packTo: unknown[];
  alpha: number;
}

export interface EnemySample {
  id: number;
  /** Index into `ENEMY_KINDS`. */
  kind: number;
  /** Unit direction, slerped. */
  dir: Vec3;
  hp: number;
  /** `ENEMY_STATUS` bits. */
  status: number;
}

export interface ShotSample {
  id: number;
  dir: Vec3;
  /** Metres above the ground. */
  height: number;
}

export interface Sample {
  /** The room time sampled (clamped to the buffer). */
  time: number;
  /** Blend factor between the bracketing snapshots. */
  alpha: number;
  players: PlayerSample[];
  enemies: EnemySample[];
  shots: ShotSample[];
}

/** Spherical interpolation between two unit vectors. Falls back to a normalised lerp when they are nearly equal. */
export function slerpDir(a: Vec3, b: Vec3, t: number): Vec3 {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  d = Math.max(-1, Math.min(1, d));
  const theta = Math.acos(d);
  if (theta < 1e-4) return normalised(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
  const s = Math.sin(theta);
  if (s < 1e-6) {
    // Opposite points: no unique great circle. Never travel, only teleport, so take the nearer end.
    return t < 0.5 ? [a[0], a[1], a[2]] : [b[0], b[1], b[2]];
  }
  const ka = Math.sin((1 - t) * theta) / s;
  const kb = Math.sin(t * theta) / s;
  return normalised(a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb);
}

/** Interpolates a PM position: direction on the sphere, distance from the centre linearly. */
export function slerpPosition(a: Vec3, b: Vec3, t: number): Vec3 {
  const ra = Math.hypot(a[0], a[1], a[2]);
  const rb = Math.hypot(b[0], b[1], b[2]);
  if (ra < 1e-9 || rb < 1e-9) return lerp3(a, b, t);
  const d = slerpDir([a[0] / ra, a[1] / ra, a[2] / ra], [b[0] / rb, b[1] / rb, b[2] / rb], t);
  const r = ra + (rb - ra) * t;
  return [d[0] * r, d[1] * r, d[2] * r];
}

export class SnapshotBuffer {
  /** Seconds of history kept behind the newest snapshot. */
  readonly keep: number;
  private snaps: SnapshotMsg[] = [];

  constructor(keepSeconds = 2) {
    this.keep = keepSeconds;
  }

  get size(): number {
    return this.snaps.length;
  }

  get latest(): SnapshotMsg | null {
    return this.snaps.length ? this.snaps[this.snaps.length - 1] : null;
  }

  get oldest(): SnapshotMsg | null {
    return this.snaps.length ? this.snaps[0] : null;
  }

  /** Adds a snapshot, in time order (a late one is slotted in; a duplicate time replaces the old one). */
  push(snap: SnapshotMsg): void {
    const s = this.snaps;
    let i = s.length;
    while (i > 0 && s[i - 1].time > snap.time) i--;
    if (i > 0 && s[i - 1].time === snap.time) s[i - 1] = snap;
    else s.splice(i, 0, snap);
    const newest = s[s.length - 1].time;
    // Keep one snapshot older than the window, so a sample at its start still has a bracket.
    let drop = 0;
    while (drop < s.length - 2 && s[drop + 1].time < newest - this.keep) drop++;
    if (drop) s.splice(0, drop);
  }

  clear(): void {
    this.snaps = [];
  }

  /** The two snapshots around `time` and how far between them; holds at the ends. Null when empty. */
  bracket(time: number): { a: SnapshotMsg; b: SnapshotMsg; alpha: number } | null {
    const s = this.snaps;
    if (s.length === 0) return null;
    if (time <= s[0].time) return { a: s[0], b: s[0], alpha: 0 };
    const last = s[s.length - 1];
    if (time >= last.time) return { a: last, b: last, alpha: 1 };
    let hi = 1;
    while (s[hi].time < time) hi++;
    const a = s[hi - 1];
    const b = s[hi];
    const span = b.time - a.time;
    return { a, b, alpha: span > 0 ? (time - a.time) / span : 1 };
  }

  /**
   * Everything at `time`. Things in the later snapshot are drawn; something only in the earlier one has gone (left,
   * died, despawned) and is dropped; something only in the later one has just appeared and is drawn where it is.
   */
  sample(time: number): Sample {
    const br = this.bracket(time);
    if (!br) return { time, alpha: 0, players: [], enemies: [], shots: [] };
    const { a, b, alpha } = br;
    const t = a === b ? a.time : a.time + (b.time - a.time) * alpha;
    return {
      time: t,
      alpha,
      players: samplePlayers(a.p, b.p, alpha),
      enemies: sampleEnemies(a.e, b.e, alpha),
      shots: sampleShots(a.s, b.s, alpha),
    };
  }
}

function samplePlayers(rowsA: readonly PlayerRow[], rowsB: readonly PlayerRow[], alpha: number): PlayerSample[] {
  const before = new Map<string, PlayerRow>();
  for (const r of rowsA) before.set(r[0], r);
  const out: PlayerSample[] = [];
  for (const later of rowsB) {
    let x = before.get(later[0]) ?? later;
    let y = later;
    const pa: Vec3 = [x[4][0], x[4][1], x[4][2]];
    const pb: Vec3 = [y[4][0], y[4][1], y[4][2]];
    if (x !== y && dist(pa, pb) > TELEPORT_METRES) {
      // A jump: show one side of it, as it is.
      x = y = alpha < 0.5 ? x : y;
    }
    const k = x === y ? 0 : alpha;
    const near = k < 0.5 ? x : y;
    out.push({
      id: later[0],
      status: near[1],
      hp: near[2],
      level: near[3],
      pos: x === y ? [x[4][0], x[4][1], x[4][2]] : slerpPosition(pa, pb, k),
      from: x[4],
      to: y[4],
      packFrom: x[5],
      packTo: y[5],
      alpha: k,
    });
  }
  return out;
}

function sampleEnemies(rowsA: readonly EnemyRow[], rowsB: readonly EnemyRow[], alpha: number): EnemySample[] {
  const before = new Map<number, EnemyRow>();
  for (const r of rowsA) before.set(r[0], r);
  const out: EnemySample[] = [];
  for (const rb of rowsB) {
    const ra = before.get(rb[0]) ?? rb;
    const near = alpha < 0.5 ? ra : rb;
    const da: Vec3 = [ra[2], ra[3], ra[4]];
    const db: Vec3 = [rb[2], rb[3], rb[4]];
    out.push({ id: rb[0], kind: rb[1], dir: ra === rb ? normalised(...db) : slerpDir(da, db, alpha), hp: near[5], status: near[6] });
  }
  return out;
}

function sampleShots(rowsA: readonly ShotRow[], rowsB: readonly ShotRow[], alpha: number): ShotSample[] {
  const before = new Map<number, ShotRow>();
  for (const r of rowsA) before.set(r[0], r);
  const out: ShotSample[] = [];
  for (const rb of rowsB) {
    const ra = before.get(rb[0]) ?? rb;
    out.push({
      id: rb[0],
      dir: ra === rb ? normalised(rb[1], rb[2], rb[3]) : slerpDir([ra[1], ra[2], ra[3]], [rb[1], rb[2], rb[3]], alpha),
      height: ra[4] + (rb[4] - ra[4]) * alpha,
    });
  }
  return out;
}

function normalised(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  return l > 0 ? [x / l, y / l, z / l] : [0, 1, 0];
}

const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
