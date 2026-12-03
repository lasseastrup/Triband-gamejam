/**
 * TEMPORARY: lots laid out by the buildings themselves, for the dev page and the smoke check, until the world lays out
 * streets and hands over `world.lots`. Rows of lots wall to wall round each village, facing it across a street that is
 * not drawn. Nothing in the game uses this: when `world.lots` exists, delete the planet half of this file (keep `lotRow`
 * if the tests still want it).
 */
import { Rng, mixSeed } from '../core/rng';
import { add, cross, normalize, scale, type Vec3 } from '../shared/math';
import { lotAxes, lotBeside, lotLocal, lotPoint, type Lot, type LotSide, type LotUse } from '../shared/world/lots';

export interface RowSpec {
  /** The middle of the row's first lot (unit direction) and its front (a tangent there). */
  dir: Vec3;
  front: Vec3;
  level: number;
  depth: number;
  lots: { width: number; use: LotUse; storeys: number; level?: number }[];
  district: number;
  firstId: number;
  seed: number;
  /** What the row's two ends face (left of the first lot, right of the last). */
  ends?: [LotSide, LotSide];
}

/** A row of lots wall to wall, left to right as seen from the street, all one depth (so their fronts line up). */
export function lotRow(spec: RowSpec): Lot[] {
  const out: Lot[] = [];
  let dir = spec.dir;
  let front = spec.front;
  const n = spec.lots.length;
  for (let i = 0; i < n; i++) {
    const l = spec.lots[i];
    if (i > 0) {
      const prev = out[i - 1];
      // Walls of two levels meet when the angles add up: lotBeside measures the step at the left lot's level, so the
      // right lot's half is stretched by the ratio of the levels.
      const level = l.level ?? spec.level;
      const next = lotBeside({ dir: prev.dir, level: prev.level, front: prev.front, width: prev.width }, 1, l.width, (l.width / 2) * (prev.level / level - 1));
      dir = next.dir;
      front = next.front;
      {
        // And its front corner exactly on the left lot's. Each lot is bent from its own middle, so two lots' side
        // lines bow against each other by a centimetre or two on a small planet (meeting at the middle, apart at the
        // corners); and a lot's depth spans a wider angle the lower it stands. Moving the middle until the front
        // corners meet closes the slit a skater would see at the street (the bow then lies hidden between the two).
        const pa = lotAxes(prev);
        for (let it = 0; it < 3; it++) {
          const ax = lotAxes({ dir, level, front });
          const c = lotLocal(pa, lotPoint(ax, -l.width / 2, 0, spec.depth / 2));
          const k = level / prev.level;
          const p = lotPoint(ax, -(c[0] - prev.width / 2) * k, 0, -(c[2] - spec.depth / 2) * k);
          const d = normalize(p);
          const t = front[0] * d[0] + front[1] * d[1] + front[2] * d[2];
          front = normalize([front[0] - d[0] * t, front[1] - d[1] * t, front[2] - d[2] * t]);
          dir = d;
        }
      }
    }
    out.push({
      id: spec.firstId + i,
      district: spec.district,
      dir,
      level: l.level ?? spec.level,
      front,
      width: l.width,
      depth: spec.depth,
      storeys: l.storeys,
      use: l.use,
      sides: [i === 0 ? (spec.ends?.[0] ?? 'yard') : 'joined', i === n - 1 ? (spec.ends?.[1] ?? 'yard') : 'joined', 'yard'],
      seed: mixSeed(spec.seed, spec.firstId + i),
    });
  }
  return out;
}

/** What the provisional rows need of a world (GameWorld has it all). */
export interface ProvisionalWorld {
  radius: number;
  villages: readonly { dir: Vec3; radius: number }[];
  spots: readonly { dir: Vec3 }[];
  spawnPoints: readonly Vec3[];
  groundRadius(dir: Vec3): number;
  isLand(dir: Vec3): boolean;
  waterRadius: number;
  /** The terraformed planet's poured ground: metres to its nearest edge (negative on it), Infinity beyond `max`. */
  field?: { distance(dir: Vec3, max?: number): number } | null;
}

const WIDTH: Record<LotUse, [number, number]> = {
  home: [7, 9],
  shop: [6.5, 9],
  flats: [9, 12],
  works: [10, 13],
  landmark: [13, 15],
};

const STOREYS: Record<LotUse, [number, number]> = {
  home: [1, 2],
  shop: [1, 4],
  flats: [3, 6],
  works: [1, 2],
  landmark: [11, 13],
};

function tangentToward(at: Vec3, to: Vec3): Vec3 {
  const k = at[0] * to[0] + at[1] * to[1] + at[2] * to[2];
  return normalize([to[0] - at[0] * k, to[1] - at[1] * k, to[2] - at[2] * k]);
}

/**
 * TEMPORARY. Rows round each village (one to four rows, three to nine lots each, facing the village), on land that is
 * level enough, clear of the skate spots and the spawn points; the biggest village's middle row gets the landmark.
 */
export function provisionalLots(world: ProvisionalWorld, seed = 1, max = 200, why: Record<string, number> = {}): Lot[] {
  const no = (reason: string) => {
    why[reason] = (why[reason] ?? 0) + 1;
    return false;
  };
  const rng = new Rng(mixSeed(seed, 0xb17d));
  const R = world.radius;
  const lots: Lot[] = [];
  const villages = world.villages.map((v, i) => ({ ...v, i })).sort((a, b) => b.radius - a.radius);
  /** Lays out a row of three to eight lots centred on `mid`, facing `front`, keeping the lots on good ground. */
  /** The ground under a lot's middle and corners (null: in the sea). */
  const groundOf = (lot: Lot): number[] | null => {
    const ax = lotAxes(lot);
    const rs: number[] = [];
    for (const [x, z] of [
      [0, 0],
      [-lot.width / 2, lot.depth / 2],
      [lot.width / 2, lot.depth / 2],
      [-lot.width / 2, -lot.depth / 2],
      [lot.width / 2, -lot.depth / 2],
    ]) {
      const d = normalize(lotPoint(ax, x, 0, z));
      if (!world.isLand(d)) return null;
      rs.push(world.groundRadius(d));
    }
    return Math.min(...rs) <= world.waterRadius + 0.3 ? null : rs;
  };

  /**
   * Lays out a row of three to eight lots centred on `mid`, facing `front`. Each lot is graded to the ground under
   * it, so a terrace on a slope steps up and down (lotBeside's gap makes walls of two levels meet: see lotRow); lots on
   * bad ground (sea, too steep, a spot, a spawn point, another lot) are left out, and the terrace breaks there.
   */
  const tryRow = (mid: Vec3, front: Vec3, district: number): void => {
    const depth = Math.round(rng.range(9, 12) * 2) / 2;
    const n = rng.int(3, 8);
    const specs: { width: number; use: LotUse; storeys: number; level: number }[] = [];
    for (let k = 0; k < n; k++) {
      const roll = rng.next();
      const use: LotUse = roll < 0.3 ? 'shop' : roll < 0.55 ? 'flats' : roll < 0.85 ? 'home' : 'works';
      const [w0, w1] = WIDTH[use];
      const [s0, s1] = STOREYS[use];
      specs.push({ width: Math.round(rng.range(w0, w1) * 2) / 2, use, storeys: rng.int(s0, s1), level: R });
    }
    // Start half the row's width to the left of the middle, so the row is centred on it.
    const half = specs.reduce((t, l) => t + l.width, 0) / 2 - specs[0].width / 2;
    const axes = lotAxes({ dir: mid, level: R, front });
    const start = normalize(lotPoint(axes, -half, 0, 0));
    const startFront = tangentToward(start, normalize(lotPoint(axes, -half, 0, 1)));
    const ends = [rng.chance(0.5) ? 'street' : 'yard', rng.chance(0.5) ? 'street' : 'yard'] as [LotSide, LotSide];
    const firstId = lots.length;
    const rowSeed = mixSeed(seed, lots.length + 1);
    // Grade each lot in turn: its level from the ground under it (laid out again once at that level).
    const keep: boolean[] = [];
    let row: Lot[] = [];
    for (let k = 0; k < n; k++) {
      let ok = false;
      for (let pass = 0; pass < 2; pass++) {
        row = lotRow({ dir: start, front: startFront, level: R, depth, lots: specs.slice(0, k + 1), district, firstId, seed: rowSeed, ends });
        const rs = groundOf(row[k]);
        if (!rs) break;
        // On its plinth where the ground falls away (no gap under it), dug into the slope where it rises.
        const lo = Math.min(...rs);
        const hi = Math.max(...rs);
        specs[k].level = Math.max(lo + 0.8, hi - 3.5);
        ok = specs[k].level - lo <= 1.4;
      }
      keep.push(ok || no(groundOf(row[k]) ? 'not level' : 'sea'));
    }
    row = lotRow({ dir: start, front: startFront, level: R, depth, lots: specs, district, firstId, seed: rowSeed, ends });
    for (let k = 0; k < n; k++) {
      if (!keep[k]) continue;
      const lot = row[k];
      const clear = (p: Vec3, m: number) => Math.acos(Math.min(1, p[0] * lot.dir[0] + p[1] * lot.dir[1] + p[2] * lot.dir[2])) * R > m;
      const reach = Math.hypot(lot.width, lot.depth) / 2;
      if (!world.spots.every((sp) => clear(sp.dir, 4 + reach))) keep[k] = no('spot');
      else if (!world.spawnPoints.every((sp) => clear(sp, 4 + reach))) keep[k] = no('spawn point');
      // Off the concrete (the Loop, plazas, bowls), with a pavement's width to spare.
      else if (world.field && world.field.distance(lot.dir, reach + 3) < reach + 2) keep[k] = no('poured');
      // Not on a lot already laid out (rows round a village cross at their ends).
      else if (!lots.every((o) => clear(o.dir, reach + Math.hypot(o.width, o.depth) / 2 + 1))) keep[k] = no('overlap');
    }
    // Gaps break the terrace: a lot beside a gap has a yard there.
    for (let k = 0; k < row.length; k++) {
      const lot = row[k];
      const left: LotSide = k === 0 ? lot.sides[0] : keep[k - 1] ? 'joined' : 'yard';
      const right: LotSide = k === row.length - 1 ? lot.sides[1] : keep[k + 1] ? 'joined' : 'yard';
      lot.sides = [left, right, 'yard'];
    }
    for (let k = 0; k < row.length; k++) if (keep[k] && lots.length < max) lots.push({ ...row[k], id: lots.length });
  };

  // Round each village: rows on three rings (its edge, and the next two streets out), more of them on the wider rings
  // (a row is up to 60 m long), until the village has its share of the lots.
  for (const v of villages) {
    const share = Math.ceil(max / villages.length);
    const before = lots.length;
    const base = rng.range(0, Math.PI * 2);
    const t0 = normalize(cross(v.dir, Math.abs(v.dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const t1 = cross(v.dir, t0);
    for (let ring = 0; ring < 3; ring++) {
      const count = 4 + 2 * ring;
      for (let r = 0; r < count && lots.length < max && lots.length - before < share; r++) {
        const bearing = base + (r / count) * Math.PI * 2 + rng.range(-0.1, 0.1) + ring * 0.4;
        const out = v.radius * rng.range(0.85, 1.05) + 10 + ring * 24;
        const b = add(scale(t0, Math.cos(bearing)), scale(t1, Math.sin(bearing)));
        const a = out / R;
        const mid = normalize(add(scale(v.dir, Math.cos(a)), scale(b, Math.sin(a))));
        tryRow(mid, tangentToward(mid, v.dir), v.i % 6);
      }
    }
  }
  // Too few (a planet of hills and sea): rows on any land, in no district, until there are enough.
  for (let k = 0; k < 400 && lots.length < Math.min(max, MIN_LOTS); k++) {
    const t = (k + 0.5) / 400;
    const z = 1 - 2 * t;
    const ang = k * 2.399963;
    const mid: Vec3 = [Math.sqrt(1 - z * z) * Math.cos(ang), z, Math.sqrt(1 - z * z) * Math.sin(ang)];
    if (!world.isLand(mid)) continue;
    tryRow(mid, normalize(cross(mid, Math.abs(mid[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), -1);
  }
  // One landmark: the widest lot of the first village's rows, raised.
  if (lots.length) {
    let best = 0;
    for (let k = 0; k < lots.length; k++) if (lots[k].width > lots[best].width && lots[k].district === lots[0].district) best = k;
    lots[best] = { ...lots[best], use: 'landmark', storeys: rng.int(11, 13) };
  }
  return lots;
}

/** The fewest lots the provisional layout settles for before it builds outside the villages. */
const MIN_LOTS = 80;
