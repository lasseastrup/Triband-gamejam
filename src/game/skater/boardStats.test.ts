import { describe, expect, it } from 'vitest';
import { applyBoardStats, boardTuningNow, NEUTRAL_BOARD_STATS, RocketTail } from './boardStats';

describe('applyBoardStats', () => {
  it('is idempotent and all ones restores every number bit for bit', () => {
    const pristine = boardTuningNow();
    const big = { pushSpeed: 1.32, topSpeed: 1.3, turn: 0.85, ollieHeight: 1.3, flipSpeed: 1.45 };
    applyBoardStats(big);
    const once = boardTuningNow();
    applyBoardStats(big);
    expect(boardTuningNow()).toEqual(once);
    expect(once['DRIVE.topSpeed']).toBeCloseTo(pristine['DRIVE.topSpeed'] * 1.3, 10);
    expect(once['TRICKS.flipSeconds']).toBeCloseTo(pristine['TRICKS.flipSeconds'] / 1.45, 10);
    applyBoardStats({ ...big, topSpeed: 1.15 });
    applyBoardStats(NEUTRAL_BOARD_STATS);
    const back = boardTuningNow();
    for (const k of Object.keys(pristine)) expect(Object.is(back[k], pristine[k])).toBe(true);
  });
});

describe('RocketTail', () => {
  const board = () => {
    const pushes: number[] = [];
    return {
      pushes,
      chassis: { forward: { x: 0, y: 0, z: 1 }, addForce: (f: { z: number }) => pushes.push(f.z) },
      state: { stanceSign: 1, anyProbeGrounded: true, isGrinding: false },
    };
  };

  it('adds its speed along travel, evenly over its seconds', () => {
    const b = board(), r = new RocketTail();
    r.start(6, 0.6);
    for (let i = 0; i < 40; i++) r.step(0.02, b);
    const dv = b.pushes.reduce((s, a) => s + a * 0.02, 0);
    expect(dv).toBeCloseTo(6, 6);
    expect(b.pushes.length).toBe(30);
    expect(r.active).toBe(false);
  });

  it('pushes backwards riding fakie, and not in the air', () => {
    const b = board(), r = new RocketTail();
    b.state.stanceSign = -1;
    r.start(3, 0.6);
    r.step(0.02, b);
    expect(b.pushes[0]).toBeLessThan(0);
    b.state.anyProbeGrounded = false;
    r.step(0.02, b);
    expect(b.pushes.length).toBe(1);
  });
});
