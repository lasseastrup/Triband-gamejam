/**
 * Districts: the villages (and, on a planet with fewer than three, a field or two) each with a name and a colour.
 * Every district gets a plaza and a link from the Loop; its lines and coping are painted in its colour.
 */
import { Rng, mixSeed } from '../../../core/rng';
import { arcMetres, type Vec3 } from '../../math';
import type { District, PlanWorld } from './types';

/** How many colour slots the client paints districts with. */
export const DISTRICT_COLOURS = 6;

const NAMES = [
  'Kickflip Heights',
  'Coping Cove',
  'Ollie Flats',
  'Pumpton',
  'Slappy Shores',
  'Nollie Hollow',
  'Wallride Woods',
  'Fakie Falls',
  'Boneless Bay',
  'Grindstone',
  'Tailslide Terrace',
  'Smith Grind Green',
];

const MIN_DISTRICTS = 3;
const MAX_DISTRICTS = 5;

/**
 * On a planet with a city the wild quarter is one district, the countryside, centred on the dry point farthest into
 * it of a few tried (`depth` says how far a point lies past the city's outline); the city paints its own districts.
 */
export function wildDistrict(world: PlanWorld, seed: number, depth: (d: Vec3) => number): District[] {
  const rng = new Rng(mixSeed(seed, 0xd157));
  let best = world.randomDry(rng);
  let bestD = depth(best);
  for (let k = 0; k < 48; k++) {
    const d = world.randomDry(rng);
    const m = depth(d);
    if (m > bestD) {
      bestD = m;
      best = d;
    }
  }
  return [{ id: 0, name: NAMES[Math.floor(rng.next() * NAMES.length)], dir: best, village: -1, colour: Math.floor(rng.next() * DISTRICT_COLOURS) }];
}

export function planDistricts(world: PlanWorld, seed: number): District[] {
  const rng = new Rng(mixSeed(seed, 0xd157));
  const names = NAMES.slice();
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  const colours = [0, 1, 2, 3, 4, 5];
  for (let i = colours.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [colours[i], colours[j]] = [colours[j], colours[i]];
  }
  const out: District[] = [];
  world.villages.slice(0, MAX_DISTRICTS).forEach((v, i) => {
    out.push({ id: out.length, name: names[out.length], dir: v.dir, village: i, colour: colours[out.length % DISTRICT_COLOURS] });
  });
  // Too few villages: fields far from the others make up the number.
  for (let tries = 0; out.length < MIN_DISTRICTS && tries < 200; tries++) {
    let best: Vec3 | null = null;
    let bestD = -1;
    for (let k = 0; k < 40; k++) {
      const d = world.randomDry(rng);
      const m = Math.min(...out.map((o) => arcMetres(o.dir, d, world.radius)), Infinity);
      if (m > bestD) {
        bestD = m;
        best = d;
      }
    }
    if (!best) break;
    out.push({ id: out.length, name: names[out.length], dir: best, village: -1, colour: colours[out.length % DISTRICT_COLOURS] });
  }
  return out;
}

/** The district nearest a direction (index), or -1. */
export function nearestDistrict(districts: readonly District[], dir: Vec3): number {
  let best = -1;
  let bestDot = -2;
  for (const d of districts) {
    const x = d.dir[0] * dir[0] + d.dir[1] * dir[1] + d.dir[2] * dir[2];
    if (x > bestDot) {
      bestDot = x;
      best = d.id;
    }
  }
  return best;
}
