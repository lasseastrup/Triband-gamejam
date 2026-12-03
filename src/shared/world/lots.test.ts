import { describe, expect, it } from 'vitest';
import { arcMetres, cross, distance, dot, length, normalize, type Vec3 } from '../math';
import { lotAxes, lotContains, lotLocal, lotMiddle, lotPoint, lotRow, type Lot, type LotUse } from './lots';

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

  it('means what it meant before: distance and bearing from its middle, at its level', () => {
    // The first contract's lotPoint, written out: a lot with no place is its own frame.
    const old = (x: number, y: number, z: number): Vec3 => {
      const r = a.level + y;
      const m = Math.hypot(x, z);
      const t = m / a.level;
      const c = Math.cos(t) * r;
      const k = (Math.sin(t) / m) * r;
      return [0, 1, 2].map((i) => a.dir[i] * c + (axes.x[i] * x + axes.z[i] * z) * k) as Vec3;
    };
    for (const [x, y, z] of [
      [3, 0, 4],
      [-4, 6, 5],
      [12, 9.5, -7],
    ]) {
      expect(distance(lotPoint(axes, x, y, z), old(x, y, z))).toBeLessThan(1e-9);
    }
    expect(axes.radius).toBe(a.level);
    expect(axes.ox).toBe(0);
    expect(axes.oz).toBe(0);
  });
});

/** A row of six in one frame on a planet of radius `radius`, each lot `step` metres above the one to its left. */
function row(radius: number, step: number): Lot[] {
  const dir = normalize([0.3, 0.8, -0.52]);
  const front = normalize(cross(dir, [0, 0, 1]));
  const widths = [8, 6.5, 10, 7, 12, 9];
  const uses: LotUse[] = ['home', 'shop', 'flats', 'works', 'landmark', 'home'];
  return lotRow({
    frame: { dir, front, radius },
    start: -widths.reduce((t, w) => t + w, 0) / 2,
    lots: widths.map((width, i) => ({ width, depth: 9 + (i % 3) * 1.5, level: radius + 1 + step * i, storeys: 2 + i, use: uses[i] })),
    ends: ['street', 'yard'],
    district: 2,
    firstId: 10,
    seed: 5,
  });
}

describe('a terrace row in one frame', () => {
  for (const radius of [78, 105]) {
    for (const step of [0, 0.5]) {
      const lots = row(radius, step);
      const axes = lots.map(lotAxes);

      it(`R ${radius}, ${step} m a lot: shares its walls within a millimetre from the ground to the roof`, () => {
        let worst = 0;
        for (let i = 0; i + 1 < lots.length; i++) {
          const A = lots[i];
          const B = lots[i + 1];
          // Along the shorter of the two side walls, both lots' points at one radius (y counts from each one's level).
          const back = -Math.min(A.depth, B.depth);
          for (let f = 0; f <= 1; f += 0.25) {
            for (const r of [0, 3, 12, 30]) {
              const zA = A.depth / 2 + back * f;
              const zB = B.depth / 2 + back * f;
              const pa = lotPoint(axes[i], A.width / 2, r + Math.max(A.level, B.level) - A.level, zA);
              const pb = lotPoint(axes[i + 1], -B.width / 2, r + Math.max(A.level, B.level) - B.level, zB);
              worst = Math.max(worst, distance(pa, pb));
            }
          }
        }
        expect(worst).toBeLessThan(0.001);
      });

      it(`R ${radius}, ${step} m a lot: fronts line up within a millimetre in plan, sides and seeds set`, () => {
        const first = axes[0];
        const out: Vec3 = [0, 0, 0];
        let worst = 0;
        for (let i = 0; i < lots.length; i++) {
          for (const x of [-lots[i].width / 2, 0, lots[i].width / 2]) {
            // The front edge's ground, in the first lot's frame: on one line, frame z = 0.
            lotLocal(first, normalize(lotPoint(axes[i], x, 0, lots[i].depth / 2)), out);
            worst = Math.max(worst, Math.abs(out[2] + first.oz));
          }
          expect(lots[i].sides).toEqual([i === 0 ? 'street' : 'joined', i === lots.length - 1 ? 'yard' : 'joined', 'yard']);
          // dir and front are the middle and the way out of the door.
          expect(distance(normalize(lotPoint(axes[i], 0, 0, 0)), lots[i].dir)).toBeLessThan(1e-12);
          expect(Math.abs(dot(lots[i].front, lots[i].dir))).toBeLessThan(1e-12);
          expect(dot(lots[i].front, normalize(lotPoint(axes[i], 0, 0, 5)))).toBeGreaterThan(0);
          expect(lotMiddle(lots[i].place!).dir).toEqual(lots[i].dir);
        }
        expect(worst).toBeLessThan(0.001);
        expect(new Set(lots.map((l) => l.seed)).size).toBe(lots.length);
      });

      it(`R ${radius}, ${step} m a lot: lotLocal inverts lotPoint, lotContains knows each lot`, () => {
        const out: Vec3 = [0, 0, 0];
        for (let i = 0; i < lots.length; i++) {
          for (const [x, y, z] of [
            [0, 0, 0],
            [1.5, 4, -2],
            [-lots[i].width / 2, 20, lots[i].depth / 2],
          ]) {
            lotLocal(axes[i], lotPoint(axes[i], x, y, z), out);
            expect(out[0]).toBeCloseTo(x, 8);
            expect(out[1]).toBeCloseTo(y, 8);
            expect(out[2]).toBeCloseTo(z, 8);
          }
          const mid = lots[i].dir;
          lots.forEach((l, j) => expect(lotContains(l, axes[j], mid)).toBe(i === j));
          // Its middle sits where the row put it: half the widths so far along, half its depth behind the fronts.
          lotLocal(axes[0], mid, out);
          const along = lots.slice(0, i).reduce((t, l) => t + l.width, 0) + lots[i].width / 2 - lots[0].width / 2;
          expect(out[0]).toBeCloseTo(along, 8);
          expect(out[2] + axes[0].oz).toBeCloseTo(-lots[i].depth / 2, 8);
        }
      });
    }
  }
});
