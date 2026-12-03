/**
 * Health and damage ("Health, damage, death" in GAME-DESIGN.md): the shockwave a banked combo sets off, grind
 * sparks, ramming, touch, and what happens on a death.
 */
import { dot, moveAlong, normalize, quatConj, rotate, turnTangent, type Quat, type Vec3 } from '../math';
import { orbitAngle, UP, type Stats } from './upgrades';

export const HEALTH = {
  /** Seconds a player cannot be hurt again after a hit. */
  mercy: 0.6,
  respawnSeconds: 3,
  /** Shield after a respawn. */
  respawnShield: 2,
  /** Shield after Second Wind saves you. */
  secondWindShield: 2,
  /** Share of the score dropped as orbs on death (and lost). */
  deathDrop: 0.25,
  /** Points (as orbs) for whoever landed the last hit on a player... */
  killBonus: 300,
  /** ...within this many seconds of the death. */
  killCredit: 5,
  /** A respawn tries to be at least this far (metres along the ground) from enemies and players. */
  respawnClear: 30,
};

export const WAVE = {
  /** A combo under this many points makes no wave. */
  minTotal: 150,
  damagePerPoint: 0.06,
  baseRadius: 4,
  pointsPerMetre: 400,
  minRadius: 4,
  maxRadius: 16,
  /** Damage at the edge, as a share of the centre's (linear in between). */
  edge: 0.5,
  /** Other players take this share. */
  playerShare: 0.4,
};

export const SPARKS = { dps: 20, radius: 2.5 };

export const RAM = {
  /** Faster than this (m/s) and touching an enemy is ramming it: it is hurt, you are not. */
  minSpeed: 6,
  damage: 15,
  /** How far a ram knocks the enemy back, metres. */
  knockback: 3,
  /** Seconds before the same skater can ram the same enemy again. */
  cooldown: 0.5,
};

export const CONTACT = {
  /** A skater's body radius for touching. */
  skaterRadius: 0.6,
  /** Higher than this above the ground (metres) a skater is out of reach of enemies on the ground. */
  reach: 1.6,
};

export interface Wave {
  radius: number;
  damage: number;
}

/** The wave a banked combo of `total` points sets off, or null when it is too small to make one. */
export function shockwave(total: number, stats: Pick<Stats, 'waveRadius' | 'waveDamage'>): Wave | null {
  if (total < WAVE.minTotal) return null;
  const r = Math.min(WAVE.maxRadius, Math.max(WAVE.minRadius, WAVE.baseRadius + total / WAVE.pointsPerMetre));
  return { radius: r * stats.waveRadius, damage: total * WAVE.damagePerPoint * stats.waveDamage };
}

/** Damage a wave does `distance` metres from its centre (0 outside it). */
export function waveDamageAt(wave: Wave, distance: number): number {
  if (distance > wave.radius) return 0;
  return wave.damage * (1 - (1 - WAVE.edge) * (distance / wave.radius));
}

/** What a hit of `amount` takes off a player with this armour. */
export const afterArmour = (amount: number, armour: number): number => amount * (1 - Math.min(0.8, armour));

/** Grind sparks: damage a second and reach for a grinding skater with these stats. */
export function sparks(stats: Pick<Stats, 'sparksFactor' | 'sparksExtraRadius'>): { dps: number; radius: number } {
  return { dps: SPARKS.dps * stats.sparksFactor, radius: SPARKS.radius + stats.sparksExtraRadius };
}

/**
 * Where a rider's orbit boards are: unit directions around `dir`, in the plane of the rider's flat frame (`q`,
 * from its state report), so they turn with the rider and need no fixed axis on the sphere.
 */
export function orbitBoardDirs(dir: Vec3, q: Quat, t: number, count: number, R: number): Vec3[] {
  const inv = quatConj(q);
  const x = rotate(inv, [1, 0, 0]);
  const d = normalize(dir);
  const along = normalize([x[0] - d[0] * dot(x, d), x[1] - d[1] * dot(x, d), x[2] - d[2] * dot(x, d)], [1, 0, 0]);
  const out: Vec3[] = [];
  for (let k = 0; k < count; k++) {
    out.push(moveAlong(d, turnTangent(d, along, orbitAngle(t, k, count)), UP.orbitRadius / R));
  }
  return out;
}
