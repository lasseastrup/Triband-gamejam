/**
 * Skate juice, for every skater: a landing puff sized by the fall, dust kicked up by a push and by a hard carve, small
 * contact sparks while grinding (under the Sparkler card's damaging spray, which stays bigger), a poof and circling
 * stars on a bail or a slam, and at speed a dust trail and flecks of air streaming past, so 12 m/s looks faster than 8.
 * Cosmetic only: no rule reads any of it.
 *
 * Board events come from the game (`GameplayLayer.skate` / `boardEvent`); the per-frame part (speed, carving, grinding,
 * airborne) is read off each player's motion by `Players`, so the game sends nothing per frame. Everything is particles
 * in the layer's two point batches and points drawn each frame: no draw call of its own, nothing allocated when warm.
 */
import * as THREE from 'three';
import type { PointBatch } from './batches';
import { SKATE_LOOK } from './looks';
import { Slots, clamp01, tangentFrom } from './util';

/** A board event the layer shows. */
export type SkateFx = 'land' | 'push' | 'carve' | 'ollie' | 'grindStart' | 'bump' | 'bail' | 'slam';

/** A skater's motion this frame, as `Players` keeps it. */
export interface SkaterMotion {
  /** Feet, planet metres; the unit up there; the unit travel direction along the ground. */
  readonly feet: THREE.Vector3;
  readonly up: THREE.Vector3;
  readonly facing: THREE.Vector3;
  /** Ground speed (m/s, smoothed), signed turn rate (rad/s, smoothed), metres above the ground. */
  speed: number;
  turn: number;
  height: number;
  grinding: boolean;
  /** Emission clocks (particles owed), kept per skater so rates do not depend on the frame rate. */
  dustOwed: number;
  airOwed: number;
  carveOwed: number;
  contactOwed: number;
}

interface Stars {
  alive: boolean;
  player: string;
  at: THREE.Vector3;
  up: THREE.Vector3;
  t0: number;
  count: number;
  slam: boolean;
}

/**
 * The board event a skater board's event (`SkaterRig.onEvent`, `RemoteSkater.onEvent`) shows as, and its strength
 * 0..1; null for events with no look (tricks, grind ends, resolves). Remote events carry only the type: their
 * strengths are the defaults.
 */
export function skateFxOf(e: { type: string; [key: string]: unknown }): { kind: SkateFx; strength: number } | null {
  const num = (k: string, d: number) => (typeof e[k] === 'number' ? (e[k] as number) : d);
  switch (e.type) {
    case 'land':
      return { kind: 'land', strength: clamp01(num('airTime', 0.5) / SKATE_LOOK.bigAirTime) };
    case 'push':
      return { kind: 'push', strength: e.kick ? 1 : 0.6 };
    case 'ollie':
      return { kind: 'ollie', strength: clamp01(num('charge', 0.6)) };
    case 'vertPop':
      return { kind: 'ollie', strength: 1 };
    case 'grindStart':
      return { kind: 'grindStart', strength: 1 };
    case 'impact': {
      const speed = num('speed', 3);
      return speed < SKATE_LOOK.bumpSpeed ? null : { kind: 'bump', strength: clamp01(speed / 10) };
    }
    case 'bail':
    case 'slam':
    case 'carve':
      return { kind: e.type as SkateFx, strength: clamp01(num('strength', 1)) };
    default:
      return null;
  }
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _t = new THREE.Vector3();
const _u = new THREE.Vector3();
const DUST = new THREE.Color(SKATE_LOOK.dust);
const POOF = new THREE.Color(SKATE_LOOK.poof);
const CONTACT = new THREE.Color(SKATE_LOOK.contactSpark);
const STAR = new THREE.Color(SKATE_LOOK.star);
const AIR = new THREE.Color(SKATE_LOOK.air);

export class Juice {
  /** Board events shown since the start, and skaters showing per-frame juice (speed, carve, grind) this frame. */
  events = 0;
  active = 0;
  private readonly stars = new Slots<Stars>(16, () => ({
    alive: false,
    player: '',
    at: new THREE.Vector3(),
    up: new THREE.Vector3(),
    t0: 0,
    count: 0,
    slam: false,
  }));

  constructor(
    private readonly glow: PointBatch,
    private readonly dust: PointBatch,
  ) {}

  clear(): void {
    this.stars.clear();
    this.active = 0;
  }

  /** Stars circling now. */
  get starBursts(): number {
    return this.stars.count;
  }

  /** A board event at `feet` (planet metres) with `up` and travel `facing` (units), strength 0..1. */
  event(player: string, kind: SkateFx, feet: THREE.Vector3, up: THREE.Vector3, facing: THREE.Vector3, strength: number, clock: number): void {
    const L = SKATE_LOOK;
    const s = clamp01(strength);
    this.events++;
    switch (kind) {
      case 'land': {
        // A ring of dust thrown out along the ground, bigger and wider for a bigger fall.
        const n = Math.round(L.landMin + (L.landMax - L.landMin) * s);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
          this.ring(up, facing, a, _t);
          const sp = 1.4 + s * 3.2 + Math.random();
          this.puff(feet, _t, sp, 0.4 + Math.random() * 0.4, 0.45 + s * 0.4, 0.2, 0.55 + s * 0.6, DUST, 0.55);
        }
        if (s > 0.6) this.specks(feet, up, 6, 3, CONTACT);
        break;
      }
      case 'push':
        // A kick of dust behind the board.
        for (let i = 0; i < 3 + Math.round(3 * s); i++) {
          _t.copy(facing).multiplyScalar(-1).addScaledVector(up, 0.5 + Math.random() * 0.5);
          this.side(up, facing, (Math.random() - 0.5) * 0.8, _t);
          this.puff(feet, _t, 1.2 + Math.random() * 1.2, 0, 0.35, 0.12, 0.45, DUST, 0.45);
        }
        break;
      case 'ollie':
        for (let i = 0; i < 4; i++) {
          this.ring(up, facing, Math.random() * Math.PI * 2, _t);
          _t.addScaledVector(up, 0.4);
          this.puff(feet, _t, 0.8 + s, 0, 0.3, 0.12, 0.4, DUST, 0.4);
        }
        break;
      case 'carve':
        this.carveSpray(feet, up, facing, 1, 8 + Math.round(8 * s));
        break;
      case 'grindStart':
        this.specks(feet, up, 10, 4, CONTACT);
        break;
      case 'bump':
        for (let i = 0; i < 6; i++) {
          this.ring(up, facing, Math.random() * Math.PI * 2, _t);
          _t.addScaledVector(up, 0.6);
          this.puff(feet, _t, 1.5 + 2 * s, 0.3, 0.35, 0.15, 0.6, POOF, 0.5);
        }
        break;
      case 'bail':
      case 'slam': {
        const slam = kind === 'slam';
        const n = slam ? L.slamPoof : L.bailPoof;
        for (let i = 0; i < n; i++) {
          _t.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
          tangentFrom(up, _t, _b);
          _t.copy(_b).addScaledVector(up, 0.3 + Math.random() * 0.9);
          this.puff(feet, _t, (slam ? 2.6 : 1.8) + Math.random() * 1.5, 0.5, 0.7, 0.35, slam ? 1.5 : 1.1, POOF, 0.65);
        }
        if (slam) this.specks(feet, up, 10, 5, CONTACT);
        const st = this.stars.spawn();
        if (st) {
          st.player = player;
          st.at.copy(feet);
          st.up.copy(up);
          st.t0 = clock;
          st.count = slam ? 7 : 5;
          st.slam = slam;
        }
        break;
      }
    }
  }

  /** A skater's juice this frame: speed trail and air, carve spray, grind contact sparks. */
  motion(m: SkaterMotion, dt: number): void {
    const L = SKATE_LOOK;
    let showing = false;
    const onGround = m.height < L.airborneHeight && !m.grinding;
    // Speed: dust off the wheels and flecks of air streaming past, from `fastFrom` up to full at `fastFull`.
    const fast = clamp01((m.speed - L.fastFrom) / (L.fastFull - L.fastFrom));
    if (fast > 0) {
      showing = true;
      m.airOwed += dt * L.airRate * fast;
      while (m.airOwed >= 1) {
        m.airOwed -= 1;
        // Specks hanging still in the air ahead and around: the skater rushes through them.
        const a = Math.random() * Math.PI * 2;
        const r = 0.9 + Math.random() * 2.2;
        this.side(m.up, m.facing, Math.cos(a) * r, _b.set(0, 0, 0));
        _a.copy(m.feet).addScaledVector(m.facing, 3 + Math.random() * 4).add(_b).addScaledVector(m.up, 0.4 + Math.abs(Math.sin(a)) * r);
        this.glow.emit(_a.x, _a.y, _a.z, 0, 0, 0, 0.5, 0.05 + 0.03 * fast, 0.02, AIR.r, AIR.g, AIR.b, 0.35 + 0.35 * fast);
      }
      if (onGround) {
        m.dustOwed += dt * L.trailRate * fast;
        while (m.dustOwed >= 1) {
          m.dustOwed -= 1;
          _t.copy(m.facing).multiplyScalar(-0.6).addScaledVector(m.up, 0.25);
          this.side(m.up, m.facing, (Math.random() - 0.5) * 0.6, _t);
          this.puff(m.feet, _t, 0.6 + Math.random(), 0, 0.45, 0.1, 0.32 + 0.18 * fast, DUST, 0.22 + 0.18 * fast);
        }
      }
    } else m.airOwed = m.dustOwed = 0;
    // A hard carve: dust sprayed to the outside of the turn.
    const lateral = Math.abs(m.turn) * m.speed;
    if (onGround && lateral > L.carveAccel) {
      showing = true;
      m.carveOwed += dt * L.carveRate * clamp01((lateral - L.carveAccel) / L.carveAccel);
      const n = Math.floor(m.carveOwed);
      m.carveOwed -= n;
      if (n > 0) this.carveSpray(m.feet, m.up, m.facing, Math.sign(m.turn), n);
    } else m.carveOwed = 0;
    // Grinding: small sparks from the trucks, streaming back along the rail.
    if (m.grinding) {
      showing = true;
      m.contactOwed += dt * L.contactRate;
      while (m.contactOwed >= 1) {
        m.contactOwed -= 1;
        const back = 2 + Math.random() * 3 + m.speed * 0.3;
        _t.copy(m.facing).multiplyScalar(-back).addScaledVector(m.up, 0.5 + Math.random() * 1.2);
        this.side(m.up, m.facing, (Math.random() - 0.5) * 1.4, _t);
        _a.copy(m.feet).addScaledVector(m.facing, (Math.random() - 0.5) * 0.6);
        this.glow.emit(_a.x, _a.y, _a.z, _t.x, _t.y, _t.z, 0.12 + Math.random() * 0.12, 0.07, 0.02, CONTACT.r * 1.6, CONTACT.g * 1.5, CONTACT.b * 1.2, 1, 8, 1);
      }
    } else m.contactOwed = 0;
    if (showing) this.active++;
  }

  /** Starts a frame's count of skaters showing juice. */
  begin(): void {
    this.active = 0;
  }

  /** The stars circling over bailed skaters; `head` finds a skater's feet now (false when gone). */
  drawStars(clock: number, head: (id: string, out: THREE.Vector3) => boolean): void {
    for (const st of this.stars.items) {
      if (!st.alive) continue;
      const age = clock - st.t0;
      const T = SKATE_LOOK.starTime;
      if (age >= T) {
        st.alive = false;
        continue;
      }
      if (head(st.player, _a)) {
        st.at.copy(_a);
        st.up.copy(_a).normalize();
      }
      const fade = age < 0.1 ? age / 0.1 : 1 - Math.max(0, (age - T * 0.7) / (T * 0.3));
      tangentFrom(st.up, _t.set(0.3, 0.8, 0.5), _b);
      _t.crossVectors(st.up, _b);
      for (let i = 0; i < st.count; i++) {
        const a = clock * 5 + (i / st.count) * Math.PI * 2;
        const r = 0.45 + 0.05 * Math.sin(clock * 9 + i);
        _a.copy(st.at)
          .addScaledVector(st.up, 1.5 + 0.12 * Math.sin(a * 2))
          .addScaledVector(_b, Math.cos(a) * r)
          .addScaledVector(_t, Math.sin(a) * r);
        const tw = 0.75 + 0.25 * Math.sin(clock * 20 + i * 3);
        // Drawn opaque (the dust batch): additive yellow over a pale sky turns white.
        this.dust.point(_a.x, _a.y, _a.z, (st.slam ? 0.2 : 0.17) * tw, STAR.r, STAR.g, STAR.b, fade);
      }
    }
  }

  // --- Helpers -------------------------------------------------------------------------------------------------

  /** A unit direction along the ground at angle `a` from `facing`. */
  private ring(up: THREE.Vector3, facing: THREE.Vector3, a: number, out: THREE.Vector3): THREE.Vector3 {
    _b.crossVectors(up, facing);
    return out.copy(facing).multiplyScalar(Math.cos(a)).addScaledVector(_b, Math.sin(a));
  }

  /** Adds `k` of the skater's left/right (up × facing) to `out`. */
  private side(up: THREE.Vector3, facing: THREE.Vector3, k: number, out: THREE.Vector3): THREE.Vector3 {
    _b.crossVectors(up, facing);
    return out.addScaledVector(_b, k);
  }

  /** A puff of dust from `at` along `dir` (not unit: its length scales the speed) at `speed`. */
  private puff(at: THREE.Vector3, dir: THREE.Vector3, speed: number, lift: number, life: number, size0: number, size1: number, col: THREE.Color, alpha: number): void {
    const len = dir.length() || 1;
    const k = speed / len;
    _a.copy(at).addScaledVector(dir, 0.15 / len);
    // `lift` raises the start above the ground along the outward direction of the planet.
    if (lift) _a.addScaledVector(_u.copy(at).normalize(), lift);
    this.dust.emit(_a.x, _a.y, _a.z, dir.x * k, dir.y * k, dir.z * k, life, size0, size1, col.r, col.g, col.b, alpha, 1.5, 3.5);
  }

  /** Bright specks thrown up and out. */
  private specks(at: THREE.Vector3, up: THREE.Vector3, n: number, speed: number, col: THREE.Color): void {
    for (let i = 0; i < n; i++) {
      _t.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      tangentFrom(up, _t, _b);
      const sp = speed * (0.5 + Math.random());
      const u = 1 + Math.random() * 2.5;
      this.glow.emit(at.x, at.y, at.z, _b.x * sp + up.x * u, _b.y * sp + up.y * u, _b.z * sp + up.z * u, 0.25 + Math.random() * 0.2, 0.08, 0.02, col.r * 1.6, col.g * 1.5, col.b * 1.2, 1, 9, 1.5);
    }
  }

  /** `n` grains of dust sprayed to the outside of a turn (`sign` the turn's direction). */
  private carveSpray(feet: THREE.Vector3, up: THREE.Vector3, facing: THREE.Vector3, sign: number, n: number): void {
    for (let i = 0; i < n; i++) {
      // Outward is away from the turn's centre: the turn is to the left (up × facing) for a positive rate.
      _t.copy(facing).multiplyScalar(-0.3 + Math.random() * 0.3).addScaledVector(up, 0.35 + Math.random() * 0.4);
      this.side(up, facing, -sign * (0.8 + Math.random() * 0.5), _t);
      this.puff(feet, _t, 2 + Math.random() * 2, 0, 0.45, 0.12, 0.5, DUST, 0.5);
    }
  }
}
