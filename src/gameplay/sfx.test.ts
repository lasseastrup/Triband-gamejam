import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { skateFxOf } from './Juice';
import { RateGate, VoiceSlots, audibility, bankSize, crossedSecond, panOf, pentatonicStep, streakRatio, trickRatio, waveLoudness } from './sfxMath';

describe('sound placement', () => {
  it('is full near, silent far, and falls in between', () => {
    expect(audibility(2, 6, 40)).toBe(1);
    expect(audibility(40, 6, 40)).toBe(0);
    expect(audibility(100, 6, 40)).toBe(0);
    const a = audibility(15, 6, 40);
    const b = audibility(30, 6, 40);
    expect(a).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(0);
  });

  it('pans by the camera right, short of the hard edges', () => {
    const ears = new THREE.Vector3(0, 100, 0);
    const right = new THREE.Vector3(1, 0, 0);
    expect(panOf(new THREE.Vector3(10, 100, 0), ears, right)).toBeCloseTo(0.85, 6);
    expect(panOf(new THREE.Vector3(-10, 100, 0), ears, right)).toBeCloseTo(-0.85, 6);
    expect(panOf(new THREE.Vector3(0, 100, 10), ears, right)).toBeCloseTo(0, 6);
    expect(panOf(ears.clone(), ears, right)).toBe(0);
  });
});

describe('pitches', () => {
  it('climbs a major pentatonic with the combo multiplier, from the base note', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(pentatonicStep)).toEqual([0, 2, 4, 7, 9, 12, 14]);
    expect(trickRatio(1)).toBe(1);
    expect(trickRatio(0)).toBe(1);
    for (let m = 2; m < 12; m++) expect(trickRatio(m)).toBeGreaterThan(trickRatio(m - 1));
    expect(trickRatio(100)).toBeCloseTo(4, 6);
  });

  it('raises an orb streak a semitone a step, capped', () => {
    expect(streakRatio(0)).toBe(1);
    expect(streakRatio(12)).toBeCloseTo(2, 6);
    expect(streakRatio(50)).toBe(streakRatio(18));
  });

  it('sizes banked combos and waves on log scales', () => {
    expect(bankSize(50)).toBe(0);
    expect(bankSize(1000)).toBeCloseTo(0.5, 6);
    expect(bankSize(1e6)).toBe(1);
    expect(waveLoudness(9, 9, 200)).toBe(0);
    expect(waveLoudness(200, 9, 200)).toBe(1);
  });
});

describe('countdown ticks', () => {
  it('ticks once on each whole second crossed', () => {
    let left = 5;
    const ticks: number[] = [];
    while (left > -0.5) {
      const next = left - 1 / 60;
      const s = crossedSecond(left, next, 3);
      if (s) ticks.push(s);
      left = next;
    }
    expect(ticks).toEqual([3, 2, 1]);
  });

  it('reports the highest second when a frame skips over several', () => {
    expect(crossedSecond(3.5, 1.5, 3)).toBe(3);
    expect(crossedSecond(9.9, 9.8, 10)).toBe(0);
    expect(crossedSecond(10.01, 9.99, 10)).toBe(10);
    expect(crossedSecond(11, 10.5, 10)).toBe(0);
    expect(crossedSecond(1, 2, 3)).toBe(0);
  });
});

describe('RateGate', () => {
  it('lets through at most one per gap and a burst per window', () => {
    const gate = new RateGate(0.05, 10, 1);
    let n = 0;
    // A hundred tries a second for two seconds: the gap alone would pass 20 a second, the burst limit holds it to 10.
    for (let t = 0; t < 2; t += 0.01) if (gate.take(t)) n++;
    expect(n).toBeGreaterThanOrEqual(19);
    expect(n).toBeLessThanOrEqual(21);
    const tight = new RateGate(0, 3, 1);
    expect([tight.take(0), tight.take(0.1), tight.take(0.2), tight.take(0.3), tight.take(1.05)]).toEqual([true, true, true, false, true]);
  });
});

describe('VoiceSlots', () => {
  it('caps world sounds below the total and keeps the rest for sounds about you', () => {
    const v = new VoiceSlots(6, 4);
    for (let i = 0; i < 10; i++) v.take(0, 1, false);
    expect(v.busy(0)).toBe(4);
    expect(v.dropped).toBe(6);
    expect(v.take(0, 1, true)).toBe(true);
    expect(v.take(0, 1, true)).toBe(true);
    expect(v.take(0, 1, true)).toBe(false);
    expect(v.peak).toBe(6);
    // Slots free up when their sounds end.
    expect(v.busy(1.5)).toBe(0);
    expect(v.take(1.5, 2, false)).toBe(true);
  });
});

describe('board events to skate juice', () => {
  it('maps the board events that have a look, with strengths', () => {
    expect(skateFxOf({ type: 'land', airTime: 0.6 })).toEqual({ kind: 'land', strength: 0.5 });
    expect(skateFxOf({ type: 'land', airTime: 5 })?.strength).toBe(1);
    expect(skateFxOf({ type: 'land' })?.kind).toBe('land');
    expect(skateFxOf({ type: 'push', kick: true })).toEqual({ kind: 'push', strength: 1 });
    expect(skateFxOf({ type: 'ollie', charge: 0.3 })).toEqual({ kind: 'ollie', strength: 0.3 });
    expect(skateFxOf({ type: 'grindStart' })?.kind).toBe('grindStart');
    expect(skateFxOf({ type: 'impact', speed: 1 })).toBeNull();
    expect(skateFxOf({ type: 'impact', speed: 6 })?.kind).toBe('bump');
    expect(skateFxOf({ type: 'slam' })?.kind).toBe('slam');
    expect(skateFxOf({ type: 'flipLanded' })).toBeNull();
    expect(skateFxOf({ type: 'grindEnd' })).toBeNull();
  });
});
