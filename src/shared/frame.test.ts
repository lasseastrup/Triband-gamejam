import { describe, expect, it } from 'vitest';
import { Rng } from '../core/rng';
import {
  dirToFlat,
  dirToPlanet,
  planetDirUnder,
  planetHeading,
  rollFrame,
  spawnFrame,
  toFlat,
  toPlanet,
  type Frame,
} from './frame';
import {
  angleBetween,
  cross,
  dot,
  length,
  moveAlong,
  normalize,
  quatAxisAngle,
  quatFromUnitVectors,
  quatMul,
  rotate,
  tangentToward,
  type Vec3,
} from './math';

const R = 80;
const close = (a: readonly number[], b: readonly number[], eps = 1e-9) => {
  for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(eps);
};
const qLen = (f: Frame) => Math.hypot(...f.q);

describe('math', () => {
  it('rotates and composes quaternions', () => {
    const q = quatAxisAngle([0, 1, 0], Math.PI / 2);
    close(rotate(q, [1, 0, 0]), [0, 0, -1]);
    const q2 = quatMul(quatAxisAngle([1, 0, 0], Math.PI / 2), q);
    close(rotate(q2, [1, 0, 0]), rotate(quatAxisAngle([1, 0, 0], Math.PI / 2), [0, 0, -1]));
  });

  it('finds the shortest rotation between two directions, antipodes included', () => {
    const rng = new Rng(3);
    for (let i = 0; i < 50; i++) {
      const a = rng.unitVector();
      const b = rng.unitVector();
      close(rotate(quatFromUnitVectors(a, b), a), b, 1e-9);
    }
    close(rotate(quatFromUnitVectors([0, 1, 0], [0, -1, 0]), [0, 1, 0]), [0, -1, 0], 1e-9);
  });

  it('measures small angles stably and walks great circles', () => {
    expect(angleBetween([1, 0, 0], normalize([1, 1e-9, 0]))).toBeCloseTo(1e-9, 15);
    const t = tangentToward([1, 0, 0], [0, 1, 0])!;
    close(moveAlong([1, 0, 0], t, Math.PI / 2), [0, 1, 0]);
    expect(tangentToward([1, 0, 0], [-1, 0, 0])).toBeNull();
  });
});

describe('frame', () => {
  it('converts points and directions both ways', () => {
    const rng = new Rng(7);
    const f: Frame = { q: quatFromUnitVectors(normalize([1, 2, 3]), [0, 1, 0]), c: [3, -R, -5] };
    for (let i = 0; i < 20; i++) {
      const p = rng.unitVector().map((x) => x * rng.range(10, 200)) as Vec3;
      close(toPlanet(f, toFlat(f, p)), p, 1e-9);
      close(dirToPlanet(f, dirToFlat(f, p)), p, 1e-9);
    }
  });

  it('puts the spawn point under the origin with +Y up and the heading along +Z', () => {
    const rng = new Rng(11);
    for (let i = 0; i < 50; i++) {
      const dir = rng.unitVector();
      const heading = tangentToward(dir, rng.unitVector())!;
      const f = spawnFrame(dir, heading, R);
      close(toFlat(f, dir.map((x) => x * R) as Vec3), [0, 0, 0], 1e-9);
      close(dirToFlat(f, dir), [0, 1, 0], 1e-9);
      close(dirToFlat(f, heading), [0, 0, 1], 1e-9);
      close(planetDirUnder(f, [0, 3, 0]), dir, 1e-9);
      close(planetHeading(f, [0, 0, 0], [0, 0, 5])!, heading, 1e-9);
    }
  });

  it('follows the documented rule', () => {
    const f0: Frame = { q: quatAxisAngle(normalize([1, 1, 0]), 0.3), c: [2, -R, 1] };
    const board: Vec3 = [2.4, 0.5, 0.7];
    const d: Vec3 = [0.4, 0, -0.3];
    const r = board[1] + R;
    const axis = normalize(cross(d, [0, 1, 0]));
    const expected = quatMul(quatAxisAngle(axis, Math.atan2(length(d), r)), f0.q);
    const f1 = rollFrame(f0, board, R);
    close(f1.q, expected, 1e-12);
    close(f1.c, [2.4, -R, 0.7]);
    // The rule's roll radius is clamped to [0.5 R, 2 R].
    const high = rollFrame(f0, [2.4, 5 * R, 0.7], R);
    const clamped = quatMul(quatAxisAngle(axis, Math.atan2(length(d), 2 * R)), f0.q);
    close(high.q, clamped, 1e-12);
  });

  it('keeps the planet point under the board through each roll', () => {
    const rng = new Rng(5);
    let f = spawnFrame([0, 0, 1], null, R);
    let board: Vec3 = [0, 1.2, 0];
    for (let i = 0; i < 2000; i++) {
      const next: Vec3 = [board[0] + rng.range(-0.6, 0.6), rng.range(0.5, 3), board[2] + rng.range(-0.6, 0.6)];
      const before = planetDirUnder(f, next);
      f = rollFrame(f, next, R);
      close(planetDirUnder(f, next), before, 1e-9);
      // The centre is straight below the board.
      close(toFlat(f, [0, 0, 0]), [next[0], -R, next[2]], 1e-9);
      board = next;
    }
  });

  it('keeps q unit over a long ride', () => {
    const rng = new Rng(9);
    let f = spawnFrame(rng.unitVector(), null, R);
    let board: Vec3 = [0, 0, 0];
    for (let i = 0; i < 100000; i++) {
      board = [board[0] + rng.range(-0.5, 0.5), rng.range(-2, 4), board[2] + rng.range(-0.5, 0.5)];
      f = rollFrame(f, board, R);
    }
    expect(Math.abs(qLen(f) - 1)).toBeLessThan(1e-12);
  });

  it('brings a point back after rolling a full great circle in small steps', () => {
    const dir = normalize([0.3, 0.8, -0.5]);
    let f = spawnFrame(dir, null, R);
    // Riding straight along +X at ground level: each step turns the planet by atan(step / R).
    const step = 0.4;
    const perStep = Math.atan2(step, R);
    const steps = Math.round((2 * Math.PI) / perStep);
    let x = 0;
    for (let i = 0; i < steps; i++) {
      x += step;
      f = rollFrame(f, [x, 0, 0], R);
    }
    const left = 2 * Math.PI - steps * perStep;
    expect(angleBetween(planetDirUnder(f, [x, 0, 0]), dir)).toBeLessThan(Math.abs(left) + 1e-9);
  });

  it('agrees with the exact rotation along a straight path', () => {
    const rng = new Rng(21);
    for (let trial = 0; trial < 10; trial++) {
      const dir = rng.unitVector();
      let f = spawnFrame(dir, null, R);
      const f0 = f;
      const heading = normalize([rng.range(-1, 1), 0, rng.range(-1, 1)]);
      let total = 0;
      let p: Vec3 = [0, 0, 0];
      for (let i = 0; i < 500; i++) {
        const s = rng.range(0.05, 0.6);
        p = [p[0] + heading[0] * s, 0, p[2] + heading[2] * s];
        total += Math.atan2(s, R);
        f = rollFrame(f, p, R);
      }
      // The same roll in one go: about the axis d × ŷ by the summed angle.
      const exact = quatMul(quatAxisAngle(normalize(cross(heading, [0, 1, 0])), total), f0.q);
      const probe = rng.unitVector();
      close(dirToFlat(f, probe), rotate(exact, probe), 1e-9);
      // And the ground under the board is the point that far along the great circle from the spawn.
      const t = normalize(dirToPlanet(f0, heading));
      close(planetDirUnder(f, p), moveAlong(dir, t, total), 1e-9);
      expect(dot(planetDirUnder(f, p), dir)).toBeCloseTo(Math.cos(total), 9);
    }
  });
});
