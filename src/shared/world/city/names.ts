/** Names from a skater's vocabulary: the Ring, Kickflip Avenue, Nosegrind Lane. */
import { Rng, mixSeed } from '../../../core/rng';
import type { DistrictKind, RoadRole } from './types';

const AVENUES = ['Kickflip', 'Heelflip', 'Ollie', 'Varial', 'Hardflip', 'Impossible', 'Frontside', 'Backside', 'Tre Flip'];
const EDGES = ['Coping', 'Carve', 'Pump', 'Bank', 'Roller', 'Berm', 'Hip', 'Lip', 'Spine'];
const STREETS = [
  'Nosegrind',
  'Crooked',
  'Smith',
  'Feeble',
  'Tailslide',
  'Boardslide',
  'Manual',
  'Nollie',
  'Fakie',
  'Switch',
  'Casper',
  'Primo',
  'Bluntslide',
  'Lipslide',
  'Darkslide',
  'Salad',
  'Willy',
  'Stalefish',
  'Melon',
  'Indy',
  'Method',
  'Mute',
  'Madonna',
  'Benihana',
  'Airwalk',
  'Boneless',
  'Slappy',
  'No Comply',
  'Pivot',
  'Revert',
  'Wallride',
  'Rock and Roll',
];

const DISTRICTS: Record<DistrictKind, string[]> = {
  downtown: ['Central Plaza', 'The Bowl Plaza', 'Ledge Square'],
  midtown: ['Midtown', 'Grindtown', 'Midrail'],
  oldtown: ['Old Town', 'Cobble Quarter', 'The Old Banks'],
  park: ['The Skate Park', 'Ramp Park', 'Pool Park'],
  harbour: ['The Harbour', 'The Docks', 'Wharf Side'],
  residential: ['The Avenues', 'Homeslide', 'Quarterpipe Rise'],
};

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export class Namer {
  private readonly avenues: string[];
  private readonly edges: string[];
  private readonly streets: string[];
  private readonly rng: Rng;
  private used = 0;

  constructor(seed: number) {
    this.rng = new Rng(mixSeed(seed, 0x4a3e));
    this.avenues = shuffled(AVENUES, this.rng);
    this.edges = shuffled(EDGES, this.rng);
    this.streets = shuffled(STREETS, this.rng);
  }

  /** A name per road by role; a grid street in the old town is a lane. */
  road(role: RoadRole, index: number, lane: boolean): string {
    switch (role) {
      case 'ring':
        return 'The Ring';
      case 'radial':
        return `${this.avenues[index % this.avenues.length]} Avenue`;
      case 'edge':
        return `${this.edges[index % this.edges.length]} Road`;
      default: {
        const base = this.streets[this.used % this.streets.length];
        const round = Math.floor(this.used / this.streets.length);
        this.used++;
        return `${base} ${lane ? 'Lane' : 'Street'}${round > 0 ? ` ${round + 1}` : ''}`;
      }
    }
  }

  district(kind: DistrictKind): string {
    const list = DISTRICTS[kind];
    return list[Math.floor(this.rng.next() * list.length) % list.length];
  }
}
