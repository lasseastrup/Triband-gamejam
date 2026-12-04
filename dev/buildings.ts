import './yard.css';
import './buildings.css';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { loadFBX } from '@engine/render/look.js';
import { App } from '../src/app/App';
import { detectDefaultQuality, type QualityLevel } from '../src/render/quality';
import { collectErrors } from '../src/game/testing';
import { add, cross, normalize, scale, sub, type Vec3 } from '../src/shared/math';
import { buildGameWorld, type GameWorld } from '../src/shared/world';
import { lotAxes, lotContains, lotLocal, lotPoint, lotRow, type Lot, type LotAxes, type LotUse } from '../src/shared/world/lots';
import { PlanetLight } from '../src/world/PlanetLight';
import { PlanetWorld } from '../src/world/PlanetWorld';
import { makePieceTemplates } from '../src/world/spotPieces';
import { Buildings, bakeBuildings, buildingGeometry, prewarmBuildings, worldLots } from '../src/buildings/Buildings';
import { checkRow, finiteMesh } from '../src/buildings/checks';
import { designBuilding, storeysFor } from '../src/buildings/design';
import { roofAt } from '../src/buildings/geometry';
import { worldPlan } from '../src/buildings/city';
import { Dressing } from '../src/dressing/Dressing';
import { LOOKS, lookAt } from './buildings.look';
import { createBuildingMaterial } from '../src/buildings/material';
import { provisionalLots } from '../src/buildings/provisionalLots';

/**
 * The buildings (src/buildings): every use at every height on turntables with a terrace row in front (`?kit`), and a
 * round's real planet with lots round its villages (the default), a free camera, day and night, the orbit, a skater's
 * ride along a street, and `window.__buildings` for tools/smoke/buildings.mjs.
 *
 * TEMPORARY: until the world lays out streets (`world.lots`), the planet's lots are the provisional rows of
 * src/buildings/provisionalLots.ts.
 *
 * Query options: `?seed=<n>` (default 1234), `?quality=low|medium|high`, `?kit`, `?view=street-day|street-night|ride|town|orbit-day|orbit-night`,
 * `?terraform=1|0` (the poured planet on or off, whatever the shared world's TERRAFORM switch says).
 */

const params = new URLSearchParams(location.search);
const errors = collectErrors();
const round = (v: number, k = 1000): number => Math.round(v * k) / k;

declare global {
  interface Window {
    __buildings?: Record<string, unknown> & { ready: boolean; state: () => unknown };
  }
}

/**
 * The lots of a poured planet that stand where no building may: `offBlock`, a footprint point (middle, corners, the
 * middle of each side, 2 cm in) on a carriageway or a pavement, or in another block than the lot's own (the city
 * index puts it more than 5 cm outside its block's outline, which is the back of the pavement); `onPoured`, a
 * footprint point under poured ground other than the city's (the Loop's wild ribbon, a bowl, a lane). The city's own
 * poured ground is under every lot by design.
 */
function groundProblems(world: GameWorld, lots: readonly Lot[], planned: boolean): { offBlock: number; onPoured: number; offBlockIds: number[]; onPouredIds: number[] } {
  const offBlockIds: number[] = [];
  const onPouredIds: number[] = [];
  const others = world.landforms.filter((lf) => lf !== world.cityGround);
  const index = world.cityIndex;
  const hit = { block: -1, edge: -1, distance: Infinity, road: -1, pavement: 0 };
  lots.forEach((l, i) => {
    const ax = lotAxes(l);
    const hw = l.width / 2 - 0.02;
    const hd = l.depth / 2 - 0.02;
    const pts: Vec3[] = [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]].map(([sx, sz]) => normalize(lotPoint(ax, sx * hw, 0, sz * hd)));
    if (others.some((lf) => pts.some((d) => !Number.isNaN(lf.surface(d))))) onPouredIds.push(l.id);
    if (index && world.city) {
      const own = planned ? world.city.lotBlocks[i] : -1;
      if (pts.some((d) => { index.query(d, hit); return hit.block < 0 || hit.distance > 0.05 || (own >= 0 && hit.block !== own); })) offBlockIds.push(l.id);
    }
  });
  return { offBlock: offBlockIds.length, onPoured: onPouredIds.length, offBlockIds: offBlockIds.slice(0, 8), onPouredIds: onPouredIds.slice(0, 8) };
}

function qualityFrom(text: string | null): QualityLevel {
  return text === 'low' || text === 'medium' || text === 'high' ? text : detectDefaultQuality();
}

const SUN_COLOR = new THREE.Color(1, 0.95, 0.88);
const EYE = 1.2;
const RIDE_SPEED = 8;

/** A terrace row as the page sees it: its lots left to right. */
interface Row {
  lots: Lot[];
  axes: LotAxes;
  /** Metres along the row from the first lot's middle to its far end. */
  start: number;
  end: number;
  depth: number;
}

function rowsOf(lots: readonly Lot[]): Row[] {
  const rows: Row[] = [];
  let cur: Lot[] = [];
  const flush = () => {
    if (!cur.length) return;
    const first = cur[0];
    const len = cur.reduce((s, l) => s + l.width, 0);
    rows.push({ lots: cur, axes: lotAxes(first), start: -first.width / 2, end: len - first.width / 2, depth: first.depth });
    cur = [];
  };
  for (const l of lots) {
    if (cur.length && l.sides[0] !== 'joined') flush();
    cur.push(l);
  }
  flush();
  // Longest first; a row of works (strip windows high up, roller doors) after the others of its length.
  const works = (r: Row) => r.lots.filter((l) => l.use === 'works').length / r.lots.length;
  return rows.sort((a, b) => b.lots.length - a.lots.length || works(a) - works(b));
}

// ---- The planet -------------------------------------------------------------------------------------------------

async function planetPage(): Promise<void> {
  const seed = params.get('seed') && Number.isInteger(Number(params.get('seed'))) ? Number(params.get('seed')) >>> 0 : 1234;
  const quality = qualityFrom(params.get('quality'));
  await RAPIER.init();
  // `?terraform=1` (or 0) overrides the shared world's switch (TERRAFORM) for this page.
  const world: GameWorld = buildGameWorld(seed, params.has('terraform') ? { terraform: params.get('terraform') !== '0' } : {});
  // TEMPORARY: the world has no lots yet; rows round the villages stand in for them.
  const fromWorld = worldLots(world);
  const lots = fromWorld.length ? fromWorld : provisionalLots(world, seed);
  // TEMPORARY too: the trees and rocks standing on those lots go (the world will clear its own lots of props).
  if (!fromWorld.length) clearProps(world, lots);
  // The game would prewarm while the round loads: the code runs once here, so the build below runs warm.
  const prewarmMs = prewarmBuildings(world, quality);
  const R = world.radius;
  const templates = makePieceTemplates((await loadFBX('models/Skatepark.fbx')) as THREE.Object3D);
  const pw = new PlanetWorld(RAPIER, world, templates);
  const app = new App(document.getElementById('viewport')!, world.spec.params, quality, { externalWorld: true });
  // Only the open terrain: under the city the poured ground stands instead, all of it built at once here.
  app.showWorld(world.spec.params, world.terrain, world.props, world.city ? world.openTerrainIndices() : undefined);
  if (world.city) pw.ensureCity([0, 1, 0], Infinity, Infinity);
  app.planet.spin.add(pw.visuals);
  const light = new PlanetLight(app.planet, app.scene);
  const baseFov = app.camera.fov;

  let buildings = new Buildings({ world, quality, light: app.planet.uniforms, lots: fromWorld.length ? undefined : lots });
  // The dressing too (the street lamps), unless `?dressing=0`.
  const dressing = params.get('dressing') === '0' ? null : new Dressing({ world, quality, light: app.planet.uniforms });
  if (dressing) {
    pw.visuals.add(dressing.group);
    dressing.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
  }
  pw.visuals.add(buildings.group);
  let colliders = buildings.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
  const firstBuild = { ...buildings.stats.ms };
  const rows = rowsOf(buildings.lots);

  // Draw calls of the buildings' mesh in the main pass and in the shadow pass.
  const calls = { main: 0, shadow: 0, lastMain: 0, lastShadow: 0 };
  const count = (b: Buildings) => {
    const before = b.mesh.onBeforeRender;
    b.mesh.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
      if (camera === app.camera) calls.main++;
      else calls.shadow++;
      before.call(this, renderer, scene, camera, geometry, material, group);
    };
  };
  count(buildings);

  // ---- The camera and the sun -----------------------------------------------------------------------------------
  const cam = {
    mode: 'free' as 'free' | 'street' | 'ride' | 'town' | 'orbit' | 'look',
    /** The look view's eye and target (PM). */
    lookC: [0, 0, 0] as Vec3,
    lookT: [0, 0, 0] as Vec3,
    row: 0,
    target: rows[0] ? normalize(rows[0].lots[0].dir) : world.spawnPoints[0],
    side: rows[0] ? rows[0].lots[0].front : tangent(world.spawnPoints[0]),
    yaw: 0.4,
    pitch: 0.35,
    dist: 34,
    orbitDir: rows[0] ? rows[0].lots[0].dir : world.spawnPoints[0],
    orbitDist: 3.1,
    night: false,
    view: 'free',
    /** Metres along the row (street and ride). */
    along: 0,
  };
  const goRow = (i: number) => {
    if (!rows.length) return;
    cam.row = ((i % rows.length) + rows.length) % rows.length;
    const r = rows[cam.row];
    const mid = r.lots[Math.floor(r.lots.length / 2)];
    cam.target = normalize(mid.dir);
    cam.side = mid.front;
    cam.orbitDir = mid.dir;
    cam.along = r.start - 6;
  };
  goRow(0);
  const view = (name: string) => {
    if (name === 'hidden' || name === 'shown') {
      // The same frame without the buildings (the smoke's before and after).
      buildings.group.visible = name === 'shown';
      return;
    }
    cam.view = name;
    cam.night = name.endsWith('night');
    if (name.startsWith('street')) cam.mode = 'street';
    else if (name === 'ride') cam.mode = 'ride';
    else if (name === 'town') cam.mode = 'town';
    else if (name.startsWith('orbit')) cam.mode = 'orbit';
    else cam.mode = 'free';
    // A street to look down: the row with the most fronts that are not works (roller doors, windows high up), then the
    // most storeys of windows.
    if (cam.mode === 'street' || cam.mode === 'ride' || cam.mode === 'town') {
      const score = (r: Row) => r.lots.reduce((t, l) => t + (l.use === 'works' ? 0 : 10 + l.storeys), 0);
      let best = 0;
      for (let i = 1; i < rows.length; i++) if (score(rows[i]) > score(rows[best])) best = i;
      cam.row = best;
    }
    goRow(cam.row);
    if (cam.mode === 'street') cam.along = rows[cam.row] ? rows[cam.row].start - 3 : 0;
  };
  view(params.get('view') ?? 'free');

  const _q = new THREE.Quaternion();
  const _v = new THREE.Vector3();
  const _t = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const toWorld = (p: Vec3, out: THREE.Vector3) => out.set(p[0], p[1], p[2]).applyMatrix4(pw.visuals.matrixWorld);
  const dirToWorld = (d: Vec3, out: THREE.Vector3) => out.set(d[0], d[1], d[2]).applyQuaternion(app.planet.spin.getWorldQuaternion(_q));

  /** The sun in planet space: high over `at` by day, well under its horizon by night. */
  const sunOver = (at: Vec3, night: boolean, orbit: boolean): Vec3 => {
    const t = tangent(at);
    if (orbit) return normalize(add(scale(at, night ? -0.85 : 0.85), scale(t, 0.5)));
    const el = night ? -0.7 : 0.75;
    return normalize(add(scale(at, Math.sin(el)), scale(t, Math.cos(el))));
  };

  /** A point over the row's street, `side` metres out from the fronts and `up` metres over the ground there. */
  const street = (r: Row, along: number, out: number, up: number): Vec3 => {
    const p = lotPoint(r.axes, along, 0, r.depth / 2 + out);
    const d = normalize(p);
    return scale(d, Math.max(r.lots[0].level, world.groundRadius(d)) + up);
  };

  let time = 0;
  let fps = 0;
  let frames = 0;
  let acc = 0;
  let frameMs = 0;
  let updateMs = 0;
  let nearPM: Vec3 | undefined;
  const debugEl = document.getElementById('debug') as HTMLPreElement;
  const setNear = (near: number, far: number) => {
    const c = app.camera;
    if (c.near !== near || c.far !== far) {
      c.near = near;
      c.far = far;
      c.updateProjectionMatrix();
    }
  };
  app.setCameraRig({
    update: (dt) => {
      const f0 = performance.now();
      time += dt;
      calls.lastMain = calls.main;
      calls.lastShadow = calls.shadow;
      calls.main = calls.shadow = 0;
      pw.visuals.updateMatrixWorld(true);
      const c = app.camera;
      const r = rows[cam.row];
      let at: Vec3 = cam.mode === 'orbit' ? cam.orbitDir : cam.mode === 'look' ? normalize(cam.lookC) : cam.target;
      if ((cam.mode === 'street' || cam.mode === 'ride' || cam.mode === 'town') && r) at = normalize(street(r, (r.start + r.end) / 2, 0, 0));
      const sun = dirToWorld(sunOver(at, cam.night, cam.mode === 'orbit'), _v).normalize();
      app.planet.uniforms.uSunDir.value.copy(sun);
      app.space.setSun(sun, SUN_COLOR, app.params.sunIntensity);
      if (cam.mode === 'orbit') {
        const centre = app.planet.uniforms.uPlanetCenter.value;
        dirToWorld(cam.orbitDir, _v);
        c.position.copy(centre).addScaledVector(_v, cam.orbitDist);
        dirToWorld(tangent(cam.orbitDir), c.up);
        c.lookAt(centre);
        setNear(0.05, 3000);
        app.planet.uniforms.uNearDetail.value.set(1 / R, 0);
        app.planet.setCloudNearFade(0);
        nearPM = undefined;
        light.update(toWorld(scale(cam.orbitDir, R), _t), dirToWorld(cam.orbitDir, _up));
      } else {
        let C: Vec3;
        let T: Vec3;
        if ((cam.mode === 'street' || cam.mode === 'ride') && r) {
          if (cam.mode === 'ride') {
            cam.along += RIDE_SPEED * dt;
            if (cam.along > r.end + 6) cam.along = r.start - 6;
          }
          // The skater's eye: 1.2 m up, 3.5 m out from the fronts, looking down the street and a little at them.
          C = street(r, cam.along, 5, EYE);
          T = street(r, cam.along + 14, -1.5, EYE + 1.8);
        } else if (cam.mode === 'look') {
          C = cam.lookC;
          T = cam.lookT;
        } else if (cam.mode === 'town' && r) {
          const mid = (r.start + r.end) / 2;
          C = street(r, mid - 25, 45, 60);
          T = street(r, mid, -r.depth / 2, 4);
        } else {
          const up = cam.target;
          const e1 = normalize(sub(cam.side, scale(up, dot3(cam.side, up))));
          const e2 = cross(up, e1);
          T = scale(up, world.groundRadius(up) + 4);
          const off = add(scale(add(scale(e1, Math.cos(cam.yaw)), scale(e2, Math.sin(cam.yaw))), Math.cos(cam.pitch)), scale(up, Math.sin(cam.pitch)));
          C = add(T, scale(off, cam.dist));
          const cd = normalize(C);
          const floor = world.groundRadius(cd) + 1.0;
          if (Math.hypot(...C) < floor) C = scale(cd, floor);
        }
        nearPM = T;
        toWorld(C, c.position);
        dirToWorld(normalize(C), c.up);
        c.lookAt(toWorld(T, _t));
        setNear(0.15 / R, 40);
        // The look views see wider: a street and the towers over it.
        const fov = cam.mode === 'look' ? 72 : baseFov;
        if (c.fov !== fov) {
          c.fov = fov;
          c.updateProjectionMatrix();
        }
        app.planet.uniforms.uNearDetail.value.set(1 / R, 1);
        app.planet.setCloudNearFade(18 / R);
        light.update(_t, dirToWorld(normalize(T), _up));
      }
      c.updateMatrixWorld();
      const u0 = performance.now();
      buildings.update(time, app.planet.uniforms.uSunDir.value, nearPM);
      dressing?.update(time, app.planet.uniforms.uSunDir.value, nearPM);
      updateMs += (performance.now() - u0 - updateMs) * 0.1;
      frameMs += (performance.now() - f0 - frameMs) * 0.1;
      acc += dt;
      frames++;
      if (acc > 0.5) {
        fps = frames / acc;
        acc = frames = 0;
        debugEl.textContent = debugText();
      }
    },
  });

  // ---- Input ------------------------------------------------------------------------------------------------------
  const canvas = app.renderer.domElement;
  let drag: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', () => (drag = null));
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag = { x: e.clientX, y: e.clientY };
    if (cam.mode === 'orbit') {
      const t = tangent(cam.orbitDir);
      const b = cross(cam.orbitDir, t);
      cam.orbitDir = normalize(add(cam.orbitDir, add(scale(b, -dx * 0.004), scale(t, dy * 0.004))));
    } else {
      cam.mode = 'free';
      cam.yaw -= dx * 0.006;
      cam.pitch = THREE.MathUtils.clamp(cam.pitch + dy * 0.005, -0.1, 1.45);
    }
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (cam.mode === 'orbit') cam.orbitDist = THREE.MathUtils.clamp(cam.orbitDist * Math.exp(e.deltaY * 0.001), 1.2, 8);
      else cam.dist = THREE.MathUtils.clamp(cam.dist * Math.exp(e.deltaY * 0.001), 3, 160);
    },
    { passive: true },
  );
  window.addEventListener('keydown', (e) => {
    if (e.code === 'BracketRight') goRow(cam.row + 1);
    else if (e.code === 'BracketLeft') goRow(cam.row - 1);
    else if (e.code === 'KeyN') cam.night = !cam.night;
    else if (e.code === 'KeyO') cam.mode = cam.mode === 'orbit' ? 'free' : 'orbit';
    else if (e.code === 'KeyR') view(cam.mode === 'ride' ? 'free' : 'ride');
    else if (e.code === 'KeyT') cam.mode = cam.mode === 'town' ? 'free' : 'town';
    else if (e.code === 'KeyK') location.search = `?kit&seed=${seed}`;
    else if (['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code) && cam.mode === 'free') {
      const up = cam.target;
      const e1 = normalize(sub(cam.side, scale(up, dot3(cam.side, up))));
      const e2 = cross(up, e1);
      const back = add(scale(e1, Math.cos(cam.yaw)), scale(e2, Math.sin(cam.yaw)));
      const right = cross(back, up);
      const step = 3 / R;
      const d = e.code === 'KeyW' ? scale(back, -step) : e.code === 'KeyS' ? scale(back, step) : e.code === 'KeyA' ? scale(right, step) : scale(right, -step);
      cam.target = normalize(add(up, d));
    }
  });

  // ---- What tests see ---------------------------------------------------------------------------------------------
  function debugText(): string {
    const s = buildings.stats;
    return [
      `seed ${seed} · R ${R.toFixed(1)} m · ${quality} · ${fps.toFixed(0)} fps · ${frameMs.toFixed(2)} ms rig`,
      `${cam.mode} · row ${cam.row + 1}/${rows.length} · ${cam.night ? 'night' : 'day'} · provisional lots${fromWorld.length ? ' (no: world.lots)' : ''}`,
      `buildings: ${s.lots} · ${Object.entries(s.byUse).map(([k, v]) => `${k} ${v}`).join(', ')} · ${s.joins} shared walls`,
      `${s.triangles} triangles · ${calls.lastMain} + ${calls.lastShadow} draws · built in ${s.ms.total.toFixed(1)} ms (design ${s.ms.design.toFixed(1)}, mesh ${s.ms.mesh.toFixed(1)}) · prewarm ${prewarmMs.toFixed(1)} ms`,
    ].join('\n');
  }

  function state() {
    const s = buildings.stats;
    return {
      mode: 'planet',
      seed,
      quality,
      radius: round(R),
      fps: round(fps, 10),
      view: cam.view,
      camera: cam.mode,
      night: cam.night,
      provisional: !fromWorld.length,
      /** A poured planet, and its lots that break the ground rules (none wanted): see groundProblems. */
      poured: world.landforms.length > 0,
      ...groundProblems(world, lots, fromWorld.length > 0),
      rows: rows.map((r) => r.lots.length),
      stats: s,
      drawCalls: { main: calls.lastMain, shadow: calls.lastShadow },
      ms: { ...s.ms, first: firstBuild, prewarm: prewarmMs },
      updateMs: round(updateMs, 1e4),
      colliders: colliders.length,
      errors: errors.slice(),
    };
  }

  /** Rays at the drawn shell (a front wall's flat stretch, a roof) against the colliders: how far off they hit. */
  function rays() {
    // The query structures learn of new colliders on a step.
    pw.physics.step();
    const handles = new Set(colliders.map((c) => c.handle));
    const out = { cast: 0, misses: 0, worst: 0, problems: [] as string[] };
    const cast = (from: Vec3, to: Vec3, want: number, what: string) => {
      const dir = normalize(sub(to, from));
      const ray = new RAPIER.Ray({ x: from[0], y: from[1], z: from[2] }, { x: dir[0], y: dir[1], z: dir[2] });
      const hit = pw.physics.castRay(ray, want + 3, true, undefined, undefined, undefined, undefined, (c) => handles.has(c.handle));
      out.cast++;
      if (!hit) {
        out.misses++;
        if (out.problems.length < 10) out.problems.push(`${what}: no hit`);
        return;
      }
      const h = hit as unknown as { timeOfImpact?: number; toi?: number };
      const off = Math.abs((h.timeOfImpact ?? h.toi ?? 0) - want);
      out.worst = Math.max(out.worst, off);
      if (off > 0.05 && out.problems.length < 10) out.problems.push(`${what}: ${off.toFixed(3)} m off`);
    };
    buildings.designs.forEach((d, i) => {
      const lot = buildings.lots[i];
      const axes = lotAxes(lot);
      const t0 = d.tiers[0];
      // The front wall at its left end, over the plinth and clear of doors, signs and balconies.
      const y = 1.5;
      const z = t0.z1;
      cast(lotPoint(axes, t0.x0 + 0.2, y, z + 3), lotPoint(axes, t0.x0 + 0.2, y, z), lotDistance(axes, [t0.x0 + 0.2, y, z + 3], [t0.x0 + 0.2, y, z]), `building ${lot.id} front`);
      // The roof, near the front of the top tier, straight down, unless something solid stands there.
      const top = d.tiers[d.tiers.length - 1];
      const x = (top.x0 + top.x1) / 2 + (top.x1 - top.x0) * 0.2;
      const zr = top.z1 - 1.3;
      const cx = (top.x0 + top.x1) / 2;
      const cz = (top.z0 + top.z1) / 2;
      const blocked = d.details.some((it) => (it.kind === 'chimney' || it.kind === 'bulkhead') && Math.abs(cx + it.u - x) < 1.6 && Math.abs(cz + it.y - zr) < 1.8);
      if (blocked || d.crown) return;
      const yr = d.roof.kind === 'flat' ? top.y1 : roofAt(d, x, zr);
      cast(lotPoint(axes, x, yr + 4, zr), lotPoint(axes, x, yr, zr), 4, `building ${lot.id} roof (${d.roof.kind})`);
    });
    out.worst = round(out.worst, 1e4);
    return out;
  }

  function check() {
    const problems: string[] = [];
    const g = buildings.mesh.geometry;
    for (const name of Object.keys(g.attributes)) {
      const a = g.getAttribute(name).array as ArrayLike<number>;
      for (let i = 0; i < a.length; i++) {
        if (!Number.isFinite(a[i])) {
          problems.push(`${name} has a NaN`);
          break;
        }
      }
    }
    // The same lots again give the same buildings, to the byte.
    const again = bakeBuildings(buildings.lots, quality, fromWorld.length ? worldPlan(world) : null);
    const pos = g.getAttribute('position').array as Float32Array;
    let same = again.mesh.position.length === pos.length;
    for (let i = 0; same && i < pos.length; i++) if (again.mesh.position[i] !== pos[i]) same = false;
    const sameDesigns = JSON.stringify(buildings.lots.map((l, i) => designBuilding(l, buildings.contexts[i]))) === JSON.stringify(buildings.designs);
    // Every shared wall of the planet's rows: covered once.
    const row = checkRow(buildings.lots, quality === 'low' ? 'low' : 'medium');
    return { problems, same, sameDesigns, row, rays: rays() };
  }

  /** 150 lots in rows of six (spread over the planet, not on its ground): triangles and build time against the budget. */
  function budget150(q: QualityLevel = quality) {
    const many = rowsOfSix(150, R);
    const t0 = performance.now();
    const b = new Buildings({ world, quality: q, light: app.planet.uniforms, lots: many });
    const ms = performance.now() - t0;
    const out = { lots: b.stats.lots, triangles: b.stats.triangles, drawCalls: b.stats.drawCalls, ms: round(ms, 100), parts: b.stats.ms, joins: b.stats.joins };
    b.dispose();
    return out;
  }

  /** Builds the planet's buildings again (warm): its build times, for a timing bound measured more than once. */
  function rebuild() {
    for (const col of colliders) pw.physics.removeCollider(col, false);
    buildings.dispose();
    buildings = new Buildings({ world, quality, light: app.planet.uniforms, lots: fromWorld.length ? undefined : lots });
    pw.visuals.add(buildings.group);
    colliders = buildings.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
    count(buildings);
    return buildings.stats.ms;
  }

  window.__buildings = {
    ready: false,
    state,
    check,
    rays,
    rebuild,
    budget150,
    view,
    row: goRow,
    /** A named view of the city (buildings.look.ts LOOKS), by day or night: what it shows, or null if none. */
    look: (name: string, night = false) => {
      if (!world.city) return null;
      const v = lookAt(world.city, name, (d) => world.groundRadius(d), R, world.openGround);
      if (!v) return null;
      cam.night = night;
      cam.view = name;
      if (v.kind === 'orbit') {
        cam.mode = 'orbit';
        cam.orbitDir = v.dir;
        cam.orbitDist = v.dist;
        return name;
      }
      cam.mode = 'look';
      cam.lookC = v.C;
      cam.lookT = v.T;
      return v.what;
    },
    looks: LOOKS,
    /** The look camera at an eye and a target of your own (planet metres), by day or night. */
    eye: (C: Vec3, T: Vec3, night = false) => {
      cam.night = night;
      cam.view = 'eye';
      cam.mode = 'look';
      cam.lookC = C;
      cam.lookT = T;
    },
    /**
     * What a frame of this view costs the GPU: the scene drawn  times in a row, each finished (a one-pixel read)
     * inside the timing; the least and the median, in ms.
     */
    frameMs: (n = 30) => {
      const r = app.renderer;
      const gl = r.getContext();
      const px = new Uint8Array(4);
      const t: number[] = [];
      for (let k = 0; k < n; k++) {
        const t0 = performance.now();
        r.render(app.scene, app.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        t.push(performance.now() - t0);
      }
      t.sort((x, y) => x - y);
      return { least: round(t[0], 100), median: round(t[t.length >> 1], 100) };
    },
    /**
     * What a frame of this view costs: the scene drawn `n` times in a row, each finished (a one-pixel read) inside
     * the timing; the least and the median, in ms.
     */
    gpuFrame: (n = 30) => {
      const r = app.renderer;
      const gl = r.getContext();
      const px = new Uint8Array(4);
      const t: number[] = [];
      for (let k = 0; k < n; k++) {
        const t0 = performance.now();
        r.render(app.scene, app.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        t.push(performance.now() - t0);
      }
      t.sort((x, y) => x - y);
      return { least: round(t[0], 100), median: round(t[t.length >> 1], 100) };
    },
    /** The dressing's numbers (null with ?dressing=0). */
    dressing: () => (dressing ? { stats: dressing.stats } : null),
    /**
     * Pixels the windows light: the frame drawn twice in one go (nothing else moves between), the windows' light off
     * and on; counted where it is clearly brighter and warmer with it.
     */
    windowPixels: () => {
      const r = app.renderer;
      const gl = r.getContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const off = new Uint8Array(w * h * 4);
      const on = new Uint8Array(w * h * 4);
      const u = buildings.uniforms.uWindowGlow;
      const g = u.value;
      u.value = 0;
      r.render(app.scene, app.camera);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, off);
      u.value = g;
      r.render(app.scene, app.camera);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, on);
      let n = 0;
      for (let i = 0; i < on.length; i += 4) {
        const dr = on[i] - off[i];
        if (dr > 30 && dr > on[i + 2] - off[i + 2]) n++;
      }
      return n;
    },
    /** The lit windows' brightness (0: all dark), for the before and after of what they light. Returns the old one. */
    windowGlow: (v?: number) => {
      const u = buildings.uniforms.uWindowGlow;
      const old = u.value;
      if (v !== undefined) u.value = v;
      return old;
    },
    night: (on: boolean) => {
      cam.night = on;
    },
    /** The ride: metres along the current row. */
    along: (m?: number) => {
      if (m !== undefined) cam.along = m;
      return cam.along;
    },
    debug: { app, pw, world, buildings: () => buildings },
  };
  app.start();
  document.getElementById('loading')?.remove();
  let n = 0;
  const wait = () => {
    if (++n > 3 && app.ready) window.__buildings!.ready = true;
    else requestAnimationFrame(wait);
  };
  requestAnimationFrame(wait);
}

/** Takes out the props (trees, rocks, houses) standing on the lots, or within 3 m of them, before anything draws them. */
function clearProps(world: GameWorld, lots: readonly Lot[]): void {
  const frames = lots.map((l) => ({ l, axes: lotAxes(l) }));
  for (const set of world.props.sets) {
    const per: [Float32Array | Uint8Array, number][] = [
      [set.positions, 3],
      [set.ups, 3],
      [set.forwards, 3],
      [set.scales, 1],
      [set.colors, 3],
      [set.colors2, 3],
      [set.variants, 1],
    ];
    let n = 0;
    for (let i = 0; i < set.count; i++) {
      const d = normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]);
      // Off the lots and the street in front of them (8 m: the skater's ride runs 5 m out).
      if (frames.some((f) => lotContains(f.l, f.axes, d, 3) || inStreet(f.l, f.axes, d))) continue;
      if (n !== i) for (const [a, k] of per) a.copyWithin(n * k, i * k, i * k + k);
      n++;
    }
    set.count = n;
  }
}

/** In the street in front of a lot: across its width and 8 m out from its front. */
function inStreet(lot: Lot, axes: LotAxes, dir: Vec3): boolean {
  const q = lotLocal(axes, scale(dir, lot.level), [0, 0, 0]);
  return Math.abs(q[0]) <= lot.width / 2 + 1 && q[2] >= lot.depth / 2 && q[2] <= lot.depth / 2 + 8;
}

/** Metres between two points of a lot's frame once bent (for a ray's expected length). */
function lotDistance(axes: LotAxes, a: Vec3, b: Vec3): number {
  const p = lotPoint(axes, a[0], a[1], a[2]);
  const q = lotPoint(axes, b[0], b[1], b[2]);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** `n` lots in rows of six over a sphere of radius `R`: the budget's planet of buildings. */
function rowsOfSix(n: number, R: number): Lot[] {
  const lots: Lot[] = [];
  const uses: LotUse[] = ['home', 'shop', 'flats', 'works', 'shop', 'home'];
  for (let r = 0; lots.length < n; r++) {
    // Rows spread over the sphere on a spiral, each facing along its own tangent.
    const t = (r + 0.5) / Math.ceil(n / 6);
    const z = 1 - 2 * t;
    const a = r * 2.399963;
    const dir = normalize([Math.sqrt(1 - z * z) * Math.cos(a), z, Math.sqrt(1 - z * z) * Math.sin(a)]);
    const front = normalize(cross(dir, Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const widths = uses.map((_, i) => 7 + ((i * 3 + r) % 5));
    const row = lotRow({
      frame: { dir, front, radius: R },
      start: -widths.reduce((t, w) => t + w, 0) / 2,
      lots: uses.map((use, i) => ({ width: widths[i], depth: 11, level: R, use, storeys: storeysFor({ use, storeys: [2, 3, 5, 1, 3, 2][(i + r) % 6] }) })),
      district: r % 6,
      firstId: lots.length,
      seed: 4000 + r,
      ends: ['street', 'yard'],
    });
    lots.push(...row.slice(0, n - lots.length));
  }
  return lots;
}

// ---- The kit ----------------------------------------------------------------------------------------------------

interface Entry {
  name: string;
  group: THREE.Group;
  top: THREE.Vector3;
  triangles: number;
  nan: boolean;
  label: HTMLDivElement;
  spin: boolean;
}

/** The kit's lots stand on a big sphere, so up and night work as on the planet. */
const KIT_R = 1000;

async function kitPage(): Promise<void> {
  document.body.classList.add('kit');
  const quality = qualityFrom(params.get('quality'));
  const host = document.getElementById('viewport')!;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 900);
  const { material, uniforms: u } = createBuildingMaterial();
  const ground = new THREE.Mesh(new THREE.CircleGeometry(170, 64).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x7fa35a }));
  const sky = new THREE.HemisphereLight(0xbfd8ff, 0x4a5a3a, 1.6);
  const sunLight = new THREE.DirectionalLight(0xfff1dc, 2.2);
  scene.add(ground, sky, sunLight);

  const specs: { use: LotUse; storeys: number }[] = [];
  const counts: [LotUse, number[]][] = [
    ['home', [1, 2]],
    ['shop', [1, 2, 3, 4]],
    ['flats', [3, 4, 5, 6]],
    ['works', [1, 2]],
    ['landmark', [9, 12]],
  ];
  for (const [use, list] of counts) for (const storeys of list) specs.push({ use, storeys });
  const labels = document.getElementById('labels')!;
  const entries: Entry[] = [];
  const at: Vec3 = [0, 1, 0];
  const add1 = (name: string, lots: Lot[], x: number, z: number, spin: boolean) => {
    const baked = bakeBuildings(lots, quality === 'low' ? 'low' : 'medium');
    const mesh = new THREE.Mesh(buildingGeometry(baked.mesh), material);
    mesh.position.set(0, -KIT_R, 0);
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.add(mesh);
    scene.add(group);
    const label = document.createElement('div');
    label.className = 'tag';
    label.textContent = name;
    labels.appendChild(label);
    const h = Math.max(...baked.designs.map((d) => d.height));
    entries.push({ name, group, top: new THREE.Vector3(x, h + 1, z), triangles: baked.mesh.index.length / 3, nan: !finiteMesh(baked.mesh), label, spin });
  };
  const cols = 5;
  const step = 26;
  specs.forEach((s, i) => {
    const gx = ((i % cols) - (cols - 1) / 2) * step;
    const gz = (Math.floor(i / cols) - 1.5) * step - 10;
    const big = s.use === 'landmark';
    const lot: Lot = {
      id: i,
      district: i % 6,
      dir: at,
      level: KIT_R,
      front: [0, 0, 1],
      width: big ? 14 : s.use === 'flats' || s.use === 'works' ? 11 : 8.5,
      depth: big ? 16 : 11,
      storeys: s.storeys,
      use: s.use,
      // Every other one on a corner (a second front on its left), the rest with yards round them.
      sides: i % 2 ? ['street', 'yard', 'yard'] : ['yard', 'yard', 'yard'],
      seed: 500 + i * 13,
    };
    add1(`${s.use} ${s.storeys}`, [lot], gx, gz, true);
  });
  // A terrace row of six in front: shop, homes, flats, a works, wall to wall.
  const row = lotRow({
    // The first lot's middle on `at`, as the page places it.
    frame: { dir: at, front: [0, 0, 1], radius: KIT_R },
    start: -4,
    frontZ: 5.5,
    lots: (
      [
        [8, 'shop', 3],
        [7.5, 'home', 2],
        [7, 'home', 1],
        [11, 'flats', 5],
        [9, 'shop', 1],
        [12, 'works', 1],
      ] as [number, LotUse, number][]
    ).map(([width, use, storeys]) => ({ width, depth: 11, level: KIT_R, use, storeys })),
    district: 3,
    firstId: 100,
    seed: 77,
    ends: ['street', 'yard'],
  });
  add1('a terrace row of six', row, -26, 72, false);
  const rowCheck = checkRow(row, quality === 'low' ? 'low' : 'medium');

  let night = params.get('view') === 'night';
  let focus = -1;
  let spin = 0.5;
  let drag: number | null = null;
  const setLight = () => {
    const dir = night ? new THREE.Vector3(0.3, -0.6, 0.25).normalize() : new THREE.Vector3(0.45, 0.8, 0.4).normalize();
    u.uSunDir.value.copy(dir);
    sunLight.position.copy(dir);
    sunLight.intensity = night ? 0 : 2.2;
    sky.intensity = night ? 0.12 : 1.6;
    scene.background = new THREE.Color(night ? 0x0b0d1c : 0x9cc4e4);
  };
  setLight();
  const resize = () => {
    renderer.setSize(host.clientWidth, host.clientHeight);
    camera.aspect = host.clientWidth / host.clientHeight;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyN') {
      night = !night;
      setLight();
    } else if (e.code === 'KeyP') location.search = '';
    else if (e.code === 'BracketRight') focus = ((focus + 2) % (entries.length + 1)) - 1;
    else if (e.code === 'BracketLeft') focus = focus <= -1 ? entries.length - 1 : focus - 1;
  });
  renderer.domElement.addEventListener('pointerdown', (e) => (drag = e.clientX));
  window.addEventListener('pointerup', () => (drag = null));
  window.addEventListener('pointermove', (e) => {
    if (drag === null) return;
    spin += (e.clientX - drag) * 0.01;
    drag = e.clientX;
  });

  const p = new THREE.Vector3();
  let last = performance.now();
  let turning = !params.has('still');
  renderer.setAnimationLoop((t) => {
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    if (turning) spin += dt * 0.25;
    for (const e of entries) if (e.spin) e.group.rotation.y = spin;
    if (focus < 0) {
      camera.position.set(0, 70, 190);
      camera.lookAt(0, 4, 12);
    } else {
      const e = entries[focus];
      const h = Math.max(6, e.top.y);
      const wide = e.spin ? 1 : 2.4;
      camera.position.set(e.top.x + (e.spin ? 0 : 26), h * 0.5 + 2, e.top.z + (h * 1.3 + 10) * wide);
      camera.lookAt(e.top.x + (e.spin ? 0 : 26), h * 0.35, e.top.z);
    }
    camera.updateMatrixWorld();
    renderer.render(scene, camera);
    for (const e of entries) {
      p.copy(e.top).project(camera);
      const show = p.z < 1 && (focus < 0 || entries[focus] === e);
      e.label.style.display = show ? '' : 'none';
      e.label.style.left = `${((p.x + 1) / 2) * host.clientWidth}px`;
      e.label.style.top = `${((1 - p.y) / 2) * host.clientHeight - 22}px`;
    }
  });

  window.__buildings = {
    ready: true,
    state: () => ({
      mode: 'kit',
      night,
      focus,
      kinds: entries.map((e) => ({ name: e.name, triangles: e.triangles, nan: e.nan })),
      row: rowCheck,
      errors: errors.slice(),
    }),
    night: (on: boolean) => {
      night = on;
      setLight();
    },
    focus: (i: number) => {
      focus = i;
    },
    /** Stops (or starts) the turntables, at an angle. */
    still: (angle?: number) => {
      turning = angle === undefined;
      if (angle !== undefined) spin = angle;
    },
    names: () => entries.map((e) => e.name),
  };
  document.getElementById('loading')?.remove();
}

function tangent(d: Vec3): Vec3 {
  return normalize(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
}
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

(params.has('kit') ? kitPage() : planetPage()).catch((err) => {
  errors.push(String(err?.stack ?? err));
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = `The buildings failed to load: ${err?.message ?? err}`;
});
