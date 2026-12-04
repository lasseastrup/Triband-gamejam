import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { arcMetres, length, normalize, type Vec3 } from '../shared/math';
import { buildGameWorld, type GameWorld } from '../shared/world';
import { Dressing, bakeItems, itemsToDraw } from './Dressing';
import { DRESSING_KINDS, KIND_INFO, RAIL_CLEAR, SPAWN_CLEAR, SPAWN_RUN, SPAWN_RUN_HALF, inSpotLane, layoutDressing, padDistance, type DressingItem } from './layout';
import { template } from './models';
import { BAND, PARK_FREE, QUAY_CLEAR, TRUNK_MOUTH } from './open';
import { newHit } from '../shared/world/city/sphere';

const hit = newHit();

/** Each planet says which it is: the classic one (no landforms) or the poured one (terraformed), whatever the switch. */
const PLANETS: { seed: number; poured: boolean }[] = [
  { seed: 1234, poured: false },
  { seed: 7, poured: false },
  { seed: 99, poured: false },
  { seed: 1234, poured: true },
  { seed: 22, poured: true },
  { seed: 52, poured: true },
];
const nameOf = (p: { seed: number; poured: boolean }) => `${p.poured ? 'poured' : 'classic'} planet ${p.seed}`;
const worlds = new Map<string, GameWorld>(PLANETS.map((p) => [nameOf(p), buildGameWorld(p.seed, { terraform: p.poured })]));
const classic1234 = () => worlds.get('classic planet 1234')!;

/** The points of an item the rules are checked at: its foot, or for bunting the string's ground track. */
function checkPoints(it: DressingItem): { p: Vec3; r: number }[] {
  if (it.kind !== 'bunting' || !it.to) return [{ p: it.pos, r: it.radius }];
  const out: { p: Vec3; r: number }[] = [];
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    out.push({ p: [it.pos[0] * (1 - t) + it.to[0] * t, it.pos[1] * (1 - t) + it.to[1] * t, it.pos[2] * (1 - t) + it.to[2] * t], r: 0.2 });
  }
  return out;
}

/** Where the city's own furniture says it stands (open.ts). */
const CITY_AT = /^(middle|square|pocket|park|bigPlaza|market|plaza|quay|median) [0-9]+$/;

describe('the dressing layout', () => {
  for (const planet of PLANETS) {
    const { seed, poured } = planet;
    const name = nameOf(planet);
    const world = worlds.get(name)!;
    const layout = layoutDressing(world, seed);
    const R = world.radius;

    it(`${name}: is laid out, the same every time`, () => {
      const byKind: Record<string, number> = {};
      for (const it of layout.items) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;
      console.log(`seed ${seed}: ${layout.items.length} items in ${layout.ms.toFixed(1)} ms ${JSON.stringify(byKind)}`);
      expect(layoutDressing(world, seed).items).toEqual(layout.items);
      expect(world.landforms.length > 0).toBe(poured);
      if (poured) return;
      // A classic planet: its villages, their shops and flags, the monument, masts round the spots.
      expect(layout.items.length).toBeGreaterThan(100);
      expect(byKind.monument).toBe(1);
      expect(byKind.shop).toBeGreaterThanOrEqual(1);
      expect(byKind.floodlight).toBeGreaterThan(10);
      expect(byKind.bunting).toBeGreaterThan(3);
    });

    if (poured) {
      it(`${name}: a city planet: no village, no monument; masts round its bowls and along the wild Loop; nothing on a lot`, () => {
        // The city replaces the villages and its landmark the monument: nothing laid out assumes either.
        expect(world.city).not.toBeNull();
        expect(world.villages.length).toBe(0);
        expect(layout.monument).toBeNull();
        expect(layout.items.filter((it) => it.kind === 'monument' || it.at.startsWith('village')).length).toBe(0);
        // Every bowl gets masts (floodlights and flags) round its rim.
        for (const lf of world.landforms.filter((l) => l.kind === 'bowl')) {
          // A bowl dug into the park's mound is lit by the park's floodlights (open.ts), the wild ones by their own.
          const park = world.openGround.find((o) => o.kind === 'park' && arcMetres(o.centre, lf.centre, R) < o.radius + 2);
          const masts = layout.items.filter((it) => (it.at === `bowl ${lf.id}` || (park && it.at === `park ${park.id}`)) && (it.kind === 'floodlight' || it.kind === 'flagpole'));
          expect(masts.length, `bowl ${lf.id}`).toBeGreaterThanOrEqual(2);
        }
        // Masts along the Loop only beside its wild knots (from loopTown on), at least one per 80 m of wild Loop.
        const loop = world.loop!;
        const wild = loop.s[loop.n - 1] - loop.s[world.loopTown];
        const masts = layout.items.filter((it) => it.at === 'loop');
        expect(masts.length).toBeGreaterThanOrEqual(Math.floor(wild / 80));
        for (const m of masts) {
          const d = normalize(m.pos);
          let best = 0;
          let near = Infinity;
          for (let i = 0; i < loop.n; i++) {
            const a = arcMetres(d, loop.pointAt(i, 0), R);
            if (a < near) {
              near = a;
              best = i;
            }
          }
          expect(best, `loop mast ${m.id}`).toBeGreaterThanOrEqual(world.loopTown);
        }
        // Nothing on a lot (the poured streets, kerbs and squares are checked with the rest of the poured ground).
        for (const it of layout.items) {
          for (const { p, r } of checkPoints(it)) expect(world.lotAt(normalize(p), r), `${it.kind} ${it.id} (${it.at}) on a lot`).toBeNull();
        }
      });

      it(`${name}: a city planet's streets are lit, its squares furnished round an empty middle, its park free in the middle, its quay clear of the edge, its medians planted`, () => {
        const plan = world.city!;
        const index = world.cityIndex!;
        const at = (prefix: string) => layout.items.filter((it) => it.at.startsWith(prefix + ' '));
        const inside = (block: number, it: DressingItem) => -index.distanceTo(block, normalize(it.pos));
        // Lamps: about one for every 40 m of road (both sides counted), and on every class of road the plan has.
        const lamps = layout.items.filter((it) => it.kind === 'streetLamp' || it.kind === 'wallLamp');
        const roadMetres = plan.roads.reduce((t, r) => t + r.length, 0);
        expect(lamps.length, `${lamps.length} lamps for ${roadMetres.toFixed(0)} m of road`).toBeGreaterThan(roadMetres / 40);
        // Squares: furniture in the band only (the middle empty for the pieces), clear of the mouths; most have some.
        let furnished = 0;
        const squares = world.openGround.filter((og) => og.kind === 'square' || og.kind === 'pocket' || og.kind === 'middle' || og.kind === 'bigPlaza' || og.kind === 'plaza');
        for (const og of squares) {
          const mine = at(`${og.kind} ${og.id}`.split(' ')[0]).filter((it) => it.at === `${og.kind} ${og.id}`);
          if (mine.length) furnished++;
          for (const it of mine) {
            const d = inside(og.block, it);
            expect(d, `${it.kind} ${it.id} (${it.at}) outside its square`).toBeGreaterThanOrEqual(it.radius - 0.05);
            expect(d + it.radius, `${it.kind} ${it.id} (${it.at}) out of the band`).toBeLessThanOrEqual(BAND + 0.05);
          }
          // Nothing of any kind further in than the band.
          for (const it of layout.items) {
            if (arcMetres(normalize(it.pos), og.centre, R) > og.radius + BAND + 2) continue;
            if (index.query(normalize(it.pos), hit), hit.block !== og.block) continue;
            expect(inside(og.block, it) - it.radius, `${it.kind} ${it.id} (${it.at}) in the middle of ${og.kind} ${og.id}`).toBeLessThanOrEqual(BAND + 0.05);
          }
        }
        if (squares.length) expect(furnished, `${furnished} of ${squares.length} squares furnished`).toBeGreaterThanOrEqual(squares.length / 2);
        // The park: nothing on its mound (which stands wherever the park's irregular cell had room for it, park.ts),
        // or, with no mound, nothing in its middle two thirds; trees round it.
        const mound = world.landforms.find((l) => l.kind === 'park');
        const edge = { d: 0, r: 0, slope: 0, dip: 0, surface: 0, sink: 0 };
        for (const og of world.openGround.filter((o) => o.kind === 'park')) {
          const b = normalize([og.centre[1] * og.axis[2] - og.centre[2] * og.axis[1], og.centre[2] * og.axis[0] - og.centre[0] * og.axis[2], og.centre[0] * og.axis[1] - og.centre[1] * og.axis[0]]);
          for (const it of layout.items) {
            const d = normalize(it.pos);
            if (arcMetres(d, og.centre, R) > Math.max(og.length, og.width)) continue;
            const u = ((d[0] - og.centre[0]) * og.axis[0] + (d[1] - og.centre[1]) * og.axis[1] + (d[2] - og.centre[2]) * og.axis[2]) * R;
            const v = ((d[0] - og.centre[0]) * b[0] + (d[1] - og.centre[1]) * b[1] + (d[2] - og.centre[2]) * b[2]) * R;
            const e = (u / (og.length / 2)) ** 2 + (v / (og.width / 2)) ** 2;
            if (!mound) expect(e, `${it.kind} ${it.id} (${it.at}) in the park's middle`).toBeGreaterThanOrEqual(PARK_FREE * PARK_FREE - 1e-6);
            // Its footprint wholly off the mound and its banks.
            else if (mound.edge(d, edge as never)) expect(edge.d, `${it.kind} ${it.id} (${it.at}) on the park's mound`).toBeGreaterThanOrEqual(it.radius - 1e-6);
          }
          expect(at(`park`).filter((it) => it.at === `park ${og.id}` && it.kind === 'tree').length, `trees in park ${og.id}`).toBeGreaterThanOrEqual(3);
        }
        // The quay: every solid thing QUAY_CLEAR and more from the water's edge (land, above the sea, all round it).
        for (const it of layout.items.filter((x) => x.at.startsWith('quay ') && KIND_INFO[x.kind].solid)) {
          const d = normalize(it.pos);
          const t = normalize([d[1], -d[0], 0].map((v, i) => v + (i === 2 ? 1e-9 : 0)) as Vec3);
          const s = normalize([d[1] * t[2] - d[2] * t[1], d[2] * t[0] - d[0] * t[2], d[0] * t[1] - d[1] * t[0]]);
          for (let k = 0; k < 12; k++) {
            const a = (k / 12) * Math.PI * 2;
            const m = (it.radius + QUAY_CLEAR - 0.05) / R;
            const q = normalize([d[0] + (t[0] * Math.cos(a) + s[0] * Math.sin(a)) * m, d[1] + (t[1] * Math.cos(a) + s[1] * Math.sin(a)) * m, d[2] + (t[2] * Math.cos(a) + s[2] * Math.sin(a)) * m]);
            expect(world.isLand(q) && world.groundRadius(q) > world.waterRadius, `${it.kind} ${it.id} (${it.at}) within ${QUAY_CLEAR} m of the water`).toBe(true);
          }
        }
        // Medians: planted, and no trunk within TRUNK_MOUTH of a junction's mouth.
        const medians = plan.roads.filter((r) => plan.classes[r.cls].median > 0);
        if (medians.length) expect(at('median').filter((it) => it.kind === 'shrub').length).toBeGreaterThan(0);
        for (const it of at('median').filter((x) => x.kind === 'tree')) {
          for (const j of plan.junctions) {
            let w = 0;
            for (const a of j.arms) w = Math.max(w, plan.classes[plan.roads[a.road].cls].carriageway / 2 + plan.classes[plan.roads[a.road].cls].pavement);
            expect(arcMetres(j.dir, normalize(it.pos), R) - w - it.radius, `tree ${it.id} by junction ${j.id}`).toBeGreaterThanOrEqual(TRUNK_MOUTH - 0.05);
          }
        }
      });
    }

    it(`${name}: nothing in a lane, near a rail, on a spawn point or in the sea`, () => {
      for (const it of layout.items) {
        expect([...it.pos, ...it.up, ...it.forward, it.scale].every(Number.isFinite)).toBe(true);
        expect(Math.abs(length(it.up) - 1)).toBeLessThan(1e-6);
        expect(Math.abs(length(it.forward) - 1)).toBeLessThan(1e-6);
        for (const { p, r } of checkPoints(it)) {
          const dir = normalize(p);
          for (const spot of world.spots) {
            if (arcMetres(spot.dir, dir, R) > 40) continue;
            if (inSpotLane(spot, p, r)) throw new Error(`${it.kind} ${it.id} (${it.at}) stands in the lane of spot ${spot.id} (${spot.kind})`);
            expect(padDistance(spot, p)).toBeGreaterThanOrEqual(RAIL_CLEAR + r - 1e-6);
          }
          for (const sp of world.spawnPoints) expect(arcMetres(sp, dir, R)).toBeGreaterThanOrEqual(r + SPAWN_CLEAR - 1e-6);
          expect(world.isLand(dir)).toBe(true);
          expect(world.groundRadius(dir)).toBeGreaterThan(world.waterRadius);
        }
      }
    });

    it(`${name}: items stand on the ground and do not overlap`, () => {
      const footed = layout.items.filter((it) => it.kind !== 'bunting' && it.kind !== 'wallBoard');
      for (const it of footed) {
        const g = world.groundRadius(normalize(it.pos));
        // Seated at the lowest ground under the footprint: at or a little under the ground at its middle.
        expect(length(it.pos)).toBeLessThanOrEqual(g + 1e-6);
        expect(length(it.pos)).toBeGreaterThan(g - 1.1);
      }
      for (let i = 0; i < footed.length; i++) {
        for (let j = i + 1; j < footed.length; j++) {
          const a = footed[i];
          const b = footed[j];
          expect(arcMetres(normalize(a.pos), normalize(b.pos), R)).toBeGreaterThan(a.radius + b.radius);
        }
      }
    });

    if (poured) {
      it(`${name}: nothing on poured ground, near a landform's rail, or in a spawn point's run; furniture by the plazas and bowls`, () => {
        const field = world.field!;
        const rails = world.landforms.filter((lf) => lf !== world.cityGround).flatMap((lf) => lf.rails.flatMap((r) => r.points));
        const others = world.landforms.filter((lf) => lf !== world.cityGround);
        const city = world.cityGround;
        const runs = world.spawnHeadings.flatMap((h, i) => {
          const d = normalize(world.spawnPoints[i]);
          const out: Vec3[] = [];
          for (let m = 0; m <= SPAWN_RUN; m += 1) out.push(normalize([d[0] * Math.cos(m / R) + h[0] * Math.sin(m / R), d[1] * Math.cos(m / R) + h[1] * Math.sin(m / R), d[2] * Math.cos(m / R) + h[2] * Math.sin(m / R)]));
          return out;
        });
        for (const it of layout.items) {
          for (const { p, r } of checkPoints(it)) {
            const dir = normalize(p);
            if (city && (it.kind === 'streetLamp' || it.kind === 'wallLamp' || CITY_AT.test(it.at))) {
              // The city's own things stand on its own ground: a street lamp on a pavement, furniture on the open
              // ground and the medians. No other poured ground, no lot, and a solid footprint a metre and more from the
              // kerb (a wall lamp hangs, not solid; a low plant only keeps off the carriageway).
              for (const lf of others) expect(Number.isNaN(lf.surface(dir)), `${it.kind} ${it.id} (${it.at}) on ${lf.kind}`).toBe(true);
              if (!KIND_INFO[it.kind].solid && it.kind !== 'wallLamp') expect(city.field(dir), `${it.kind} ${it.id} (${it.at}) on a carriageway`).toBeLessThan(0);
              if (KIND_INFO[it.kind].solid) {
                expect(city.field(dir), `${it.kind} ${it.id} (${it.at}) kerb`).toBeLessThanOrEqual(-(1 + r) + 1e-3);
                expect(world.lotAt(dir, r), `${it.kind} ${it.id} (${it.at}) on a lot`).toBeNull();
              }
              continue;
            }
            expect(Number.isNaN(field.surface(dir)), `${it.kind} ${it.id} (${it.at}) on poured ground`).toBe(true);
            for (const q of rails) if (KIND_INFO[it.kind].solid) expect(arcMetres(dir, normalize(q), R) - r).toBeGreaterThanOrEqual(RAIL_CLEAR - 1e-6);
            for (const q of runs) expect(arcMetres(dir, q, R) - r, `${it.kind} ${it.id} (${it.at}) in a spawn run`).toBeGreaterThanOrEqual(SPAWN_RUN_HALF - 0.6);
          }
        }
        // Where the world has plazas and bowls, people sit by them.
        const by = (kind: string) => layout.items.filter((it) => it.at.startsWith(kind + ' ') && ['bench', 'planter', 'bleachers', 'vending', 'shop'].includes(it.kind)).length;
        const plazas = world.landforms.filter((lf) => lf.kind === 'plaza').length;
        const bowls = world.landforms.filter((lf) => lf.kind === 'bowl').length;
        console.log(`${name}: ${plazas} plazas with ${by('plaza')} pieces of furniture, ${bowls} bowls with ${by('bowl')}`);
        if (plazas) expect(by('plaza')).toBeGreaterThanOrEqual(plazas);
        if (bowls) expect(by('bowl')).toBeGreaterThanOrEqual(bowls);
      });
    }

    it(`${name}: low quality draws about half, and every solid`, () => {
      const low = itemsToDraw(layout.items, 'low');
      const kept = layout.items.filter((it) => !KIND_INFO[it.kind].detail).length;
      expect(low.length).toBeLessThanOrEqual(Math.max(Math.ceil(layout.items.length / 2), kept));
      for (const it of layout.items) if (KIND_INFO[it.kind].solid) expect(low).toContain(it);
      expect(itemsToDraw(layout.items, 'medium').length).toBe(layout.items.length);
    });
  }

  it('keeps off what keepClear forbids (classic planet 1234)', () => {
    const world = classic1234();
    // Forbid one half of the planet.
    const layout = layoutDressing(world, 1234, { keepClear: (pm, r) => pm[0] > -r });
    expect(layout.items.length).toBeGreaterThan(20);
    for (const it of layout.items) {
      if (it.kind === 'bunting') continue;
      expect(it.pos[0]).toBeLessThan(0);
    }
  });

  it('bunting hangs between two poles, or from a pole to a post on a shop roof', () => {
    for (const planet of PLANETS) {
      const seed = planet.seed;
      const world = worlds.get(nameOf(planet))!;
      const layout = layoutDressing(world, seed);
      const poles = layout.items.filter((it) => it.kind === 'floodlight' || it.kind === 'flagpole');
      const shops = layout.items.filter((it) => it.kind === 'shop');
      // A shop's posts stand at its roof's front corners: within 3.5 m of its foot.
      const onShop = (p: readonly number[]) => shops.some((sh) => Math.hypot(p[0] - sh.pos[0], p[1] - sh.pos[1], p[2] - sh.pos[2]) < 3.5);
      for (const b of layout.items.filter((it) => it.kind === 'bunting')) {
        expect(poles.some((p) => p.pos === b.pos)).toBe(true);
        expect(poles.some((p) => p.pos === b.to) || onShop(b.to!)).toBe(true);
      }
      // Every village with room for its flags is strung: at least two strings, round its flags or to its shop. A city
      // planet has no villages (its squares come with the city's own dressing).
      if (planet.poured) continue;
      for (let v = 0; v < world.villages.length; v++) {
        const here = layout.items.filter((it) => it.at === `village ${v}`);
        if (here.filter((it) => it.kind === 'flagpole').length < 2) continue;
        expect(here.filter((it) => it.kind === 'bunting').length, `${nameOf(planet)} village ${v}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

});

describe('the dressing models', () => {
  it('every kind and variant builds, without a NaN', () => {
    for (const kind of DRESSING_KINDS) {
      for (let v = 0; v < KIND_INFO[kind].variants; v++) {
        const t = template(kind, v);
        if (kind !== 'bunting') expect(t.solid.pos.length).toBeGreaterThan(0);
        for (const part of [t.solid, t.cloth]) {
          if (!part) continue;
          expect(part.pos.every(Number.isFinite)).toBe(true);
          expect(part.nor.every(Number.isFinite)).toBe(true);
          expect(part.shade.every(Number.isFinite)).toBe(true);
        }
        if (KIND_INFO[kind].solid) expect(t.colliders.length).toBeGreaterThan(0);
      }
    }
  });

  it('bakes a planet with no NaN, inside the triangle budget (classic and poured planet 1234)', () => {
    for (const world of [classic1234(), worlds.get('poured planet 1234')!]) {
      const layout = layoutDressing(world, 1234);
      const t0 = performance.now();
      const baked = bakeItems(layout.items, world);
      const ms = performance.now() - t0;
      const tris = (['solid', 'cloth', 'glow'] as const).map((k) => baked[k].getAttribute('position').count / 3);
      console.log(`bake: ${tris.join(' + ')} triangles in ${ms.toFixed(1)} ms`);
      expect(tris[0] + tris[1] + tris[2]).toBeLessThan(90000);
      for (const k of ['solid', 'cloth', 'glow'] as const) {
        const a = baked[k].getAttribute('position').array as Float32Array;
        expect(a.every(Number.isFinite)).toBe(true);
      }
    }
  });

  it('point lights follow the nearest lamps at night: a fixed number, faded in and out, dark by day (classic planet 1234)', () => {
    const world = classic1234();
    const d = new Dressing({ world, quality: 'medium' });
    const lights = () => d.lights.map((l) => l.intensity);
    expect(d.lights.length).toBe(3);
    expect(new Dressing({ world, quality: 'low' }).lights.length).toBe(1);
    const mast = d.layout.items.find((it) => it.kind === 'floodlight')!;
    const up = normalize(mast.pos);
    const near: Vec3 = [mast.pos[0] + up[0], mast.pos[1] + up[1], mast.pos[2] + up[2]];
    const night = new THREE.Vector3(-up[0], -up[1], -up[2]);
    const day = new THREE.Vector3(up[0], up[1], up[2]);
    d.group.updateMatrixWorld();
    // At night: they fade in (not on at once), then hold.
    d.update(10, night, near);
    d.update(10.1, night, near);
    const early = Math.max(...lights());
    for (let t = 10.2; t <= 12; t += 0.1) d.update(t, night, near);
    const full = Math.max(...lights());
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(full * 0.5);
    expect(d.lights.some((l) => l.position.distanceTo(new THREE.Vector3(...mast.pos)) < 12)).toBe(true);
    // By day: none, however near.
    d.update(12, day, near);
    expect(Math.max(...lights())).toBe(0);
    // Riding away at 8 m/s, past other lamps and out of reach of all: each light changes smoothly (no pops), they end
    // dark, and they stay in the scene.
    for (let t = 12.1; t <= 14; t += 0.1) d.update(t, night, near);
    const side = new THREE.Vector3(...up).cross(new THREE.Vector3(0, 1, 0)).normalize();
    let prev = lights();
    let jump = 0;
    for (let i = 1; i <= 400; i++) {
      const x = i * 0.8;
      const p: Vec3 = [near[0] + side.x * x, near[1] + side.y * x, near[2] + side.z * x];
      // Over the curve of the planet: back onto its sphere.
      const k = length(near) / length(p);
      d.update(14 + i * 0.1, night, [p[0] * k, p[1] * k, p[2] * k]);
      const now = lights();
      for (let j = 0; j < now.length; j++) jump = Math.max(jump, Math.abs(now[j] - prev[j]));
      prev = now;
    }
    expect(jump).toBeLessThan(full * 0.2);
    // Then no lamp near at all: off.
    for (let t = 60; t <= 62; t += 0.1) d.update(t, night, undefined);
    expect(Math.max(...lights())).toBe(0);
    expect(d.group.children.filter((c) => (c as THREE.PointLight).isPointLight).length).toBe(3);
    d.dispose();
  });
});
