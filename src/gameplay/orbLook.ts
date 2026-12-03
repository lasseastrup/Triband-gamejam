/**
 * How an orb's value and age look: its size and colour from its value (20 to 300, `ORBS` in the rules), and its blink
 * through the last seconds of its life. Pure functions, tested in orbLook.test.ts.
 */
import * as THREE from 'three';
import { ORBS } from '../shared/rules';
import { ORB_LOOK } from './looks';
import { clamp01, lerp } from './util';

const STOPS = ORB_LOOK.stops.map((s) => ({ value: s.value, colour: new THREE.Color(s.colour) }));

/** 0 for the smallest orb, 1 for the largest; square-root so the small ones still differ from each other. */
export function orbWeight(value: number): number {
  return Math.sqrt(clamp01((value - ORBS.minValue) / (ORBS.maxValue - ORBS.minValue)));
}

/** The gem's radius in metres. */
export function orbSize(value: number): number {
  return lerp(ORB_LOOK.minSize, ORB_LOOK.maxSize, orbWeight(value));
}

/** The orb's colour (linear RGB) along the value stops, into `out`. */
export function orbColour(value: number, out: THREE.Color): THREE.Color {
  if (value <= STOPS[0].value) return out.copy(STOPS[0].colour);
  for (let i = 1; i < STOPS.length; i++) {
    const a = STOPS[i - 1];
    const b = STOPS[i];
    if (value <= b.value) return out.copy(a.colour).lerp(b.colour, (value - a.value) / (b.value - a.value));
  }
  return out.copy(STOPS[STOPS.length - 1].colour);
}

/** Whether a ring circles the gem (the big ones). */
export const orbHasRing = (value: number): boolean => value >= ORB_LOOK.ringFrom;

/**
 * How lit the orb is (1 fully, down to 0.15) at `left` seconds before it expires: steady until the blink starts
 * (`ORBS.blink` seconds from the end), then on/off at a rate that quickens toward the end. The phase is integrated so
 * the rate change never makes it stutter.
 */
export function orbBlink(left: number): number {
  if (left >= ORBS.blink) return 1;
  if (left <= 0) return 0.15;
  const s = ORBS.blink - left;
  const k = (ORB_LOOK.blinkRateEnd - ORB_LOOK.blinkRateStart) / ORBS.blink;
  // Phase = ∫ rate(t) dt with rate rising linearly over the blink.
  const phase = ORB_LOOK.blinkRateStart * s + 0.5 * k * s * s;
  return Math.sin(phase * Math.PI * 2) >= -0.2 ? 1 : 0.15;
}
