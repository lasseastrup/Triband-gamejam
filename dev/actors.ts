/**
 * The gameplay layer's demo and review page: a real room (`LoopbackRoom`) running in the page on a real round's world,
 * a few scripted skaters riding it through real `Session`s, and the layer (`src/gameplay`) drawing what the first
 * skater's session sees: enemies really swarm, waves really kill, orbs really drop and get taken, rounds advance.
 *
 *   dev/actors.html?seed=<n>&players=<1..16>&view=orbit|chase&speed=<x>&stress=1&bare=1
 *
 * The planet here is a stand-in (its terrain mesh flat-shaded in the generator's colours, the sea as a sphere, a few
 * props, one sun and a sky fill), parented the way the game does it: a planet group scaled to radius 1 with the layer
 * in metres under it. The panel triggers every effect on demand; `window.__actors` drives the page from tests
 * (tools/smoke/actors.mjs).
 */
import './yard.css';
import './actors.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LoopbackRoom, Session, memoWorlds } from '../src/net';
import type { EnemySample, ShotSample } from '../src/net/snapshots';
import { colorContext, terrainAlbedo, waterColor } from '../src/planet/colors';
import { Rng } from '../src/core/rng';
import { spawnFrame } from '../src/shared/frame';
import { add, moveAlong, normalize, scale, tangentToward, turnTangent, type Vec3 } from '../src/shared/math';
import { PLAYER_STATUS, REPORT_FLAGS, statusCards, statusOrbitBoards, statusSparkler, type OrbRow, type Report, type WireTrick } from '../src/shared/protocol';
import { ENEMY_STATUS } from '../src/shared/protocol';
import { ENEMY_KINDS, ORBS, SPITTER, UP, trickDef } from '../src/shared/rules';
import { buildGameWorld, type GameWorld } from '../src/shared/world';
import { GameplayLayer, SOUND_NAMES, Sfx, type SkateFx, type SoundName } from '../src/gameplay';
import { PLAYER_LOOK } from '../src/gameplay/looks';

const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => (params.get(k) !== null && Number.isFinite(Number(params.get(k))) ? Number(params.get(k)) : d);
const SEED = num('seed', 1234) >>> 0;
const PLAYERS = Math.max(1, Math.min(16, Math.round(num('players', 4))));
let speed = Math.max(0.1, Math.min(16, num('speed', 1)));
let view: 'orbit' | 'chase' = params.get('view') === 'orbit' ? 'orbit' : 'chase';
if (params.get('bare')) document.body.classList.add('bare');

const errors: string[] = [];
addEventListener('error', (e) => errors.push(String(e.error?.stack ?? e.message)));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.stack ?? e.reason)));

// ---- The scripted skaters ------------------------------------------------------------------------------------------

/** Cards each rider goes for when offered (so the panel's decks and wild cards show up through the real rules). */
const WANTS: string[][] = [
  ['b-fire', 'w-orbit', 'a-sparkler', 'w-chain', 'w-aftershock'],
  ['b-ice', 'w-chain', 'w-aftershock', 's-radius'],
  ['w-orbit', 'w-secondwind', 'a-sparkler', 's-damage'],
  ['w-aftershock', 'b-fire', 's-radius'],
];

/**
 * A scripted skater, like `server/bot.ts` (great circles, turning back at the shore, plausible combos, cards after a
 * moment), with a speed of its own (the slow ones get caught and hurt), grinds now and then (the `grinding` flag:
 * the room's sparks are real), and a taste in cards.
 */
class Rider {
  dir: Vec3 | null = null;
  heading: Vec3 | null = null;
  grindUntil = 0;
  /** Board height over the ground now (a hop's arc), and a steady turn (rad/s) for carving. */
  hop = 0;
  carve = 0;
  /** The board's events, as a real skater's `onEvent` would give them (the page shows them through the layer). */
  onSkate: ((kind: SkateFx, strength: number) => void) | null = null;
  /** Each trick of a combo it sends, with the combo's multiplier so far (the page plays the tick for the chased one). */
  onTrick: ((multiplier: number) => void) | null = null;
  private hopT0 = -1;
  private hopDur = 0;
  private hopPeak = 0;
  private nextHop: number;
  private nextPush: number;
  private nextGrind: number;
  private nextCombo = 0;
  private pickAt: number | null = null;
  private readonly rng: Rng;

  constructor(
    readonly session: Session,
    readonly index: number,
    public speed: number,
  ) {
    this.rng = new Rng(SEED * 31 + index * 7919);
    this.nextGrind = 3 + index;
    this.nextHop = 2 + index * 0.7;
    this.nextPush = 1 + index * 0.3;
    session.on('spawn', (s) => {
      if (s.id !== session.you) return;
      this.dir = s.dir;
      this.heading = s.heading;
    });
    session.on('welcome', () => {
      this.dir = this.heading = null;
      this.pickAt = null;
    });
    session.on('offer', () => (this.pickAt = session.roomTime() + this.rng.range(0.4, 1.5)));
  }

  step(dt: number, world: GameWorld | null): void {
    const s = this.session;
    if (!s.ready || !s.round || !this.dir || !this.heading || !world) return;
    const now = s.roomTime();
    const alive = s.me?.alive ?? false;
    if (alive) this.ride(world, dt);
    // Hops (an ollie, a landing sized by the fall) and pushes, the board events a real skater sends.
    const grinding = now < this.grindUntil;
    if (alive && this.hopT0 < 0 && !grinding && now >= this.nextHop) {
      this.hopT0 = now;
      this.hopPeak = this.rng.range(0.4, 1.6);
      this.hopDur = 2 * Math.sqrt((2 * this.hopPeak) / 9.8);
      this.nextHop = now + this.rng.range(4, 8);
      this.onSkate?.('ollie', this.hopPeak / 1.6);
    }
    if (this.hopT0 >= 0) {
      const k = (now - this.hopT0) / this.hopDur;
      if (k >= 1) {
        this.hopT0 = -1;
        this.hop = 0;
        this.onSkate?.('land', this.hopDur / 1.2);
      } else this.hop = 4 * this.hopPeak * k * (1 - k);
    }
    if (alive && this.hopT0 < 0 && !grinding && now >= this.nextPush) {
      this.nextPush = now + this.rng.range(1.8, 3.2);
      this.onSkate?.('push', 0.6);
    }
    const p = scale(this.dir, world.groundRadius(this.dir) + 0.3 + this.hop);
    const f = spawnFrame(this.dir, this.heading, world.radius);
    if (now >= this.nextGrind) {
      this.grindUntil = now + this.rng.range(1, 2);
      this.nextGrind = now + this.rng.range(7, 12);
    }
    const flags = (this.hop > 0.05 ? REPORT_FLAGS.airborne : REPORT_FLAGS.grounded) | (grinding ? REPORT_FLAGS.grinding : 0);
    const report: Report = [p[0], p[1], p[2], alive ? this.speed : 0, ...f.q, ...f.c, flags];
    s.report(report, []);
    if (s.offer && this.pickAt !== null && now >= this.pickAt) {
      const want = WANTS[this.index % WANTS.length];
      let pick = s.offer.cards.findIndex(([id]) => want.includes(id));
      if (pick < 0) pick = this.rng.int(0, s.offer.cards.length - 1);
      s.pick(pick);
      this.pickAt = null;
    }
    if (now >= this.nextCombo && alive && s.round.phase === 'playing') {
      this.nextCombo = now + this.rng.range(3, 7);
      const combo = this.makeCombo();
      s.combo(combo);
      combo.forEach((_, i) => setTimeout(() => this.onTrick?.(i + 1), (i * 350) / speed));
    }
  }

  private ride(world: GameWorld, dt: number): void {
    let dir = this.dir!;
    let t = tangentToward(dir, add(dir, this.heading!)) ?? this.heading!;
    t = turnTangent(dir, t, (this.carve || this.rng.range(-0.7, 0.7)) * dt);
    const a = (this.speed * dt) / world.radius;
    const next = moveAlong(dir, t, a);
    if (world.onMainland(next)) {
      t = normalize(add(scale(dir, -Math.sin(a)), scale(t, Math.cos(a))));
      dir = next;
    } else t = turnTangent(dir, t, Math.PI * this.rng.range(0.6, 1.4));
    this.dir = dir;
    this.heading = t;
  }

  /** Two to five tricks it has unlocked: big enough combos for waves that read. */
  private makeCombo(): WireTrick[] {
    const unlocked = this.session.me?.stats.tricks ?? ['Ollie', 'kickflip'];
    const n = this.rng.int(2, 5);
    const out: WireTrick[] = [];
    for (let i = 0; i < n; i++) {
      const id = unlocked[this.rng.int(0, unlocked.length - 1)];
      const family = trickDef(id)?.family;
      if (family === 'grind') out.push([id, 0, Math.round(this.rng.range(0.3, 1.8) * 100) / 100, 0]);
      else if (family === 'spin') out.push([id, 180 * this.rng.int(1, 2), 0, 0]);
      else if (family === 'air') out.push([id, 0, 0, Math.round(this.rng.range(0.6, 2.5) * 10) / 10]);
      else out.push([id, 0, 0, 0]);
    }
    return out;
  }
}

// ---- The stand-in planet -------------------------------------------------------------------------------------------

/** The round's terrain flat-shaded in the generator's own colours, the sea, and the props as simple shapes. */
function buildPlanet(world: GameWorld): THREE.Group {
  const g = new THREE.Group();
  const m = world.terrain.mesh;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  const V = m.positions.length / 3;
  const col = new Float32Array(V * 3);
  const ctx = colorContext(world.spec.params);
  const out = [0, 0, 0];
  for (let v = 0; v < V; v++) {
    const x = m.positions[v * 3], y = m.positions[v * 3 + 1], z = m.positions[v * 3 + 2];
    const l = Math.hypot(x, y, z);
    const slope = 1 - (m.normals[v * 3] * x + m.normals[v * 3 + 1] * y + m.normals[v * 3 + 2] * z) / l;
    terrainAlbedo(ctx, m.data[v * 4], m.data[v * 4 + 1], m.data[v * 4 + 2], m.data[v * 4 + 3], slope, out);
    col[v * 3] = out[0];
    col[v * 3 + 1] = out[1];
    col[v * 3 + 2] = out[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (m.indices) geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
  const terrain = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  terrain.scale.setScalar(world.radius);
  terrain.name = 'terrain';
  g.add(terrain);

  const wc = waterColor(world.spec.params, 0.05, [0, 0, 0, 0]);
  const sea = new THREE.Mesh(
    new THREE.SphereGeometry(world.waterRadius, 96, 64),
    new THREE.MeshLambertMaterial({ color: new THREE.Color(wc[0], wc[1], wc[2]), transparent: true, opacity: 0.85 }),
  );
  sea.name = 'sea';
  g.add(sea);

  // Props: trees, rocks and houses as one instanced shape per kind, so the ground reads like the game's.
  const shapes: Record<string, THREE.BufferGeometry> = {
    conifer: new THREE.ConeGeometry(0.22, 0.8, 6).translate(0, 0.4, 0),
    broadleaf: new THREE.IcosahedronGeometry(0.3, 0).translate(0, 0.42, 0),
    rock: new THREE.DodecahedronGeometry(0.4, 0).translate(0, 0.15, 0),
    house: new THREE.BoxGeometry(0.7, 0.6, 0.7).translate(0, 0.3, 0),
    tower: new THREE.BoxGeometry(0.5, 1.2, 0.5).translate(0, 0.6, 0),
  };
  const mat = new THREE.MeshLambertMaterial({ flatShading: true });
  const mtx = new THREE.Matrix4();
  const up = new THREE.Vector3();
  const fw = new THREE.Vector3();
  const xa = new THREE.Vector3();
  const c = new THREE.Color();
  for (const set of world.props.sets) {
    const shape = shapes[set.kind] ?? shapes.rock;
    const inst = new THREE.InstancedMesh(shape, mat, Math.max(1, set.count));
    for (let i = 0; i < set.count; i++) {
      up.fromArray(set.ups, i * 3);
      fw.fromArray(set.forwards, i * 3);
      xa.crossVectors(up, fw);
      const s = set.scales[i] * world.radius;
      mtx.makeBasis(xa.multiplyScalar(s), up.clone().multiplyScalar(s), fw.clone().multiplyScalar(s));
      mtx.setPosition(set.positions[i * 3] * world.radius, set.positions[i * 3 + 1] * world.radius, set.positions[i * 3 + 2] * world.radius);
      inst.setMatrixAt(i, mtx);
      inst.setColorAt(i, c.setRGB(set.colors[i * 3], set.colors[i * 3 + 1], set.colors[i * 3 + 2]));
    }
    inst.count = set.count;
    g.add(inst);
  }
  return g;
}

// ---- Page ----------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const debug = document.getElementById('debug')!;
  const loading = document.getElementById('loading')!;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#9fd3f2');
  const camera = new THREE.PerspectiveCamera(45, 1, 0.0005, 50);
  const sun = new THREE.DirectionalLight('#fff3dc', 2.4);
  const sky = new THREE.HemisphereLight('#cfe8ff', '#5a5246', 1.1);
  scene.add(sun, sky, sun.target);

  // The planet as the game holds it: a group whose radius is 1, the layer under it in metres.
  const planet = new THREE.Group();
  scene.add(planet);
  const worlds = memoWorlds(buildGameWorld);
  const room = new LoopbackRoom({ seed: SEED, buildWorld: worlds });

  // Sim time: the sessions' clocks run on it, so `speed` fast-forwards the room and the interpolation together.
  let simTime = 0;
  const riders: Rider[] = [];
  for (let i = 0; i < PLAYERS; i++) {
    const s = new Session({ name: `Rider ${i + 1}`, connect: () => room.connect(), now: () => simTime, reconnect: false });
    // A spread of speeds: the slow ones get caught, the fast ones show the speed juice (dust trail, air streaming past).
    riders.push(new Rider(s, i, [6.2, 5.0, 11.5, 5.6, 9.0, 4.6, 12.5, 7.0][i % 8]));
  }
  const me = riders[0];
  const session = me.session;
  // The sounds, on the engine's audio context (it starts on the first click or key, as in the game).
  const sfx = new Sfx();
  sfx.attach(session);
  me.onTrick = (m) => sfx.trick(m);

  let world: GameWorld | null = null;
  let layer: GameplayLayer | null = null;
  let planetMesh: THREE.Group | null = null;
  const counts = { waves: 0, hits: 0, kills: 0, orbsDropped: 0, orbsTaken: 0, orbsExpired: 0, deaths: 0, arcs: 0, fires: 0, saved: 0, spawns: 0, rounds: 0, picked: 0 };
  const colours = new Map<string, string>();
  const colourOf = (id: string) => {
    if (!colours.has(id)) colours.set(id, PLAYER_LOOK.palette[colours.size % PLAYER_LOOK.palette.length]);
    return colours.get(id)!;
  };

  function useWorld(seed: number): void {
    const w = worlds(seed);
    if (w === world) return;
    world = w;
    if (planetMesh) planet.remove(planetMesh);
    planetMesh = buildPlanet(w);
    planet.add(planetMesh);
    planet.scale.setScalar(1 / w.radius);
    if (!layer) {
      layer = new GameplayLayer({ world: w, colourOf });
      layer.attach(session);
      sfx.setPlaces(layer);
      // Every rider's board events, as the game hands RemoteSkater.onEvent (and the local rig's) to the layer.
      for (const r of riders) r.onSkate = (kind, strength) => r.session.you && layer?.skate(r.session.you, kind, null, strength);
    } else layer.setWorld(w);
    planet.add(layer.group);
    counts.rounds++;
  }
  session.on('welcome', (w) => useWorld(w.round.seed));
  session.on('phase', (p) => {
    if (p.round.phase === 'countdown' || p.round.phase === 'playing') useWorld(p.round.seed);
  });
  session.on('wave', () => counts.waves++);
  session.on('hits', (m) => {
    counts.hits += m.h.length;
    for (const h of m.h) if (h[0] === 0 && h[3]) counts.kills++;
  });
  session.on('orbs', (m) => (counts.orbsDropped += m.o.length));
  session.on('took', (m) => {
    if (m.by) counts.orbsTaken += m.ids.length;
    else counts.orbsExpired += m.ids.length;
  });
  session.on('death', () => counts.deaths++);
  session.on('arcs', (m) => (counts.arcs += m.a.length));
  session.on('fire', () => counts.fires++);
  session.on('saved', () => counts.saved++);
  session.on('spawn', () => counts.spawns++);
  session.on('picked', () => counts.picked++);

  // ---- Demo overrides: the panel's effects on top of the real stream -------------------------------------------

  // orbit / sparkler: -1 leaves the real status alone, 0..3 writes that many cards into your status.
  const fx = { shield: false, slow: false, stun: false, burn: false, stress: false, orbit: -1, sparkler: -1, fast: false, carving: false, mute: false };
  interface FakeShot {
    id: number;
    from: THREE.Vector3;
    to: THREE.Vector3;
    t0: number;
    dur: number;
    sample: ShotSample;
  }
  const fakeShots: FakeShot[] = [];
  let fakeId = -1;
  /** Enemies the panel's "hit" hurt, until when (sim time): their sample hp is lowered as the room's would be. */
  const hurt = new Map<number, number>();
  /** Enemies in the sample the layer drew last frame (the stress mode's included), for the page's state. */
  let drawnSample = 0;
  /** Orbs in the session's table when the layer drew them (same frame), for the page's state. */
  let orbsGiven = 0;
  const shotsShown: ShotSample[] = [];
  const stressEnemies: EnemySample[] = Array.from({ length: 120 }, (_, i) => ({ id: -100000 - i, kind: i % 3, dir: [0, 1, 0] as Vec3, hp: 1, status: 0 }));
  const stressOrbIds: number[] = [];

  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  const t1 = new THREE.Vector3();
  const t2 = new THREE.Vector3();
  const myDir = () => (me.dir ? v.set(me.dir[0], me.dir[1], me.dir[2]) : v.set(0, 1, 0));
  const around = (dir: THREE.Vector3, metres: number, angle: number, out: THREE.Vector3) => {
    t1.set(0.3, 0.8, 0.5).addScaledVector(dir, -dir.dot(t1.set(0.3, 0.8, 0.5))).normalize();
    t2.crossVectors(dir, t1);
    const a = metres / (world?.radius ?? 100);
    const th = angle;
    return out.copy(dir).multiplyScalar(Math.cos(a)).addScaledVector(t1, Math.sin(a) * Math.cos(th)).addScaledVector(t2, Math.sin(a) * Math.sin(th)).normalize();
  };
  const nearestEnemies = (n: number) => {
    const d = myDir().clone();
    return session
      .sample()
      .enemies.map((e) => ({ e, dot: e.dir[0] * d.x + e.dir[1] * d.y + e.dir[2] * d.z }))
      .sort((a, b) => b.dot - a.dot)
      .slice(0, n)
      .map((x) => x.e);
  };
  const addOrbs = (values: number[], spread: number, reservedFor = '', reservedFor2 = '') => {
    const now = session.roomTime();
    const d = myDir().clone();
    values.forEach((val, i) => {
      around(d, 3 + spread * ((i * 0.37) % 1), (i / values.length) * Math.PI * 2, w);
      const id = fakeId--;
      const who = i === values.length - 1 ? reservedFor : i === values.length - 2 ? reservedFor2 : '';
      const row: OrbRow = [id, w.x, w.y, w.z, val, now + ORBS.lifetime, who, who ? now + ORBS.reserved : 0];
      session.orbs.set(id, row);
    });
  };

  const actions: Record<string, () => void> = {
    'wave': () => layer?.wave(myDir(), 7, 30, false, 'plain'),
    'wave big': () => layer?.wave(myDir(), 16, 220, false, 'plain'),
    // A fire wave leaves its burning ground at once, as the room does (its 'fire' goes out with the wave): the panel's
    // wave is drawn straight on the layer, so it lays its patch itself rather than borrow one a rider happens to have.
    'wave fire': () => {
      const d = myDir();
      layer?.wave(d, 10, 60, false, 'fire');
      const id = fakeId--;
      session.fires.set(id, [id, d.x, d.y, d.z, 10 * UP.fireRadius, session.roomTime() + UP.fireSeconds[0], session.you ?? '']);
    },
    'wave ice': () => layer?.wave(myDir(), 10, 60, false, 'ice'),
    'aftershock': () => {
      layer?.wave(myDir(), 10, 60, false, 'plain');
      setTimeout(() => layer?.wave(myDir(), 7.5, 30, true, 'plain'), 500 / speed);
    },
    'arcs': () => {
      const es = nearestEnemies(5);
      if (es.length < 2) return;
      const a: Array<[number, number, number, number, number, number]> = [];
      for (let i = 0; i + 1 < es.length; i++) a.push([...es[i].dir, ...es[i + 1].dir] as [number, number, number, number, number, number]);
      layer?.onArcs({ t: 'arcs', a });
    },
    'fire ground': () => {
      const d = myDir();
      const id = fakeId--;
      session.fires.set(id, [id, d.x, d.y, d.z, 5, session.roomTime() + 5, session.you ?? '']);
    },
    'blob': () => {
      const d = myDir().clone();
      const from = around(d, 11, Math.random() * 6.28, new THREE.Vector3()).clone();
      const id = fakeId--;
      fakeShots.push({ id, from, to: d, t0: simTime, dur: 11 / SPITTER.shotSpeed, sample: { id, dir: [0, 1, 0], height: 0 } });
    },
    'orbs': () => addOrbs([20, 40, 60, 100, 150, 220, 300, 120, 300], 5, 'someone-else', session.you ?? ''),
    'take orbs': () => {
      const d = myDir();
      const ids = [...session.orbs.values()].filter((o) => o[1] * d.x + o[2] * d.y + o[3] * d.z > Math.cos(12 / (world?.radius ?? 100))).map((o) => o[0]);
      for (const id of ids) session.orbs.delete(id);
      layer?.onTook({ t: 'took', ids, by: session.you ?? '', value: 0 });
    },
    'expire orbs': () => {
      const ids = [...session.orbs.keys()].slice(0, 6);
      for (const id of ids) session.orbs.delete(id);
      layer?.onTook({ t: 'took', ids, by: '', value: 0 });
    },
    'hit': () => {
      const near = nearestEnemies(6);
      for (const e of near) hurt.set(e.id, simTime + 3);
      layer?.onHits({ t: 'hits', h: near.map((e) => [0, e.id, 10, 0, session.you ?? ''] as [0, number, number, 0, string]) });
    },
    'slow': () => (fx.slow = !fx.slow),
    'stun': () => (fx.stun = !fx.stun),
    'burn': () => (fx.burn = !fx.burn),
    'shield': () => (fx.shield = !fx.shield),
    'orbit boards': () => (fx.orbit = fx.orbit >= 4 ? 0 : fx.orbit + 1),
    'sparks': () => {
      fx.sparkler = fx.sparkler >= 3 ? 0 : fx.sparkler + 1;
      me.grindUntil = session.roomTime() + 3;
    },
    'second wind': () => layer?.onSaved({ t: 'saved', id: session.you ?? '' }),
    'death': () => {
      const d = myDir();
      const r = (world?.groundRadius([d.x, d.y, d.z]) ?? 100) + 0.3;
      layer?.onDeath({ t: 'death', id: session.you ?? '', by: null, at: [d.x * r, d.y * r, d.z * r] });
    },
    'spawn': () => {
      const d = around(myDir().clone(), 6, 1, new THREE.Vector3());
      layer?.onSpawn({ t: 'spawn', id: session.you ?? '', dir: [d.x, d.y, d.z], heading: [1, 0, 0], shield: 2 });
    },
    'stress': () => {
      fx.stress = !fx.stress;
      for (const id of stressOrbIds) session.orbs.delete(id);
      stressOrbIds.length = 0;
      if (fx.stress) {
        const now = session.roomTime();
        const d = myDir().clone();
        for (let i = 0; i < 150; i++) {
          around(d, 4 + ((i * 7.3) % 30), i * 2.39996, w);
          const id = -500000 - i;
          stressOrbIds.push(id);
          session.orbs.set(id, [id, w.x, w.y, w.z, 20 + ((i * 37) % 281), now + 10000, '', 0]);
        }
      }
    },
    'camera': () => (view = view === 'chase' ? 'orbit' : 'chase'),
    // Skate juice on the chased skater (the riders' own pushes, hops and landings show it all the time).
    'push': () => layer?.skate(session.you ?? '', 'push', null, 1),
    'ollie': () => layer?.skate(session.you ?? '', 'ollie', null, 1),
    'land': () => layer?.skate(session.you ?? '', 'land', null, 0.3),
    'land big': () => layer?.skate(session.you ?? '', 'land', null, 1),
    'carve': () => layer?.skate(session.you ?? '', 'carve', null, 1),
    'bump': () => layer?.skate(session.you ?? '', 'bump', null, 1),
    'bail': () => {
      layer?.skate(session.you ?? '', 'bail', null, 1);
      sfx.bail(false);
    },
    'slam': () => {
      layer?.skate(session.you ?? '', 'slam', null, 1);
      sfx.bail(true);
    },
    'grind': () => (me.grindUntil = session.roomTime() + 3),
    'fast': () => {
      fx.fast = !fx.fast;
      me.speed = fx.fast ? 12.5 : 6.2;
    },
    'carving': () => {
      fx.carving = !fx.carving;
      me.carve = fx.carving ? 1.8 : 0;
    },
    'mute': () => {
      sfx.setMuted(!sfx.muted);
      fx.mute = sfx.muted;
    },
    '20 at once': () => {
      for (let i = 0; i < 20; i++) playSound(SOUND_NAMES[i % SOUND_NAMES.length]);
    },
  };
  /** A sound from the panel: the ones that happen somewhere play 6 m to the chased skater's right, to hear the pan. */
  const PLACED = new Set<SoundName>(['wave', 'wave big', 'aftershock', 'wave fire', 'wave ice', 'enemy hit', 'enemy dies', 'splash', 'other dies', 'blob incoming']);
  function playSound(name: SoundName): void {
    let at: THREE.Vector3 | null = null;
    if (PLACED.has(name) && me.dir && world) {
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      at = ears.clone().addScaledVector(right, 6);
    }
    sfx.play(name, at);
  }
  for (const name of SOUND_NAMES) actions[`sound: ${name}`] = () => playSound(name);
  const panel = document.getElementById('panel')!;
  const groups: Array<[string, string[]]> = [
    ['Waves', ['wave', 'wave big', 'wave fire', 'wave ice', 'aftershock']],
    ['Field', ['fire ground', 'arcs', 'blob', 'orbs', 'take orbs', 'expire orbs']],
    ['Enemies', ['hit', 'slow', 'stun', 'burn', 'stress']],
    ['Players', ['shield', 'orbit boards', 'sparks', 'second wind', 'death', 'spawn']],
    ['Skate', ['push', 'ollie', 'land', 'land big', 'carve', 'bump', 'bail', 'slam', 'grind', 'fast', 'carving']],
    ['Sound', ['mute', '20 at once', ...SOUND_NAMES.map((n) => `sound: ${n}`)]],
    ['View', ['camera']],
  ];
  const toggles = new Set(['slow', 'stun', 'burn', 'shield', 'stress', 'fast', 'carving', 'mute']);
  for (const [title, names] of groups) {
    const h = document.createElement('h3');
    h.textContent = title;
    panel.appendChild(h);
    for (const name of names) {
      const b = document.createElement('button');
      b.textContent = name.startsWith('sound: ') ? name.slice(7) : name;
      b.onclick = () => {
        actions[name]();
        if (toggles.has(name)) b.classList.toggle('on', !!(fx as unknown as Record<string, boolean>)[name]);
      };
      panel.appendChild(b);
    }
  }
  addEventListener('keydown', (e) => {
    if (e.key === 'c' || e.key === 'C') actions.camera();
    if (e.key >= '1' && e.key <= '9') speed = Number(e.key);
  });

  // ---- Cameras -------------------------------------------------------------------------------------------------

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  camera.position.set(0, 1.2, 3.2);
  controls.target.set(0, 0, 0);
  const chasePos = new THREE.Vector3();
  const chaseLook = new THREE.Vector3();
  let chaseReady = false;
  /** A close-up for screenshots: the camera looks at this point from that one (planet metres), or null. */
  let shot: { from: THREE.Vector3; at: THREE.Vector3; up: THREE.Vector3 } | null = null;

  function placeChase(dt: number): void {
    if (!me.dir || !me.heading || !world) return;
    const R = world.radius;
    const d = new THREE.Vector3(...me.dir);
    const h = new THREE.Vector3(...me.heading);
    const p = d.clone().multiplyScalar(world.groundRadius(me.dir) + 0.3);
    // The game's camera: 5.5 m behind and 2.2 m above a skater, looking a little ahead along travel.
    const want = p.clone().addScaledVector(h, -5.5).addScaledVector(d, 2.2);
    const wd = want.clone().normalize();
    const floor = world.groundRadius([wd.x, wd.y, wd.z]) + 0.8;
    if (want.length() < floor) want.copy(wd).multiplyScalar(floor);
    const look = p.clone().addScaledVector(d, 1.0).addScaledVector(h, 2.0);
    const k = chaseReady ? 1 - Math.exp(-dt * 6) : 1;
    chasePos.lerp(want, k);
    chaseLook.lerp(look, k);
    chaseReady = true;
    camera.position.copy(chasePos).multiplyScalar(1 / R);
    camera.up.copy(d);
    camera.lookAt(chaseLook.clone().multiplyScalar(1 / R));
  }

  // ---- Frame ---------------------------------------------------------------------------------------------------

  let last = performance.now();
  const ears = new THREE.Vector3();
  const earsRight = new THREE.Vector3();
  let frameMs = 0;
  let layerMs = 0;
  let fps = 60;
  let calls = 0;
  let tris = 0;
  let layerCalls = 0;
  let worstFrameMs = 0;
  const frameTimes: number[] = [];
  function resize(): void {
    const wdt = innerWidth;
    const hgt = innerHeight;
    renderer.setSize(wdt, hgt, false);
    camera.aspect = wdt / hgt;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  function frame(): void {
    requestAnimationFrame(frame);
    const t0 = performance.now();
    const dt = Math.min(0.1, (t0 - last) / 1000);
    last = t0;
    fps += (1 / Math.max(1e-3, dt) - fps) * 0.05;
    const simDt = dt * speed;
    simTime += simDt;
    // The room at most five ticks per advance; split a fast-forwarded frame into pieces it accepts.
    for (let left = simDt; left > 0; left -= 0.2) room.advance(Math.min(0.2, left));
    for (const r of riders) {
      r.session.update(simDt);
      r.step(simDt, world);
    }
    if (world) loading.style.display = 'none';
    const l0 = performance.now();
    if (layer && world) {
      const sample = session.sample();
      // The panel's overrides, written into this frame's sample.
      if (fx.stress && me.dir) {
        const d = myDir().clone();
        stressEnemies.forEach((e, i) => {
          const a = simTime * (0.15 + (i % 7) * 0.02) + i * 0.7;
          around(d, 5 + (i % 12) * 2.2, a, w);
          e.dir[0] = w.x;
          e.dir[1] = w.y;
          e.dir[2] = w.z;
          e.status = i % 10 === 0 ? ENEMY_STATUS.burning : i % 10 === 1 ? ENEMY_STATUS.slowed : 0;
        });
        sample.enemies = stressEnemies;
      }
      if (fx.slow || fx.stun || fx.burn) {
        const bits = (fx.slow ? ENEMY_STATUS.slowed : 0) | (fx.stun ? ENEMY_STATUS.stunned : 0) | (fx.burn ? ENEMY_STATUS.burning : 0);
        for (const e of sample.enemies) e.status |= bits;
      }
      if (hurt.size) {
        for (const e of sample.enemies) if ((hurt.get(e.id) ?? 0) > simTime) e.hp = Math.min(e.hp, 0.45);
        for (const [id, until] of hurt) if (until <= simTime) hurt.delete(id);
      }
      drawnSample = sample.enemies.length;
      orbsGiven = session.orbs.size;
      for (const p of sample.players) {
        if (p.id !== session.you) continue;
        if (fx.shield) p.status |= PLAYER_STATUS.shielded;
        // The status carries the cards drawn on a player; the panel writes them as the room would.
        const orbit = fx.orbit >= 0 ? fx.orbit : statusOrbitBoards(p.status);
        const sparkler = fx.sparkler >= 0 ? fx.sparkler : statusSparkler(p.status);
        if (fx.orbit >= 0 || fx.sparkler >= 0) p.status = (p.status & 15) | statusCards(orbit, sparkler);
      }
      // The panel's blobs join the room's in an array of the page's own: the session reuses its rows and arrays by
      // index every frame, so nothing of ours may go into them.
      shotsShown.length = 0;
      for (const sh of sample.shots) shotsShown.push(sh);
      sample.shots = shotsShown;
      for (let i = fakeShots.length - 1; i >= 0; i--) {
        const f = fakeShots[i];
        const k = (simTime - f.t0) / f.dur;
        if (k >= 1) {
          fakeShots.splice(i, 1);
          continue;
        }
        const dd = new THREE.Vector3().copy(f.from).lerp(f.to, k).normalize();
        f.sample.dir = [dd.x, dd.y, dd.z];
        f.sample.height = 4 * SPITTER.shotArc * k * (1 - k);
        shotsShown.push(f.sample);
      }
      if (me.dir && world) {
        const p = new THREE.Vector3(...me.dir).multiplyScalar(world.groundRadius(me.dir) + 0.3 + me.hop);
        layer.setLocal(session.you, p);
        ears.copy(p);
      }
      layer.update(simDt, sample, session.roomTime());
    }
    const l1 = performance.now();

    // Light: the sun stays over the chased skater's shoulder (as the game keeps it day where you skate), or over
    // whatever a close-up looks at.
    const up = shot ? shot.up.clone() : me.dir ? new THREE.Vector3(...me.dir) : new THREE.Vector3(0, 1, 0);
    const side = me.heading ? new THREE.Vector3(...me.heading) : new THREE.Vector3(1, 0, 0);
    side.addScaledVector(up, -side.dot(up));
    if (side.lengthSq() < 1e-8) side.set(up.y, -up.x, 0);
    side.normalize();
    sun.position.copy(up).multiplyScalar(2).addScaledVector(side, -0.8).add(new THREE.Vector3().crossVectors(up, side).multiplyScalar(0.9));
    sun.target.position.set(0, 0, 0);
    sky.position.copy(up);

    if (shot && world) {
      controls.enabled = false;
      const R = world.radius;
      // Never inside a hill: keep the close-up camera at least 0.8 m over the ground under it.
      const fd = shot.from.clone().normalize();
      const floor = world.groundRadius([fd.x, fd.y, fd.z]) + 0.8;
      if (shot.from.length() < floor) shot.from.copy(fd).multiplyScalar(floor);
      camera.position.copy(shot.from).multiplyScalar(1 / R);
      camera.up.copy(shot.up);
      camera.lookAt(shot.at.clone().multiplyScalar(1 / R));
    } else if (view === 'chase') {
      controls.enabled = false;
      placeChase(dt);
    } else {
      controls.enabled = true;
      camera.up.set(0, 1, 0);
      controls.update();
      chaseReady = false;
    }
    // The sounds hear from the chased skater, panned by the camera's right (the same in planet metres: uniform scale).
    if (me.dir) sfx.frame(ears, earsRight.set(1, 0, 0).applyQuaternion(camera.quaternion));
    camera.near = view === 'orbit' && !shot ? 0.01 : 0.0005;
    camera.far = 20;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    calls = renderer.info.render.calls;
    tris = renderer.info.render.triangles;
    const t1x = performance.now();
    frameMs += (t1x - t0 - frameMs) * 0.1;
    layerMs += (l1 - l0 - layerMs) * 0.1;
    worstFrameMs = Math.max(worstFrameMs * 0.995, t1x - t0);
    frameTimes.push(l1 - l0);
    if (frameTimes.length > 240) frameTimes.shift();
    const st = layer?.stats();
    layerCalls = st?.drawCalls ?? 0;
    const sample = session.sample();
    debug.textContent = [
      `room ${session.round?.phase ?? '…'} ${session.roomTime().toFixed(1)} s  ×${speed}  ${view}`,
      `enemies ${sample.enemies.length}  orbs ${session.orbs.size}  blobs ${sample.shots.length}  fires ${session.fires.size}`,
      `waves ${counts.waves}  kills ${counts.kills}  taken ${counts.orbsTaken}  deaths ${counts.deaths}`,
      `draws ${calls} (layer ${layerCalls})  tris ${tris}`,
      `frame ${frameMs.toFixed(2)} ms  layer ${layerMs.toFixed(2)} ms  ${fps.toFixed(0)} fps`,
    ].join('\n');
  }
  requestAnimationFrame(frame);

  // ---- Test API ------------------------------------------------------------------------------------------------

  /** True when any number the layer hands the GPU is not finite. */
  function hasNaN(): boolean {
    let bad = false;
    layer?.group.traverse((o) => {
      if (bad) return;
      const mesh = o as THREE.Mesh;
      const inst = o as THREE.InstancedMesh;
      if (inst.isInstancedMesh) {
        const a = inst.instanceMatrix.array;
        for (let i = 0; i < inst.count * 16; i++) if (!Number.isFinite(a[i])) return void (bad = true);
      }
      const g = mesh.geometry as THREE.BufferGeometry | undefined;
      if (!g) return;
      const n = g.drawRange.count === Infinity ? 0 : g.drawRange.count;
      const pos = g.getAttribute('position');
      if (pos && n > 0) for (let i = 0; i < n * 3; i++) if (!Number.isFinite(pos.array[i])) return void (bad = true);
      for (const name of ['aCenter', 'aBar', 'aFx']) {
        const at = g.getAttribute(name);
        if (at) for (let i = 0; i < at.array.length; i++) if (!Number.isFinite(at.array[i])) return void (bad = true);
      }
    });
    return bad;
  }

  function closeUp(what: string, distance = 4.5, height = 1.6): boolean {
    if (!world || !layer) return false;
    const R = world.radius;
    const d = myDir().clone();
    const at = new THREE.Vector3();
    const upv = new THREE.Vector3();
    const facing = new THREE.Vector3();
    let found = false;
    if (ENEMY_KINDS.includes(what as never)) {
      const k = ENEMY_KINDS.indexOf(what as never);
      let best = -2;
      for (const s of layer.enemies.pool.live.values()) {
        if (s.kind !== k || s.dying) continue;
        const dot = s.dir.dot(d);
        if (dot > best) {
          best = dot;
          at.copy(s.pos);
          upv.copy(s.dir);
          facing.copy(s.facing);
          found = true;
        }
      }
      if (!found) return false;
      const top = what === 'grub' ? 0.6 : 1.3;
      const from = at.clone().addScaledVector(facing, distance).addScaledVector(upv, height);
      shot = { from, at: at.clone().addScaledVector(upv, top), up: upv };
      return true;
    }
    if (what === 'swarm') {
      // The thickest crowd (the sun follows a close-up, so it is lit wherever it is): the enemy with the most others
      // within 12 m, seen from the chased skater's side, above.
      const live = [...layer.enemies.pool.live.values()].filter((s) => !s.dying);
      const near = Math.cos(12 / R);
      let best = -1;
      for (const a of live) {
        let n = 0;
        for (const b of live) if (a.dir.dot(b.dir) > near) n++;
        if (n > best) {
          best = n;
          at.copy(a.pos);
          upv.copy(a.dir);
        }
      }
      if (best < 0) return false;
      // Back toward the skater along the ground (any tangent when the crowd is right on it).
      const back = d.clone().addScaledVector(upv, -d.dot(upv));
      if (back.lengthSq() < 1e-10) back.crossVectors(upv, t1);
      back.normalize();
      shot = { from: at.clone().addScaledVector(back, distance).addScaledVector(upv, height), at: at.clone(), up: upv };
      return true;
    }
    if (what === 'me') {
      const p = d.clone().multiplyScalar(world.groundRadius([d.x, d.y, d.z]) + 0.3);
      const h = me.heading ? new THREE.Vector3(...me.heading) : t1;
      shot = { from: p.clone().addScaledVector(h, distance).addScaledVector(d, height), at: p.clone().addScaledVector(d, 0.9), up: d };
      return true;
    }
    if (what === 'above') {
      const p = d.clone().multiplyScalar(world.groundRadius([d.x, d.y, d.z]));
      const h = me.heading ? new THREE.Vector3(...me.heading) : t1;
      shot = { from: p.clone().addScaledVector(d, height).addScaledVector(h, -distance), at: p.clone().addScaledVector(h, 2), up: d };
      return true;
    }
    void R;
    return false;
  }

  (window as unknown as { __actors: unknown }).__actors = {
    get ready() {
      return !!layer && session.ready && !!me.dir;
    },
    state() {
      const sample = session.sample();
      const byKind = [0, 0, 0];
      for (const e of sample.enemies) byKind[e.kind]++;
      return {
        time: session.roomTime(),
        phase: session.round?.phase ?? null,
        round: session.round?.index ?? 0,
        players: session.players.size,
        you: session.you,
        enemies: sample.enemies.length,
        drawnSample,
        orbsGiven,
        byKind: { grub: byKind[0], brute: byKind[1], spitter: byKind[2] },
        orbs: session.orbs.size,
        shots: sample.shots.length,
        fires: session.fires.size,
        counts: { ...counts },
        layer: layer?.stats() ?? null,
        drawCalls: calls,
        triangles: tris,
        frameMs,
        worstFrameMs,
        layerMs,
        layerMsP95: [...frameTimes].sort((a, b) => a - b)[Math.floor(frameTimes.length * 0.95)] ?? 0,
        fps,
        nan: hasNaN(),
        errors: [...errors],
        view,
        speed,
        R: world?.radius ?? 0,
        fx: { ...fx },
      };
    },
    trigger(name: string) {
      if (!actions[name]) throw new Error(`no action ${name}`);
      actions[name]();
    },
    actions: Object.keys(actions),
    /** The sounds: their names, one by name, the bus's state, and the loudest level heard over `ms`. */
    sounds: [...SOUND_NAMES],
    sound(name: SoundName) {
      playSound(name);
    },
    /** On: the sounds stop listening to the round (so one sound can be heard alone); off: they listen again. */
    soundSolo(on: boolean) {
      if (on) {
        sfx.detach();
        me.onTrick = null;
      } else {
        sfx.attach(session);
        me.onTrick = (m) => sfx.trick(m);
      }
    },
    /** The bus: its voices and counts, and its clock beside the wall clock (seconds), which a check can compare. */
    soundState() {
      return { ...sfx.stats(), muted: sfx.muted, time: sfx.analyser?.context.currentTime ?? 0, wall: performance.now() / 1000 };
    },
    async listen(ms: number) {
      let peak = 0;
      let rms = 0;
      const end = performance.now() + ms;
      while (performance.now() < end) {
        const m = sfx.meter();
        peak = Math.max(peak, m.peak);
        rms = Math.max(rms, m.rms);
        await new Promise((r) => setTimeout(r, 8));
      }
      return { peak, rms };
    },
    setView(vw: 'orbit' | 'chase') {
      view = vw;
      shot = null;
    },
    setSpeed(s: number) {
      speed = s;
    },
    closeUp,
    clearShot() {
      shot = null;
    },
    bare(on: boolean) {
      document.body.classList.toggle('bare', on);
    },
    orbitCamera(x: number, y: number, z: number) {
      shot = null;
      view = 'orbit';
      camera.position.set(x, y, z);
      controls.target.set(0, 0, 0);
    },
    /** Points the orbit camera at the chased skater from `distance` planet radii away. */
    orbitAtMe(distance = 2.6) {
      shot = null;
      view = 'orbit';
      const d = myDir().clone();
      camera.position.copy(d).multiplyScalar(distance);
      controls.target.set(0, 0, 0);
    },
  };
}

main().catch((e) => {
  errors.push(String(e?.stack ?? e));
  console.error(e);
});
