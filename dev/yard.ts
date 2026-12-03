import './yard.css';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { SkatePark } from '../src/skate/park.js';
import { GameInput, type InputFrame, type InputSource } from '../src/game/input/Input';
import { GRIND } from '../src/skate/tuning.js';
import { collectErrors, scriptedInput } from '../src/game/testing';
import { packBoard } from '../src/skate/mirror.js';
import { playerColor } from '../src/rider/playerColors';
import { RemoteSkater } from '../src/rider/RemoteSkater';
import { SkaterRig, type BoardEvent } from '../src/rider/SkaterRig';
import { buildYard, YARD_SPAWN } from './yardScene';
import { YardLab } from './yardLab';
import { scoreCombo, STARTING_TRICKS, trickLabel, type ComboTrick } from '../src/shared/rules';
import { applyBoardStats, NEUTRAL_BOARD_STATS, RocketTail, type BoardStats, type RocketBoard } from '../src/game/skater/boardStats';
import { ComboTracker, type TrackerBoard } from '../src/game/skater/ComboTracker';
import { cancelOllieCharge, GatedInput, type ChargingBoard } from '../src/game/skater/GatedInput';

/**
 * The yard: the skateboard on flat ground with upstream's park pieces, ridden the way upstream's skate shop yard rides
 * it (skateshop/src/main.js): a 50 Hz fixed step with the world stepped between the board's two halves, interpolated
 * drawing, the skate camera, the sounds, the trick HUD. It defines how skating should feel; if the planet rides
 * differently, the planet is wrong.
 *
 * Query options: `?rider=headless` rides without the bear (the stand-in that only keeps the push timing);
 * `?ghosts=<n>` (up to 8) adds n other players' bears that replay this skater's own board packs, sent at 15 Hz as
 * the game will send them, each a little later than the last and beside it: a stand-in for the network, to see
 * remote skaters (src/rider/RemoteSkater.ts) move and animate. `?unlock=start` rides with the starting tricks only
 * (`all`, the default: every trick).
 *
 * The combo on screen is the game's: src/game/skater/ComboTracker scored with the shared rules' scoreCombo (a bail
 * stuns the board through GatedInput). Upstream's TrickScorer still runs inside the rig, only so a test can compare
 * the tricks it names with the tracker's (`state().trickLog`).
 */

/** Upstream's fixed step (the engine's TUNING.dt) and the most steps one frame may take (TUNING.maxSteps). */
const DT = 0.02;
const MAX_STEPS = 5;
const SUN_OFFSET = new THREE.Vector3(-6, 14, -5);
/** The game's send rate for a skater's state (docs/ARCHITECTURE.md, "Multiplayer"). */
const SEND_HZ = 15;
/** The ghosts' stand-in network: the first one's latency, each next one's extra, the jitter on top (seconds). */
const GHOST_LATENCY = 0.08;
const GHOST_LATENCY_STEP = 0.12;
const GHOST_JITTER = 0.03;
/** How far beside the skater each next ghost rides (metres, along +X). */
const GHOST_SPACING = 1.4;
const params = new URLSearchParams(location.search);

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

  // Upstream's world, the board's gravity 9.81 (upstream sets the walker's 19.62 and scales the board down to 9.81: the
  // same for the board). Rapier steps the board's 0.02 s tick: Skateboard.step sets world.timestep (FEATHERLESS).
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const park = new SkatePark(RAPIER, world);
  await buildYard(scene, park);
  // The lab (?lab=1): skate shapes built in code east of the yard, for src/skate/GEOMETRY.md's measurements.
  const lab = params.get('lab') ? new YardLab(world, park, scene) : null;

  const input = new GameInput();
  const tracker = new ComboTracker();
  const gated = new GatedInput(input, () => tracker.stunned);
  /** A test's scripted run (railJump) drives the board instead of the player's input while it lasts. */
  let scripted: ((dt: number) => InputFrame) | null = null;
  const source: InputSource = { sample: (dt) => (scripted ? scripted(dt) : gated.sample(dt)) };
  const headless = params.get('rider') === 'headless';
  const rig = await SkaterRig.create({ RAPIER, world, park, parent: scene, input: source, at: YARD_SPAWN, yaw: YARD_SPAWN.yaw, rider: headless ? 'headless' : 'bear', helmet: playerColor(0) });
  const ghosts = await makeGhosts(scene, Math.min(8, Math.max(0, Number(params.get('ghosts')) || 0)));
  if (params.get('unlock') === 'start') rig.board.unlocked = new Set(STARTING_TRICKS);
  const hud = new ComboOverlay();
  const rocket = new RocketTail();
  let boardStats: BoardStats = { ...NEUTRAL_BOARD_STATS };
  applyBoardStats(boardStats);
  /** Banked combo totals this session, and every trick each side named, in order (the comparison with upstream). */
  let session = 0;
  const trickLog: { tracker: string[]; upstream: string[] } = { tracker: [], upstream: [] };
  rig.scorer.on((type: string, d: { name?: string }) => {
    if (type === 'trick' && trickLog.upstream.length < 200) trickLog.upstream.push(d.name ?? '');
  });
  let seen = 0;
  tracker.onBank = (tricks) => {
    const total = scoreCombo(tricks, 1).total;
    session += total;
    hud.banked(total);
    seen = 0;
  };
  tracker.onBail = (reason) => {
    hud.bailed(reason);
    // Upstream has no slams: it is told of every bail, so both name the tricks of the same run.
    rig.scorer.bail();
    cancelOllieCharge(rig.board as unknown as ChargingBoard);
    seen = 0;
  };

  // ---- What the page shows and tells tests ----------------------------------------------------------------------
  let time = 0;
  let fps = 0;
  const log: LoggedEvent[] = [];
  let lastAirborneAt = -1;
  let airborneTicks = 0;
  /** The rider's animator states as they changed, for tests (the state machine's path through a move). */
  const riderStates: { t: number; state: string }[] = [];
  let unsent: string[] = [];
  rig.onEvent((e: BoardEvent) => {
    log.push({ t: round(time), type: e.type, detail: describe(e) });
    if (log.length > 40) log.shift();
    if (unsent.length < 12) unsent.push(e.type);
    if (pauseOn === e.type) {
      paused = true;
      pauseOn = null;
    }
  });
  // Where the board was, by game time: what each ghost should be showing a moment later.
  const trail: { t: number; x: number; y: number; z: number }[] = [];
  let sendClock = 0;
  let paused = false;
  /** An event type or a rider state to stop the clock at (a test's still of a moment). */
  let pauseOn: string | null = null;
  let timeScale = 1;
  let lookFrom: THREE.Vector3 | null = null;
  /** Per drawn frame, while a test traces: the frame's game time and where the skater's and each ghost's board are drawn. */
  let tracing: { dt: number; t: number; local: number[]; ghosts: number[][] }[] | null = null;
  const debugEl = document.getElementById('debug') as HTMLPreElement;

  function step(dt: number): void {
    rocket.step(dt, rig.board as unknown as RocketBoard);
    rig.step(dt);
    world.step();
    const events = rig.afterWorldStep();
    tracker.step(dt, rig.board as unknown as TrackerBoard, events);
    // The tricks as the tracker named them, as they were added (a bank or a bail starts the list again).
    const list = tracker.tricks;
    for (; seen < list.length; seen++) if (trickLog.tracker.length < 200) trickLog.tracker.push(trickLabel(list[seen]));
    time += dt;
    if (rig.board.state.airborne) {
      lastAirborneAt = time;
      airborneTicks++;
    }
    const p = rig.board.chassis.position;
    trail.push({ t: time, x: p.x, y: p.y, z: p.z });
    if (trail.length > 400) trail.shift();
    // 15 Hz from 50 Hz ticks: every third or fourth tick, as the game's sender will do.
    sendClock += dt;
    if (ghosts.length && sendClock >= 1 / SEND_HZ) {
      sendClock -= 1 / SEND_HZ;
      // (packBoard's JS default `events = []` types the option as never[]; event type strings are meant.)
      const pack = packBoard(rig.board, { events: unsent as never[] });
      unsent = [];
      for (const g of ghosts) g.send(time, pack);
    }
  }

  /** The board's position at game time `t` (from the trail, blended). */
  function trailAt(t: number): THREE.Vector3 | null {
    for (let i = trail.length - 1; i > 0; i--) {
      const a = trail[i - 1];
      const b = trail[i];
      if (a.t <= t && t <= b.t) {
        const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
        return new THREE.Vector3(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
      }
    }
    return null;
  }

  function render(alpha: number, frameDt: number): void {
    rig.render(alpha, frameDt);
    const now = time + alpha * DT;
    for (const g of ghosts) g.render(now, frameDt);
    if (tracing && frameDt > 0 && tracing.length < 20000) {
      const xyz = (v: THREE.Vector3) => [round(v.x), round(v.y), round(v.z)];
      tracing.push({ dt: round(frameDt), t: round(now), local: xyz((rig.rider as unknown as { drawPos: THREE.Vector3 }).drawPos), ghosts: ghosts.map((g) => xyz(g.remote.ghost.chassis.position)) });
    }
    if (riderStates[riderStates.length - 1]?.state !== rig.riderState) {
      riderStates.push({ t: round(time), state: rig.riderState });
      if (pauseOn === rig.riderState) {
        paused = true;
        pauseOn = null;
      }
      if (riderStates.length > 60) riderStates.shift();
    }
    const pose = rig.cameraPose;
    camera.position.copy(pose.position);
    camera.quaternion.copy(pose.quaternion);
    if (lookFrom) {
      // A test's fixed view of the rider: from an offset beside the board, at the rider's chest.
      const at = rig.avatar.root.position.clone().add(new THREE.Vector3(0, 0.8, 0));
      camera.position.copy(at).add(lookFrom);
      camera.lookAt(at);
    }
    if (camera.fov !== pose.fov) {
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
    const p = rig.board.chassis.position;
    sun.target.position.set(p.x, 0, p.z);
    sun.position.copy(sun.target.position).add(SUN_OFFSET);
    input.render();
    hud.render(tracker.tricks, tracker.linkLeft, tracker.linkWindow);
    resize();
    renderer.render(scene, camera);
  }

  function state() {
    const B = rig.board;
    const S = B.state;
    const p = B.chassis.position;
    const tricks = tracker.tricks;
    const score = tricks.length ? scoreCombo(tricks, 1) : null;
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
      rider: riderInfo(),
      riderStates: riderStates.slice(-30),
      ghosts: ghosts.map((g, i) => {
        const r = g.remote;
        const at = r.ghost.chassis.position;
        const want = r.seen ? trailAt(r.playTime) : null;
        return {
          seen: r.seen,
          state: r.riderState,
          position: [round(at.x), round(at.y), round(at.z)],
          drawnBehind: round(time - r.playTime),
          // How far the drawn board is from where the skater was at the ghost's playout time (its shift aside apart).
          error: want ? round(want.distanceTo(at)) : null,
          starved: round(r.starved),
          offset: round((i + 1) * GHOST_SPACING),
          events: g.events.slice(-20),
          states: g.states.slice(-30),
        };
      }),
      lastAirborneAt: round(lastAirborneAt),
      airborneTicks,
      combo: score ? { tricks: score.tricks.map((t) => t.label), base: Math.round(score.base), mult: score.multiplier, total: score.total, linkLeft: tracker.linkLeft } : null,
      score: session,
      stunned: tracker.stunned,
      trickLog,
      boardStats,
      unlocked: rig.board.unlocked ? [...(rig.board.unlocked as Set<string>)] : null,
      events: log.slice(-20),
      paused,
      errors: errors.slice(-10),
    };
  }

  function riderInfo() {
    const bones = rig.bear ? Object.entries(rig.bear.riderBones()).filter(([, b]) => !!b).map(([n]) => n) : [];
    // How much of the pose comes from the mirrored (fakie) clips.
    let mirror = 0;
    for (const [key, a] of (rig.rider as unknown as { actions: Map<string, THREE.AnimationAction> }).actions) if (key.endsWith('_Mirror')) mirror += a.getEffectiveWeight();
    return {
      kind: rig.bear ? 'bear' : 'headless',
      state: rig.riderState,
      bones,
      mirror: round(mirror),
      helmet: rig.bear ? `#${rig.bear.helmetColor.getHexString(THREE.SRGBColorSpace)}` : null,
      sole: rig.bear ? round(lowestSole()) : null,
    };
  }

  /** The height of the bear's lowest skinned vertex over the yard's ground (y = 0): is a foot down? */
  function lowestSole(): number {
    const mesh = rig.bear!.mesh;
    const pos = mesh.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    let low = Infinity;
    mesh.updateMatrixWorld(true);
    for (let i = 0; i < pos.count; i += 2) {
      mesh.getVertexPosition(i, v);
      low = Math.min(low, v.applyMatrix4(mesh.matrixWorld).y);
    }
    return low;
  }

  function debugText(): string {
    const s = state();
    const mode = s.grinding ? `grinding ${s.grindStyle ?? ''}` : s.grounded ? 'grounded' : 'airborne';
    const events = log.slice(-6).reverse().map((e) => `${e.t.toFixed(2).padStart(7)} ${e.type}${e.detail ? ` ${e.detail}` : ''}`);
    return [`fps    ${s.fps.toFixed(0)}`, `speed  ${s.speed.toFixed(2)} m/s ${s.fakie ? 'fakie' : 'regular'}`, `state  ${mode}${s.charging ? ' charging' : ''}`, `rider  ${s.rider.state}`, `score  ${s.score}`, 'events', ...events].join('\n');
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
    const realDt = Math.min((now - last) / 1000, DT * MAX_STEPS);
    const frameDt = paused ? 0 : realDt * timeScale;
    last = now;
    acc += frameDt;
    while (acc >= DT && !paused) {
      step(DT);
      acc -= DT;
    }
    render(acc / DT, frameDt);
    fpsAcc += realDt;
    fpsFrames++;
    if (fpsAcc > 0.5) {
      fps = fpsFrames / fpsAcc;
      fpsAcc = fpsFrames = 0;
      debugEl.textContent = debugText();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---- A scripted ollie beside a rail (the grind jump assist's check) ---------------------------------------------
  type YardRail = { name: string; points: THREE.Vector3[] };
  const rails = (park as unknown as { railList: YardRail[] }).railList;
  const cam = (rig as unknown as { cam: { groundBasis(): { f: THREE.Vector3; r: THREE.Vector3 } } }).cam;
  /** Per rail, the colliders of its piece; the ground. Found once, before anything is switched off (a query does not
   * see a collider switched back on until the world steps). */
  let pieces: Map<string, Set<number>> | null = null;
  let groundHandle = -1;
  const ownCollider = (c: RAPIER.Collider) => c.parent()?.handle === rig.board.chassis.body.handle;
  function findPieces(): Map<string, Set<number>> {
    const out = new Map<string, Set<number>>();
    const hit = world.castRay(new RAPIER.Ray({ x: YARD_SPAWN.x, y: 2, z: YARD_SPAWN.z }, { x: 0, y: -1, z: 0 }), 5, true, undefined, undefined, undefined, rig.board.chassis.body);
    groundHandle = hit ? hit.collider.handle : -1;
    for (const rail of rails) {
      const set = new Set<number>();
      world.forEachCollider((c) => {
        if (park.railOf(c) === rail) set.add(c.handle);
      });
      // The rest of the piece (posts, a ledge's body): what stands on the rail's line.
      for (let i = 0; i + 1 < rail.points.length; i++) {
        const a = rail.points[i], b = rail.points[i + 1];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len < 1e-3) continue;
        const yaw = Math.atan2(b.x - a.x, b.z - a.z);
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        world.intersectionsWithShape({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 4 + 0.05, z: (a.z + b.z) / 2 }, q, new RAPIER.Cuboid(0.08, (a.y + b.y) / 4, len / 2), (c) => {
          if (c.handle !== groundHandle && !ownCollider(c)) set.add(c.handle);
          return true;
        });
      }
      out.set(rail.name, set);
    }
    return out;
  }
  /** Every collider back on (after a solo run). */
  let soloed = false;
  function unsolo(): void {
    if (!soloed) return;
    world.forEachCollider((c) => c.setEnabled(true));
    soloed = false;
  }
  /**
   * An ollie beside a rail with the stick held at it, as a player goes for a grind: the board rolls in `side` metres to
   * the rail's right (looking from its first point to its last; negative: its left), along it (`dir` 1) or back (-1),
   * regular or fakie, at `speed`; it crouches for 0.5 s and pops so it comes down a little past the rail's middle; from
   * just after the pop the stick points straight at the rail (in the world, whatever the camera is doing). `solo`
   * (default) switches every other collider off for the run (the yard's flat bar has the long ledge 0.2 m off its
   * right side, and fences stand in the way of a fast run-up); they come back on with the next place or run, or 3 s on.
   */
  function railJump(name: string, o: { side?: number; dir?: number; fakie?: boolean; speed?: number; solo?: boolean } = {}): void {
    const rail = rails.find((r) => r.name === name);
    if (!rail) throw new Error(`no rail ${name}`);
    const side = o.side ?? 0.6, dir = o.dir ?? 1, speed = o.speed ?? 6;
    const a = rail.points[0], b = rail.points[rail.points.length - 1];
    const along = new THREE.Vector3(b.x - a.x, 0, b.z - a.z);
    const len = along.length();
    along.divideScalar(len);
    const right = new THREE.Vector3(-along.z, 0, along.x);
    const travel = along.clone().multiplyScalar(dir);
    const HOLD = 0.5, AIR = 0.6;
    const touch = (dir > 0 ? a : b).clone().addScaledVector(travel, 0.55 * len);
    const start = touch.addScaledVector(travel, -speed * (AIR + HOLD)).addScaledVector(right, side);
    unsolo();
    pieces ??= findPieces();
    if (o.solo ?? true) {
      const keep = pieces.get(name) ?? new Set<number>();
      world.forEachCollider((c) => {
        if (!ownCollider(c) && c.handle !== groundHandle) c.setEnabled(keep.has(c.handle));
      });
      soloed = true;
    }
    const board = rig.board as unknown as { state: { isGrinding: boolean }; grind: { endGrind(launch: boolean): void } };
    if (board.state.isGrinding) board.grind.endGrind(false);
    const yaw = Math.atan2(travel.x, travel.z) + (o.fakie ? Math.PI : 0);
    rig.place({ x: start.x, y: 0, z: start.z }, yaw);
    rig.board.chassis.setLinearVelocity(travel.clone().multiplyScalar(speed));
    let t = 0;
    scripted = (dt) => {
      t += dt;
      if (t > 3) {
        scripted = null;
        unsolo();
      }
      let x = 0, y = 0;
      // Not at the release itself: a stick then would be a flip gesture.
      if (t > HOLD + 0.05 && t < HOLD + 1.6) {
        const p = rig.board.chassis.position;
        const across = Math.sign((a.x - p.x) * right.x + (a.z - p.z) * right.z);
        const { f, r } = cam.groundBasis();
        x = across * (r.x * right.x + r.z * right.z);
        y = across * (f.x * right.x + f.z * right.z);
      }
      return { move: { x, y }, action: t <= HOLD };
    };
  }

  window.__game = {
    state,
    input: scriptedInput(input),
    /** Put the board somewhere still (x, z on the ground, yaw in radians). */
    place: (x: number, z: number, yaw = 0) => {
      scripted = null;
      unsolo();
      rig.place({ x, y: 0, z }, yaw);
    },
    /** Put the board somewhere already rolling at `speed` m/s along `yaw` (a test's run-up to a rail). */
    launch: (x: number, z: number, yaw: number, speed: number) => {
      scripted = null;
      unsolo();
      rig.place({ x, y: 0, z }, yaw);
      rig.board.chassis.setLinearVelocity(new THREE.Vector3(Math.sin(yaw) * speed, 0, Math.cos(yaw) * speed));
    },
    railJump,
    /** The grind jump assist on or off (Featherless's GrindJumpAssist, GRIND.jumpAssist). */
    jumpAssist: (on: boolean) => {
      (GRIND as { jumpAssist: boolean }).jumpAssist = on;
    },
    /** Stop the clock (true) or run it again; the page keeps drawing. */
    pause: (on: boolean) => {
      paused = on;
    },
    /** Stop the clock at the next board event of this type or when the rider enters this state. */
    pauseOn: (what: string | null) => {
      pauseOn = what;
    },
    /**
     * Runs `seconds` of game time at once, tick by tick, each tick drawn (so the rider's animator steps too), whatever
     * the machine's load: for tests that must not depend on when a wall-clock poll comes back. Stops the clock first and
     * leaves it stopped; returns state().
     */
    advance: (seconds: number) => {
      paused = true;
      acc = 0;
      const n = Math.round(seconds / DT);
      for (let i = 0; i < n; i++) {
        step(DT);
        render(0, DT);
      }
      return state();
    },
    /** Slow motion (0.25) or normal (1). */
    timeScale: (k: number) => {
      timeScale = Math.max(0, k);
    },
    /** Look at the rider from an offset ([x, y, z] metres from its chest), or back to the skate camera (null). */
    look: (offset: [number, number, number] | null) => {
      lookFrom = offset ? new THREE.Vector3(...offset) : null;
    },
    /** The bear's helmet colour (any CSS colour). */
    helmet: (color: string) => rig.setHelmetColor(color),
    /** Start recording every drawn frame (true), or stop and hand the frames over (false). */
    trace: (on: boolean) => {
      const out = tracing;
      tracing = on ? [] : null;
      return on ? null : out;
    },
    /** For the console: the rig, the park, the physics world and the ghosts. */
    debug: {
      rig,
      park,
      world,
      scene,
      ghosts: ghosts.map((g) => g.remote),
      /** The lab's shapes (?lab=1, dev/yardLab.ts), or null. */
      lab,
      /** One fixed tick of the page's own step (the board, the world, the combo tracker) and its frame drawn (the rider's
       * animator, which times the pushes), with the clock stopped. */
      tick: () => {
        paused = true;
        step(DT);
        render(0, DT);
      },
      /** The combo tracker (src/game/skater/ComboTracker.ts). */
      tracker,
      /** Upgrade factors on the board (src/game/skater/boardStats.ts): the given ones change, the rest stay. */
      applyStats: (partial: Partial<BoardStats>) => {
        boardStats = { ...boardStats, ...partial };
        applyBoardStats(boardStats);
        return boardStats;
      },
      /** A Rocket tail burst: `dv` m/s over `seconds`. */
      rocket: (dv: number, seconds = 0.6) => rocket.start(dv, seconds),
    },
  };
  document.getElementById('loading')?.remove();
}

interface Ghost {
  remote: RemoteSkater;
  /** Queue a pack the stand-in network delivers later. */
  send(t: number, pack: unknown[]): void;
  render(now: number, frameDt: number): void;
  events: { t: number; type: string }[];
  states: { t: number; state: string }[];
}

/**
 * The stand-in network: ghost i gets every pack `GHOST_LATENCY + i * GHOST_LATENCY_STEP` seconds late, give or take
 * the jitter (so now and then one arrives out of order and is dropped, as on a real network), and rides
 * `(i + 1) * GHOST_SPACING` metres to the side.
 */
async function makeGhosts(scene: THREE.Scene, n: number): Promise<Ghost[]> {
  const out: Ghost[] = [];
  for (let i = 0; i < n; i++) {
    const remote = await RemoteSkater.create({ parent: scene, helmet: playerColor(i + 1) });
    remote.group.position.x = (i + 1) * GHOST_SPACING;
    const inFlight: { at: number; t: number; pack: unknown[] }[] = [];
    const latency = GHOST_LATENCY + i * GHOST_LATENCY_STEP;
    const g: Ghost = {
      remote,
      events: [],
      states: [],
      send: (t, pack) => inFlight.push({ at: t + latency + (Math.random() * 2 - 1) * GHOST_JITTER, t, pack }),
      render: (now, frameDt) => {
        for (let j = 0; j < inFlight.length; ) {
          if (inFlight[j].at <= now) {
            remote.push(inFlight[j].t, inFlight[j].pack, null, now);
            inFlight.splice(j, 1);
          } else j++;
        }
        remote.render(now, frameDt);
        if (g.states[g.states.length - 1]?.state !== remote.riderState) {
          g.states.push({ t: round(now), state: remote.riderState });
          if (g.states.length > 60) g.states.shift();
        }
      },
    };
    remote.onEvent((e) => {
      g.events.push({ t: round(e.t), type: e.type });
      if (g.events.length > 40) g.events.shift();
    });
    out.push(g);
  }
  return out;
}

function describe(e: BoardEvent): string | undefined {
  if (e.type === 'ollie') return (e.trick as { name?: string } | null)?.name ?? (e.fakie ? 'fakie' : undefined);
  if (e.type === 'grindStart' || e.type === 'grindEnd') return String(e.style ?? '');
  if (e.type === 'flipLanded') return `${e.id} ${Number(e.completion).toFixed(2)}`;
  if (e.type === 'land') return `${Number(e.airTime ?? 0).toFixed(2)} s`;
  return undefined;
}

/**
 * The combo on screen, drawn from the tracker's list and the shared rules' scoreCombo (upstream's TrickHud look: the
 * names, points × multiplier, the link bar, the banked total or the bail popping).
 */
class ComboOverlay {
  private readonly el: HTMLDivElement;
  private readonly names: HTMLDivElement;
  private readonly base: HTMLSpanElement;
  private readonly mult: HTMLSpanElement;
  private readonly bar: HTMLElement;
  private readonly pop: HTMLDivElement;
  private key = '';
  private hideAt = 0;

  constructor() {
    const el = document.createElement('div');
    el.id = 'tricks';
    el.innerHTML = '<div class="combo-names"></div><div class="combo-score"><span class="base"></span><span class="x"></span></div><div class="combo-bar"><i></i></div><div class="combo-pop"></div>';
    document.body.appendChild(el);
    this.el = el;
    this.names = el.querySelector('.combo-names') as HTMLDivElement;
    this.base = el.querySelector('.base') as HTMLSpanElement;
    this.mult = el.querySelector('.x') as HTMLSpanElement;
    this.bar = el.querySelector('.combo-bar i') as HTMLElement;
    this.pop = el.querySelector('.combo-pop') as HTMLDivElement;
  }

  render(tricks: readonly ComboTrick[], linkLeft: number | null, linkFull: number): void {
    if (tricks.length) {
      const s = scoreCombo(tricks, 1);
      const key = s.tricks.map((t) => `${t.label}:${Math.round(t.points)}`).join('|');
      if (key !== this.key) {
        this.key = key;
        this.el.classList.add('on');
        this.names.classList.remove('done', 'bailed');
        this.names.textContent = s.tricks.map((t) => t.label).filter(Boolean).join(' + ');
        this.base.textContent = Math.round(s.base).toLocaleString('en-US');
        this.mult.textContent = s.multiplier > 1 ? ` × ${s.multiplier}` : '';
        this.hideAt = 0;
      }
      this.bar.style.transform = `scaleX(${linkLeft === null ? 1 : Math.max(0, linkLeft / Math.max(1e-6, linkFull))})`;
    } else {
      this.key = '';
      this.bar.style.transform = 'scaleX(0)';
    }
    if (this.hideAt && performance.now() > this.hideAt) {
      this.el.classList.remove('on');
      this.hideAt = 0;
    }
  }

  banked(total: number): void {
    this.popText(`+${total.toLocaleString('en-US')}`, total >= 5000 ? 'big' : '');
    this.names.classList.add('done');
    this.hideAt = performance.now() + 1300;
  }

  bailed(reason: string): void {
    this.popText(reason === 'slam' ? 'Slam!' : 'Bail!', 'bail');
    this.names.classList.add('bailed');
    this.hideAt = performance.now() + 1100;
  }

  private popText(text: string, cls: string): void {
    this.pop.className = `combo-pop ${cls}`;
    this.pop.textContent = text;
    void this.pop.offsetWidth;
    this.pop.classList.add('go');
  }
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
