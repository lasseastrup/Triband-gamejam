/**
 * A plan's fingerprint: a 32-bit hash of what was planned, rounded to a millimetre, so two machines that built the same
 * world get the same number and two that did not almost surely do not. The room sends it with each round; a client
 * whose world hashes differently built something else (a different bundle, or a planner that is not robust to a last
 * bit of Math.sin: plan.test.ts perturbs every Math call and requires the same fingerprint).
 *
 * What goes in: each landform's kind, name, district and its own `signature()` (a ribbon's knots, levels, cross slopes
 * and features; a plaza's or bowl's centre, axes, size and level), then whatever the caller adds (GameWorld adds the
 * spots and spawn points). Lengths are rounded to the millimetre, so a difference under half a millimetre does not
 * count, and one just across a half-millimetre boundary does (once in about 10^11 values for a last-bit difference).
 */
import type { Landform } from './types';

export class Fingerprint {
  private h = 0x811c9dc5;

  /** An integer (any sign; taken modulo 2^32). */
  int(v: number): this {
    let x = v | 0;
    for (let k = 0; k < 4; k++) {
      this.h ^= x & 0xff;
      this.h = Math.imul(this.h, 0x01000193) >>> 0;
      x >>>= 8;
    }
    return this;
  }

  /** A length in metres (or any quantity to a thousandth), rounded to the millimetre. */
  mm(v: number): this {
    return this.int(Number.isFinite(v) ? Math.round(v * 1000) : -1);
  }

  /** Several lengths. */
  mms(vs: ArrayLike<number>): this {
    this.int(vs.length);
    for (let i = 0; i < vs.length; i++) this.mm(vs[i]);
    return this;
  }

  text(s: string): this {
    this.int(s.length);
    for (let i = 0; i < s.length; i++) this.int(s.charCodeAt(i));
    return this;
  }

  landforms(list: readonly Landform[]): this {
    this.int(list.length);
    for (const lf of list) this.text(lf.kind).text(lf.name).int(lf.district).mms(lf.signature());
    return this;
  }

  get value(): number {
    return this.h >>> 0;
  }
}

/** The fingerprint of a list of landforms alone (what plan.test.ts compares under perturbation). */
export function planFingerprint(list: readonly Landform[]): number {
  return new Fingerprint().landforms(list).value;
}
