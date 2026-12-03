import { describe, expect, it } from 'vitest';
import { arcMetres, cross, distance, dot, length, normalize, type Vec3 } from '../math';
import { lotAxes, lotBeside, lotContains, lotLocal, lotPoint, type Lot } from './lots';

const R = 78;

function lot(over: Partial<Lot> = {}): Lot {
  const dir = normalize([0.3, 0.8, -0.52]);
  const front = normalize(cross(dir, [0, 0, 1]));
  return {
    id: 0,
    district: 0,
    dir,
    level: R + 1.5,
    front,
    width: 8,
    depth: 10,
    storeys: 3,
    use: 'home',
    sides: ['yard', 'yard', 'yard'],
    seed: 7,
    ...over,
  };
}

describe('a lot on the planet', () => {
  const a = lot();
  const axes = lotAxes(a);

  it('has square, right-handed axes with z out of the front door', () => {
    expect(length(axes.x)).toBeCloseTo(1, 12);
    expect(length(axes.z)).toBeCloseTo(1, 12);
    expect(dot(axes.x, axes.z)).toBeCloseTo(0, 12);
    expect(dot(axes.x, a.dir)).toBeCloseTo(0, 12);
    expect(dot(axes.z, a.front)).toBeCloseTo(1, 12);
    // x = y × z, as in three.js.
    expect(distance(cross(a.dir, axes.z), axes.x)).toBeLessThan(1e-12);
  });

  it('puts its middle on the ground and y straight up', () => {
    const p = lotPoint(axes, 0, 0, 0);
    expect(length(p)).toBeCloseTo(a.level, 9);
    expect(distance(normalize(p), a.dir)).toBeLessThan(1e-12);
    for (const [x, y, z] of [
      [3, 0, 0],
      [-4, 6, 5],
      [12, 9.5, -7],
    ]) {
      expect(length(lotPoint(axes, x, y, z))).toBeCloseTo(a.level + y, 9);
    }
  });

  it('measures x and z along the ground: distance and bearing from the middle are true', () => {
    const p = normalize(lotPoint(axes, 3, 0, 4));
    expect(arcMetres(a.dir, p, a.level)).toBeCloseTo(5, 9);
    const q = normalize(lotPoint(axes, 6, 0, 0));
    // Straight along x: on the great circle through the middle along the x axis.
    expect(Math.abs(dot(q, axes.z))).toBeLessThan(1e-12);
    expect(dot(q, axes.x)).toBeGreaterThan(0);
  });

  it('lotLocal is the inverse of lotPoint', () => {
    const out: Vec3 = [0, 0, 0];
    for (const [x, y, z] of [
      [0, 0, 0],
      [3.5, 2, -4.25],
      [-11, 14, 9],
      [0.001, 0, -0.002],
    ]) {
      lotLocal(axes, lotPoint(axes, x, y, z), out);
      expect(out[0]).toBeCloseTo(x, 8);
      expect(out[1]).toBeCloseTo(y, 8);
      expect(out[2]).toBeCloseTo(z, 8);
    }
  });

  it('knows the ground it covers', () => {
    expect(lotContains(a, axes, lotPoint(axes, 3.9, 0, -4.9))).toBe(true);
    expect(lotContains(a, axes, lotPoint(axes, 4.1, 0, 0))).toBe(false);
    expect(lotContains(a, axes, lotPoint(axes, 4.1, 0, 0), 0.5)).toBe(true);
    expect(lotContains(a, axes, normalize(lotPoint(axes, 0, 30, 5.1)))).toBe(false);
    expect(lotContains(a, axes, [-a.dir[0], -a.dir[1], -a.dir[2]])).toBe(false);
  });

  it('a row of lots shares its walls within millimetres, from the ground to the roof', () => {
    let left = a;
    let worst = 0;
    for (let i = 0; i < 6; i++) {
      const width = 6 + (i % 3) * 2;
      const next = lot({ ...lotBeside(left, 1, width), width, id: i + 1 });
      const la = lotAxes(left);
      const na = lotAxes(next);
      for (const z of [-5, 0, 5]) {
        for (const y of [0, 12]) {
          const mine = lotPoint(la, left.width / 2, y, z);
          const theirs = lotPoint(na, -next.width / 2, y, z);
          worst = Math.max(worst, distance(mine, theirs));
        }
      }
      // The front stays the street's side all along the row.
      expect(dot(na.z, la.z)).toBeGreaterThan(0.99);
      left = next;
    }
    expect(worst).toBeLessThan(0.02);
  });
});
