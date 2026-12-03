/**
 * The arithmetic behind the sounds, kept apart from WebAudio so it can be tested in node: how loud a thing is from how
 * far it is, where it sits left to right, which notes the combo and orb streaks climb through, the gate that keeps
 * dozens of hits a second from becoming dozens of sounds, and the voice slots that cap what plays at once.
 */
import type * as THREE from 'three';
import { clamp01 } from './util';

/**
 * Loudness 0..1 of a sound `d` metres from the listener: full inside `near`, silent from `far` on, falling with the
 * square of the way between (it reads closer to how loudness is heard than a straight line, and fades out softly).
 */
export function audibility(d: number, near: number, far: number): number {
  if (d <= near) return 1;
  if (d >= far) return 0;
  const k = (far - d) / (far - near);
  return k * k;
}

/**
 * Stereo position -1 (left) .. 1 (right) of `at` heard from `ears`, with the camera's `right` (unit): the share of the
 * way to it that runs along `right`, held short of the hard edges so nothing sits in one ear only.
 */
export function panOf(at: THREE.Vector3, ears: THREE.Vector3, right: THREE.Vector3): number {
  const dx = at.x - ears.x;
  const dy = at.y - ears.y;
  const dz = at.z - ears.z;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len < 1e-6) return 0;
  const p = (dx * right.x + dy * right.y + dz * right.z) / len;
  return Math.max(-0.85, Math.min(0.85, p * 0.85));
}

/** A major pentatonic, so any run of steps sounds like it belongs together. */
const PENTATONIC = [0, 2, 4, 7, 9];

/** Semitones above the base for the `n`th step (0 = the base) up a major pentatonic. */
export function pentatonicStep(n: number): number {
  const k = Math.max(0, Math.floor(n));
  return Math.floor(k / 5) * 12 + PENTATONIC[k % 5];
}

/** The pitch ratio of a trick landed at combo multiplier `mult` (1 = the base note), capped at two octaves. */
export function trickRatio(mult: number): number {
  return 2 ** (Math.min(24, pentatonicStep(Math.max(1, mult) - 1)) / 12);
}

/** The pitch ratio of the `n`th orb in a streak (0 = the first), a semitone a step, capped at an octave and a half. */
export function streakRatio(n: number): number {
  return 2 ** (Math.min(18, Math.max(0, n)) / 12);
}

/** A combo's banked total as a size 0..1 (log: 100 points is a little, 10,000 a lot). */
export function bankSize(total: number): number {
  return clamp01(Math.log10(Math.max(1, total) / 100) / 2);
}

/** A shockwave's damage as a loudness 0..1 (log, the same 9..200 scale the wave's look uses). */
export function waveLoudness(damage: number, weak: number, strong: number): number {
  return clamp01(Math.log(Math.max(1, damage) / weak) / Math.log(strong / weak));
}

/**
 * The whole second a countdown ticks on when the time left goes from `before` to `after` (seconds, counting down): the
 * highest whole second `s` with `after <= s < before`, if it is between 1 and `from`; else 0. A long frame that skips
 * a second reports the highest one crossed.
 */
export function crossedSecond(before: number, after: number, from: number): number {
  if (!(after < before)) return 0;
  const s = Math.min(from, Math.ceil(before) - 1);
  return s >= 1 && s >= after ? s : 0;
}

/**
 * Lets a kind of sound play at most once per `gap` seconds, and at most `burst` times inside any `window`: the hits
 * of a swarm come as one steady patter, not a roar.
 */
export class RateGate {
  private last = -1e9;
  private readonly times: Float64Array;
  private next = 0;

  constructor(
    private readonly gap: number,
    burst = 8,
    private readonly window = 1,
  ) {
    this.times = new Float64Array(Math.max(1, burst)).fill(-1e9);
  }

  /** Whether a sound may play at `now` (and if so, it is counted). */
  take(now: number): boolean {
    if (now - this.last < this.gap) return false;
    // The oldest of the last `burst` plays must be outside the window.
    if (now - this.times[this.next] < this.window) return false;
    this.last = now;
    this.times[this.next] = now;
    this.next = (this.next + 1) % this.times.length;
    return true;
  }

  reset(): void {
    this.last = -1e9;
    this.times.fill(-1e9);
  }
}

/**
 * The cap on sounds playing at once: each playing sound holds a slot until its end time. World sounds (hits, deaths,
 * other people's waves) may use `world` slots; sounds about you (your combo, your orbs, your death) the rest too, so
 * a swarm dying can never crowd them out.
 */
export class VoiceSlots {
  private readonly ends: Float64Array;
  peak = 0;
  dropped = 0;
  played = 0;

  constructor(
    readonly total: number,
    readonly world: number,
  ) {
    this.ends = new Float64Array(total);
  }

  /** Slots busy at `now`. */
  busy(now: number): number {
    let n = 0;
    for (let i = 0; i < this.ends.length; i++) if (this.ends[i] > now) n++;
    return n;
  }

  /** Takes a slot until `end`, or says no (the sound is then not played). */
  take(now: number, end: number, priority: boolean): boolean {
    const busy = this.busy(now);
    if (busy >= (priority ? this.total : this.world)) {
      this.dropped++;
      return false;
    }
    for (let i = 0; i < this.ends.length; i++) {
      if (this.ends[i] <= now) {
        this.ends[i] = end;
        this.played++;
        this.peak = Math.max(this.peak, busy + 1);
        return true;
      }
    }
    this.dropped++;
    return false;
  }

  clear(): void {
    this.ends.fill(0);
  }
}
