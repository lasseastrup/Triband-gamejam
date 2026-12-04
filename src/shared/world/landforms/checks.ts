/**
 * The level-design checks of a terraformed world, pure and cheap enough for unit tests (landforms.test.ts) and the
 * planet page: how far dry ground is from concrete, whether everything poured hangs together from the Loop, what
 * overlaps what, and whether the Loop and the spawns are where they should be. Numbers, not verdicts: the tests hold
 * them to the brief's bounds.
 */
import { normalize, type Vec3 } from '../../math';
import type { GameWorld } from '../GameWorld';
import type { Landform } from './types';

export interface LevelDesign {
  /** Over dry mainland (Fibonacci samples): metres to the nearest poured surface (0 on it). */
  pouredDistance: { samples: number; median: number; p95: number; max: number };
  /** The share of the mainland graded or poured (GameWorld.shapedShare). */
  shapedShare: number;
  /** Landforms reached from the Loop over concrete (each touching the next), and the districts with none reached. */
  reached: number;
  unreachedDistricts: string[];
  /** Pairs of landforms whose poured surfaces overlap where they are not meant to meet (a link's two ends are). */
  overlaps: string[];
  /** Poured points (footprint samples) under the sea or less than 0.3 m above it, per landform kind. */
  wet: Record<string, number>;
  /** Houses (and towers) standing on poured ground or within a metre of it. */
  housesOnConcrete: number;
  /** Spawn points off poured ground. */
  spawnsOff: number;
  /** The Loop: closed, and the gap between its last knot and its first (metres). */
  loop: { closed: boolean; closingGap: number; length: number } | null;
}

/** Samples a landform's poured points (inside its own surface, feather excluded by its edge distance). */
function pouredPoints(lf: Landform, step: number): Vec3[] {
  const out: Vec3[] = [];
  const hit = { d: 0, r: 0, surface: 0, sink: 0 };
  lf.footprint(step, (d) => {
    if (lf.edge(d, hit) && hit.d < 0) out.push(d);
  });
  return out;
}

/** True where `lf` is poured at d (inside its edge). */
function poursAt(lf: Landform, d: Vec3): boolean {
  const hit = { d: 0, r: 0, surface: 0, sink: 0 };
  return lf.edge(d, hit) && hit.d < 0;
}

export function levelDesign(world: GameWorld, samples = 6000): LevelDesign {
  const R = world.radius;
  const lfs = world.landforms;

  // Distance to concrete from dry mainland.
  const dist: number[] = [];
  for (let k = 0; k < samples; k++) {
    const z = 1 - (2 * (k + 0.5)) / samples;
    const a = k * 2.399963229728653;
    const s = Math.sqrt(1 - z * z);
    const d: Vec3 = [s * Math.cos(a), z, s * Math.sin(a)];
    if (!world.isLand(d) || !world.onMainland(d)) continue;
    dist.push(Math.max(0, world.pouredDistance(d, 80)));
  }
  dist.sort((a, b) => a - b);
  const q = (f: number) => (dist.length ? dist[Math.min(dist.length - 1, Math.floor(f * dist.length))] : NaN);

  // Which landforms touch which: a poured point of one inside another. A link meets the Loop and its target.
  const points = lfs.map((lf) => pouredPoints(lf, 0.5));
  const touches = lfs.map(() => new Set<number>());
  for (let a = 0; a < lfs.length; a++) {
    for (let b = 0; b < lfs.length; b++) {
      if (a === b) continue;
      const B = lfs[b];
      const cb = B.centre;
      const cosReach = Math.cos(B.reach);
      for (const p of points[a]) {
        if (p[0] * cb[0] + p[1] * cb[1] + p[2] * cb[2] < cosReach) continue;
        if (poursAt(B, p)) {
          touches[a].add(b);
          touches[b].add(a);
          break;
        }
      }
    }
  }
  // The poured Loop (with a city, world.loop is the closed line and its poured stretch is the landform 'loop'); the
  // city is reached from it where it leaves town.
  const loopIndex = lfs.findIndex((lf) => lf.kind === 'loop');
  const loopLf = loopIndex >= 0 ? lfs[loopIndex] : null;
  const seen = new Set<number>();
  if (loopIndex >= 0) {
    const queue = [loopIndex];
    seen.add(loopIndex);
    while (queue.length) {
      const i = queue.shift()!;
      for (const j of touches[i]) if (!seen.has(j)) seen.add(j), queue.push(j);
    }
  }
  const unreachedDistricts = world.districts
    .filter((d) => !lfs.some((lf, i) => seen.has(i) && lf !== loopLf && lf.district === d.id))
    .map((d) => d.name);

  // Overlaps: any touching pair other than a link or lane and what it starts on, or a link and its own target.
  const overlaps: string[] = [];
  for (let a = 0; a < lfs.length; a++) {
    for (const b of touches[a]) {
      if (b <= a) continue;
      const A = lfs[a];
      const B = lfs[b];
      const meant = (x: Landform, y: Landform) =>
        (x as { joinStart?: Landform | null }).joinStart === y || (x.kind === 'link' && x.name === `Link to ${y.name}`) || (x.kind === 'loop' && y.kind === 'city') ||
        // The park's mound stands on the city, its bowls are dug into the mound's top.
        (x.kind === 'park' && y.kind === 'city') || (x.kind === 'bowl' && y.kind === 'park' && (y as { bowls?: readonly Landform[] }).bowls?.includes(x) === true) ||
        // A park's two pools share the deck between them (park.ts sets them a lip and a deck apart, on one level).
        (x.kind === 'bowl' && y.kind === 'bowl' && lfs.some((p) => p.kind === 'park' && (p as { bowls?: readonly Landform[] }).bowls?.includes(x) === true && (p as { bowls?: readonly Landform[] }).bowls?.includes(y) === true));
      if (!meant(A, B) && !meant(B, A)) overlaps.push(`${A.name} / ${B.name}`);
    }
  }

  // Wet concrete: poured points whose surface is under the sea or barely above it.
  const wet: Record<string, number> = {};
  for (let i = 0; i < lfs.length; i++) {
    let n = 0;
    for (const p of points[i]) if (lfs[i].surface(p) < world.waterRadius + 0.3) n++;
    if (n) wet[lfs[i].kind] = (wet[lfs[i].kind] ?? 0) + n;
  }

  let housesOnConcrete = 0;
  for (const set of world.props.sets) {
    if (set.kind !== 'house' && set.kind !== 'tower') continue;
    for (let i = 0; i < set.count; i++) {
      const d = normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]);
      if (world.pouredDistance(d, 0.8 * set.scales[i] * R + 2) <= 0.8 * set.scales[i] * R + 1) housesOnConcrete++;
    }
  }

  const loop = world.loop;
  let loopInfo: LevelDesign['loop'] = null;
  if (loop) {
    const a = loop.knot(loop.n - 1);
    const b = loop.knot(0);
    loopInfo = { closed: loop.closed, closingGap: Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * R, length: loop.length };
  }

  return {
    pouredDistance: { samples: dist.length, median: q(0.5), p95: q(0.95), max: dist.length ? dist[dist.length - 1] : NaN },
    shapedShare: world.shapedShare,
    reached: seen.size,
    unreachedDistricts,
    overlaps,
    wet,
    housesOnConcrete,
    spawnsOff: world.spawnPoints.filter((p) => !world.nearPoured(p, 0)).length,
    loop: loopInfo,
  };
}
