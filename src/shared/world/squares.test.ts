import { describe, expect, it } from 'vitest';
import { buildGameWorld, type GameWorld } from './GameWorld';
import { BOWL_DEPTH, PARK, ParkMound, BANK_RUN, type Bowl } from './landforms';
import { SPOT_SHAPES, spotAxes } from './spots';
import { add, normalize, scale, type Vec3 } from '../math';

/**
 * The city's skate shapes: pieces on the squares and open cells (landforms/squares.ts) and the park's mound with its
 * bowls (landforms/park.ts). Places are found from the world (its open ground, its spots, its landforms), never from a
 * seed's coordinates, so the checks hold whatever the plan looks like.
 */
const SEEDS = [1234, 22, 52];
const cache = new Map<number, GameWorld>();
const world = (seed: number) => cache.get(seed) ?? (cache.set(seed, buildGameWorld(seed, { terraform: true })).get(seed) as GameWorld);

/** Points round a piece's footprint and over it (unit directions). */
function footprint(w: GameWorld, s: GameWorld['spots'][number], grow = 0): Vec3[] {
  const sh = SPOT_SHAPES[s.kind];
  const { right, forward } = spotAxes(s);
  const o = scale(s.dir, w.radius);
  const out: Vec3[] = [];
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      const x = (i / 2) * (sh.halfWidth + grow);
      const z = (j / 2) * (sh.halfLength + grow);
      out.push(normalize(add(o, add(scale(right, x), scale(forward, z)))));
    }
  }
  return out;
}

describe.each(SEEDS)('the skate shapes of seed %i', (seed) => {
  it('puts a line on every square with room for one, and pieces on every open cell', () => {
    const w = world(seed);
    const city = w.spots.filter((s) => s.landform === w.cityGround!.id);
    expect(city.length).toBeGreaterThan(30);
    for (const o of w.openGround) {
      // A square with a landmark on it has no room left (a 3 to 5 m circle round the tower).
      if (o.kind === 'square' && o.radius >= 6) expect(o.pieces, `square ${o.id}`).toBeGreaterThanOrEqual(1);
      if (o.kind === 'bigPlaza' || o.kind === 'market' || o.kind === 'middle') expect(o.pieces, `${o.kind} ${o.id}`).toBeGreaterThanOrEqual(4);
    }
    expect(w.openGround.find((o) => o.kind === 'market')?.rows?.length ?? 2).toBe(2);
  });

  it('keeps every piece off the lots, the carriageways and a metre off every kerb, and spawn points 2 m off it', () => {
    const w = world(seed);
    const c = w.cityGround!;
    const bad: string[] = [];
    for (const s of w.spots.filter((x) => x.landform === c.id)) {
      for (const d of footprint(w, s)) {
        if (w.lotAt(d, 0)) bad.push(`${s.kind} ${s.id} on a lot`);
        if (c.field(d) > -1) bad.push(`${s.kind} ${s.id} ${c.field(d).toFixed(2)} m from a kerb`);
      }
      const reach = (Math.hypot(SPOT_SHAPES[s.kind].halfWidth, SPOT_SHAPES[s.kind].halfLength) + 2) / w.radius;
      for (const p of w.spawnPoints) if (Math.acos(Math.min(1, p[0] * s.dir[0] + p[1] * s.dir[1] + p[2] * s.dir[2])) < reach) bad.push(`spawn by ${s.kind} ${s.id}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('stands every piece flush on its ground: the ground under its footprint is its own plane', () => {
    const w = world(seed);
    const c = w.cityGround!;
    let worst = 0;
    for (const s of w.spots.filter((x) => x.landform === c.id)) {
      for (const d of footprint(w, s)) {
        // The plane through the piece's origin square to its up: the radius along d that meets it.
        const r = (s.origin[0] * s.up[0] + s.origin[1] * s.up[1] + s.origin[2] * s.up[2]) / (d[0] * s.up[0] + d[1] * s.up[1] + d[2] * s.up[2]);
        worst = Math.max(worst, Math.abs(w.groundRadius(d) - r));
      }
    }
    expect(worst).toBeLessThan(0.005);
  });
});

describe.each(SEEDS)('the park of seed %i', (seed) => {
  const parts = (w: GameWorld) => {
    const mound = w.landforms.find((l) => l instanceof ParkMound) as ParkMound | undefined;
    return { mound, bowls: (mound?.bowls ?? []) as readonly Bowl[] };
  };

  it('keeps every point of every bowl half a metre or more over the sea', () => {
    const w = world(seed);
    const { mound, bowls } = parts(w);
    if (!mound) return;
    expect(bowls.length).toBeGreaterThanOrEqual(1);
    let lowest = Infinity;
    for (const b of bowls) {
      for (let x = -6; x <= 6; x += 0.25) for (let z = -6; z <= 6; z += 0.25) lowest = Math.min(lowest, w.groundRadius(b.plane.toDir(x, z)));
      // The design itself, whatever the samples hit: the deck less the depth.
      expect(b.level - BOWL_DEPTH - w.waterRadius).toBeGreaterThanOrEqual(PARK.overSea);
    }
    expect(lowest - w.waterRadius).toBeGreaterThanOrEqual(PARK.overSea);
  });

  it('stands the mound clear of the kerbs and the lots, walkable all over, with banks no steeper than PARK.slope', () => {
    const w = world(seed);
    const { mound } = parts(w);
    if (!mound) return;
    const c = w.cityGround!;
    const bad: string[] = [];
    let steepest = 0;
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2;
      // Out from the middle along a bearing: the foot is where the mound meets the street.
      const along = (t: number): Vec3 => mound.plane.toDir(Math.sin(a) * t, Math.cos(a) * (t + mound.half));
      const foot = along(mound.radius + BANK_RUN);
      if (c.field(foot) > -1) bad.push(`foot at ${(a * 57.3).toFixed(0)}° ${c.field(foot).toFixed(2)} m from a kerb`);
      if (w.lotAt(foot, 0)) bad.push(`foot at ${(a * 57.3).toFixed(0)}° on a lot`);
      for (let t = 0; t <= mound.radius + BANK_RUN + 2; t += 0.25) {
        const d = along(t);
        if (!w.walkable(d)) bad.push(`not walkable at ${(a * 57.3).toFixed(0)}° ${t} m`);
        if (t > mound.radius) steepest = Math.max(steepest, Math.abs(w.groundRadius(along(t + 0.25)) - w.groundRadius(d)) / 0.25);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
    expect(steepest).toBeLessThanOrEqual(PARK.slope + 0.02);
  });
});
