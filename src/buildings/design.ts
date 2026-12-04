/**
 * What stands on a lot, as plain data: worked out from the lot alone (its size, use, storeys, sides and seed), so the
 * same lot gives the same building on every client and a test can ask without WebGL.
 *
 * A building is a stack of tiers (boxes in the lot's own metres: x along the street, y up from the lot's level, z out
 * of the front door), each a run of storeys; the top tier carries the roof. The ground floor fills the lot; taller
 * buildings step their upper storeys back from the street. The rules and the numbers follow Triband's building
 * generator ("Storey"): a taller ground floor, a facade style per tier (punched, tall, ribbon, curtain-wall or
 * industrial windows over an even bay), a ground floor treatment per street side (shopfront, plain with a door, or
 * solid), flat roofs with a parapet, hip, gable and shed roofs, and details placed by rules with a hash per lot.
 */
import { Rng, mixSeed } from '../core/rng';
import type { Lot, LotSide, LotUse } from '../shared/world/lots';
import type { DistrictKind } from '../shared/world/city/types';
import { PAINT } from '../dressing/palette';
import { DISTRICT_COLOURS, DISTRICT_ROOFS, KIND_WALLS, ROOFS, TRIM, WALLS, mixColour, slotColour } from './palette';

export type Side = 'front' | 'right' | 'back' | 'left';
/** The sides in the order the walls run round the building (counter-clockwise seen from above). */
export const SIDES: readonly Side[] = ['front', 'right', 'back', 'left'];

/** Window styles: drawn in the facade shader over the wall (codes shared with material.ts). */
export const WINDOW = { none: 0, punched: 1, tall: 2, ribbon: 3, curtain: 4, industrial: 5 } as const;
export type WindowKind = (typeof WINDOW)[keyof typeof WINDOW];
/** The facade shader's other surfaces and flags (material.ts reads the same numbers). */
export const STYLE = {
  /** Shop glass: one pane between mullions, lit at night. */
  glass: 6,
  /** A roller door: ribbed steel. */
  roller: 7,
  /** A door leaf: panels. */
  door: 8,
  /** Railings: bars, see-through between them. */
  railing: 9,
  /** Flag: windows on the ground floor too. */
  ground: 16,
  /** Flag: a door of two leaves. */
  double: 32,
} as const;

export type RoofKind = 'flat' | 'hip' | 'gable' | 'shed';

/**
 * The landmarks, each told from the others by its body, not its hat: the central one is the planet's own (the tallest,
 * a stepped tower with two decks crossed on its roof), the quay's a slim lighthouse; the rest take the others in turn:
 * `spire` a slim shaft with a wide disc near its top, `ziggurat` a broad stepped pyramid, `ramp` a giant board stood
 * on its nose, `tank` a drum wider than it is tall, `antenna` twin towers joined by a bridge you can ride under.
 * (The names are kept from their first crowns, so plans and saves stay valid.)
 */
export type LandmarkStyle = 'central' | 'lighthouse' | 'spire' | 'ziggurat' | 'ramp' | 'tank' | 'antenna';
export const LANDMARK_STYLES: readonly LandmarkStyle[] = ['spire', 'ziggurat', 'ramp', 'tank', 'antenna'];

/** What sits on a landmark's roof: its mark on the skyline, and the light it carries at night. */
export type CrownKind = 'mast' | 'deck' | 'lantern' | 'finial' | 'beacon' | 'ramp' | 'tank' | 'disc' | 'board' | 'drum' | 'twin';

/**
 * What a lot's building knows of the city round it (the plan gives it; a lot alone has none): its district's kind and
 * paint, and which landmark it is. Without it a lot is built as before (paint by slot `lot.district`).
 */
export interface DesignContext {
  kind?: DistrictKind;
  /** The district's colour slot (0 .. DISTRICT_COLOURS - 1), or -1. */
  slot?: number;
  landmark?: LandmarkStyle;
}
export type GroundKind = 'shopfront' | 'plain' | 'solid';
export type DoorKind = 'door' | 'double' | 'roller' | 'glass';

export interface Tier {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Floor and wall top, metres above the lot's level. */
  y0: number;
  y1: number;
  windows: WindowKind;
  /** Bay the windows are spaced at (aimed for: each wall fits a whole number of bays) and their width. */
  bay: number;
  winWidth: number;
}

export interface Roof {
  kind: RoofKind;
  /** Pitch of the slopes (radians); 0 for flat. */
  pitch: number;
  /** Which way the ridge runs: along x (the street) or along z. A shed rises toward −z (the back) along z. */
  ridge: 'x' | 'z';
  /**
   * How far the roof reaches past the walls on open sides (metres); never over a joined side, and less beside a close
   * neighbour (row.ts findEaveRoom).
   */
  eave: number;
  /** Parapet height above the roof deck (flat roofs; 0: none). */
  parapet: number;
  colour: number;
}

export interface Door {
  side: Side;
  /** Centre along the wall (metres from the wall's start, see `wallRun`), width and height. */
  u: number;
  width: number;
  height: number;
  kind: DoorKind;
  colour: number;
}

export type DetailKind = 'ac' | 'roofAc' | 'vent' | 'dish' | 'balcony' | 'fireEscape' | 'chimney' | 'tank' | 'bulkhead' | 'rack' | 'lamp';

export interface Detail {
  kind: DetailKind;
  side: Side;
  /**
   * Along the wall (metres from its start) and up (metres above the level). For roof details (chimney, tank, bulkhead,
   * dish, and an AC unit on a flat roof): x and z from the middle of the top tier.
   */
  u: number;
  y: number;
  /** For balconies and fire escapes: how many storeys from `y` (balconies: 1). */
  storeys?: number;
  width?: number;
}

export interface BuildingDesign {
  lotId: number;
  use: LotUse;
  /** The lot's size (metres). */
  width: number;
  depth: number;
  sides: { front: LotSide; right: LotSide; back: LotSide; left: LotSide };
  storeys: number;
  groundHeight: number;
  storeyHeight: number;
  tiers: Tier[];
  roof: Roof;
  /** The roof's top above the level (the ridge, the parapet or the crown). */
  height: number;
  /** Per side, what the ground floor is where the side faces a street. */
  ground: Partial<Record<Side, GroundKind>>;
  doors: Door[];
  wall: number;
  trim: number;
  /** The district's paint: doors, awnings, signs. */
  accent: number;
  awning: { side: Side; colour: number; stripes: number } | null;
  /** A sign over the shopfront (shops) or painted on the wall (works); `skate` for the skate shop's. */
  sign: { side: Side; kind: 'shop' | 'skate' | 'works'; colour: number } | null;
  details: Detail[];
  /** A logo painted on the flat roof, readable from orbit. */
  roofLogo: { colour: number; kind: 'deck' | 'ring' } | null;
  /** A mural on a blank party wall where it shows. */
  mural: { colours: [number, number, number] } | null;
  /** The landmark's crown, so the tower reads from across the planet; `height` is its top above the wall top. */
  crown: { kind: CrownKind; height: number } | null;
  /** The landmark's style, or null. */
  landmark: LandmarkStyle | null;
  /** The parapets' and cornices' cap: the district's paint on a city's flat roofs, so a district reads from orbit. */
  cap: number;
  /** The district's kind, when the plan gave it. */
  kind: DistrictKind | null;
  /** The seed of the facade shader's window hash (lit windows at night). */
  hash: number;
}

/** Metres below the lot's level the walls reach: a plinth that meets ground that is not quite level. */
export const FOUNDATION = 1.5;

const USE_STOREYS: Record<LotUse, [number, number]> = {
  home: [1, 2],
  shop: [1, 4],
  flats: [3, 6],
  works: [1, 2],
  landmark: [6, 14],
};

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** The number of storeys a lot's use builds (the lot's own number, kept within what the use comes in). */
export function storeysFor(lot: Pick<Lot, 'use' | 'storeys'>): number {
  const [a, b] = USE_STOREYS[lot.use];
  return clamp(Math.round(lot.storeys), a, b);
}

/**
 * Storeys in a city: the plan's number, varied a little by the district so a skyline is not one height (downtown and
 * midtown by a storey either way, the old town 2 to 4, homes 1 or 2), within what the use comes in. Landmarks keep
 * the plan's own (6 to 9, the central one 12).
 */
function storeysInCity(lot: Lot, kind: DistrictKind, look: Rng): number {
  if (lot.use === 'landmark') return Math.max(5, Math.round(lot.storeys));
  const base = storeysFor(lot);
  const [a, b] = USE_STOREYS[lot.use];
  const r = look.next();
  switch (kind) {
    case 'downtown':
      return clamp(base + (r < 0.3 ? -1 : r > 0.7 ? 1 : 0), Math.max(a, 4), Math.max(b, 7));
    case 'midtown':
      return clamp(base + (r < 0.25 ? -1 : r > 0.8 ? 1 : 0), a, b);
    case 'oldtown':
      return lot.use === 'works' ? base : clamp(2 + Math.floor(r * 3), a, b);
    case 'residential':
      return lot.use === 'home' ? (r < 0.45 ? 2 : 1) : base;
    default:
      return base;
  }
}

/** A wall along a side of a rectangle: where it starts and its length (u runs from the start along it). */
export function wallRun(side: Side, t: { x0: number; x1: number; z0: number; z1: number }): { length: number } {
  return { length: side === 'front' || side === 'back' ? t.x1 - t.x0 : t.z1 - t.z0 };
}

/** The lot's sides by name. */
function sideMap(lot: Pick<Lot, 'sides'>): BuildingDesign['sides'] {
  return { front: 'street', left: lot.sides[0], right: lot.sides[1], back: lot.sides[2] };
}

/** Bays across a run: whole bays near `target` wide. */
export function bayFor(length: number, target: number): number {
  return length / Math.max(1, Math.round(length / target));
}

/** The design of a lot's building. Deterministic in the lot. */
export function designBuilding(lot: Lot, ctx: DesignContext = {}): BuildingDesign {
  const rng = new Rng(mixSeed(lot.seed >>> 0, (lot.id * 7919 + 13) >>> 0));
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rng.next() * xs.length) % xs.length];
  const w = lot.width;
  const d = lot.depth;
  const sides = sideMap(lot);
  const kind = ctx.kind ?? null;
  const slot = ctx.slot ?? (lot.district >= 0 ? lot.district % DISTRICT_COLOURS.length : -1);
  // A second stream for the district's touches, so a lot without a plan is built exactly as before.
  const look = new Rng(mixSeed(lot.seed >>> 0, (lot.id * 104729 + 0x10c) >>> 0));
  const storeys = kind ? storeysInCity(lot, kind, look) : storeysFor(lot);
  const accent = slotColour(slot);
  const x0 = -w / 2;
  const x1 = w / 2;
  const z0 = -d / 2;
  const z1 = d / 2;
  const joinedAny = sides.left === 'joined' || sides.right === 'joined';
  const streetSides = SIDES.filter((s) => sides[s] === 'street');

  let groundHeight = 3.0;
  let storeyHeight = 2.9;
  let windows: WindowKind = WINDOW.punched;
  let winWidth = 1.1;
  let bayTarget = 2.6;
  let wall: number = pick(WALLS[lot.use]);
  let trim: number = TRIM.light;
  let roof: Roof = { kind: 'flat', pitch: 0, ridge: 'x', eave: 0, parapet: 0.6, colour: pick(ROOFS.flat) };
  const ground: BuildingDesign['ground'] = {};
  const doors: Door[] = [];
  const details: Detail[] = [];
  let awning: BuildingDesign['awning'] = null;
  let sign: BuildingDesign['sign'] = null;
  let roofLogo: BuildingDesign['roofLogo'] = null;
  let mural: BuildingDesign['mural'] = null;
  let crown: BuildingDesign['crown'] = null;
  // Setbacks: from which storey the upper floors step back from the street, and how far.
  let setbackFrom = 0;
  let setback = 0;
  let upperWindows: WindowKind | null = null;

  /** A pitched roof: gable along the street on a terrace row (the gable ends are the party walls), else hip or gable. */
  const pitched = (tiles: readonly number[], hipChance: number): Roof => {
    const ridge: 'x' | 'z' = joinedAny || w >= d ? 'x' : 'z';
    const kind: RoofKind = !joinedAny && rng.chance(hipChance) ? 'hip' : 'gable';
    return { kind, pitch: rng.range(0.5, 0.72), ridge, eave: 0.35, parapet: 0, colour: pick(tiles) };
  };

  switch (lot.use) {
    case 'home': {
      groundHeight = 3.0;
      storeyHeight = 2.8;
      windows = rng.chance(0.7) ? WINDOW.punched : WINDOW.tall;
      winWidth = rng.range(0.95, 1.2);
      bayTarget = rng.range(2.3, 2.8);
      roof = pitched(rng.chance(0.7) ? ROOFS.tile : ROOFS.slate, 0.45);
      trim = rng.chance(0.7) ? TRIM.light : TRIM.stone;
      for (const s of streetSides) ground[s] = 'plain';
      if (rng.chance(0.55)) details.push({ kind: 'chimney', side: 'front', u: rng.range(-0.3, 0.3) * w, y: rng.range(-0.25, 0.25) * d });
      if (rng.chance(0.35)) details.push({ kind: 'rack', side: 'front', u: 0, y: 0 });
      if (rng.chance(0.5)) details.push({ kind: 'lamp', side: 'front', u: 0, y: 0 });
      break;
    }
    case 'shop': {
      groundHeight = 4.2;
      storeyHeight = 3.0;
      windows = rng.chance(0.6) ? WINDOW.punched : WINDOW.tall;
      winWidth = rng.range(1.0, 1.25);
      bayTarget = rng.range(2.4, 2.9);
      if (storeys <= 2 && rng.chance(0.35)) roof = pitched(ROOFS.tile, 0.3);
      else roof = { kind: 'flat', pitch: 0, ridge: 'x', eave: 0, parapet: rng.range(0.5, 0.9), colour: pick(ROOFS.flat) };
      for (const s of streetSides) ground[s] = 'shopfront';
      const skate = mixSeed(lot.seed >>> 0, 0x5ca7e) % 4 === 0;
      sign = { side: 'front', kind: skate ? 'skate' : 'shop', colour: skate ? PAINT.yellow : accent };
      if (rng.chance(0.75)) awning = { side: 'front', colour: rng.chance(0.6) ? accent : pick([PAINT.pink, PAINT.cyan, PAINT.green, PAINT.red]), stripes: rng.int(4, 9) };
      if (skate || rng.chance(0.25)) details.push({ kind: 'rack', side: 'front', u: 0, y: 0 });
      break;
    }
    case 'flats': {
      groundHeight = 3.4;
      storeyHeight = 3.0;
      windows = pick([WINDOW.punched, WINDOW.punched, WINDOW.tall, WINDOW.ribbon]);
      winWidth = windows === WINDOW.ribbon ? 0 : rng.range(1.0, 1.3);
      bayTarget = rng.range(2.5, 3.2);
      trim = rng.chance(0.5) ? TRIM.stone : TRIM.light;
      roof = { kind: 'flat', pitch: 0, ridge: 'x', eave: 0, parapet: rng.range(0.6, 1.0), colour: pick(ROOFS.flat) };
      for (const s of streetSides) ground[s] = s === 'front' ? 'plain' : rng.chance(0.5) ? 'plain' : 'solid';
      if (storeys >= 5 && d >= 9) {
        setbackFrom = storeys - 1;
        setback = 1.8;
      }
      if (rng.chance(0.35)) roofLogo = { colour: accent, kind: rng.chance(0.6) ? 'deck' : 'ring' };
      break;
    }
    case 'works': {
      groundHeight = storeys === 1 ? rng.range(4.6, 5.6) : 4.2;
      storeyHeight = 3.4;
      windows = WINDOW.industrial;
      winWidth = 0;
      bayTarget = rng.range(3.0, 3.6);
      wall = pick(WALLS.works);
      trim = TRIM.darkSteel;
      roof = { kind: 'shed', pitch: rng.range(0.1, 0.2), ridge: 'z', eave: 0.3, parapet: 0, colour: pick(ROOFS.metal) };
      for (const s of streetSides) ground[s] = 'solid';
      sign = { side: 'front', kind: 'works', colour: accent };
      if (rng.chance(0.5)) roofLogo = { colour: accent, kind: rng.chance(0.5) ? 'deck' : 'ring' };
      break;
    }
    case 'landmark': {
      groundHeight = 4.6;
      storeyHeight = 3.2;
      windows = WINDOW.tall;
      upperWindows = WINDOW.curtain;
      winWidth = 1.2;
      bayTarget = 2.8;
      wall = pick(WALLS.landmark);
      trim = TRIM.stone;
      roof = { kind: 'flat', pitch: 0, ridge: 'x', eave: 0, parapet: 1.0, colour: pick(ROOFS.flat) };
      for (const s of streetSides) ground[s] = 'plain';
      setbackFrom = 3;
      setback = 2.0;
      roofLogo = { colour: accent, kind: 'deck' };
      crown = { kind: 'mast', height: rng.range(7, 10) };
      switch (ctx.landmark) {
        case 'central':
          wall = 0xe8e2d4;
          roofLogo = null;
          crown = { kind: 'deck', height: 16 };
          break;
        case 'lighthouse':
          wall = 0xf4f1e8;
          windows = WINDOW.punched;
          upperWindows = WINDOW.punched;
          winWidth = 0.8;
          bayTarget = 2.0;
          roof = { ...roof, parapet: 0.5 };
          roofLogo = null;
          crown = { kind: 'lantern', height: 4.6 };
          break;
        case 'spire':
          upperWindows = WINDOW.ribbon;
          winWidth = 0;
          roof = { ...roof, parapet: 0.4 };
          roofLogo = null;
          crown = { kind: 'disc', height: 6 };
          break;
        case 'ziggurat':
          wall = mixColour(0xd9c9a8, accent, 0.15);
          upperWindows = WINDOW.ribbon;
          winWidth = 0;
          roofLogo = null;
          crown = { kind: 'beacon', height: 2.4 };
          break;
        case 'ramp':
          roofLogo = null;
          crown = { kind: 'board', height: 20 };
          break;
        case 'tank':
          wall = 0xcfc6b5;
          roofLogo = null;
          crown = { kind: 'drum', height: 8 };
          break;
        case 'antenna':
          roofLogo = null;
          crown = { kind: 'twin', height: 20 };
          break;
      }
      break;
    }
  }

  // ---- A city's district: walls, windows and roofs by its kind; roofs and caps by its paint, so a district reads from
  // orbit as a patch of one roof colour ringed by its paint. Its own random stream: a lot without a plan is unchanged.
  let cap: number = trim;
  if (kind && lot.use !== 'landmark') {
    const lpick = <T>(xs: readonly T[]) => xs[Math.floor(look.next() * xs.length) % xs.length];
    const tile = DISTRICT_ROOFS[slot >= 0 ? slot % DISTRICT_ROOFS.length : 0];
    const shade = (c: number) => mixColour(c, look.chance(0.5) ? 0x000000 : 0xffffff, look.range(0, 0.12));
    switch (kind) {
      case 'downtown':
        // Higher and flatter fronted: glass and stone, ribbons and curtain walls, no balconies, a thin parapet.
        if (lot.use === 'flats' || lot.use === 'shop') {
          wall = lpick(KIND_WALLS.downtown);
          if (lot.use === 'flats') {
            windows = look.chance(0.55) ? WINDOW.curtain : WINDOW.ribbon;
            winWidth = windows === WINDOW.ribbon ? 0 : 1.3;
            bayTarget = look.range(2.6, 3.2);
          }
          roof = { ...roof, kind: 'flat', pitch: 0, eave: 0, parapet: look.range(0.35, 0.6) };
          trim = look.chance(0.5) ? TRIM.light : TRIM.frame;
        }
        break;
      case 'midtown':
        if (lot.use === 'flats') wall = lpick(KIND_WALLS.midtown);
        break;
      case 'oldtown':
        // Narrow and varied: bright render, tall windows, steep tiled roofs.
        if (lot.use !== 'works') {
          wall = lpick(KIND_WALLS.oldtown);
          windows = WINDOW.tall;
          winWidth = look.range(0.8, 1.0);
          bayTarget = look.range(2.0, 2.5);
          const ridge: 'x' | 'z' = joinedAny || w >= d ? 'x' : 'z';
          roof = { kind: 'gable', pitch: look.range(0.62, 0.85), ridge, eave: 0.3, parapet: 0, colour: shade(tile) };
          setback = 0;
          roofLogo = null;
        }
        break;
      case 'residential':
        if (lot.use === 'home') wall = lpick(KIND_WALLS.residential);
        break;
      case 'harbour':
        // Sheds and works: corrugated walls, a gable end or a shed roof to the street.
        if (lot.use === 'works') {
          wall = lpick(KIND_WALLS.harbour);
          if (look.chance(0.5) && !joinedAny) roof = { kind: 'gable', pitch: look.range(0.28, 0.4), ridge: 'z', eave: 0.3, parapet: 0, colour: roof.colour };
        }
        break;
    }
    if (roof.kind === 'flat') {
      roof = { ...roof, colour: mixColour(roof.colour, accent, 0.3) };
      cap = accent;
    } else if (lot.use === 'works') roof = { ...roof, colour: mixColour(roof.colour, accent, 0.3) };
    else roof = { ...roof, colour: shade(tile) };
  } else if (kind && lot.use === 'landmark') {
    cap = accent;
  }

  // ---- Tiers: the ground floor fills the lot; upper storeys step back from the street (and from open sides, for
  // the landmark) where the design says.
  const tiers: Tier[] = [];
  const yAt = (k: number) => (k <= 0 ? 0 : groundHeight + (k - 1) * storeyHeight);
  const tier = (from: number, to: number, t: Pick<Tier, 'x0' | 'x1' | 'z0' | 'z1'>, win: WindowKind) =>
    tiers.push({ ...t, y0: yAt(from), y1: yAt(to), windows: win, bay: bayTarget, winWidth });
  if (lot.use === 'landmark' && ctx.landmark) {
    // Inset on every side but a joined one (a landmark stands alone, so on all four).
    const box = (k: number) => ({
      x0: x0 + (sides.left === 'joined' ? 0 : k),
      x1: x1 - (sides.right === 'joined' ? 0 : k),
      z0: z0 + (sides.back === 'joined' ? 0 : k),
      z1: z1 - k,
    });
    const up = upperWindows ?? windows;
    const steps = (list: [number, number, number][]) => {
      // [from storey, to storey, inset]: skips empty runs, keeps every tier at least 3 m across.
      const most = Math.max(0, (Math.min(w, d) - 3) / 2);
      for (const [a, b, k] of list) if (b > a) tier(a, b, box(Math.min(k, most)), a === 0 ? windows : up);
    };
    const s = storeys;
    switch (ctx.landmark) {
      case 'central':
        steps([[0, 3, 0], [3, s - 3, 2.4], [s - 3, s, 4.0]]);
        break;
      case 'lighthouse':
        steps([[0, s, 0]]);
        break;
      case 'spire':
        // A slim shaft, 40 % of the lot across, on a two-storey foot; the disc goes round it near the top.
        steps([[0, 2, 0], [2, s, Math.max(1.4, (Math.min(w, d) * 0.6) / 2)]]);
        break;
      case 'ziggurat': {
        // Broad and low: five steps of a storey or two, each stepping in by a fifth of the way to a 3 m top.
        const n = Math.min(s, 6);
        const q = 1;
        const k = Math.max(0.8, (Math.min(w, d) / 2 - 1.5) / 5);
        steps([[0, q, 0], [q, 2 * q, k], [2 * q, 3 * q, 2 * k], [3 * q, 4 * q, 3 * k], [4 * q, Math.max(4 * q + 1, n), 4 * k]]);
        break;
      }
      case 'ramp':
      case 'tank':
        // A one-storey lobby; the board (or the drum) on it is the body.
        steps([[0, 1, 0]]);
        break;
      case 'antenna':
        // A two-storey podium; the twin towers and their bridge stand on it.
        steps([[0, 2, 0]]);
        break;
    }
    // The bodies the crown draws: their height over the tiers' top.
    const topY = tiers[tiers.length - 1].y1;
    const across = Math.min(w, d);
    if (ctx.landmark === 'ramp') crown = { kind: 'board', height: Math.max(14, yAt(s) - topY + 3) };
    if (ctx.landmark === 'tank') crown = { kind: 'drum', height: Math.max(4, (across - 0.6) * 0.62) };
    if (ctx.landmark === 'antenna') crown = { kind: 'twin', height: Math.max(12, yAt(s) - topY) };
    setbackFrom = tiers.length > 1 ? Math.round((tiers[1].y0 - groundHeight) / storeyHeight) + 1 : 0;
  } else if (setback > 0 && setbackFrom > 0 && setbackFrom < storeys) {
    tier(0, setbackFrom, { x0, x1, z0, z1 }, windows);
    const inset = (s: Side) => (sides[s] === 'joined' ? 0 : lot.use === 'landmark' ? setback : 0);
    let box = { x0: x0 + inset('left'), x1: x1 - inset('right'), z0: z0 + (lot.use === 'landmark' ? inset('back') : 0), z1: z1 - setback };
    if (lot.use === 'landmark') {
      // Two steps back: the shaft, then a crown storey or two.
      const top = Math.max(setbackFrom + 1, storeys - 2);
      tier(setbackFrom, top, box, upperWindows ?? windows);
      if (top < storeys) {
        box = { x0: box.x0 + inset('left') * 0.6, x1: box.x1 - inset('right') * 0.6, z0: box.z0 + inset('back') * 0.6, z1: box.z1 - setback * 0.6 };
        tier(top, storeys, box, upperWindows ?? windows);
      }
    } else {
      tier(setbackFrom, storeys, box, windows);
    }
  } else {
    tier(0, storeys, { x0, x1, z0, z1 }, windows);
  }
  const top = tiers[tiers.length - 1];
  const wallTop = top.y1;

  // ---- Doors: on the front, on a bay's centre; corner lots get a second front on their street side.
  const frontRun = x1 - x0;
  const groundBay = bayFor(frontRun, bayTarget);
  const bays = Math.round(frontRun / groundBay);
  const doorBay = lot.use === 'home' || lot.use === 'flats' ? Math.floor(rng.next() * bays) : bays - 1;
  const doorU = (i: number) => (i + 0.5) * groundBay;
  switch (lot.use) {
    case 'home':
      doors.push({ side: 'front', u: doorU(doorBay), width: Math.min(1.0, groundBay - 0.5), height: 2.2, kind: 'door', colour: accent });
      break;
    case 'flats':
      doors.push({ side: 'front', u: doorU(doorBay), width: Math.min(1.7, groundBay - 0.4), height: 2.5, kind: 'double', colour: accent });
      break;
    case 'landmark':
      doors.push({ side: 'front', u: frontRun / 2, width: Math.min(2.4, frontRun - 1), height: 3.0, kind: 'glass', colour: accent });
      break;
    case 'works': {
      // Roller doors take most of the front, a person door beside them.
      const n = frontRun >= 9 ? 2 : 1;
      const rw = Math.min(3.6, (frontRun - 1.6) / n - 0.6);
      for (let i = 0; i < n; i++) doors.push({ side: 'front', u: (frontRun - 1.2) * ((i + 0.5) / n), width: rw, height: Math.min(groundHeight - 0.8, 3.6), kind: 'roller', colour: TRIM.steel });
      doors.push({ side: 'front', u: frontRun - 0.75, width: 0.9, height: 2.1, kind: 'door', colour: accent });
      break;
    }
    case 'shop':
      // The shop's door is in the shopfront glass; flats above get their own street door at one end.
      if (storeys > 1 && frontRun >= 6) doors.push({ side: 'front', u: frontRun - 0.75, width: 0.95, height: 2.3, kind: 'door', colour: accent });
      break;
  }
  for (const s of streetSides) {
    if (s === 'front' || lot.use === 'shop' || lot.use === 'works') continue;
    // A corner: a door on the side street too.
    const run = wallRun(s, tiers[0]).length;
    if (run >= 4) doors.push({ side: s, u: run / 2, width: 1.0, height: 2.2, kind: 'door', colour: accent });
  }

  // ---- Details by rule, on open walls only (never on a party wall).
  const openSides = SIDES.filter((s) => sides[s] !== 'joined');
  if (storeys >= 2) {
    for (const s of openSides) {
      const run = wallRun(s, tiers[0]).length;
      const bay = bayFor(run, bayTarget);
      const n = Math.round(run / bay);
      for (let k = 1; k < Math.min(storeys, setbackFrom || storeys); k++) {
        for (let i = 0; i < n; i++) {
          const r = rng.next();
          if (lot.use === 'flats' && kind !== 'downtown' && s === 'front' && windows !== WINDOW.ribbon && r < 0.22) details.push({ kind: 'balcony', side: s, u: (i + 0.5) * bay, y: yAt(k), width: Math.min(bay - 0.3, 2.2) });
          else if (r < (lot.use === 'landmark' ? 0 : 0.1)) details.push({ kind: 'ac', side: s, u: (i + 0.5) * bay, y: yAt(k) + 0.35 });
          else if (r > 0.96) details.push({ kind: 'vent', side: s, u: i * bay + (i === 0 ? bay * 0.5 : 0), y: yAt(k) + storeyHeight - 0.55 });
        }
      }
    }
    if (lot.use === 'flats' || (lot.use === 'shop' && storeys >= 3)) {
      // A fire escape up an open side or the back.
      const escapeSides = (['left', 'right', 'back'] as Side[]).filter((s) => sides[s] !== 'joined');
      if (escapeSides.length && rng.chance(0.55)) {
        const s = pick(escapeSides);
        const run = wallRun(s, tiers[0]).length;
        if (run >= 6) details.push({ kind: 'fireEscape', side: s, u: run * rng.range(0.35, 0.65), y: yAt(1), storeys: Math.min(storeys, setbackFrom || storeys) - 1, width: 2.4 });
      }
    }
  }
  if (roof.kind === 'flat' && !(lot.use === 'landmark' && ctx.landmark)) {
    if (rng.chance(0.6)) details.push({ kind: 'roofAc', side: 'front', u: rng.range(-0.3, 0.3) * (top.x1 - top.x0), y: rng.range(-0.3, 0.2) * (top.z1 - top.z0) });
    if (lot.use === 'flats' && rng.chance(0.5)) details.push({ kind: 'tank', side: 'front', u: rng.range(-0.25, 0.25) * (top.x1 - top.x0), y: -(top.z1 - top.z0) * 0.2 });
    if ((lot.use === 'flats' || lot.use === 'landmark') && rng.chance(0.7)) details.push({ kind: 'bulkhead', side: 'front', u: (top.x1 - top.x0) * rng.range(-0.25, 0.25), y: -(top.z1 - top.z0) / 2 + 1.7 });
    if (rng.chance(0.25)) details.push({ kind: 'dish', side: 'front', u: rng.range(-0.3, 0.3) * (top.x1 - top.x0), y: rng.range(-0.3, 0.1) * (top.z1 - top.z0) });
  }

  if (joinedAny && rng.chance(0.4)) {
    mural = { colours: [accent, pick([PAINT.yellow, PAINT.cyan, PAINT.pink, PAINT.green]), PAINT.ink] };
  }

  const ridgeRise = roofRise(roof, top);
  const height = Math.max(wallTop + (roof.kind === 'flat' ? roof.parapet : ridgeRise), wallTop) + (crown ? crown.height : 0);
  return {
    lotId: lot.id,
    use: lot.use,
    width: w,
    depth: d,
    sides,
    storeys,
    groundHeight,
    storeyHeight,
    tiers,
    roof,
    height,
    ground,
    doors,
    wall,
    trim,
    accent,
    awning,
    sign,
    details,
    roofLogo,
    mural,
    crown,
    landmark: lot.use === 'landmark' ? (ctx.landmark ?? null) : null,
    cap,
    kind,
    hash: (mixSeed(lot.seed >>> 0, lot.id >>> 0) % 997) / 997,
  };
}

/** How far a pitched roof rises above the wall top (its ridge). */
export function roofRise(roof: Roof, t: Pick<Tier, 'x0' | 'x1' | 'z0' | 'z1'>): number {
  if (roof.kind === 'flat') return 0;
  const w = t.x1 - t.x0;
  const d = t.z1 - t.z0;
  const tan = Math.tan(roof.pitch);
  if (roof.kind === 'shed') return d * tan;
  // Gable and hip: half the span across the ridge, at the pitch.
  const span = roof.ridge === 'x' ? d : w;
  return (span / 2) * tan;
}

/** The roof's top above the lot's level: the ridge, the parapet, or the landmark's crown. */
export function buildingHeight(lot: Lot): number {
  return designBuilding(lot).height;
}
