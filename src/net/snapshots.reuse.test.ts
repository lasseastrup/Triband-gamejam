/**
 * `SnapshotBuffer.sample()` reuses its Sample, arrays and rows. These tests hold it to the values of the first,
 * allocating implementation (kept below as the reference) over a recorded sequence, and check that a warm buffer
 * hands out the same objects every call.
 */
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../shared/math';
import type { EnemyRow, PlayerRow, Report, ShotRow, SnapshotMsg } from '../shared/protocol';
import { Rng } from '../core/rng';
import { SnapshotBuffer, TELEPORT_METRES, type EnemySample, type PlayerSample, type Sample, type ShotSample } from './snapshots';

// --- The reference: the original sample(), allocating everything ----------------------------------------------------

function refNormalised(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  return l > 0 ? [x / l, y / l, z / l] : [0, 1, 0];
}

function refSlerpDir(a: Vec3, b: Vec3, t: number): Vec3 {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  d = Math.max(-1, Math.min(1, d));
  const theta = Math.acos(d);
  if (theta < 1e-4) return refNormalised(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
  const s = Math.sin(theta);
  if (s < 1e-6) return t < 0.5 ? [a[0], a[1], a[2]] : [b[0], b[1], b[2]];
  const ka = Math.sin((1 - t) * theta) / s;
  const kb = Math.sin(t * theta) / s;
  return refNormalised(a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb);
}

function refSlerpPosition(a: Vec3, b: Vec3, t: number): Vec3 {
  const ra = Math.hypot(a[0], a[1], a[2]);
  const rb = Math.hypot(b[0], b[1], b[2]);
  if (ra < 1e-9 || rb < 1e-9) return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const d = refSlerpDir([a[0] / ra, a[1] / ra, a[2] / ra], [b[0] / rb, b[1] / rb, b[2] / rb], t);
  const r = ra + (rb - ra) * t;
  return [d[0] * r, d[1] * r, d[2] * r];
}

function refSample(snaps: readonly SnapshotMsg[], time: number): Sample {
  if (snaps.length === 0) return { time, alpha: 0, players: [], enemies: [], shots: [] };
  let a = snaps[0];
  let b = snaps[0];
  let alpha = 0;
  const last = snaps[snaps.length - 1];
  if (time <= snaps[0].time) {
    alpha = 0;
  } else if (time >= last.time) {
    a = b = last;
    alpha = 1;
  } else {
    let hi = 1;
    while (snaps[hi].time < time) hi++;
    a = snaps[hi - 1];
    b = snaps[hi];
    const span = b.time - a.time;
    alpha = span > 0 ? (time - a.time) / span : 1;
  }
  const t = a === b ? a.time : a.time + (b.time - a.time) * alpha;
  const players: PlayerSample[] = [];
  const pa = new Map(a.p.map((r) => [r[0], r] as const));
  for (const later of b.p) {
    let x = pa.get(later[0]) ?? later;
    let y = later;
    const p0: Vec3 = [x[4][0], x[4][1], x[4][2]];
    const p1: Vec3 = [y[4][0], y[4][1], y[4][2]];
    if (x !== y && Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]) > TELEPORT_METRES) x = y = alpha < 0.5 ? x : y;
    const k = x === y ? 0 : alpha;
    const near = k < 0.5 ? x : y;
    players.push({
      id: later[0], status: near[1], hp: near[2], level: near[3],
      pos: x === y ? [x[4][0], x[4][1], x[4][2]] : refSlerpPosition(p0, p1, k),
      from: x[4], to: y[4], packFrom: x[5], packTo: y[5], alpha: k,
    });
  }
  const enemies: EnemySample[] = [];
  const ea = new Map(a.e.map((r) => [r[0], r] as const));
  for (const rb of b.e) {
    const ra = ea.get(rb[0]) ?? rb;
    const near = alpha < 0.5 ? ra : rb;
    const dir = ra === rb ? refNormalised(rb[2], rb[3], rb[4]) : refSlerpDir([ra[2], ra[3], ra[4]], [rb[2], rb[3], rb[4]], alpha);
    enemies.push({ id: rb[0], kind: rb[1], dir, hp: near[5], status: near[6] });
  }
  const shots: ShotSample[] = [];
  const sa = new Map(a.s.map((r) => [r[0], r] as const));
  for (const rb of b.s) {
    const ra = sa.get(rb[0]) ?? rb;
    const dir = ra === rb ? refNormalised(rb[1], rb[2], rb[3]) : refSlerpDir([ra[1], ra[2], ra[3]], [rb[1], rb[2], rb[3]], alpha);
    shots.push({ id: rb[0], dir, height: ra[4] + (rb[4] - ra[4]) * alpha });
  }
  return { time: t, alpha, players, enemies, shots };
}

// --- A recorded sequence ---------------------------------------------------------------------------------------------

const R = 80;

/**
 * 60 snapshots, 0.1 s apart: players, enemies and blobs move, appear and leave; a player teleports (a respawn) and
 * one stands still; an enemy sits at the exact opposite point of where it was (no unique great circle).
 */
function recording(players = 8, enemies = 40, seed = 3): SnapshotMsg[] {
  const rng = new Rng(seed);
  const unit = (): Vec3 => {
    const v: Vec3 = [rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)];
    const l = Math.hypot(...v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const step = (d: Vec3, k: number): Vec3 => {
    const w: Vec3 = [d[0] + rng.range(-k, k), d[1] + rng.range(-k, k), d[2] + rng.range(-k, k)];
    const l = Math.hypot(...w);
    return [w[0] / l, w[1] / l, w[2] / l];
  };
  const pDir = new Map<string, Vec3>();
  const eDir = new Map<number, Vec3>();
  const sDir = new Map<number, Vec3>();
  let nextE = 1;
  let nextS = 1000;
  for (let i = 0; i < players; i++) pDir.set(`p${i}`, unit());
  for (let i = 0; i < enemies; i++) eDir.set(nextE++, unit());
  const out: SnapshotMsg[] = [];
  for (let f = 0; f < 60; f++) {
    // Arrivals and departures.
    if (f % 7 === 3) pDir.delete([...pDir.keys()][0]);
    if (f % 9 === 4) pDir.set(`n${f}`, unit());
    if (f % 3 === 0) eDir.delete([...eDir.keys()][f % eDir.size]);
    if (f % 2 === 0) eDir.set(nextE++, unit());
    if (f % 4 === 0) sDir.set(nextS++, unit());
    if (f % 5 === 2 && sDir.size) sDir.delete([...sDir.keys()][0]);
    // Movement, a teleport, a still one, an antipode.
    for (const [id, d] of pDir) pDir.set(id, id === 'p1' ? d : step(d, 0.004));
    if (f === 20 && pDir.has('p2')) pDir.set('p2', unit());
    for (const [id, d] of eDir) eDir.set(id, step(d, 0.003));
    if (f === 30) {
      const first = [...eDir.keys()][0];
      const d = eDir.get(first)!;
      eDir.set(first, [-d[0], -d[1], -d[2]]);
    }
    for (const [id, d] of sDir) sDir.set(id, step(d, 0.01));
    const p: PlayerRow[] = [...pDir].map(([id, d], i) => {
      const r = R + 0.3 + (i % 3) * 0.5;
      const report = [d[0] * r, d[1] * r, d[2] * r, 3, 0, 0, 0, 1, 0, -R, 0, 1] as Report;
      return [id, 1 + (f % 2) * 2, (f % 10) / 10, 1 + (f >> 3), report, [f, id]];
    });
    const e: EnemyRow[] = [...eDir].map(([id, d]) => [id, id % 3, d[0], d[1], d[2], ((id + f) % 10) / 10, f % 4]);
    const s: ShotRow[] = [...sDir].map(([id, d]) => [id, d[0], d[1], d[2], (f % 6) * 0.4]);
    out.push({ t: 'snap', time: 10 + f * 0.1, p, e, s });
  }
  return out;
}

/**
 * A plain copy of a sample, to compare it after the buffer has moved on. Numbers are rounded to 1e-10: the reference
 * measures lengths with `Math.hypot` and the buffer with `Math.sqrt`, which can differ in the last bit.
 */
const plain = (s: Sample) =>
  JSON.parse(JSON.stringify(s, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e10) / 1e10 + 0 : v))) as Sample;

describe('SnapshotBuffer reuse', () => {
  it('gives the same values as the allocating implementation over a recorded sequence', () => {
    const snaps = recording();
    const buf = new SnapshotBuffer(2);
    const kept: SnapshotMsg[] = [];
    let compared = 0;
    let teleports = 0;
    let gone = 0;
    for (let i = 0; i < snaps.length; i++) {
      buf.push(snaps[i]);
      kept.push(snaps[i]);
      // The buffer keeps two seconds and one before; so must the reference.
      while (kept.length > 2 && kept[1].time < snaps[i].time - 2) kept.shift();
      // Sample like a renderer: several frames per snapshot, 0.15 s behind, and the ends.
      for (const lag of [0.15, 0.13, 0.11, 0.09, 0.07, 0.05, -0.2, 5]) {
        const t = snaps[i].time - lag;
        const got = buf.sample(t);
        const want = refSample(kept, t);
        expect(plain(got)).toEqual(plain(want));
        expect(got.players.map((p) => p.from)).toEqual(want.players.map((p) => p.from));
        teleports += want.players.filter((p) => p.id === 'p2' && p.alpha === 0 && p.from === p.to).length;
        compared++;
      }
      if (i > 0) gone += snaps[i - 1].e.filter((r) => !snaps[i].e.some((x) => x[0] === r[0])).length;
    }
    expect(compared).toBe(480);
    expect(teleports).toBeGreaterThan(0);
    expect(gone).toBeGreaterThan(0);
    // The arrays it hands out are the snapshots' own.
    const last = buf.sample(99);
    expect(last.players[0].to).toBe(snaps[59].p[0][4]);
    expect(last.players[0].packTo).toBe(snaps[59].p[0][5]);
  });

  it('hands out the same objects call after call once warm', () => {
    const snaps = recording(30, 100, 9);
    const buf = new SnapshotBuffer(2);
    for (const s of snaps) buf.push(s);
    const first = buf.sample(14.03);
    const players = first.players;
    const enemies = first.enemies;
    const shots = first.shots;
    // Warm up over the whole buffer, so every pool is as big as it will get, and note everything handed out.
    const seen = new Set<object>();
    for (let t = 8; t < 17; t += 0.01) {
      const s = buf.sample(t);
      for (const p of s.players) seen.add(p).add(p.pos);
      for (const e of s.enemies) seen.add(e).add(e.dir);
      for (const x of s.shots) seen.add(x).add(x.dir);
    }
    expect(seen.size).toBeGreaterThan(2 * 130);
    for (let t = 13.5; t < 15.9; t += 0.007) {
      const s = buf.sample(t);
      expect(s).toBe(first);
      expect(s.players).toBe(players);
      expect(s.enemies).toBe(enemies);
      expect(s.shots).toBe(shots);
      for (const p of s.players) {
        expect(seen.has(p)).toBe(true);
        expect(seen.has(p.pos)).toBe(true);
      }
      for (const e of s.enemies) {
        expect(seen.has(e)).toBe(true);
        expect(seen.has(e.dir)).toBe(true);
      }
      for (const x of s.shots) {
        expect(seen.has(x)).toBe(true);
        expect(seen.has(x.dir)).toBe(true);
      }
    }
  });

  it('survives a caller that swaps arrays or writes into rows for a frame', () => {
    const snaps = recording();
    const buf = new SnapshotBuffer(2);
    for (const s of snaps.slice(0, 20)) buf.push(s);
    const s = buf.sample(11.4);
    const mine: EnemySample = { id: -1, kind: 0, dir: [0, 1, 0], hp: 1, status: 0 };
    const ownEnemies = [mine];
    s.enemies = ownEnemies;
    s.shots.push({ id: -2, dir: [1, 0, 0], height: 3 });
    s.players[0].status = 999;
    s.players[0].pos[0] = 1e6;
    const again = buf.sample(11.45);
    expect(plain(again)).toEqual(plain(refSample(snaps.slice(0, 20), 11.45)));
    // Its own things are left alone.
    expect(ownEnemies).toEqual([mine]);
    expect(mine).toEqual({ id: -1, kind: 0, dir: [0, 1, 0], hp: 1, status: 0 });
  });
});
