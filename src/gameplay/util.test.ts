import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  KeyedPool,
  Slots,
  circlePoint,
  clamp01,
  easeInQuad,
  easeOutBack,
  easeOutCubic,
  hash01,
  hashString01,
  slerpUnit,
  smoothstep,
  standMatrix,
  tangentPair,
} from './util';

describe('easing', () => {
  it('starts at 0 and ends at 1, clamped outside', () => {
    for (const f of [easeOutCubic, easeInQuad, easeOutBack]) {
      expect(f(0)).toBeCloseTo(0, 6);
      expect(f(1)).toBeCloseTo(1, 6);
    }
    expect(easeOutCubic(-1)).toBe(0);
    expect(easeOutCubic(2)).toBe(1);
    expect(clamp01(-3)).toBe(0);
    expect(clamp01(0.4)).toBe(0.4);
  });

  it('eases out fast and in slow', () => {
    expect(easeOutCubic(0.25)).toBeGreaterThan(0.25);
    expect(easeInQuad(0.25)).toBeLessThan(0.25);
    // The back ease overshoots a little before settling.
    let peak = 0;
    for (let t = 0; t <= 1; t += 0.01) peak = Math.max(peak, easeOutBack(t));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.2);
  });

  it('smoothstep is 0 below, 1 above, half in the middle', () => {
    expect(smoothstep(2, 4, 1)).toBe(0);
    expect(smoothstep(2, 4, 5)).toBe(1);
    expect(smoothstep(2, 4, 3)).toBeCloseTo(0.5, 6);
  });

  it('hashes are steady and in 0..1', () => {
    expect(hash01(17)).toBe(hash01(17));
    expect(hashString01('ann')).toBe(hashString01('ann'));
    for (let i = 0; i < 200; i++) {
      const h = hash01(i * 7.3);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(1);
    }
  });
});

describe('KeyedPool', () => {
  it('reuses released objects and stops allocating at its working size', () => {
    let made = 0;
    const pool = new KeyedPool<number, { n: number }>(() => ({ n: made++ }));
    for (let round = 0; round < 50; round++) {
      for (let k = 0; k < 20; k++) pool.acquire(round * 100 + k);
      for (let k = 0; k < 20; k++) pool.release(round * 100 + k);
    }
    expect(made).toBe(20);
    expect(pool.allocated).toBe(20);
    expect(pool.size).toBe(0);
  });

  it('hands back the same object for a live key', () => {
    const pool = new KeyedPool<string, object>(() => ({}));
    const a = pool.acquire('a');
    expect(pool.acquire('a')).toBe(a);
    expect(pool.peek('a')).toBe(a);
    expect(pool.has('b')).toBe(false);
    pool.clear();
    expect(pool.size).toBe(0);
    expect(pool.acquire('b')).toBe(a);
  });
});

describe('Slots', () => {
  it('gives out at most its capacity, then null, and frees on clear', () => {
    const slots = new Slots(3, () => ({ alive: false }));
    expect(slots.spawn()).not.toBeNull();
    expect(slots.spawn()).not.toBeNull();
    const third = slots.spawn();
    expect(third).not.toBeNull();
    expect(slots.spawn()).toBeNull();
    expect(slots.count).toBe(3);
    third!.alive = false;
    expect(slots.spawn()).toBe(third);
    slots.clear();
    expect(slots.count).toBe(0);
  });
});

describe('on the sphere', () => {
  it('circlePoint draws a circle of the given angular radius', () => {
    const c = new THREE.Vector3(0.3, -0.5, 0.8).normalize();
    const t1 = new THREE.Vector3();
    const t2 = new THREE.Vector3();
    tangentPair(c, t1, t2);
    expect(t1.dot(c)).toBeCloseTo(0, 6);
    expect(t2.dot(c)).toBeCloseTo(0, 6);
    expect(t1.dot(t2)).toBeCloseTo(0, 6);
    const p = new THREE.Vector3();
    for (let th = 0; th < 6.3; th += 0.7) {
      circlePoint(c, t1, t2, 0.2, th, p);
      expect(p.length()).toBeCloseTo(1, 6);
      expect(Math.acos(p.dot(c))).toBeCloseTo(0.2, 6);
    }
  });

  it('slerpUnit stays on the sphere and hits both ends', () => {
    const a = new THREE.Vector3(1, 0, 0);
    const b = new THREE.Vector3(0, 1, 0);
    const o = new THREE.Vector3();
    expect(slerpUnit(a, b, 0, o).distanceTo(a)).toBeCloseTo(0, 6);
    expect(slerpUnit(a, b, 1, o).distanceTo(b)).toBeCloseTo(0, 6);
    slerpUnit(a, b, 0.5, o);
    expect(o.length()).toBeCloseTo(1, 6);
    expect(o.x).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('standMatrix puts the object at the point, its Y along up', () => {
    const pos = new THREE.Vector3(0, 0, 101);
    const up = new THREE.Vector3(0, 0, 1);
    const fwd = new THREE.Vector3(1, 0, 0);
    const m = new THREE.Matrix4();
    standMatrix(pos, up, fwd, 1, 2, 3, m);
    const e = m.elements;
    expect([e[12], e[13], e[14]]).toEqual([0, 0, 101]);
    // Column 1 (local Y) is `up` scaled by sy, column 2 (local Z) is forward scaled by sz.
    expect([e[4], e[5], e[6]]).toEqual([0, 0, 2]);
    expect(e[8]).toBeCloseTo(3, 6);
    expect(e[9]).toBeCloseTo(0, 6);
    expect(e[10]).toBeCloseTo(0, 6);
  });
});
