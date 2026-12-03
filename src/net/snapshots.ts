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
 *
 * `sample()` runs every frame for every enemy, so once warm it allocates nothing: the buffer owns one `Sample`, its
 * arrays and a pool of row objects, and rewrites them in place. **A sample is valid until the next `sample()` on the
 * same buffer**: copy whatever you keep longer. The `from` / `to` / `packFrom` / `packTo` arrays are the snapshots'
 * own (never write to them). A caller may change the rows it is handed, or put its own rows or arrays into the
 * sample for one frame: the next call writes every field again and puts its own arrays back.
 *
 * Lengths use `Math.sqrt`, not `Math.hypot`: V8 allocates for each `hypot` call (about 30 bytes, measured), which
 * here was most of what was left per frame.
 */
import type { Vec3 } from '../shared/math';
import type { EnemyRow, PlayerRow, Report, ShotRow, SnapshotMsg } from '../shared/protocol';

/** Further than this between two snapshots is a jump, not travel (100 ms at 150 m/s). */
export const TELEPORT_METRES = 15;

/** One player at the sampled time. Valid until the next `sample()` on the buffer that made it. */
export interface PlayerSample {
  id: string;
  /** `PLAYER_STATUS` bits, hp share 0..1 and level, from the nearer snapshot. */
  status: number;
  hp: number;
  level: number;
  /** Interpolated PM position (rewritten in place by the next sample). */
  pos: Vec3;
  /** The reports and packs of the two bracketing snapshots, and how far between them (0 = `from`, 1 = `to`). */
  from: Report;
  to: Report;
  packFrom: unknown[];
  packTo: unknown[];
  alpha: number;
}

/** One enemy at the sampled time. Valid until the next `sample()` on the buffer that made it. */
export interface EnemySample {
  id: number;
  /** Index into `ENEMY_KINDS`. */
  kind: number;
  /** Unit direction, slerped (rewritten in place by the next sample). */
  dir: Vec3;
  hp: number;
  /** `ENEMY_STATUS` bits. */
  status: number;
}

/** One blob at the sampled time. Valid until the next `sample()` on the buffer that made it. */
export interface ShotSample {
  id: number;
  dir: Vec3;
  /** Metres above the ground. */
  height: number;
}

/** Everything at one time. The buffer reuses it: valid until the next `sample()` on the same buffer. */
export interface Sample {
  /** The room time sampled (clamped to the buffer). */
  time: number;
  /** Blend factor between the bracketing snapshots. */
  alpha: number;
  players: PlayerSample[];
  enemies: EnemySample[];
  shots: ShotSample[];
}

/** Spherical interpolation between two unit vectors, written into `out` (which may be `a` or `b`). */
export function slerpDirInto(out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 {
  return slerpAt(out, a, 0, b, 0, t);
}

/** Interpolates a PM position into `out`: direction on the sphere, distance from the centre linearly. */
export function slerpPositionInto(out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 {
  return slerpPositionAt(out, a, 0, b, 0, t);
}

/** `slerpDirInto` into a new vector. */
export function slerpDir(a: Vec3, b: Vec3, t: number): Vec3 {
  return slerpDirInto([0, 0, 0], a, b, t);
}

/** `slerpPositionInto` into a new vector. */
export function slerpPosition(a: Vec3, b: Vec3, t: number): Vec3 {
  return slerpPositionInto([0, 0, 0], a, b, t);
}

/** Where each id's row is in one snapshot, built once when the snapshot arrives. */
interface SnapIndex {
  p: Map<string, PlayerRow>;
  e: Map<number, EnemyRow>;
  s: Map<number, ShotRow>;
}

export class SnapshotBuffer {
  /** Seconds of history kept behind the newest snapshot. */
  readonly keep: number;
  private snaps: SnapshotMsg[] = [];
  private readonly index = new WeakMap<SnapshotMsg, SnapIndex>();
  // What `sample` hands out, reused call after call.
  private readonly out: Sample;
  private readonly players: PlayerSample[] = [];
  private readonly enemies: EnemySample[] = [];
  private readonly shots: ShotSample[] = [];
  private readonly playerPool: PlayerSample[] = [];
  private readonly enemyPool: EnemySample[] = [];
  private readonly shotPool: ShotSample[] = [];
  // The bracket found by `find`, kept in fields so finding it allocates nothing.
  private ba: SnapshotMsg | null = null;
  private bb: SnapshotMsg | null = null;
  private balpha = 0;

  constructor(keepSeconds = 2) {
    this.keep = keepSeconds;
    this.out = { time: 0, alpha: 0, players: this.players, enemies: this.enemies, shots: this.shots };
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
    if (!this.index.has(snap)) this.index.set(snap, indexOf(snap));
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
    if (!this.find(time)) return null;
    return { a: this.ba!, b: this.bb!, alpha: this.balpha };
  }

  /**
   * Everything at `time`. Things in the later snapshot are drawn; something only in the earlier one has gone (left,
   * died, despawned) and is dropped; something only in the later one has just appeared and is drawn where it is.
   *
   * Returns the buffer's own `Sample`, rewritten in place: valid until the next call on this buffer.
   */
  sample(time: number): Sample {
    const out = this.out;
    // A caller may have swapped or grown these for a frame (a debug page's extra rows): put ours back.
    out.players = this.players;
    out.enemies = this.enemies;
    out.shots = this.shots;
    if (!this.find(time)) {
      out.time = time;
      out.alpha = 0;
      this.players.length = this.enemies.length = this.shots.length = 0;
      return out;
    }
    const a = this.ba!;
    const b = this.bb!;
    const alpha = this.balpha;
    const before = this.index.get(a) ?? indexOf(a);
    out.time = a === b ? a.time : a.time + (b.time - a.time) * alpha;
    out.alpha = alpha;
    this.samplePlayers(before.p, b.p, alpha);
    this.sampleEnemies(before.e, b.e, alpha);
    this.sampleShots(before.s, b.s, alpha);
    return out;
  }

  /** Sets `ba`, `bb`, `balpha` for `time`; false when empty. */
  private find(time: number): boolean {
    const s = this.snaps;
    if (s.length === 0) return false;
    if (time <= s[0].time) {
      this.ba = this.bb = s[0];
      this.balpha = 0;
      return true;
    }
    const last = s[s.length - 1];
    if (time >= last.time) {
      this.ba = this.bb = last;
      this.balpha = 1;
      return true;
    }
    let hi = 1;
    while (s[hi].time < time) hi++;
    const a = s[hi - 1];
    const b = s[hi];
    const span = b.time - a.time;
    this.ba = a;
    this.bb = b;
    this.balpha = span > 0 ? (time - a.time) / span : 1;
    return true;
  }

  private samplePlayers(before: Map<string, PlayerRow>, rowsB: readonly PlayerRow[], alpha: number): void {
    const out = this.players;
    const pool = this.playerPool;
    for (let i = 0; i < rowsB.length; i++) {
      const later = rowsB[i];
      let x = before.get(later[0]) ?? later;
      let y = later;
      const ra = x[4];
      const rb = y[4];
      if (x !== y && dist(ra, rb) > TELEPORT_METRES) {
        // A jump: show one side of it, as it is.
        x = y = alpha < 0.5 ? x : y;
      }
      const k = x === y ? 0 : alpha;
      const near = k < 0.5 ? x : y;
      const row = pool[i] ?? (pool[i] = newPlayer());
      row.id = later[0];
      row.status = near[1];
      row.hp = near[2];
      row.level = near[3];
      if (x === y) copyAt(row.pos, x[4], 0);
      else slerpPositionAt(row.pos, ra, 0, rb, 0, k);
      row.from = x[4];
      row.to = y[4];
      row.packFrom = x[5];
      row.packTo = y[5];
      row.alpha = k;
      out[i] = row;
    }
    out.length = rowsB.length;
  }

  private sampleEnemies(before: Map<number, EnemyRow>, rowsB: readonly EnemyRow[], alpha: number): void {
    const out = this.enemies;
    const pool = this.enemyPool;
    for (let i = 0; i < rowsB.length; i++) {
      const rb = rowsB[i];
      const ra = before.get(rb[0]) ?? rb;
      const near = alpha < 0.5 ? ra : rb;
      const row = pool[i] ?? (pool[i] = { id: 0, kind: 0, dir: [0, 1, 0], hp: 0, status: 0 });
      row.id = rb[0];
      row.kind = rb[1];
      if (ra === rb) normaliseAt(row.dir, rb, 2);
      else slerpAt(row.dir, ra, 2, rb, 2, alpha);
      row.hp = near[5];
      row.status = near[6];
      out[i] = row;
    }
    out.length = rowsB.length;
  }

  private sampleShots(before: Map<number, ShotRow>, rowsB: readonly ShotRow[], alpha: number): void {
    const out = this.shots;
    const pool = this.shotPool;
    for (let i = 0; i < rowsB.length; i++) {
      const rb = rowsB[i];
      const ra = before.get(rb[0]) ?? rb;
      const row = pool[i] ?? (pool[i] = { id: 0, dir: [0, 1, 0], height: 0 });
      row.id = rb[0];
      if (ra === rb) normaliseAt(row.dir, rb, 1);
      else slerpAt(row.dir, ra, 1, rb, 1, alpha);
      row.height = ra[4] + (rb[4] - ra[4]) * alpha;
      out[i] = row;
    }
    out.length = rowsB.length;
  }
}

function indexOf(snap: SnapshotMsg): SnapIndex {
  const p = new Map<string, PlayerRow>();
  const e = new Map<number, EnemyRow>();
  const s = new Map<number, ShotRow>();
  for (const r of snap.p) p.set(r[0], r);
  for (const r of snap.e) e.set(r[0], r);
  for (const r of snap.s) s.set(r[0], r);
  return { p, e, s };
}

const NO_REPORT = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0] as Report;
const NO_PACK: unknown[] = [];

function newPlayer(): PlayerSample {
  return { id: '', status: 0, hp: 0, level: 0, pos: [0, 0, 0], from: NO_REPORT, to: NO_REPORT, packFrom: NO_PACK, packTo: NO_PACK, alpha: 0 };
}

/** Something with x, y, z at some offset: a Vec3, a report, a snapshot row. */
type Nums = ArrayLike<number>;

/**
 * The slerp itself, reading `a` at `ia` and `b` at `ib` and writing `out`. Arrays and offsets go in rather than six
 * loose numbers: V8 boxes double arguments into fresh heap numbers when it does not inline a call, which is what was
 * left of the per-frame garbage after the rows were pooled. Falls back to a normalised lerp when the two are nearly
 * equal; opposite points (no unique great circle) take the nearer end. `out` may be `a` or `b`.
 */
function slerpAt(out: Vec3, a: Nums, ia: number, b: Nums, ib: number, t: number): Vec3 {
  const a0 = a[ia];
  const a1 = a[ia + 1];
  const a2 = a[ia + 2];
  const b0 = b[ib];
  const b1 = b[ib + 1];
  const b2 = b[ib + 2];
  let d = a0 * b0 + a1 * b1 + a2 * b2;
  d = Math.max(-1, Math.min(1, d));
  const theta = Math.acos(d);
  let x: number;
  let y: number;
  let z: number;
  if (theta < 1e-4) {
    x = a0 + (b0 - a0) * t;
    y = a1 + (b1 - a1) * t;
    z = a2 + (b2 - a2) * t;
  } else {
    const s = Math.sin(theta);
    if (s < 1e-6) {
      const near = t < 0.5;
      out[0] = near ? a0 : b0;
      out[1] = near ? a1 : b1;
      out[2] = near ? a2 : b2;
      return out;
    }
    const ka = Math.sin((1 - t) * theta) / s;
    const kb = Math.sin(t * theta) / s;
    x = a0 * ka + b0 * kb;
    y = a1 * ka + b1 * kb;
    z = a2 * ka + b2 * kb;
  }
  const l = Math.sqrt(x * x + y * y + z * z);
  if (l > 0) {
    out[0] = x / l;
    out[1] = y / l;
    out[2] = z / l;
  } else {
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
  }
  return out;
}

// Unit directions of the two positions, for slerpPositionAt.
const _ua: Vec3 = [0, 0, 0];
const _ub: Vec3 = [0, 0, 0];

/** A PM position from `a` at `ia` to `b` at `ib`: direction on the sphere, distance from the centre linearly. */
function slerpPositionAt(out: Vec3, a: Nums, ia: number, b: Nums, ib: number, t: number): Vec3 {
  const a0 = a[ia];
  const a1 = a[ia + 1];
  const a2 = a[ia + 2];
  const b0 = b[ib];
  const b1 = b[ib + 1];
  const b2 = b[ib + 2];
  const ra = Math.sqrt(a0 * a0 + a1 * a1 + a2 * a2);
  const rb = Math.sqrt(b0 * b0 + b1 * b1 + b2 * b2);
  if (ra < 1e-9 || rb < 1e-9) {
    out[0] = a0 + (b0 - a0) * t;
    out[1] = a1 + (b1 - a1) * t;
    out[2] = a2 + (b2 - a2) * t;
    return out;
  }
  _ua[0] = a0 / ra;
  _ua[1] = a1 / ra;
  _ua[2] = a2 / ra;
  _ub[0] = b0 / rb;
  _ub[1] = b1 / rb;
  _ub[2] = b2 / rb;
  slerpAt(out, _ua, 0, _ub, 0, t);
  const r = ra + (rb - ra) * t;
  out[0] *= r;
  out[1] *= r;
  out[2] *= r;
  return out;
}

/** `src` at `i`, normalised, into `out`. */
function normaliseAt(out: Vec3, src: Nums, i: number): Vec3 {
  const x = src[i];
  const y = src[i + 1];
  const z = src[i + 2];
  const l = Math.sqrt(x * x + y * y + z * z);
  if (l > 0) {
    out[0] = x / l;
    out[1] = y / l;
    out[2] = z / l;
  } else {
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
  }
  return out;
}

/** `src` at `i` into `out`, as it is. */
function copyAt(out: Vec3, src: Nums, i: number): Vec3 {
  out[0] = src[i];
  out[1] = src[i + 1];
  out[2] = src[i + 2];
  return out;
}

function dist(a: Report, b: Report): number {
  const x = a[0] - b[0];
  const y = a[1] - b[1];
  const z = a[2] - b[2];
  return Math.sqrt(x * x + y * y + z * z);
}
