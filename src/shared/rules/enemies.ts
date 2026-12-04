/**
 * Enemies ("Enemies" in GAME-DESIGN.md): the three kinds, how they scale with the minute of the round and the
 * number of players, and the wave schedule that spawns them over the horizon.
 */
export type EnemyKind = 'grub' | 'brute' | 'spitter';

/** Wire order: an enemy's kind travels as its index here. */
export const ENEMY_KINDS: readonly EnemyKind[] = ['grub', 'brute', 'spitter'];

export interface EnemyDef {
  hp: number;
  /** m/s along the ground. */
  speed: number;
  /** Damage to a skater it touches. */
  touch: number;
  /** Points it drops as orbs. */
  drop: number;
  /** Body radius, metres. */
  radius: number;
  /** A single hit smaller than this does nothing to it. */
  shrugOff: number;
}

export const ENEMIES: Readonly<Record<EnemyKind, EnemyDef>> = {
  grub: { hp: 30, speed: 4.5, touch: 8, drop: 20, radius: 0.5, shrugOff: 0 },
  brute: { hp: 160, speed: 3, touch: 20, drop: 120, radius: 1.2, shrugOff: 15 },
  spitter: { hp: 50, speed: 3.5, touch: 6, drop: 60, radius: 0.6, shrugOff: 0 },
};

/** The spitter keeps its distance and lobs slow blobs. */
export const SPITTER = {
  keepAway: 12,
  /** Within keepAway ± this it holds its ground. */
  band: 2,
  shotEvery: 2.5,
  /** It only fires at skaters this close. */
  range: 20,
  shotDamage: 12,
  /** Ground speed of the blob, m/s: slow enough to ride out of. */
  shotSpeed: 8,
  /** The blob's peak height over its path, metres. */
  shotArc: 4,
  /** It hits skaters this close to where it comes down. */
  shotRadius: 1.6,
};

export const SPAWNING = {
  /** At most this many enemies alive. */
  cap: 120,
  /** Seconds between waves. */
  interval: 5,
  /**
   * The first wave comes this long into the round: time to get rolling. At 2 s a rider was first hit within 10 s of the
   * start in half the rounds (median 8.3 s over 20 scripted rounds); at 6 s in none (median 11.6 s).
   */
  firstWave: 6,
  /** Enemies spawn in a ring this far from a chosen skater (metres along the ground)... */
  ringMin: 45,
  ringMax: 65,
  /** ...and at least this far from every skater, which is over their horizon. */
  outOfSight: 40,
  /** Enemies give way to each other at this share of their summed radii. */
  personalSpace: 1,
};

/** Enemy HP multiplier at `minute` of the round with `players` in the room. */
export const hpScale = (minute: number, players: number): number =>
  (1 + 0.2 * minute) * (1 + 0.1 * Math.max(0, players - 1));

/** How many enemies the room keeps alive at `minute` with `players`. */
export const enemyTarget = (minute: number, players: number): number =>
  Math.min(SPAWNING.cap, Math.round((8 + 6 * minute) * (1 + 0.5 * Math.max(0, players - 1))));

/** At most this many spawn in one wave. */
export const waveSize = (players: number): number => 6 + 2 * Math.max(1, players);

/** The odds of each kind at `minute`: grubs from the start, spitters after 45 s, brutes after 90 s. */
export function enemyMix(minute: number): Record<EnemyKind, number> {
  return {
    grub: 1,
    spitter: minute < 0.75 ? 0 : 0.15 + 0.05 * minute,
    brute: minute < 1.5 ? 0 : 0.05 + 0.04 * minute,
  };
}
