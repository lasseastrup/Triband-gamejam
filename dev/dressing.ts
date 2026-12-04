import './yard.css';
import './dressing.css';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { loadFBX, toonGradient } from '@engine/render/look.js';
import { App } from '../src/app/App';
import { detectDefaultQuality, type QualityLevel } from '../src/render/quality';
import { collectErrors } from '../src/game/testing';
import { add, arcMetres, cross, length, normalize, scale, type Vec3 } from '../src/shared/math';
import { buildGameWorld, spotAxes, type GameWorld } from '../src/shared/world';
import { PlanetLight } from '../src/world/PlanetLight';
import { PlanetWorld } from '../src/world/PlanetWorld';
import { makePieceTemplates } from '../src/world/spotPieces';
import { Dressing, bakeItems } from '../src/dressing/Dressing';
import { DRESSING_KINDS, KIND_INFO, RAIL_CLEAR, SPAWN_CLEAR, SPAWN_RUN, SPAWN_RUN_HALF, inSpotLane, layoutDressing, type DressingItem } from '../src/dressing/layout';
import { createDressingMaterials } from '../src/dressing/material';
import { TEAM_PAIRS } from '../src/dressing/palette';

/**
 * The set dressing (src/dressing): every kind on a turntable with its name (`?kit`), and a round's real planet dressed
 * (the default), with a free camera, a day and a night view and `?seed=`. `window.__dressing` drives it for
 * tools/smoke/dressing.mjs: views, the layout's rules checked against the real rails, draw calls and triangles, build
 * times, and the same layout twice.
 *
 * Query options: `?seed=<n>` (default 1234), `?quality=low|medium|high`, `?kit`, `?view=village|spot|orbit-day|orbit-night|monument`,
 * `?cold` (no Dressing.prewarm while loading: the first build pays for the models), `?terraform=1|0` (the poured planet
 * on or off, whatever the shared world's TERRAFORM switch says).
 */

const params = new URLSearchParams(location.search);
const errors = collectErrors();
const round = (v: number, k = 1000): number => Math.round(v * k) / k;

declare global {
  interface Window {
    __dressing?: Record<string, unknown> & { ready: boolean; state: () => unknown };
  }
}

function qualityFrom(text: string | null): QualityLevel {
  return text === 'low' || text === 'medium' || text === 'high' ? text : detectDefaultQuality();
}

const SUN_COLOR = new THREE.Color(1, 0.95, 0.88);

// ---- The planet -------------------------------------------------------------------------------------------------

interface Place {
  name: string;
  /** What the camera looks at (a direction) and from which side (a tangent there). */
  target: Vec3;
  side: Vec3;
  yaw: number;
  pitch: number;
  dist: number;
}

async function planetPage(): Promise<void> {
  const seed = params.get('seed') && Number.isInteger(Number(params.get('seed'))) ? Number(params.get('seed')) >>> 0 : 1234;
  const quality = qualityFrom(params.get('quality'));
  await RAPIER.init();
  // `?terraform=1` (or 0) overrides the shared world's switch (TERRAFORM) for this page.
  const world: GameWorld = buildGameWorld(seed, params.has('terraform') ? { terraform: params.get('terraform') !== '0' } : {});
  // The game would prewarm while the round loads (the kit, and its world's layout and bake for the round's quality);
  // `?cold` shows the first build without it.
  const prewarmMs = params.has('cold') ? 0 : Dressing.prewarm(world, undefined, quality);
  const R = world.radius;
  const templates = makePieceTemplates((await loadFBX('models/Skatepark.fbx')) as THREE.Object3D);
  const pw = new PlanetWorld(RAPIER, world, templates);
  const app = new App(document.getElementById('viewport')!, world.spec.params, quality, { externalWorld: true });
  app.showWorld(world.spec.params, world.terrain, world.props);
  app.planet.spin.add(pw.visuals);
  const light = new PlanetLight(app.planet, app.scene);

  let dressing = new Dressing({ world, quality, light: app.planet.uniforms });
  pw.visuals.add(dressing.group);
  let colliders = dressing.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
  const firstBuild = { ...dressing.stats.ms };

  // Toon-material stand-ins for a rider and a piece (the game's own look) in the pool of a spot's first mast: what the
  // lamps' point lights are for.
  const standIns = new THREE.Group();
  standIns.name = 'StandIns';
  {
    const mast = dressing.layout.items.find((it) => it.kind === 'floodlight' && it.at.startsWith('spot'));
    if (mast) {
      const toon = (color: number) => new THREE.MeshToonMaterial({ color, gradientMap: toonGradient() });
      const right = cross(mast.up, mast.forward);
      const shapes: [THREE.BufferGeometry, number, number, number][] = [
        [new THREE.BoxGeometry(1.1, 1.1, 1.1).translate(0, 0.55, 0), 0xd9cdb8, -1.3, 4.2],
        [new THREE.CapsuleGeometry(0.32, 1.0, 4, 10).translate(0, 0.82, 0), 0x6fa8ff, 1.0, 4.6],
        [new THREE.BoxGeometry(2.4, 0.5, 0.9).translate(0, 0.25, 0), 0xe8e2d4, 0, 6.6],
      ];
      for (const [geometry, color, x, z] of shapes) {
        const p = add(mast.pos, add(scale(right, x), scale(mast.forward, z)));
        const dir = normalize(p);
        const mesh = new THREE.Mesh(geometry, toon(color));
        mesh.position.set(...scale(dir, world.groundRadius(dir)));
        const e1 = new THREE.Vector3(...right);
        const e2 = new THREE.Vector3(...dir);
        mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(e1, e2, e1.clone().cross(e2)));
        mesh.castShadow = mesh.receiveShadow = true;
        standIns.add(mesh);
      }
    }
  }
  pw.visuals.add(standIns);

  // Draw calls of the dressing's meshes, counted in the frame's main pass and in the shadow pass.
  const calls = { main: 0, shadow: 0, lastMain: 0, lastShadow: 0 };
  const count = (d: Dressing) => {
    for (const m of Object.values(d.meshes)) {
      const before = m.onBeforeRender;
      m.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
        if (camera === app.camera) calls.main++;
        else calls.shadow++;
        before.call(this, renderer, scene, camera, geometry, material, group);
      };
    }
  };
  count(dressing);

  // ---- Places to look at ----------------------------------------------------------------------------------------
  const items = () => dressing.layout.items;
  const places: Place[] = [];
  for (const shop of items().filter((it) => it.kind === 'shop')) {
    places.push({ name: `shop (${shop.at})`, target: normalize(shop.pos), side: shop.forward, yaw: 0.55, pitch: 0.3, dist: 19 });
  }
  const lit = (id: number) => items().filter((it) => it.at === `spot ${id}` && it.kind === 'floodlight').length;
  const arenas = world.spots.filter((s) => lit(s.id) >= 2).sort((a, b) => Number(b.village >= 0) - Number(a.village >= 0));
  for (const s of arenas) places.push({ name: `spot ${s.id} (${s.kind})`, target: s.dir, side: spotAxes(s).right, yaw: 0.7, pitch: 0.42, dist: 26 });
  const mon = items().find((it) => it.kind === 'monument');
  if (mon) places.push({ name: 'monument', target: normalize(mon.pos), side: mon.forward, yaw: 0.4, pitch: 0.18, dist: 24 });
  const firstMast = items().find((it) => it.kind === 'floodlight' && it.at.startsWith('spot'));
  if (firstMast) {
    // Under a mast at night: the stand-ins in its pool.
    const at = normalize(add(firstMast.pos, scale(firstMast.forward, 4.5)));
    places.push({ name: `lamp (${firstMast.at})`, target: at, side: firstMast.forward, yaw: -1.05, pitch: 0.5, dist: 16 });
  }
  // On a poured planet: a plaza (the one with a stall), a bowl, and the Loop under one of its masts.
  for (const kind of ['plaza', 'bowl'] as const) {
    const lfs = world.landforms.filter((lf) => lf.kind === kind);
    const lf = lfs.find((l) => items().some((it) => it.at === `${kind} ${l.id}` && (it.kind === 'shop' || it.kind === 'bleachers'))) ?? lfs[0];
    if (lf) places.push({ name: `${kind} ${lf.id}`, target: lf.centre, side: tangent(lf.centre), yaw: 0.5, pitch: 0.5, dist: 34 });
  }
  const loopMast = items().find((it) => it.kind === 'floodlight' && it.at === 'loop');
  if (loopMast) places.push({ name: 'loop', target: normalize(add(loopMast.pos, scale(loopMast.forward, 6))), side: loopMast.forward, yaw: -1.3, pitch: 0.32, dist: 22 });
  if (!places.length) places.push({ name: 'spawn', target: world.spawnPoints[0], side: tangent(world.spawnPoints[0]), yaw: 0, pitch: 0.4, dist: 20 });

  // ---- The camera and the sun -----------------------------------------------------------------------------------
  const cam = {
    mode: 'ground' as 'ground' | 'orbit',
    place: 0,
    target: places[0].target,
    side: places[0].side,
    yaw: places[0].yaw,
    pitch: places[0].pitch,
    dist: places[0].dist,
    orbitDir: world.villages[0]?.dir ?? world.spawnPoints[0],
    orbitDist: 3.1,
    night: false,
    view: 'village',
    /** The sun's height over the horizon where the camera looks (radians), when a view sets it; else by day or night. */
    sunEl: null as number | null,
  };
  const go = (i: number) => {
    const p = places[((i % places.length) + places.length) % places.length];
    cam.place = places.indexOf(p);
    Object.assign(cam, { mode: 'ground', target: p.target, side: p.side, yaw: p.yaw, pitch: p.pitch, dist: p.dist });
  };
  const view = (name: string) => {
    cam.view = name;
    cam.sunEl = null;
    const lampPlace = () => {
      const i = places.findIndex((p) => p.name.startsWith('lamp'));
      go(i >= 0 ? i : 0);
    };
    if (name === 'noon' || name === 'midnight' || name === 'terminator') {
      // The same camera under a mast, the sun overhead, under the feet, or on the horizon.
      lampPlace();
      cam.sunEl = name === 'noon' ? 1.5 : name === 'midnight' ? -1.5 : 0;
      cam.night = name !== 'noon';
    } else if (name === 'village-night') {
      go(0);
      cam.night = true;
      cam.sunEl = -1.2;
    } else if (name === 'orbit-terminator') {
      cam.mode = 'orbit';
      cam.night = false;
      cam.sunEl = 0;
    } else if (name === 'village') {
      go(0);
      cam.night = false;
    } else if (name === 'spot') {
      const i = places.findIndex((p) => p.name.startsWith('spot'));
      go(i >= 0 ? i : 0);
      cam.night = true;
    } else if (name === 'lamp') {
      const i = places.findIndex((p) => p.name.startsWith('lamp'));
      go(i >= 0 ? i : 0);
      cam.night = true;
    } else if (name === 'monument') {
      const i = places.findIndex((p) => p.name === 'monument');
      go(i >= 0 ? i : 0);
      cam.night = false;
    } else if (name === 'plaza' || name === 'bowl' || name === 'loop-night' || name === 'plaza-night') {
      const want = name.split('-')[0];
      const i = places.findIndex((p) => p.name.startsWith(want));
      go(i >= 0 ? i : 0);
      cam.night = name.endsWith('night');
    } else if (name === 'orbit-day' || name === 'orbit-night') {
      cam.mode = 'orbit';
      cam.night = name === 'orbit-night';
    }
  };
  view(params.get('view') ?? 'village');

  const _q = new THREE.Quaternion();
  const _v = new THREE.Vector3();
  const _t = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const toWorld = (p: Vec3, out: THREE.Vector3) => out.set(p[0], p[1], p[2]).applyMatrix4(pw.visuals.matrixWorld);
  // What a ray straight down onto a spot's pad at planet point `q` meets first among the things drawn: the point
  // (scene space) and its height over the pad's top (metres; the pieces stand on that plane, so a piece's top is level
  // in it however the pad leans with the land). For `probeTop`.
  const _ray = new THREE.Raycaster();
  const _from = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _inv = new THREE.Matrix4();
  const shown = (o: THREE.Object3D | null): boolean => {
    for (let p = o; p; p = p.parent) if (!p.visible) return false;
    return true;
  };
  const downAt = (q: Vec3, pad: { origin: Vec3; up: Vec3 }): { point: THREE.Vector3; h: number } | null => {
    const over = (p: Vec3, by: number): Vec3 => add(p, scale(pad.up, by));
    toWorld(over(q, 4), _from);
    toWorld(over(q, -1), _dir).sub(_from).normalize();
    _ray.set(_from, _dir);
    _ray.camera = app.camera;
    const hit = _ray.intersectObject(app.scene, true).find((x) => shown(x.object));
    if (!hit) return null;
    const p = hit.point.clone().applyMatrix4(_inv.copy(pw.visuals.matrixWorld).invert());
    const h = (p.x - pad.origin[0]) * pad.up[0] + (p.y - pad.origin[1]) * pad.up[1] + (p.z - pad.origin[2]) * pad.up[2];
    return { point: hit.point.clone(), h };
  };
  const dirToWorld = (d: Vec3, out: THREE.Vector3) => out.set(d[0], d[1], d[2]).applyQuaternion(app.planet.spin.getWorldQuaternion(_q));

  /** The sun in planet space: high over `at` by day, well under its horizon by night. */
  const sunOver = (at: Vec3, night: boolean, orbit: boolean): Vec3 => {
    const t = tangent(at);
    if (cam.sunEl !== null) return normalize(add(scale(at, Math.sin(cam.sunEl)), scale(t, Math.cos(cam.sunEl))));
    if (orbit) return normalize(add(scale(at, night ? -0.85 : 0.85), scale(t, 0.5)));
    const el = night ? -0.6 : 0.9;
    return normalize(add(scale(at, Math.sin(el)), scale(t, Math.cos(el))));
  };

  let time = 0;
  let fps = 0;
  let frames = 0;
  let acc = 0;
  let frameMs = 0;
  let updateMs = 0;
  /** Where the point lights gather (the camera's target on the ground, as the game hands over its skater). */
  let nearPM: Vec3 | undefined;
  /** Lights forced dark, for the before and after of what they light. */
  let lightsOff = false;
  const debugEl = document.getElementById('debug') as HTMLPreElement;
  app.setCameraRig({
    update: (dt) => {
      const f0 = performance.now();
      time += dt;
      calls.lastMain = calls.main;
      calls.lastShadow = calls.shadow;
      calls.main = calls.shadow = 0;
      pw.visuals.updateMatrixWorld(true);
      const c = app.camera;
      const at = cam.mode === 'orbit' ? cam.orbitDir : cam.target;
      const sun = dirToWorld(sunOver(at, cam.night, cam.mode === 'orbit'), _v).normalize();
      app.planet.uniforms.uSunDir.value.copy(sun);
      app.space.setSun(sun, SUN_COLOR, app.params.sunIntensity);
      if (cam.mode === 'ground') {
        const up = cam.target;
        const e1 = normalize(sub(cam.side, scale(up, dot3(cam.side, up))));
        const e2 = cross(up, e1);
        const T = scale(up, world.groundRadius(up) + 1.2);
        const off = add(scale(add(scale(e1, Math.cos(cam.yaw)), scale(e2, Math.sin(cam.yaw))), Math.cos(cam.pitch)), scale(up, Math.sin(cam.pitch)));
        nearPM = T;
        let C = add(T, scale(off, cam.dist));
        const cd = normalize(C);
        const floor = world.groundRadius(cd) + 1.0;
        if (length(C) < floor) C = scale(cd, floor);
        toWorld(C, c.position);
        dirToWorld(normalize(C), c.up);
        c.lookAt(toWorld(T, _t));
        const near = 0.15 / R;
        if (c.near !== near) {
          c.near = near;
          c.far = 40;
          c.updateProjectionMatrix();
        }
        app.planet.uniforms.uNearDetail.value.set(1 / R, 1);
        // Clouds near the camera dissolve, as in the game (LocalSkater): the camera flies at cloud height here.
        app.planet.setCloudNearFade(18 / R);
        light.update(_t, dirToWorld(up, _up));
      } else {
        const centre = app.planet.uniforms.uPlanetCenter.value;
        dirToWorld(cam.orbitDir, _v);
        c.position.copy(centre).addScaledVector(_v, cam.orbitDist);
        dirToWorld(tangent(cam.orbitDir), c.up);
        c.lookAt(centre);
        if (c.near !== 0.05) {
          c.near = 0.05;
          c.far = 3000;
          c.updateProjectionMatrix();
        }
        app.planet.uniforms.uNearDetail.value.set(1 / R, 0);
        nearPM = undefined;
        app.planet.setCloudNearFade(0);
        light.update(toWorld(scale(cam.orbitDir, R), _t), dirToWorld(cam.orbitDir, _up));
      }
      c.updateMatrixWorld();
      const u0 = performance.now();
      dressing.update(time, app.planet.uniforms.uSunDir.value, nearPM);
      if (lightsOff) for (const l of dressing.lights) l.intensity = 0;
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
    if (cam.mode === 'ground') {
      cam.yaw -= dx * 0.006;
      cam.pitch = THREE.MathUtils.clamp(cam.pitch + dy * 0.005, -0.1, 1.45);
    } else {
      const t = tangent(cam.orbitDir);
      const b = cross(cam.orbitDir, t);
      cam.orbitDir = normalize(add(cam.orbitDir, add(scale(b, -dx * 0.004), scale(t, dy * 0.004))));
    }
  });
  canvas.addEventListener('wheel', (e) => {
    if (cam.mode === 'ground') cam.dist = THREE.MathUtils.clamp(cam.dist * Math.exp(e.deltaY * 0.001), 3, 120);
    else cam.orbitDist = THREE.MathUtils.clamp(cam.orbitDist * Math.exp(e.deltaY * 0.001), 1.2, 8);
  }, { passive: true });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'BracketRight') go(cam.place + 1);
    else if (e.code === 'BracketLeft') go(cam.place - 1);
    else if (e.code === 'KeyN') cam.night = !cam.night;
    else if (e.code === 'KeyO') cam.mode = cam.mode === 'orbit' ? 'ground' : 'orbit';
    else if (e.code === 'KeyK') location.search = `?kit&seed=${seed}`;
    else if (['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code) && cam.mode === 'ground') {
      // Walk the target over the ground, away from (or toward, sideways to) the camera.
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
    const s = dressing.stats;
    return [
      `seed ${seed}${world.landforms.length ? ' (poured)' : ''} · R ${R.toFixed(1)} m · ${quality} · ${fps.toFixed(0)} fps · ${frameMs.toFixed(2)} ms rig`,
      `${cam.mode === 'orbit' ? 'orbit' : places[cam.place]?.name} · ${cam.night ? 'night' : 'day'}`,
      `dressing: ${s.drawn}/${s.items} items · ${s.triangles.total} triangles · ${calls.lastMain} + ${calls.lastShadow} draws`,
      `built in ${s.ms.total.toFixed(1)} ms (layout ${s.ms.layout.toFixed(1)}, bake ${s.ms.bake.toFixed(1)}) · ${colliders.length} colliders`,
      `lights: ${dressing.lights.map((l) => (l.intensity > 0 ? '●' : '○')).join('')} · prewarm ${prewarmMs.toFixed(1)} ms`,
    ].join('\n');
  }

  function state() {
    const s = dressing.stats;
    return {
      mode: 'planet',
      seed,
      /** A poured planet (landforms), and how many of them of each kind. */
      poured: world.landforms.length > 0,
      landforms: world.landforms.reduce<Record<string, number>>((m, lf) => ((m[lf.kind] = (m[lf.kind] ?? 0) + 1), m), {}),
      /** What stands by the landforms: per kind, round the plazas, the bowls, along the Loop. */
      byLandform: items().reduce<Record<string, number>>((m, it) => {
        const k = /^(plaza|bowl|loop)/.exec(it.at)?.[1];
        if (k) m[`${k} ${it.kind}`] = (m[`${k} ${it.kind}`] ?? 0) + 1;
        return m;
      }, {}),
      quality,
      radius: round(R),
      fps: round(fps, 10),
      view: cam.view,
      night: cam.night,
      place: cam.mode === 'orbit' ? 'orbit' : places[cam.place]?.name,
      items: s.items,
      drawn: s.drawn,
      byKind: s.byKind,
      solids: s.solids,
      /** Items low quality always draws (not detail: everything solid, signs). */
      kept: items().filter((it) => !KIND_INFO[it.kind].detail).length,
      triangles: s.triangles,
      meshes: s.drawCalls,
      drawCalls: { main: calls.lastMain, shadow: calls.lastShadow },
      ms: { ...s.ms, first: firstBuild, prewarm: prewarmMs, cold: params.has('cold'), prelaid: dressing.prelaid },
      lights: dressing.lights.map((l) => ({ intensity: l.intensity, perMetre: round(l.intensity * R * R, 100) })),
      updateMs: round(updateMs, 1e4),
      colliders: colliders.length,
      monument: !!dressing.layout.monument,
      errors: errors.slice(),
    };
  }

  /** The layout's rules against the real world: the pieces' own rails, the spawn points, the lanes, the sea. */
  function check() {
    const problems: string[] = [];
    const rails = pw.park.railList.flatMap((r) => r.pm.points.map((p) => [p.x, p.y, p.z] as Vec3));
    let minRail = Infinity;
    let minSpawn = Infinity;
    let checked = 0;
    // The runs ahead of the spawn points (a poured planet hands headings), a point a metre.
    const runs: Vec3[] = world.spawnHeadings.flatMap((h, i) => {
      const d = normalize(world.spawnPoints[i]);
      return Array.from({ length: SPAWN_RUN + 1 }, (_, m) => normalize(add(scale(d, Math.cos(m / R)), scale(h, Math.sin(m / R)))));
    });
    for (const it of items()) {
      const pts = checkPoints(it);
      for (const { p, r } of pts) {
        checked++;
        const dir = normalize(p);
        if (![...p, ...it.up, ...it.forward].every(Number.isFinite)) problems.push(`${it.kind} ${it.id}: NaN`);
        for (const q of rails) {
          // Along the ground: both carried to the sphere through the item's foot.
          const m = arcMetres(dir, normalize(q), R) - r;
          minRail = Math.min(minRail, m);
          if (m < RAIL_CLEAR) problems.push(`${it.kind} ${it.id} (${it.at}) is ${m.toFixed(2)} m from a rail`);
        }
        for (const sp of world.spawnPoints) {
          const m = arcMetres(dir, sp, R) - r;
          minSpawn = Math.min(minSpawn, m);
          if (m < SPAWN_CLEAR - 1e-6) problems.push(`${it.kind} ${it.id} (${it.at}) is ${m.toFixed(2)} m from a spawn point`);
        }
        for (const spot of world.spots) {
          if (arcMetres(spot.dir, dir, R) < 40 && inSpotLane(spot, p, r)) problems.push(`${it.kind} ${it.id} (${it.at}) is in the lane of spot ${spot.id}`);
        }
        if (!world.isLand(dir) || world.groundRadius(dir) <= world.waterRadius) problems.push(`${it.kind} ${it.id} (${it.at}) is in the sea`);
        // A poured planet: off its concrete (the item's middle), out of the spawn points' runs. A street lamp stands
        // on the city's own ground by design: off every other poured ground, off the lots, its pole a metre and more
        // from the kerb.
        const lamp = it.kind === 'streetLamp' || it.kind === 'wallLamp' || /^(middle|square|pocket|park|bigPlaza|market|plaza|quay|median) [0-9]+$/.test(it.at);
        if (lamp && world.cityGround) {
          const on = world.landforms.find((lf) => lf !== world.cityGround && !Number.isNaN(lf.surface(dir)));
          if (on) problems.push(`${it.kind} ${it.id} (${it.at}) stands on the ${on.kind}`);
          if (KIND_INFO[it.kind].solid) {
            const k = world.cityGround.field(dir);
            if (k > -(1 + r) + 1e-3) problems.push(`${it.kind} ${it.id} (${it.at}) is ${(-k - r).toFixed(2)} m from a kerb`);
            if (world.lotAt(dir, r)) problems.push(`${it.kind} ${it.id} (${it.at}) stands on a lot`);
          }
        } else if (world.field && !Number.isNaN(world.field.surface(dir))) problems.push(`${it.kind} ${it.id} (${it.at}) stands on poured ground`);
        for (const q of runs) {
          const m = arcMetres(dir, q, R) - r;
          if (m < SPAWN_RUN_HALF - 0.6) {
            problems.push(`${it.kind} ${it.id} (${it.at}) is in a spawn point's run (${m.toFixed(2)} m)`);
            break;
          }
        }
      }
    }
    // The meshes: every number a number.
    for (const m of Object.values(dressing.meshes)) {
      for (const name of Object.keys(m.geometry.attributes)) {
        const a = m.geometry.getAttribute(name).array as ArrayLike<number>;
        for (let i = 0; i < a.length; i++) {
          if (!Number.isFinite(a[i])) {
            problems.push(`${m.name}.${name} has a NaN`);
            break;
          }
        }
      }
    }
    return { problems: problems.slice(0, 40), count: problems.length, checked, rails: rails.length, minRail: round(minRail), minSpawn: round(minSpawn) };
  }

  /**
   * Builds the dressing again as a round does: laid out and baked afresh behind the loading screen (`loading`, the
   * prewarm), then the Dressing made from that (its own times, `total` the round's start).
   */
  function rebuild() {
    for (const col of colliders) pw.physics.removeCollider(col, false);
    dressing.dispose();
    const loading = Dressing.prewarm(world, undefined, quality);
    dressing = new Dressing({ world, quality, light: app.planet.uniforms });
    pw.visuals.add(dressing.group);
    colliders = dressing.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
    count(dressing);
    return { ...dressing.stats.ms, loading, prebaked: dressing.prebaked };
  }

  /**
   * What the point lights cost a frame: the scene drawn synchronously with them and without them (taken out, so the
   * shaders count fewer lights), the best of a few rounds each, the drawing finished (readPixels) inside the timing.
   */
  function lightCost() {
    const r = app.renderer;
    const gl = r.getContext();
    const px = new Uint8Array(4);
    const draw = (n: number) => {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        r.render(app.scene, app.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      }
      return (performance.now() - t0) / n;
    };
    const lights = dressing.lights.slice();
    let on = Infinity;
    let off = Infinity;
    for (let round = 0; round < 3; round++) {
      draw(3);
      on = Math.min(on, draw(20));
      for (const l of lights) l.removeFromParent();
      draw(3);
      off = Math.min(off, draw(20));
      for (const l of lights) dressing.group.add(l);
    }
    draw(3);
    const u0 = performance.now();
    for (let i = 0; i < 1000; i++) dressing.update(time, app.planet.uniforms.uSunDir.value, nearPM);
    const update = (performance.now() - u0) / 1000;
    return { lights: lights.length, on: round(on, 100), off: round(off, 100), delta: round(on - off, 100), updateMs: round(update, 1e4) };
  }

  window.__dressing = {
    ready: false,
    lightCost,
    lightsOff: (on: boolean) => {
      lightsOff = on;
    },
    /** Every lamp dark or lit again: the point lights and the halos and pools of light (the glow mesh). */
    lamps: (on: boolean) => {
      lightsOff = !on;
      dressing.meshes.glow.visible = on && (dressing.meshes.glow.geometry.getAttribute('position')?.count ?? 0) > 0;
    },
    /** The full moon's strength (PlanetView's uMoonlightStrength; 0: the night as it was before the moon). Returns the old one. */
    moon: (strength?: number) => {
      const u = app.planet.uniforms.uMoonlightStrength;
      const old = u.value;
      if (strength !== undefined) u.value = strength;
      return old;
    },
    /**
     * Where on screen (fractions) the lamp place's pool centre and a point of open ground beside it (8 m behind its
     * mast, outside the pool) are: for the pool's brightness against the ground's.
     */
    probe: () => {
      const mast = items().find((it) => it.kind === 'floodlight' && it.at.startsWith('spot'));
      if (!mast) return null;
      const onScreen = (p: Vec3) => {
        const d = normalize(p);
        const v = toWorld(scale(d, world.groundRadius(d) + 0.05), new THREE.Vector3()).project(app.camera);
        return { x: (v.x + 1) / 2, y: (1 - v.y) / 2 };
      };
      return { pool: onScreen(add(mast.pos, scale(mast.forward, 5))), beside: onScreen(add(mast.pos, scale(mast.forward, -8))) };
    },
    /**
     * Where on screen the top of the skate piece nearest the lamp place's pool is (a point of it with that top 0.25 m all
     * round, within 6 cm), its height over the ground and its metres from the pool's centre; null when none is within 5 m. Concrete
     * lit from above by the sun and the moon alike, on every planet, wherever the layout puts the pieces.
     */
    probeTop: () => {
      const mast = items().find((it) => it.kind === 'floodlight' && it.at.startsWith('spot'));
      const pad = mast && world.spots.find((s) => `spot ${s.id}` === mast.at);
      if (!mast || !pad) return null;
      const side = normalize(cross(pad.up, pad.heading));
      const at = (q: Vec3, f: number, s: number): Vec3 => add(q, add(scale(pad.heading, f), scale(side, s)));
      const pool = add(mast.pos, scale(mast.forward, 5));
      const seen: number[] = [];
      for (let m = 0; m <= 5; m += 0.5) {
        const n = m === 0 ? 1 : 16;
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2;
          const q = at(pool, m * Math.cos(a), m * Math.sin(a));
          const c = downAt(q, pad);
          if (seen.length < 12) seen.push(c ? round(c.h, 100) : NaN);
          if (!c || c.h < 0.3 || c.h > 2.5) continue;
          const flat = [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([f, s]) => {
            const e = downAt(at(q, 0.25 * f, 0.25 * s), pad);
            return !!e && Math.abs(e.h - c.h) < 0.06;
          });
          if (!flat) continue;
          const v = c.point.project(app.camera);
          return { x: (v.x + 1) / 2, y: (1 - v.y) / 2, height: round(c.h, 100), fromPool: m };
        }
      }
      // None: the heights the first rays met over the pad, for the check's message.
      return { seen };
    },
    state,
    check,
    rebuild,
    view,
    places: () => places.map((p) => p.name),
    go,
    night: (on: boolean) => {
      cam.night = on;
    },
    /** The layout once more, compared with the one drawn: the same seed must give the same items. */
    sameTwice: () => JSON.stringify(layoutDressing(world, seed).items) === JSON.stringify(dressing.layout.items),
    items: () => items().map((it) => ({ id: it.id, kind: it.kind, at: it.at, pos: it.pos.map((v) => round(v)), radius: it.radius })),
    debug: { app, pw, world, dressing: () => dressing },
  };
  app.start();
  document.getElementById('loading')?.remove();
  // Ready once the planet has drawn a frame or two.
  let n = 0;
  const wait = () => {
    if (++n > 3 && app.ready) window.__dressing!.ready = true;
    else requestAnimationFrame(wait);
  };
  requestAnimationFrame(wait);
}

// ---- The kit -----------------------------------------------------------------------------------------------------

interface Entry {
  name: string;
  kind: string;
  variant: number;
  group: THREE.Group;
  top: THREE.Vector3;
  triangles: { solid: number; cloth: number; glow: number };
  nan: boolean;
  label: HTMLDivElement;
}

/** The planet's radius under the kit's turntables: they stand on a big sphere, so up and night work as on the planet. */
const KIT_R = 1000;

async function kitPage(): Promise<void> {
  document.body.classList.add('kit');
  const host = document.getElementById('viewport')!;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 500);
  const mats = createDressingMaterials();
  const u = mats.uniforms;
  const sky = new THREE.HemisphereLight(0xbfd8ff, 0x4a5a3a, 1.6);
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
  scene.add(sky, sun);
  const ground = new THREE.Mesh(new THREE.CircleGeometry(80, 48).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x7fa35a }));
  scene.add(ground);

  // Every kind and variant; bunting between two corner flags of its own.
  const specs: { kind: (typeof DRESSING_KINDS)[number]; variant: number }[] = [];
  for (const kind of DRESSING_KINDS) for (let v = 0; v < KIND_INFO[kind].variants; v++) specs.push({ kind, variant: v });
  const cols = 5;
  const step = 13;
  const entries: Entry[] = [];
  const labels = document.getElementById('labels')!;
  specs.forEach((spec, i) => {
    const gx = ((i % cols) - (cols - 1) / 2) * step;
    const gz = (Math.floor(i / cols) - 1.5) * step;
    const at: Vec3 = [0, KIT_R, 0];
    const item = (kind: DressingItem['kind'], pos: Vec3, variant: number, extra: Partial<DressingItem> = {}): DressingItem => ({
      id: i * 3 + entries.length,
      kind,
      pos,
      up: [0, 1, 0],
      forward: [0, 0, 1],
      scale: 1,
      colours: [...TEAM_PAIRS[i % TEAM_PAIRS.length]] as [number, number],
      variant,
      radius: KIND_INFO[kind].radius,
      at: 'kit',
      ...extra,
    });
    const list: DressingItem[] = [];
    if (spec.kind === 'bunting') {
      const a: Vec3 = [-3.5, KIT_R, 0];
      const b: Vec3 = [3.5, KIT_R, 0];
      list.push(item('flagpole', a, 1), item('flagpole', b, 1), item('bunting', a, 0, { to: b }));
    } else {
      list.push(item(spec.kind, at, spec.variant));
    }
    const baked = bakeItems(list, null);
    const group = new THREE.Group();
    group.position.set(gx, -KIT_R, gz);
    const meshes = [new THREE.Mesh(baked.solid, mats.solid), new THREE.Mesh(baked.cloth, mats.cloth), new THREE.Mesh(baked.glow, mats.glow)];
    meshes[2].onBeforeRender = (r) => {
      u.uViewportH.value = r.getDrawingBufferSize(new THREE.Vector2()).y;
    };
    group.add(...meshes);
    if (spec.kind === 'wallBoard' || spec.kind === 'deckLean') {
      // A wall to hang the boards on and lean the decks against.
      const wall = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.6, 0.2), new THREE.MeshLambertMaterial({ color: 0xf1e4cb }));
      wall.position.set(0, KIT_R + 1.3, -0.12);
      group.add(wall);
    }
    scene.add(group);
    const tri = (g: THREE.BufferGeometry) => g.getAttribute('position').count / 3;
    let nan = false;
    for (const g of [baked.solid, baked.cloth, baked.glow]) {
      for (const a of Object.values(g.attributes)) if (!(a.array as Float32Array).every(Number.isFinite)) nan = true;
    }
    baked.solid.computeBoundingBox();
    const name = `${spec.kind}${KIND_INFO[spec.kind].variants > 1 ? ` ${spec.variant}` : ''}`;
    const label = document.createElement('div');
    label.className = 'tag';
    label.textContent = name;
    labels.appendChild(label);
    const height = Math.max(1, (baked.solid.boundingBox?.max.y ?? KIT_R + 1) - KIT_R);
    entries.push({
      name,
      kind: spec.kind,
      variant: spec.variant,
      group,
      top: new THREE.Vector3(gx, height + 0.4, gz),
      triangles: { solid: tri(baked.solid), cloth: tri(baked.cloth), glow: tri(baked.glow) },
      nan,
      label,
    });
  });

  let night = params.get('view') === 'night';
  let focus = -1;
  let spin = 0;
  let drag: number | null = null;
  const setLight = () => {
    const dir = night ? new THREE.Vector3(0.3, -0.6, 0.25).normalize() : new THREE.Vector3(0.45, 0.8, 0.4).normalize();
    u.uSunDir.value.copy(dir);
    sun.position.copy(dir);
    sun.intensity = night ? 0 : 2.2;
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
    else if (e.code === 'BracketRight') focus = (focus + 2) % (entries.length + 1) - 1;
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
  renderer.setAnimationLoop((t) => {
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    u.uTime.value += dt;
    spin += dt * 0.4;
    for (const e of entries) e.group.rotation.y = spin;
    if (focus < 0) {
      camera.position.set(0, 34, 58);
      camera.lookAt(0, 0, 2);
    } else {
      const e = entries[focus];
      const h = Math.max(2, e.top.y);
      camera.position.set(e.top.x, h * 0.7 + 1.5, e.top.z + h * 1.4 + 4);
      camera.lookAt(e.top.x, h * 0.45, e.top.z);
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

  window.__dressing = {
    ready: true,
    state: () => ({
      mode: 'kit',
      night,
      focus,
      kinds: entries.map((e) => ({ name: e.name, kind: e.kind, variant: e.variant, triangles: e.triangles, nan: e.nan })),
      errors: errors.slice(),
    }),
    night: (on: boolean) => {
      night = on;
      setLight();
    },
    /** Frame one turntable (-1: all of them). */
    focus: (i: number) => {
      focus = i;
    },
    names: () => entries.map((e) => e.name),
  };
  document.getElementById('loading')?.remove();
}

// ---- Helpers ------------------------------------------------------------------------------------------------------

function tangent(d: Vec3): Vec3 {
  return normalize(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
}
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Where an item's rules are checked: its foot, or the ground track of a string of bunting. */
function checkPoints(it: DressingItem): { p: Vec3; r: number }[] {
  if (it.kind !== 'bunting' || !it.to) return [{ p: it.pos, r: it.radius }];
  const out: { p: Vec3; r: number }[] = [];
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    out.push({ p: [0, 1, 2].map((i) => it.pos[i] * (1 - t) + it.to![i] * t) as Vec3, r: 0.2 });
  }
  return out;
}

(params.has('kit') ? kitPage() : planetPage()).catch((err) => {
  errors.push(String(err?.stack ?? err));
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = `The dressing failed to load: ${err?.message ?? err}`;
});
