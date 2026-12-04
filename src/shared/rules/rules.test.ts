import { describe, expect, it } from 'vitest';
import { Rng } from '../../core/rng';
import { arcMetres, quatAxisAngle, type Vec3 } from '../math';
import {
  CARDS,
  COMBO,
  ENEMIES,
  ORBS,
  SPAWNING,
  STARTING_TRICKS,
  TRICKS,
  UP,
  WAVE,
  afterArmour,
  applyPick,
  availableCards,
  comboProblem,
  computeStats,
  drawOffer,
  enemyMix,
  enemyTarget,
  hpScale,
  levelOf,
  orbitBoardDirs,
  scoreCombo,
  shockwave,
  splitOrbs,
  trickLabel,
  trickPoints,
  COMBO_LIMITS,
  GRIND_MAX_SECONDS,
  GRIND_PAID_SECONDS,
  waveDamageAt,
  xpForLevel,
  xpToNext,
  type ComboTrick,
} from './index';

const tr = (id: string, spin = 0, seconds = 0, metres = 0): ComboTrick => ({ id, spin, seconds, metres });

describe('tricks', () => {
  it('uses the ids the skateboard reports', () => {
    const flips = ['kickflip', 'heelflip', 'shoveit', 'varialKick', 'varialHeel', 'shove360', 'doubleKick', 'doubleHeel',
      'treflip', 'laser', 'hardflip', 'inwardHeel', 'impossible'];
    const grinds = ['Nosegrind', '5-0', '50-50', 'Crooked', 'Smith', 'Noseslide', 'Tailslide', 'Boardslide'];
    const ids = new Set(TRICKS.map((t) => t.id));
    for (const id of [...flips, ...grinds, 'Ollie', 'VertAir', 'Spin']) expect(ids.has(id)).toBe(true);
    expect(TRICKS.length).toBe(flips.length + grinds.length + 3);
    expect(new Set(STARTING_TRICKS)).toEqual(new Set(['Ollie', 'Spin', 'VertAir', 'kickflip', 'shoveit', '50-50', 'Boardslide']));
  });

  it('every locked trick has a card that unlocks it', () => {
    const unlockable = new Set(CARDS.flatMap((c) => c.tricks ?? []));
    for (const t of TRICKS) if (!t.start) expect(unlockable.has(t.id)).toBe(true);
  });

  it('pays a grind for its first 8 seconds; a grind lasts 12 s at most and the room takes no more than that and a second', () => {
    expect(GRIND_PAID_SECONDS).toBe(8);
    expect(trickPoints(tr('50-50', 0, 8))).toBe(150 + 960);
    // Past 8 s the pay stops growing; at 12 s the line lets go of the board (its 8 paid seconds and 4 more).
    expect(GRIND_MAX_SECONDS).toBe(12);
    expect(trickPoints(tr('50-50', 0, GRIND_MAX_SECONDS))).toBe(150 + 960);
    // The room's limit is the cap and a second of slack, in place of 30 s.
    expect(COMBO_LIMITS.maxGrindSeconds).toBe(GRIND_MAX_SECONDS + 1);
    const start = new Set(['Ollie', '50-50']);
    expect(comboProblem([tr('Ollie'), tr('50-50', 0, GRIND_MAX_SECONDS)], start, 41)).toBeNull();
    expect(comboProblem([tr('Ollie'), tr('50-50', 0, GRIND_MAX_SECONDS + 1)], start, 41)).toBeNull();
    expect(comboProblem([tr('Ollie'), tr('50-50', 0, GRIND_MAX_SECONDS + 1.5)], start, 41)).toBe('seconds out of range');
    expect(comboProblem([tr('Ollie'), tr('50-50', 0, 30)], start, 41)).toBe('seconds out of range');
  });

  it('prices and names tricks like the design', () => {
    expect(trickPoints(tr('Ollie'))).toBe(50);
    expect(trickPoints(tr('kickflip'))).toBe(200);
    expect(trickPoints(tr('varialKick'))).toBe(350);
    expect(trickPoints(tr('treflip'))).toBe(600);
    expect(trickPoints(tr('Spin', 180))).toBe(150);
    expect(trickPoints(tr('kickflip', 360))).toBe(500);
    expect(trickPoints(tr('50-50', 0, 2))).toBe(150 + 240);
    expect(trickPoints(tr('50-50', 0, 0.1))).toBe(150);
    expect(trickPoints(tr('VertAir', 0, 0, 2))).toBe(300 + 200);
    expect(trickPoints(tr('VertAir', 0, 0, 0.3))).toBe(300);
    expect(trickLabel(tr('kickflip', 360))).toBe('360 Kickflip');
    expect(trickLabel(tr('Ollie', 180))).toBe('180');
    expect(trickLabel(tr('Spin', 540))).toBe('540');
    expect(trickLabel(tr('VertAir', 540, 0, 1))).toBe('540 Air');
    expect(trickLabel(tr('Smith', 0, 1))).toBe('Smith Grind');
    expect(trickLabel(tr('kickflip', 129))).toBe('Kickflip');
    expect(trickLabel(tr('kickflip', 130))).toBe('180 Kickflip');
  });
});

describe('combo', () => {
  it('multiplies by the number of tricks and decays repeats', () => {
    const c = scoreCombo([tr('kickflip'), tr('50-50', 0, 1), tr('kickflip')], 1);
    expect(c.tricks.map((t) => t.points)).toEqual([200, 270, 150]);
    expect(c.multiplier).toBe(3);
    expect(c.total).toBe(Math.round((200 + 270 + 150) * 3));
    expect(scoreCombo([tr('Ollie')], 1).total).toBe(50);
    expect(scoreCombo([], 1).total).toBe(0);
  });

  it('grows the multiplier faster with Flow', () => {
    const growth = computeStats({ 's-mult': 2 }).multGrowth;
    expect(growth).toBe(1.5);
    expect(scoreCombo([tr('Ollie'), tr('kickflip'), tr('shoveit')], growth).multiplier).toBe(4);
  });

  it('repeats decay by the design share each time', () => {
    const c = scoreCombo([tr('kickflip'), tr('kickflip'), tr('kickflip')], 1);
    expect(c.tricks.map((t) => t.points)).toEqual([200, 200 * COMBO.repeatDecay, 200 * COMBO.repeatDecay ** 2]);
  });

  it('refuses implausible combos', () => {
    const start = new Set(STARTING_TRICKS);
    expect(comboProblem([tr('kickflip'), tr('50-50', 0, 1)], start, 3)).toBeNull();
    expect(comboProblem([], start, 3)).not.toBeNull();
    expect(comboProblem([tr('treflip')], start, 3)).toMatch(/locked/);
    expect(comboProblem([tr('nope')], start, 3)).toMatch(/unknown/);
    expect(comboProblem([tr('kickflip', 5000)], start, 3)).not.toBeNull();
    expect(comboProblem([tr('50-50', 180, 1)], start, 3)).not.toBeNull();
    expect(comboProblem([tr('kickflip', 0, 2)], start, 3)).not.toBeNull();
    expect(comboProblem([tr('Ollie', 0, 0, 3)], start, 3)).not.toBeNull();
    expect(comboProblem([tr('Spin', 90)], start, 3)).not.toBeNull();
    expect(comboProblem([tr('50-50', 0, 10)], start, 1)).toBe('too fast');
    expect(comboProblem(Array.from({ length: 41 }, () => tr('Ollie')), start, 100)).not.toBeNull();
  });
});

describe('levels', () => {
  it('follows the design curve', () => {
    expect(xpToNext(1)).toBe(650);
    expect(xpToNext(2)).toBe(900);
    expect(xpForLevel(3)).toBe(1550);
    expect(levelOf(0)).toEqual({ level: 1, into: 0, next: 650 });
    expect(levelOf(700)).toEqual({ level: 2, into: 50, next: 900 });
    expect(levelOf(1550).level).toBe(3);
  });
});

describe('upgrades', () => {
  it('has the design families, unique ids and sane levels', () => {
    expect(new Set(CARDS.map((c) => c.id)).size).toBe(CARDS.length);
    for (const f of ['trick', 'board', 'accessory', 'stat', 'wild']) expect(CARDS.some((c) => c.family === f)).toBe(true);
    for (const c of CARDS) {
      expect(c.maxLevel).toBeGreaterThanOrEqual(1);
      expect(c.maxLevel).toBeLessThanOrEqual(5);
      for (let l = 1; l <= c.maxLevel; l++) expect(c.describe(l).length).toBeGreaterThan(5);
    }
  });

  it('computes base stats from no cards', () => {
    const s = computeStats({});
    expect(s.maxHp).toBe(100);
    expect(s.regen).toBe(4);
    expect(s.regenDelay).toBe(6);
    expect(s.magnetRadius).toBe(3);
    expect(s.linkWindow).toBe(COMBO.linkWindow);
    expect(s.board).toBeNull();
    expect(s.tricks.sort()).toEqual([...STARTING_TRICKS].sort());
    expect(s.pushSpeed).toBe(1);
    expect(s.rocketBurst).toBe(0);
  });

  it('turns every card into its effect', () => {
    const s = computeStats({
      's-hp': 2, 's-regen': 1, 's-armour': 3, 's-radius': 1, 's-damage': 2, 's-xp': 1, 's-link': 1, 's-push': 2,
      'a-magnet': 2, 'a-spikes': 1, 'a-sparkler': 2, 'a-rocket': 1, 'a-bell': 1, 'b-fire': 2, 'w-aftershock': 1,
      'w-chain': 2, 'w-orbit': 3, 'w-secondwind': 1, 'w-thorns': 1, 't-doubles': 1,
    });
    expect(s.maxHp).toBe(150);
    expect(s.regen).toBe(6);
    expect(s.armour).toBeCloseTo(0.24);
    expect(s.waveRadius).toBeCloseTo(1.15);
    expect(s.waveDamage).toBeCloseTo(1.4);
    expect(s.xpGain).toBeCloseTo(1.15);
    expect(s.linkWindow).toBeCloseTo(1.85);
    expect(s.pushSpeed).toBeCloseTo(1.16);
    expect(s.magnetRadius).toBe(6);
    expect(s.spikesDps).toBe(25);
    expect(s.sparksFactor).toBe(2);
    expect(s.rocketBurst).toBe(3);
    expect(s.bellPull).toBe(1);
    expect(s.board).toBe('b-fire');
    expect(s.fireDps).toBe(15);
    expect(s.aftershock).toBe(0.5);
    expect(s.chainDepth).toBe(2);
    expect(s.orbitBoards).toBe(3);
    expect(s.secondWind).toBe(true);
    expect(s.thorns).toBe(0.5);
    expect(s.tricks).toContain('doubleKick');
    expect(s.tricks).toContain('doubleHeel');
    expect(computeStats({ 'b-cruiser': 1 }).topSpeed).toBeCloseTo(1.15);
    expect(computeStats({ 'b-cruiser': 1 }).turn).toBeLessThan(1);
    expect(computeStats({ 'b-popsicle': 3 }).ollieHeight).toBeCloseTo(1.3);
    expect(computeStats({ 'b-ice': 1 }).iceSlow).toBe(0.5);
    expect(computeStats({ 'b-heavy': 1 }).ramFactor).toBe(3);
  });

  it('ignores unknown cards and levels past the cap', () => {
    expect(computeStats({ nope: 3, 's-hp': 99 }).maxHp).toBe(100 + 5 * UP.maxHp);
  });

  it('keeps one board: taking another swaps it', () => {
    let u = applyPick({}, 'b-fire');
    u = applyPick(u, 'b-fire');
    expect(u['b-fire']).toBe(2);
    u = applyPick(u, 'b-ice');
    expect(u).toEqual({ 'b-ice': 1 });
    expect(applyPick({ 'w-secondwind': 1 }, 'w-secondwind')['w-secondwind']).toBe(1);
  });

  it('offers three different cards it can still take', () => {
    const rng = new Rng(1);
    for (let i = 0; i < 200; i++) {
      const offer = drawOffer({ 's-hp': 5 }, rng);
      expect(offer.length).toBe(3);
      expect(new Set(offer).size).toBe(3);
      expect(offer).not.toContain('s-hp');
    }
    const all: Record<string, number> = {};
    for (const c of CARDS) all[c.id] = c.maxLevel;
    expect(drawOffer(all, rng)).toEqual([]);
    expect(availableCards(all)).toEqual([]);
  });
});

describe('damage', () => {
  it('sizes the shockwave from the banked total', () => {
    const base = computeStats({});
    expect(shockwave(149, base)).toBeNull();
    expect(shockwave(400, base)).toEqual({ radius: 5, damage: 24 });
    expect(shockwave(100000, base)!.radius).toBe(WAVE.maxRadius);
    expect(shockwave(150, base)!.radius).toBe(WAVE.minRadius + 150 / 400);
    const big = shockwave(400, computeStats({ 's-radius': 2, 's-damage': 1 }))!;
    expect(big.radius).toBeCloseTo(6.5);
    expect(big.damage).toBeCloseTo(28.8);
  });

  it('falls off linearly to half at the edge', () => {
    const w = { radius: 10, damage: 100 };
    expect(waveDamageAt(w, 0)).toBe(100);
    expect(waveDamageAt(w, 5)).toBe(75);
    expect(waveDamageAt(w, 10)).toBe(50);
    expect(waveDamageAt(w, 10.01)).toBe(0);
    expect(afterArmour(100, 0.24)).toBeCloseTo(76);
  });

  it('circles orbit boards around their rider', () => {
    const R = 80;
    const dir: Vec3 = [0, 0, 1];
    const boards = orbitBoardDirs(dir, quatAxisAngle([1, 0, 0], -Math.PI / 2), 1.3, 3, R);
    expect(boards.length).toBe(3);
    for (const b of boards) expect(arcMetres(b, dir, R)).toBeCloseTo(UP.orbitRadius, 6);
    expect(arcMetres(boards[0], boards[1], R)).toBeCloseTo(arcMetres(boards[1], boards[2], R), 6);
  });
});

describe('enemies', () => {
  it('scales with the minute and the players, up to the cap', () => {
    expect(hpScale(0, 1)).toBe(1);
    expect(hpScale(4, 1)).toBeGreaterThan(hpScale(1, 1));
    expect(hpScale(1, 8)).toBeGreaterThan(hpScale(1, 1));
    expect(enemyTarget(0, 1)).toBeGreaterThan(0);
    expect(enemyTarget(5, 16)).toBe(SPAWNING.cap);
    expect(enemyMix(0).brute).toBe(0);
    expect(enemyMix(0).spitter).toBe(0);
    expect(enemyMix(3).brute).toBeGreaterThan(0);
    expect(ENEMIES.brute.shrugOff).toBe(15);
  });
});

describe('orbs', () => {
  it('splits points into orbs of 20 to 300', () => {
    expect(splitOrbs(0)).toEqual([]);
    expect(splitOrbs(20)).toEqual([20]);
    for (const amount of [20, 60, 120, 300, 301, 650, 1234, 5000]) {
      const orbs = splitOrbs(amount);
      expect(orbs.reduce((a, b) => a + b, 0)).toBe(amount);
      for (const v of orbs) {
        expect(v).toBeGreaterThanOrEqual(ORBS.minValue);
        expect(v).toBeLessThanOrEqual(ORBS.maxValue + ORBS.maxValue / 2);
      }
    }
    expect(splitOrbs(100000).length).toBe(ORBS.maxPerDrop);
  });
});
