import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { deckOf } from './GameplayLayer';
import { WAVE_LOOK } from './looks';
import { waveAlphaAt, waveColour, waveRadiusAt, waveStrength } from './Effects';
import { sparkReach } from './Players';

describe('shockwave timing', () => {
  it('races out to its radius in the expand time, then holds', () => {
    expect(waveRadiusAt(10, 0)).toBe(0);
    expect(waveRadiusAt(10, WAVE_LOOK.expand / 2)).toBeGreaterThan(5);
    expect(waveRadiusAt(10, WAVE_LOOK.expand)).toBeCloseTo(10, 6);
    expect(waveRadiusAt(10, 5)).toBeCloseTo(10, 6);
  });

  it('stays opaque while expanding and fades out over the hold', () => {
    expect(waveAlphaAt(0)).toBe(1);
    expect(waveAlphaAt(WAVE_LOOK.expand)).toBe(1);
    expect(waveAlphaAt(WAVE_LOOK.expand + WAVE_LOOK.hold / 2)).toBeCloseTo(0.5, 6);
    expect(waveAlphaAt(WAVE_LOOK.expand + WAVE_LOOK.hold)).toBeCloseTo(0, 9);
  });
});

describe('shockwave strength and colour', () => {
  it('maps damage to 0..1 logarithmically', () => {
    expect(waveStrength(WAVE_LOOK.weakDamage)).toBe(0);
    expect(waveStrength(1)).toBe(0);
    expect(waveStrength(WAVE_LOOK.strongDamage)).toBe(1);
    expect(waveStrength(1e6)).toBe(1);
    const mid = Math.sqrt(WAVE_LOOK.weakDamage * WAVE_LOOK.strongDamage);
    expect(waveStrength(mid)).toBeCloseTo(0.5, 6);
  });

  it('keeps every strength saturated (no grey midpoint)', () => {
    const c = new THREE.Color();
    const hsl = { h: 0, s: 0, l: 0 };
    for (let k = 0; k <= 1; k += 0.05) {
      waveColour(k, c).getHSL(hsl);
      expect(hsl.s).toBeGreaterThan(0.8);
    }
    // Weak is cyan-ish (blue over red), strong gold-ish (red over blue).
    waveColour(0, c);
    expect(c.b).toBeGreaterThan(c.r);
    waveColour(1, c);
    expect(c.r).toBeGreaterThan(c.b);
  });

  it('reads the deck from the board card', () => {
    expect(deckOf('b-fire')).toBe('fire');
    expect(deckOf('b-ice')).toBe('ice');
    expect(deckOf('b-basic')).toBe('plain');
    expect(deckOf(null)).toBe('plain');
  });
});

describe('grind sparks', () => {
  it('reach further with sparkler rails', () => {
    expect(sparkReach(1)).toBeGreaterThan(sparkReach(0));
    expect(sparkReach(3)).toBeGreaterThan(sparkReach(1));
  });
});
