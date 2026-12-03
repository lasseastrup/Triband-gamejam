import './yard.css';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { SkatePark } from '../src/skate/park.js';
import { TrickHud } from '../src/skate/tricks.js';
import { GameInput } from '../src/game/input/Input';
import { collectErrors, scriptedInput } from '../src/game/testing';
import { SkaterRig, type BoardEvent } from '../src/rider/SkaterRig';
import { buildYard, YARD_SPAWN } from './yardScene';

/**
 * The yard: the skateboard on flat ground with upstream's park pieces, ridden the way upstream's skate shop yard rides
 * it (skateshop/src/main.js): a 50 Hz fixed step with the world stepped between the board's two halves, interpolated
 * drawing, the skate camera, the sounds, the trick HUD. It defines how skating should feel; if the planet rides
 * differently, the planet is wrong.
 */

/** Upstream's fixed step (the engine's TUNING.dt) and the most steps one frame may take (TUNING.maxSteps). */
const DT = 0.02;
const MAX_STEPS = 5;
const SUN_OFFSET = new THREE.Vector3(-6, 14, -5);

interface LoggedEvent {
  t: number;
  type: string;
  detail?: string;
}

const errors = collectErrors();

async function main(): Promise<void> {
  await RAPIER.init();
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  // Upstream's light: a warm hemisphere and a sun that follows the board with its shadow box.
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#9cc3dc');
  scene.add(new THREE.HemisphereLight('#fff3df', '#6d5a48', 1.5));
  const sun = new THREE.DirectionalLight('#fff0d8', 1.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 60 });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);

  // Upstream's world: Rapier's default timestep (1/60 s) stepped once per 0.02 s tick, the board's gravity 9.81
  // (upstream sets the walker's 19.62 and scales the board down to 9.81: the same for the board).
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const park = new SkatePark(RAPIER, world);
  await buildYard(scene, park);

  const input = new GameInput();
  const rig = await SkaterRig.create({ RAPIER, world, park, parent: scene, input, at: YARD_SPAWN, yaw: YARD_SPAWN.yaw });
  const hud = new TrickHud(rig.scorer);

  // ---- What the page shows and tells tests ----------------------------------------------------------------------
  let time = 0;
  let fps = 0;
  const log: LoggedEvent[] = [];
  let lastAirborneAt = -1;
  let airborneTicks = 0;
  rig.onEvent((e: BoardEvent) => {
    log.push({ t: round(time), type: e.type, detail: describe(e) });
    if (log.length > 40) log.shift();
  });
  const debugEl = document.getElementById('debug') as HTMLPreElement;

  function step(dt: number): void {
    rig.step(dt);
    world.step();
    rig.afterWorldStep();
    time += dt;
    if (rig.board.state.airborne) {
      lastAirborneAt = time;
      airborneTicks++;
    }
  }

  function render(alpha: number, frameDt: number): void {
    rig.render(alpha, frameDt);
    const pose = rig.cameraPose;
    camera.position.copy(pose.position);
    camera.quaternion.copy(pose.quaternion);
    if (camera.fov !== pose.fov) {
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
    const p = rig.board.chassis.position;
    sun.target.position.set(p.x, 0, p.z);
    sun.position.copy(sun.target.position).add(SUN_OFFSET);
    input.render();
    hud.render(true);
    resize();
    renderer.render(scene, camera);
  }

  function state() {
    const B = rig.board;
    const S = B.state;
    const p = B.chassis.position;
    const combo = rig.scorer.combo;
    return {
      phase: 'yard',
      fps: round(fps),
      time: round(time),
      position: [round(p.x), round(p.y), round(p.z)],
      heading: round(B.heading),
      speed: round(B.speed),
      grounded: !!S.anyProbeGrounded,
      airborne: !!S.airborne,
      grinding: !!S.isGrinding,
      grindStyle: (S.grindStyle as { name: string } | null)?.name ?? null,
      fakie: !!S.isFakie,
      charging: !!S.ollieCharging,
      lastAirborneAt: round(lastAirborneAt),
      airborneTicks,
      combo: combo ? { tricks: combo.tricks.map((t: { name: string }) => t.name), base: Math.round(combo.base), mult: combo.mult } : null,
      score: rig.scorer.session,
      events: log.slice(-20),
      errors: errors.slice(-10),
    };
  }

  function debugText(): string {
    const s = state();
    const mode = s.grinding ? `grinding ${s.grindStyle ?? ''}` : s.grounded ? 'grounded' : 'airborne';
    const events = log.slice(-6).reverse().map((e) => `${e.t.toFixed(2).padStart(7)} ${e.type}${e.detail ? ` ${e.detail}` : ''}`);
    return [`fps    ${s.fps.toFixed(0)}`, `speed  ${s.speed.toFixed(2)} m/s ${s.fakie ? 'fakie' : 'regular'}`, `state  ${mode}${s.charging ? ' charging' : ''}`, `score  ${s.score}`, 'events', ...events].join('\n');
  }

  // ---- The loop (the engine's shell: fixed steps, then one interpolated frame) ----------------------------------
  let viewW = 0;
  let viewH = 0;
  function resize(): void {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === viewW && h === viewH) return;
    viewW = w;
    viewH = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }

  let acc = 0;
  let last = performance.now();
  let fpsAcc = 0;
  let fpsFrames = 0;
  function frame(now: number): void {
    const frameDt = Math.min((now - last) / 1000, DT * MAX_STEPS);
    last = now;
    acc += frameDt;
    while (acc >= DT) {
      step(DT);
      acc -= DT;
    }
    render(acc / DT, frameDt);
    fpsAcc += frameDt;
    fpsFrames++;
    if (fpsAcc > 0.5) {
      fps = fpsFrames / fpsAcc;
      fpsAcc = fpsFrames = 0;
      debugEl.textContent = debugText();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  window.__game = {
    state,
    input: scriptedInput(input),
    /** Put the board somewhere still (x, z on the ground, yaw in radians). */
    place: (x: number, z: number, yaw = 0) => rig.place({ x, y: 0, z }, yaw),
    /** For the console: the rig, the park and the physics world. */
    debug: { rig, park, world, scene },
  };
  document.getElementById('loading')?.remove();
}

function describe(e: BoardEvent): string | undefined {
  if (e.type === 'ollie') return (e.trick as { name?: string } | null)?.name ?? (e.fakie ? 'fakie' : undefined);
  if (e.type === 'grindStart' || e.type === 'grindEnd') return String(e.style ?? '');
  if (e.type === 'flipLanded') return `${e.id} ${Number(e.completion).toFixed(2)}`;
  if (e.type === 'land') return `${Number(e.airTime ?? 0).toFixed(2)} s`;
  return undefined;
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

main().catch((err) => {
  errors.push(String(err?.stack ?? err));
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = `The yard failed to load: ${err?.message ?? err}`;
});
