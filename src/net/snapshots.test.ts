import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../shared/math';
import type { Report, SnapshotMsg } from '../shared/protocol';
import { ClockSync } from './clock';
import { SnapshotBuffer, slerpDir, slerpPosition } from './snapshots';

const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const angle = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (len(a) * len(b))));

const report = (p: Vec3): Report => [p[0], p[1], p[2], 3, 0, 0, 0, 1, 0, -80, 0, 1];

function snap(time: number, enemyDir: Vec3, playerPos: Vec3, extra: Partial<SnapshotMsg> = {}): SnapshotMsg {
  return {
    t: 'snap',
    time,
    p: [['a', 1, 1, 1, report(playerPos), [time]]],
    e: [[7, 0, enemyDir[0], enemyDir[1], enemyDir[2], 1, 0]],
    s: [],
    ...extra,
  };
}

describe('slerp', () => {
  it('stays on the sphere and moves at an even angular rate', () => {
    const a: Vec3 = [1, 0, 0];
    const b: Vec3 = [0, 1, 0];
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const d = slerpDir(a, b, t);
      expect(len(d)).toBeCloseTo(1, 9);
      expect(angle(a, d)).toBeCloseTo((Math.PI / 2) * t, 9);
    }
    // A chord lerp would cut inside: the midpoint is a unit vector, not length 0.707.
    expect(slerpDir(a, b, 0.5)).toEqual([Math.SQRT1_2, Math.SQRT1_2, 0].map((x) => expect.closeTo(x, 9)));
    // Nearly equal directions and opposite ones do not blow up.
    const tiny = slerpDir(a, [1, 1e-7, 0], 0.5);
    expect(len(tiny)).toBeCloseTo(1, 9);
    expect(slerpDir(a, [-1, 0, 0], 0.4)).toEqual(a);
  });

  it('interpolates positions by direction and radius', () => {
    const p = slerpPosition([80, 0, 0], [0, 82, 0], 0.5);
    expect(len(p)).toBeCloseTo(81, 9);
    expect(angle(p, [1, 0, 0])).toBeCloseTo(Math.PI / 4, 9);
  });
});

describe('SnapshotBuffer', () => {
  const d0: Vec3 = [1, 0, 0];
  const d1: Vec3 = [Math.cos(0.1), Math.sin(0.1), 0];
  const p0: Vec3 = [80, 0, 0];
  const p1: Vec3 = [80 * Math.cos(0.01), 80 * Math.sin(0.01), 0];

  it('samples between bracketing snapshots and holds at both ends', () => {
    const buf = new SnapshotBuffer(2);
    buf.push(snap(10, d0, p0));
    buf.push(snap(10.1, d1, p1));
    const mid = buf.sample(10.05);
    expect(mid.alpha).toBeCloseTo(0.5, 9);
    expect(angle(mid.enemies[0].dir, d0)).toBeCloseTo(0.05, 9);
    expect(len(mid.enemies[0].dir)).toBeCloseTo(1, 9);
    expect(angle(mid.players[0].pos, p0)).toBeCloseTo(0.005, 9);
    // Reports and packs are handed out as they are, with the blend factor.
    expect(mid.players[0].from).toEqual(report(p0));
    expect(mid.players[0].to).toEqual(report(p1));
    expect(mid.players[0].packFrom).toEqual([10]);
    expect(mid.players[0].packTo).toEqual([10.1]);
    expect(mid.players[0].alpha).toBeCloseTo(0.5, 9);
    // Before the first: the first. After the last: the last, no extrapolation.
    const early = buf.sample(5);
    expect(early.enemies[0].dir).toEqual(d0);
    expect(early.time).toBe(10);
    const late = buf.sample(99);
    expect(angle(late.enemies[0].dir, d1)).toBeCloseTo(0, 6);
    expect(late.players[0].pos).toEqual(p1);
    expect(late.time).toBeCloseTo(10.1, 9);
  });

  it('keeps order, drops old snapshots, and handles appearing, leaving and teleporting', () => {
    const buf = new SnapshotBuffer(1);
    for (let i = 0; i < 40; i++) buf.push(snap(i * 0.1, d0, p0));
    expect(buf.latest!.time).toBeCloseTo(3.9, 9);
    // One second plus the one before it.
    expect(buf.size).toBeLessThanOrEqual(12);
    // Late arrival slots in by time.
    const b2 = new SnapshotBuffer(2);
    b2.push(snap(1.0, d0, p0));
    b2.push(snap(1.2, d1, p1));
    b2.push(snap(1.1, d0, p0));
    expect(b2.bracket(1.05)!.b.time).toBe(1.1);

    const b3 = new SnapshotBuffer(2);
    const far: Vec3 = [-80, 0, 0];
    b3.push(snap(1, d0, p0, { e: [[7, 0, 1, 0, 0, 1, 0]] }));
    b3.push(snap(1.1, d0, far, { e: [[8, 1, 0, 1, 0, 0.5, 2]] }));
    const s = b3.sample(1.04);
    // Enemy 7 is gone in the later snapshot; 8 just appeared and is drawn where it is.
    expect(s.enemies.map((e) => e.id)).toEqual([8]);
    expect(s.enemies[0].dir).toEqual([0, 1, 0]);
    // The player jumped across the planet: no slide, the nearer side as it is.
    expect(s.players[0].pos).toEqual(p0);
    expect(s.players[0].alpha).toBe(0);
    expect(b3.sample(1.08).players[0].pos).toEqual(far);
  });
});

describe('ClockSync', () => {
  it('takes the offset from the shortest round trip and follows stamped messages', () => {
    const c = new ClockSync();
    // Room time = local + 50; trips of 0.2 s and 0.04 s.
    c.pong(10, 60.1 + 0.05, 10.2);
    c.pong(11, 61.02, 11.04);
    expect(c.offset).toBeCloseTo(50, 2);
    expect(c.rtt).toBeCloseTo(0.04, 9);
    // A snapshot can never be newer than the room's clock: it pulls the estimate forward.
    c.observe(62.5, 12);
    expect(c.roomTime(12)).toBeCloseTo(62.5, 9);
    // Far behind the estimate (a paused room): start over from it.
    c.observe(40, 13);
    expect(c.roomTime(13)).toBeCloseTo(40, 9);
  });
});
