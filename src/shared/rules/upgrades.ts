/**
 * Upgrade cards ("Levelling" in GAME-DESIGN.md) and `computeStats`, the one function that turns a player's cards
 * into every number that depends on them. The room applies the stats; the client reads the same stats for its
 * board's feel (push, top speed, turning, ollie height, flip speed, rocket tail) and its HUD.
 */
import type { Rng } from '../../core/rng';
import { COMBO } from './combo';
import { GRIND_PAID_SECONDS, GRIND_POINTS_PER_SECOND, STARTING_TRICKS } from './tricks';

/** What a grind card says of the pay a second (a grind on a closed rail never ends: it is paid for so long). */
const GRIND_PAY = `: ${GRIND_POINTS_PER_SECOND} points a second on the rail, for its first ${GRIND_PAID_SECONDS} s`;

export type UpgradeFamily = 'trick' | 'board' | 'accessory' | 'stat' | 'wild';

export interface UpgradeCard {
  id: string;
  name: string;
  family: UpgradeFamily;
  maxLevel: number;
  /** Relative chance of being offered. */
  weight: number;
  /** Tricks a trick card unlocks. */
  tricks?: readonly string[];
  /** One line of what it does at `level`. */
  describe(level: number): string;
}

/** A player's cards: id to level. Holds at most one board. */
export type Upgrades = Readonly<Record<string, number>>;

/** Card colours for the HUD, by family. */
export const FAMILY_COLOURS: Readonly<Record<UpgradeFamily, string>> = {
  trick: '#ffb23f',
  board: '#4fb6ff',
  accessory: '#9b7bff',
  stat: '#5fd16a',
  wild: '#ff5f7a',
};

const pct = (x: number) => `${Math.round(x * 100)}%`;

const trick = (id: string, name: string, tricks: readonly string[], line: string): UpgradeCard => ({
  id,
  name,
  family: 'trick',
  maxLevel: 1,
  weight: 0.55,
  tricks,
  describe: () => line,
});

/** Per-level effects; the stats below and the descriptions both read these. */
export const UP = {
  maxHp: 25,
  regen: 2,
  regenDelayCut: 0.8,
  armour: 0.08,
  waveRadius: 0.15,
  waveDamage: 0.2,
  multGrowth: 0.25,
  linkWindow: 0.25,
  xpGain: 0.15,
  pushSpeed: 0.08,
  magnet: 1.5,
  cruiserTop: [0.15, 0.22, 0.3],
  cruiserTurn: 0.85,
  popsicleOllie: [0.15, 0.22, 0.3],
  popsicleFlip: [0.25, 0.35, 0.45],
  /** Fire deck: burning ground at the wave's centre, this share of the wave's radius. */
  fireRadius: 0.6,
  fireSeconds: [3, 4, 5],
  fireDps: [10, 15, 20],
  /** Ice deck: what the wave hits moves at this share of its speed. */
  iceSlow: [0.5, 0.4, 0.3],
  iceSeconds: [2.5, 3.5, 4.5],
  heavyRam: [3, 3.5, 4],
  heavyStun: [1, 1.5, 2],
  spikesDps: 25,
  sparksDps: 0.5,
  sparksRadius: 0.75,
  rocketBurst: [3, 4.5, 6],
  rocketSeconds: 0.6,
  /** Bell: orbs within this share of the wave's radius are pulled in. */
  bellPull: [1, 1.5, 2],
  aftershockDamage: [0.5, 0.65, 0.8],
  aftershockRadius: 0.75,
  aftershockDelay: 0.5,
  chainDamage: [0.6, 0.8, 1],
  chainRange: [8, 10, 12],
  orbitDamage: [12, 16, 20],
  orbitRadius: 2.4,
  orbitSpeed: 4,
  orbitHitRadius: 0.9,
  orbitCooldown: 0.5,
  thorns: [0.5, 0.75, 1],
  secondWindHp: 0.3,
} as const;

const at = (list: readonly number[], level: number) => list[Math.min(list.length, Math.max(1, level)) - 1];

export const CARDS: readonly UpgradeCard[] = [
  // Tricks
  trick('t-heelflip', 'Heelflip', ['heelflip'], 'Unlocks the heelflip (→).'),
  trick('t-varials', 'Varials', ['varialKick', 'varialHeel'], 'Unlocks the varial kickflip (↓←) and heelflip (↓→).'),
  trick('t-shove360', '360 Shove-it', ['shove360'], 'Unlocks the 360 shove-it (↓↑).'),
  trick('t-doubles', 'Doubles', ['doubleKick', 'doubleHeel'], 'Unlocks double kickflips (←·←) and heelflips (→·→).'),
  trick('t-treflip', '360 Flip', ['treflip'], 'Unlocks the 360 flip (↓←↑).'),
  trick('t-laser', 'Laser Flip', ['laser'], 'Unlocks the laser flip (↓→↑).'),
  trick('t-hardflip', 'Hardflip', ['hardflip'], 'Unlocks the hardflip (↑←↓).'),
  trick('t-inward', 'Inward Heelflip', ['inwardHeel'], 'Unlocks the inward heelflip (↑→↓).'),
  trick('t-impossible', 'Impossible', ['impossible'], 'Unlocks the impossible (↑↓).'),
  trick('t-50', '5-0', ['5-0'], `Unlocks the 5-0 grind${GRIND_PAY}.`),
  trick('t-nosegrind', 'Nosegrind', ['Nosegrind'], `Unlocks the nosegrind${GRIND_PAY}.`),
  trick('t-crooked', 'Crooked Grind', ['Crooked'], `Unlocks the crooked grind${GRIND_PAY}.`),
  trick('t-smith', 'Smith Grind', ['Smith'], `Unlocks the smith grind${GRIND_PAY}.`),
  trick('t-noseslide', 'Noseslide', ['Noseslide'], `Unlocks the noseslide${GRIND_PAY}.`),
  trick('t-tailslide', 'Tailslide', ['Tailslide'], `Unlocks the tailslide${GRIND_PAY}.`),
  // Boards: one at a time.
  {
    id: 'b-cruiser', name: 'Cruiser', family: 'board', maxLevel: 3, weight: 0.7,
    describe: (l) => `Top speed +${pct(at(UP.cruiserTop, l))}, wider turns.`,
  },
  {
    id: 'b-popsicle', name: 'Popsicle', family: 'board', maxLevel: 3, weight: 0.7,
    describe: (l) => `Ollies ${pct(at(UP.popsicleOllie, l))} higher, flips ${pct(at(UP.popsicleFlip, l))} faster.`,
  },
  {
    id: 'b-fire', name: 'Fire Deck', family: 'board', maxLevel: 3, weight: 0.7,
    describe: (l) => `Shockwaves leave burning ground for ${at(UP.fireSeconds, l)} s (${at(UP.fireDps, l)}/s).`,
  },
  {
    id: 'b-ice', name: 'Ice Deck', family: 'board', maxLevel: 3, weight: 0.7,
    describe: (l) => `Shockwaves slow what they hit to ${pct(at(UP.iceSlow, l))} for ${at(UP.iceSeconds, l)} s.`,
  },
  {
    id: 'b-heavy', name: 'Heavy Deck', family: 'board', maxLevel: 3, weight: 0.7,
    describe: (l) => `Ramming does ×${at(UP.heavyRam, l)} and stuns for ${at(UP.heavyStun, l)} s.`,
  },
  // Accessories
  {
    id: 'a-spikes', name: 'Spiked Wheels', family: 'accessory', maxLevel: 3, weight: 0.8,
    describe: (l) => `Enemies you touch take ${UP.spikesDps * l} damage a second.`,
  },
  {
    id: 'a-magnet', name: 'Magnet Trucks', family: 'accessory', maxLevel: 5, weight: 0.8,
    describe: () => `Magnet radius +${UP.magnet} m.`,
  },
  {
    id: 'a-sparkler', name: 'Sparkler Rails', family: 'accessory', maxLevel: 3, weight: 0.8,
    describe: (l) => `Grind sparks +${pct(UP.sparksDps * l)} damage, +${UP.sparksRadius * l} m reach.`,
  },
  {
    id: 'a-rocket', name: 'Rocket Tail', family: 'accessory', maxLevel: 3, weight: 0.8,
    describe: (l) => `A ${at(UP.rocketBurst, l)} m/s burst of speed after every landed combo.`,
  },
  {
    id: 'a-bell', name: 'Bell', family: 'accessory', maxLevel: 3, weight: 0.8,
    describe: (l) => `Your wave pulls in orbs out to ${pct(at(UP.bellPull, l))} of its radius.`,
  },
  // Stats
  { id: 's-hp', name: 'Thick Skin', family: 'stat', maxLevel: 5, weight: 1, describe: () => `Max HP +${UP.maxHp}.` },
  {
    id: 's-regen', name: 'Second Breath', family: 'stat', maxLevel: 5, weight: 1,
    describe: () => `Regenerate +${UP.regen} HP/s, ${UP.regenDelayCut} s sooner.`,
  },
  {
    id: 's-armour', name: 'Pads', family: 'stat', maxLevel: 5, weight: 1,
    describe: () => `Take ${pct(UP.armour)} less damage.`,
  },
  {
    id: 's-radius', name: 'Big Waves', family: 'stat', maxLevel: 5, weight: 1,
    describe: () => `Shockwave radius +${pct(UP.waveRadius)}.`,
  },
  {
    id: 's-damage', name: 'Hard Waves', family: 'stat', maxLevel: 5, weight: 1,
    describe: () => `Shockwave damage +${pct(UP.waveDamage)}.`,
  },
  {
    id: 's-mult', name: 'Flow', family: 'stat', maxLevel: 4, weight: 1,
    describe: () => `Each trick adds +${UP.multGrowth} more to the multiplier.`,
  },
  {
    id: 's-link', name: 'Patience', family: 'stat', maxLevel: 4, weight: 1,
    describe: () => `Link window +${UP.linkWindow} s.`,
  },
  { id: 's-xp', name: 'Fast Learner', family: 'stat', maxLevel: 5, weight: 1, describe: () => `XP +${pct(UP.xpGain)}.` },
  {
    id: 's-push', name: 'Strong Legs', family: 'stat', maxLevel: 4, weight: 1,
    describe: () => `Push speed +${pct(UP.pushSpeed)}.`,
  },
  // Wild
  {
    id: 'w-aftershock', name: 'Aftershock', family: 'wild', maxLevel: 3, weight: 0.5,
    describe: (l) => `A second wave ${UP.aftershockDelay} s later: ${pct(at(UP.aftershockDamage, l))} damage.`,
  },
  {
    id: 'w-chain', name: 'Chain', family: 'wild', maxLevel: 3, weight: 0.5,
    describe: (l) => `A wave that kills arcs to the nearest enemy, up to ${l} deep.`,
  },
  {
    id: 'w-orbit', name: 'Orbit Boards', family: 'wild', maxLevel: 4, weight: 0.5,
    describe: (l) => `${l} little board${l > 1 ? 's' : ''} circle you and cut.`,
  },
  {
    id: 'w-secondwind', name: 'Second Wind', family: 'wild', maxLevel: 1, weight: 0.5,
    describe: () => 'Once a round, survive a killing blow.',
  },
  {
    id: 'w-thorns', name: 'Thorns Helmet', family: 'wild', maxLevel: 3, weight: 0.5,
    describe: (l) => `Enemies that touch you take ${pct(at(UP.thorns, l))} of it back.`,
  },
];

const CARD_BY_ID = new Map(CARDS.map((c) => [c.id, c]));

export const cardById = (id: string): UpgradeCard | undefined => CARD_BY_ID.get(id);

/** Everything a player's cards decide. */
export interface Stats {
  maxHp: number;
  /** HP a second once out of combat. */
  regen: number;
  /** Seconds out of combat before regeneration starts. */
  regenDelay: number;
  /** Share of incoming damage taken off. */
  armour: number;
  waveRadius: number;
  waveDamage: number;
  magnetRadius: number;
  xpGain: number;
  linkWindow: number;
  multGrowth: number;
  /** Trick ids this player may land. */
  tricks: string[];

  // How the board feels: factors the client applies to its skateboard tuning (1 = upstream's).
  pushSpeed: number;
  topSpeed: number;
  turn: number;
  ollieHeight: number;
  flipSpeed: number;
  /** Speed added after a landed combo, m/s (0: no rocket tail), over `rocketSeconds`. */
  rocketBurst: number;
  rocketSeconds: number;

  // What the room does with them.
  board: string | null;
  ramFactor: number;
  ramStun: number;
  fireDps: number;
  fireSeconds: number;
  iceSlow: number;
  iceSeconds: number;
  spikesDps: number;
  sparksFactor: number;
  sparksExtraRadius: number;
  /** Share of the wave's radius within which the wave pulls orbs in (0: no bell). */
  bellPull: number;
  /** Share of the wave's damage the aftershock does (0: none). */
  aftershock: number;
  chainDepth: number;
  chainDamage: number;
  chainRange: number;
  orbitBoards: number;
  orbitDamage: number;
  secondWind: boolean;
  /** Share of touch damage reflected (0: none). */
  thorns: number;
}

export const BASE_HP = 100;
export const BASE_REGEN = 4;
export const BASE_REGEN_DELAY = 6;
export const BASE_MAGNET = 3;

export function computeStats(upgrades: Upgrades): Stats {
  const lv = (id: string) => Math.max(0, Math.min(cardById(id)?.maxLevel ?? 0, upgrades[id] ?? 0));
  const tricks = new Set(STARTING_TRICKS);
  for (const c of CARDS) if (c.tricks && lv(c.id) > 0) for (const t of c.tricks) tricks.add(t);
  const board = CARDS.find((c) => c.family === 'board' && lv(c.id) > 0)?.id ?? null;
  const cruiser = lv('b-cruiser');
  const popsicle = lv('b-popsicle');
  const fire = lv('b-fire');
  const ice = lv('b-ice');
  const heavy = lv('b-heavy');
  const rocket = lv('a-rocket');
  const bell = lv('a-bell');
  const after = lv('w-aftershock');
  const chain = lv('w-chain');
  const orbit = lv('w-orbit');
  const thorns = lv('w-thorns');
  return {
    maxHp: BASE_HP + UP.maxHp * lv('s-hp'),
    regen: BASE_REGEN + UP.regen * lv('s-regen'),
    regenDelay: BASE_REGEN_DELAY - UP.regenDelayCut * lv('s-regen'),
    armour: UP.armour * lv('s-armour'),
    waveRadius: 1 + UP.waveRadius * lv('s-radius'),
    waveDamage: 1 + UP.waveDamage * lv('s-damage'),
    magnetRadius: BASE_MAGNET + UP.magnet * lv('a-magnet'),
    xpGain: 1 + UP.xpGain * lv('s-xp'),
    linkWindow: COMBO.linkWindow + UP.linkWindow * lv('s-link'),
    multGrowth: 1 + UP.multGrowth * lv('s-mult'),
    tricks: [...tricks],
    pushSpeed: 1 + UP.pushSpeed * lv('s-push'),
    topSpeed: cruiser ? 1 + at(UP.cruiserTop, cruiser) : 1,
    turn: cruiser ? UP.cruiserTurn : 1,
    ollieHeight: popsicle ? 1 + at(UP.popsicleOllie, popsicle) : 1,
    flipSpeed: popsicle ? 1 + at(UP.popsicleFlip, popsicle) : 1,
    rocketBurst: rocket ? at(UP.rocketBurst, rocket) : 0,
    rocketSeconds: UP.rocketSeconds,
    board,
    ramFactor: heavy ? at(UP.heavyRam, heavy) : 1,
    ramStun: heavy ? at(UP.heavyStun, heavy) : 0,
    fireDps: fire ? at(UP.fireDps, fire) : 0,
    fireSeconds: fire ? at(UP.fireSeconds, fire) : 0,
    iceSlow: ice ? at(UP.iceSlow, ice) : 1,
    iceSeconds: ice ? at(UP.iceSeconds, ice) : 0,
    spikesDps: UP.spikesDps * lv('a-spikes'),
    sparksFactor: 1 + UP.sparksDps * lv('a-sparkler'),
    sparksExtraRadius: UP.sparksRadius * lv('a-sparkler'),
    bellPull: bell ? at(UP.bellPull, bell) : 0,
    aftershock: after ? at(UP.aftershockDamage, after) : 0,
    chainDepth: chain,
    chainDamage: chain ? at(UP.chainDamage, chain) : 0,
    chainRange: chain ? at(UP.chainRange, chain) : 0,
    orbitBoards: orbit,
    orbitDamage: orbit ? at(UP.orbitDamage, orbit) : 0,
    secondWind: lv('w-secondwind') > 0,
    thorns: thorns ? at(UP.thorns, thorns) : 0,
  };
}

/** The level a card would be if taken now (a board other than the current one starts again at 1). */
export function nextLevel(upgrades: Upgrades, id: string): number {
  return (upgrades[id] ?? 0) + 1;
}

/** Cards a player can still be offered. */
export function availableCards(upgrades: Upgrades): UpgradeCard[] {
  return CARDS.filter((c) => (upgrades[c.id] ?? 0) < c.maxLevel);
}

/** Up to `count` different cards drawn by weight from what the player can still take. */
export function drawOffer(upgrades: Upgrades, rng: Rng, count = 3): string[] {
  const pool = availableCards(upgrades);
  const out: string[] = [];
  while (out.length < count && pool.length > 0) {
    let r = rng.next() * pool.reduce((s, c) => s + c.weight, 0);
    let i = 0;
    for (; i < pool.length - 1; i++) {
      r -= pool[i].weight;
      if (r < 0) break;
    }
    out.push(pool[i].id);
    pool.splice(i, 1);
  }
  return out;
}

/** The cards after taking `id`: one level up, and taking a board puts any other board away. */
export function applyPick(upgrades: Upgrades, id: string): Record<string, number> {
  const card = cardById(id);
  const out: Record<string, number> = { ...upgrades };
  if (!card) return out;
  if (card.family === 'board') for (const c of CARDS) if (c.family === 'board' && c.id !== id) delete out[c.id];
  out[id] = Math.min(card.maxLevel, (out[id] ?? 0) + 1);
  return out;
}

/** Where orbit board `k` of `count` is at time `t`, as an angle around its rider (the client draws the same). */
export const orbitAngle = (t: number, k: number, count: number): number =>
  t * UP.orbitSpeed + (2 * Math.PI * k) / count;
