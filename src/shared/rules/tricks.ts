/**
 * The trick catalogue. Ids are what the skateboard reports, so the client maps nothing: the flip ids of
 * `skate/flips.js` (FLIPS), the grind style names of `skate/grind.js` (GRIND_STYLES, which are also Featherless's
 * SkateTrickCatalog ids), and Featherless's reserved `Ollie` and `VertAir`. `Spin` is a spin with no trick under it
 * (a 180 off a bump). Display names are Featherless's where it has them.
 *
 * Points are GAME-DESIGN.md's ("Tricks and points"). Featherless prices every trick at 0 and only counts
 * first-timers, so it gives names, not values. Grinds are spread a little above the design's flat 150 so the ones
 * you unlock are worth more, as the design asks of unlocked tricks.
 */
export type TrickFamily = 'ollie' | 'spin' | 'flip' | 'varial' | 'big' | 'grind' | 'air';

export interface TrickDef {
  id: string;
  name: string;
  family: TrickFamily;
  /** Points for landing it, before spin, duration and repeats. */
  points: number;
  /** Unlocked from the start of a round; otherwise by the upgrade card that names it. */
  start: boolean;
}

export const SPIN_POINTS_PER_180 = 150;
export const GRIND_POINTS_PER_SECOND = 120;
/**
 * A grind is paid its points a second for this long and no longer: a closed rail (a bowl's coping, a kerb round a
 * block) never ends, and standing on one is not a trick.
 */
export const GRIND_PAID_SECONDS = 8;
/**
 * A grind lasts this long at most (its GRIND_PAID_SECONDS and 4 more): then the line lets go of the board, which pops
 * off as from a jump (no trick for the pop) and the link window runs. A closed line (a bowl's coping, a kerb round a
 * block) would otherwise never end. The tracker never reports more; the room takes this and a second
 * (COMBO_LIMITS.maxGrindSeconds).
 */
export const GRIND_MAX_SECONDS = 12;
export const AIR_POINTS_PER_METRE = 100;
/** A grind shorter than this earns no duration bonus (Featherless's `_minGrindSeconds`). */
export const MIN_GRIND_SECONDS = 0.15;
/** An air lower than this over the lip earns no height bonus (upstream TrickScorer). */
export const MIN_AIR_METRES = 0.5;

const t = (id: string, name: string, family: TrickFamily, points: number, start = false): TrickDef => ({
  id,
  name,
  family,
  points,
  start,
});

export const TRICKS: readonly TrickDef[] = [
  t('Ollie', 'Ollie', 'ollie', 50, true),
  t('Spin', '', 'spin', 0, true),
  t('VertAir', 'Air', 'air', 300, true),
  t('kickflip', 'Kickflip', 'flip', 200, true),
  t('shoveit', 'Pop Shove-it', 'flip', 200, true),
  t('heelflip', 'Heelflip', 'flip', 200),
  t('varialKick', 'Varial Kickflip', 'varial', 350),
  t('varialHeel', 'Varial Heelflip', 'varial', 350),
  t('shove360', '360 Shove-it', 'varial', 350),
  t('doubleKick', 'Double Kickflip', 'big', 600),
  t('doubleHeel', 'Double Heelflip', 'big', 600),
  t('treflip', '360 Flip', 'big', 600),
  t('laser', 'Laser Flip', 'big', 600),
  t('hardflip', 'Hardflip', 'big', 600),
  t('inwardHeel', 'Inward Heelflip', 'big', 600),
  t('impossible', 'Impossible', 'big', 600),
  t('50-50', '50-50', 'grind', 150, true),
  t('Boardslide', 'Boardslide', 'grind', 150, true),
  t('5-0', '5-0', 'grind', 175),
  t('Nosegrind', 'Nosegrind', 'grind', 175),
  t('Noseslide', 'Noseslide', 'grind', 200),
  t('Tailslide', 'Tailslide', 'grind', 200),
  t('Smith', 'Smith Grind', 'grind', 225),
  t('Crooked', 'Crooked Grind', 'grind', 225),
];

const BY_ID = new Map(TRICKS.map((d) => [d.id, d]));

export const trickDef = (id: string): TrickDef | undefined => BY_ID.get(id);

export const STARTING_TRICKS: readonly string[] = TRICKS.filter((d) => d.start).map((d) => d.id);

/** Whole 180s in a spin of `degrees` (upstream rounds 130° and up to a 180). */
export const spinsOf = (degrees: number): number => Math.floor((Math.abs(degrees) + 50) / 180);

/** One trick in a combo, as the client reports it. */
export interface ComboTrick {
  id: string;
  /** Degrees spun in the air (absolute); 0 for grinds. */
  spin: number;
  /** Seconds on the rail; grinds only. */
  seconds: number;
  /** Metres over the lip; VertAir only. */
  metres: number;
}

/** How a trick reads on screen: "Kickflip", "360 Kickflip", "540 Air", "180", "Smith Grind". */
export function trickLabel(trick: ComboTrick): string {
  const def = trickDef(trick.id);
  const name = def?.name ?? trick.id;
  const spins = spinsOf(trick.spin);
  if (spins === 0) return trick.id === 'Spin' ? '' : name;
  const deg = `${spins * 180}`;
  if (trick.id === 'Ollie' || trick.id === 'Spin') return deg;
  return `${deg} ${name}`;
}

/** Points for one trick before the repeat decay. */
export function trickPoints(trick: ComboTrick): number {
  const def = trickDef(trick.id);
  if (!def) return 0;
  let p = def.points + spinsOf(trick.spin) * SPIN_POINTS_PER_180;
  if (def.family === 'grind' && trick.seconds >= MIN_GRIND_SECONDS) p += GRIND_POINTS_PER_SECOND * Math.min(trick.seconds, GRIND_PAID_SECONDS);
  if (def.family === 'air' && trick.metres > MIN_AIR_METRES) p += AIR_POINTS_PER_METRE * trick.metres;
  return p;
}
