import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ORBS } from '../shared/rules';
import { ORB_LOOK } from './looks';
import { orbBlink, orbColour, orbHasRing, orbSize, orbWeight } from './orbLook';

describe('orb value to look', () => {
  it('grows with value, between the look sizes', () => {
    expect(orbSize(ORBS.minValue)).toBeCloseTo(ORB_LOOK.minSize, 6);
    expect(orbSize(ORBS.maxValue)).toBeCloseTo(ORB_LOOK.maxSize, 6);
    let last = 0;
    for (let v = ORBS.minValue; v <= ORBS.maxValue; v += 10) {
      const s = orbSize(v);
      expect(s).toBeGreaterThanOrEqual(last);
      last = s;
    }
    expect(orbWeight(ORBS.minValue - 50)).toBe(0);
    expect(orbWeight(ORBS.maxValue + 50)).toBe(1);
  });

  it('small change is cyan, a kill gold, a jackpot coral', () => {
    const c = new THREE.Color();
    const hex = (v: number) => '#' + orbColour(v, c).getHexString();
    expect(hex(ORB_LOOK.stops[0].value)).toBe(ORB_LOOK.stops[0].colour);
    expect(hex(ORB_LOOK.stops[1].value)).toBe(ORB_LOOK.stops[1].colour);
    expect(hex(ORB_LOOK.stops[2].value)).toBe(ORB_LOOK.stops[2].colour);
    expect(hex(10_000)).toBe(ORB_LOOK.stops[2].colour);
    // In between it blends: more red than the cyan, less than the gold.
    const mid = orbColour(60, c).r;
    expect(mid).toBeGreaterThan(new THREE.Color(ORB_LOOK.stops[0].colour).r);
    expect(mid).toBeLessThan(new THREE.Color(ORB_LOOK.stops[1].colour).r);
  });

  it('only the big ones get a ring', () => {
    expect(orbHasRing(ORB_LOOK.ringFrom - 1)).toBe(false);
    expect(orbHasRing(ORB_LOOK.ringFrom)).toBe(true);
  });
});

describe('orb blink', () => {
  it('is steady until the last seconds, then blinks faster toward the end', () => {
    expect(orbBlink(ORBS.blink + 1)).toBe(1);
    expect(orbBlink(-1)).toBe(0.15);
    // Count off-switches in the first and the last second of the blink.
    const switches = (from: number, to: number) => {
      let n = 0;
      let prev = orbBlink(from);
      for (let t = from; t > to; t -= 0.002) {
        const b = orbBlink(t);
        if (b !== prev && b < 1) n++;
        prev = b;
      }
      return n;
    };
    const early = switches(ORBS.blink, ORBS.blink - 1);
    const late = switches(1, 0.001);
    expect(early).toBeGreaterThanOrEqual(1);
    expect(late).toBeGreaterThan(early);
  });
});
