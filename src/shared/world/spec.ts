/**
 * What a round's planet is, from its seed alone and without building any terrain: Tinyplanet's Pocket world picker
 * (its game's `worlds.ts`: the Pocket preset with a fresh seed, one of the Meadow, Autumn and Highland
 * environments, a tiny or small size, no spin), tuned for skating.
 */
import { Rng, mixSeed } from '../../core/rng';
import { propScale, sanitizeParams, type PlanetParams } from '../../planet/params';
import { getPreset } from '../../planet/presets';
import { randomPlanet } from '../../planet/randomize';
import { TERRAFORM } from './constants';

export interface WorldSpec {
  /** The round's seed. */
  seed: number;
  /** How many worlds from this seed were rejected before this one (see GameWorld's landmass check). */
  attempt: number;
  params: PlanetParams;
  /** One line for the HUD, e.g. "Autumn pocket world · small". */
  label: string;
  /** Planet radius in metres: a typical tree is 4.5 m tall. */
  radius: number;
  /**
   * Terraformed (the Loop, plazas, bowls, links and lanes poured, the sea drained a little more): the GameWorld built
   * from this spec is poured exactly when this says so, so one spec can never be built two ways.
   */
  terraform: boolean;
}

/** Height of a typical tree in metres; it sets the planet's scale. */
export const TREE_METRES = 4.5;

interface Environment {
  label: string;
  apply(p: PlanetParams, rng: Rng): void;
}

const ENVIRONMENTS: readonly Environment[] = [
  { label: 'Meadow', apply: () => {} },
  {
    label: 'Autumn',
    apply: (p) => {
      p.cForest = '#d9862e';
      p.cJungle = '#b84a2a';
      p.cGrass = '#b3b45a';
      p.cSavanna = '#d1a64e';
      p.cTundra = '#a8a27e';
      p.cTaiga = '#36664a';
      p.temperature -= 0.04;
      p.cloudCoverage = Math.min(0.6, p.cloudCoverage + 0.08);
    },
  },
  {
    label: 'Highland',
    apply: (p, rng) => {
      p.mountainHeight = rng.range(0.9, 1.15);
      p.mountainScale = rng.range(1.5, 2.1);
      p.seaLevel -= 0.08;
      p.temperature -= 0.05;
      p.rocks = 0.6;
    },
  },
];

/** Tinyplanet's tiny and small sizes (radius about 78 to 112 m); its large worlds are too big to lap. */
const SIZES = [
  { label: 'tiny', min: 0, max: 0.1, weight: 0.6 },
  { label: 'small', min: 0.22, max: 0.42, weight: 0.4 },
] as const;

/**
 * Skating wants room to ride: thinner forests and fewer rocks than Tinyplanet's, the same villages (the skate
 * spots gather there), and a lower sea so most of the planet is one big landmass.
 */
const SKATE = {
  treeFactor: 0.4,
  maxRocks: 0.3,
  seaDrop: 0.12,
  /**
   * A terraformed planet drains a little more of its sea (height units): the Loop wants a planet it can go round
   * with few causeways, and the shallows near the coast become ground to pour on.
   */
  terraformSeaDrop: 0.06,
};

export function worldSpec(seed: number, attempt = 0, terraform = TERRAFORM): WorldSpec {
  const planetSeed = attempt === 0 ? seed >>> 0 : mixSeed(seed, attempt);
  const rng = new Rng(mixSeed(planetSeed, 0x9a3e));
  const p = { ...randomPlanet('pocket', planetSeed) };
  const env = rng.pick(ENVIRONMENTS);
  env.apply(p, rng);
  let r = rng.next();
  let size: (typeof SIZES)[number] = SIZES[0];
  for (const s of SIZES) {
    size = s;
    r -= s.weight;
    if (r <= 0) break;
  }
  p.size = rng.range(size.min, size.max);
  p.moonSize = Math.min(p.moonSize, 0.18);
  p.trees *= SKATE.treeFactor;
  p.rocks = Math.min(p.rocks, SKATE.maxRocks);
  p.seaLevel -= SKATE.seaDrop + (terraform ? SKATE.terraformSeaDrop : 0);
  const params = { ...sanitizeParams(p, getPreset('pocket')!.params), spinSpeed: 0 };
  return {
    seed: seed >>> 0,
    attempt,
    params,
    label: `${env.label} pocket world · ${size.label}`,
    radius: TREE_METRES / propScale(params.size),
    terraform,
  };
}
