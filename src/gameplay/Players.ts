/**
 * What the layer draws on and around players: a stand-in figure for a player with no board to draw (the server's
 * bots send an empty pack), the shield bubble, orbit boards, grind sparks, and the one-off bursts of a death, a Second
 * Wind and a (re)spawn. It also answers where a player is, for orb flights and the HUD.
 *
 * Orbit boards and the Sparkler Rails level come from each player's snapshot status (state, so a late joiner sees them).
 */
import * as THREE from 'three';
import type { PlayerSample } from '../net/snapshots';
import { PLAYER_STATUS, REPORT_FLAGS, statusOrbitBoards, statusSparkler } from '../shared/protocol';
import { UP, computeStats, orbitAngle, sparks } from '../shared/rules';
import type { PointBatch } from './batches';
import type { Effects } from './Effects';
import type { Ground } from './ground';
import { CAPACITY, PLAYER_LOOK } from './looks';
import { bubbleMaterial, glowBodyMaterial, paintedMaterial } from './materials';
import { beaconGeometry, bubbleGeometry, miniBoardGeometry, standInGeometry, triangles } from './shapes';
import { Juice, type SkateFx, type SkaterMotion } from './Juice';
import type { Shadows } from './Shadows';
import { KeyedPool, Slots, circlePoint, clamp01, easeOutCubic, hashString01, standMatrix, standMatrixTilted, tangentFrom } from './util';

interface PlayerState extends SkaterMotion {
  id: string;
  /** Feet (the board), planet metres, and the unit direction under it. */
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  prevPos: THREE.Vector3;
  facing: THREE.Vector3;
  /** The sender's flat frame rotation (from its report), for orbit boards. */
  q: THREE.Quaternion;
  status: number;
  hp: number;
  grinding: boolean;
  /** No board pack: the game cannot draw a skater, so the layer draws a stand-in. */
  standIn: boolean;
  colour: THREE.Color;
  colourSet: boolean;
  hitAt: number;
  seen: number;
  sparkAt: number;
  /** Orbit boards and Sparkler Rails level, as the snapshot's status carries them. */
  orbitCards: number;
  sparklerCards: number;
  /** The facing a frame ago, for the turn rate. */
  prevFacing: THREE.Vector3;
}

type BurstKind = 'death' | 'saved' | 'spawn';

interface Burst {
  alive: boolean;
  kind: BurstKind;
  at: THREE.Vector3;
  dir: THREE.Vector3;
  t0: number;
  player: string;
}

const _p = new THREE.Vector3();
const _q = new THREE.Vector3();
const _u = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _inv = new THREE.Quaternion();
const WHITE = new THREE.Color(1, 1, 1);
const SHIELD = new THREE.Color(PLAYER_LOOK.shield);
const SECOND = new THREE.Color(PLAYER_LOOK.secondWind);
const DEATH = new THREE.Color(PLAYER_LOOK.death);
const SPAWN = new THREE.Color(PLAYER_LOOK.spawn);
const SPARK = new THREE.Color(PLAYER_LOOK.sparks);
const ORBIT = new THREE.Color(PLAYER_LOOK.orbitBoard);

/** The grind sparks' reach for a player holding `level` sparkler rails (the rules' `sparks`). */
export function sparkReach(level: number): number {
  return sparks(computeStats(level > 0 ? { 'a-sparkler': level } : {})).radius;
}

// The status carries levels 0..3; computed once so a frame never builds stats.
const SPARK_REACH = [0, 1, 2, 3].map(sparkReach);
const BASE_REACH = SPARK_REACH[0];

function instanced(g: THREE.BufferGeometry, m: THREE.Material, n: number, name: string, colour = true): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(g, m, n);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  if (colour) {
    mesh.setColorAt(0, WHITE);
    mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
  }
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.name = name;
  return mesh;
}

function finish(m: THREE.InstancedMesh, n: number): void {
  m.count = n;
  m.visible = n > 0;
  if (n > 0) {
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
}

export class Players {
  readonly group = new THREE.Group();
  /** Living players' unit directions this frame (for enemies to face and blobs to aim), and how many. */
  readonly dirs: THREE.Vector3[] = Array.from({ length: CAPACITY.players }, () => new THREE.Vector3());
  aliveCount = 0;

  private readonly figures: THREE.InstancedMesh;
  private readonly beacons: THREE.InstancedMesh;
  private readonly boards: THREE.InstancedMesh;
  private readonly bubbles: THREE.InstancedMesh;
  private readonly bubbleAlpha: THREE.InstancedBufferAttribute;
  private readonly bubbleMat = bubbleMaterial();
  private readonly tris: { figure: number; beacon: number; board: number; bubble: number };
  private readonly n = { figure: 0, beacon: 0, board: 0, bubble: 0 };
  private readonly pool = new KeyedPool<string, PlayerState>(() => ({
    id: '',
    pos: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    prevPos: new THREE.Vector3(),
    facing: new THREE.Vector3(),
    q: new THREE.Quaternion(),
    status: 0,
    hp: 1,
    grinding: false,
    standIn: false,
    colour: new THREE.Color(),
    colourSet: false,
    hitAt: -1e9,
    seen: 0,
    sparkAt: 0,
    orbitCards: 0,
    sparklerCards: 0,
    feet: new THREE.Vector3(),
    up: new THREE.Vector3(),
    speed: 0,
    turn: 0,
    height: 0,
    dustOwed: 0,
    airOwed: 0,
    carveOwed: 0,
    contactOwed: 0,
    prevFacing: new THREE.Vector3(),
  }));
  private readonly colours = new Map<string, string>();
  private readonly bursts = new Slots<Burst>(24, () => ({
    alive: false,
    kind: 'death',
    at: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    t0: 0,
    player: '',
  }));
  private stamp = 0;
  private readonly gone: string[] = [];
  private localId: string | null = null;
  private readonly localPos = new THREE.Vector3();
  private localGrinding: boolean | null = null;
  /** Every skater's dust, sparks and stars. */
  readonly juice: Juice;
  private readonly feetOf = (id: string, out: THREE.Vector3): boolean => {
    const s = this.pool.peek(id);
    if (!s) return false;
    this.feet(s, out);
    return true;
  };

  constructor(
    private ground: Ground,
    private readonly glow: PointBatch,
    private readonly dust: PointBatch,
    private readonly shadows: Shadows,
    private readonly effects: Effects,
    private readonly colourOf: (id: string) => string,
  ) {
    this.juice = new Juice(glow, dust);
    const fg = standInGeometry();
    const bg = beaconGeometry();
    const ob = miniBoardGeometry();
    const sb = bubbleGeometry();
    this.tris = { figure: triangles(fg), beacon: triangles(bg), board: triangles(ob), bubble: triangles(sb) };
    this.figures = instanced(fg, paintedMaterial(), CAPACITY.players, 'stand-ins');
    this.beacons = instanced(bg, glowBodyMaterial(1.1), CAPACITY.players, 'stand-in-beacons');
    this.boards = instanced(ob, glowBodyMaterial(0.5), CAPACITY.orbitBoards, 'orbit-boards');
    this.bubbleAlpha = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY.players), 1).setUsage(THREE.DynamicDrawUsage);
    sb.setAttribute('aAlpha', this.bubbleAlpha);
    this.bubbles = instanced(sb, this.bubbleMat, CAPACITY.players, 'shields');
    this.bubbles.renderOrder = 13;
    this.group.add(this.figures, this.beacons, this.boards, this.bubbles);
  }

  setGround(ground: Ground): void {
    this.ground = ground;
    this.clear();
  }

  /** Forgets everyone (colours stay). */
  clear(): void {
    this.pool.clear();
    this.bursts.clear();
    this.juice.clear();
    this.aliveCount = 0;
    for (const m of [this.figures, this.beacons, this.boards, this.bubbles]) finish(m, 0);
  }

  stats(): { standIns: number; triangles: number; drawCalls: number; shields: number; orbitBoards: number } {
    const n = this.n;
    const t = this.tris;
    return {
      standIns: n.figure,
      shields: n.bubble,
      orbitBoards: n.board,
      triangles: n.figure * t.figure + n.beacon * t.beacon + n.board * t.board + n.bubble * t.bubble,
      drawCalls: (n.figure ? 1 : 0) + (n.beacon ? 1 : 0) + (n.board ? 1 : 0) + (n.bubble ? 1 : 0),
    };
  }

  setColour(id: string, css: string): void {
    this.colours.set(id, css);
    const s = this.pool.peek(id);
    if (s) {
      s.colour.set(css);
      s.colourSet = true;
    }
  }

  /** The local skater, drawn by the game from its own physics: effects on it follow this, not the late sample. */
  setLocal(id: string | null, pos: THREE.Vector3 | null, grinding: boolean | null = null): void {
    this.localId = id;
    if (pos) this.localPos.copy(pos);
    this.localGrinding = grinding;
  }

  /** Orbit boards a player holds (from the last sample's status). */
  orbitBoards(id: string): number {
    return this.pool.peek(id)?.orbitCards ?? 0;
  }

  hit(id: string, clock: number): void {
    const s = this.pool.peek(id);
    if (s) s.hitAt = clock;
  }

  /** A player died at `at` (planet metres). */
  death(id: string, at: THREE.Vector3, clock: number): void {
    const b = this.bursts.spawn();
    if (!b) return;
    b.kind = 'death';
    b.player = id;
    b.at.copy(at);
    b.dir.copy(at).normalize();
    b.t0 = clock;
    _c.copy(this.colourFor(id));
    for (let i = 0; i < 26; i++) {
      tangentFrom(b.dir, _u.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5), _t1);
      const sp = 3 + Math.random() * 4;
      const up = 3 + Math.random() * 5;
      const col = i % 2 ? _c : DEATH;
      this.dust.emit(at.x, at.y + 0, at.z, _t1.x * sp + b.dir.x * up, _t1.y * sp + b.dir.y * up, _t1.z * sp + b.dir.z * up, 0.9, 0.3, 0.15, col.r, col.g, col.b, 1, 12, 1);
    }
    this.glow.emit(at.x, at.y, at.z, 0, 0, 0, 0.35, 1.5, 4.5, 1.6, 0.6, 0.4, 1);
  }

  /** Second Wind saved a player. */
  saved(id: string, clock: number): void {
    const s = this.pool.peek(id);
    const b = this.bursts.spawn();
    if (!b || !s) {
      if (b) b.alive = false;
      return;
    }
    b.kind = 'saved';
    b.player = id;
    this.feet(s, b.at);
    b.dir.copy(s.dir);
    b.t0 = clock;
    for (let i = 0; i < 30; i++) {
      tangentFrom(b.dir, _u.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5), _t1);
      const sp = 1.5 + Math.random() * 2;
      const up = 4 + Math.random() * 4;
      this.glow.emit(b.at.x, b.at.y, b.at.z, _t1.x * sp + b.dir.x * up, _t1.y * sp + b.dir.y * up, _t1.z * sp + b.dir.z * up, 1.0, 0.35, 0.05, SECOND.r * 1.4, SECOND.g * 1.4, SECOND.b, 1, 3, 1.5);
    }
  }

  /** A player (re)spawns at the unit direction `dir`. */
  spawn(id: string, dir: THREE.Vector3, clock: number): void {
    const b = this.bursts.spawn();
    if (!b) return;
    b.kind = 'spawn';
    b.player = id;
    b.dir.copy(dir).normalize();
    this.ground.seat(b.dir, 0, b.at);
    b.t0 = clock;
  }

  /**
   * A board event for player `id` at `at` (feet, planet metres; null: where the layer has the player), strength 0..1.
   * Ignored for a player the layer does not know when no place is given.
   */
  skate(id: string, kind: SkateFx, at: THREE.Vector3 | null, strength: number, clock: number): void {
    const s = this.pool.peek(id);
    if (at) _p.copy(at);
    else if (s) this.feet(s, _p);
    else return;
    _u.copy(_p).normalize();
    if (s && s.facing.lengthSq() > 0.5) tangentFrom(_u, s.facing, _t1);
    else tangentFrom(_u, _q.set(0.3, 0.5, 0.8), _t1);
    this.juice.event(id, kind, _p, _u, _t1, strength, clock);
  }

  /** Where a player's head is (planet metres), for numbers and orb flights; false when unknown. */
  position(id: string, out: THREE.Vector3, height = 1.9): boolean {
    const s = this.pool.peek(id);
    if (!s) return false;
    this.feet(s, out).addScaledVector(s.dir, height);
    return true;
  }

  private feet(s: PlayerState, out: THREE.Vector3): THREE.Vector3 {
    return s.id === this.localId ? out.copy(this.localPos) : out.copy(s.pos);
  }

  private colourFor(id: string): THREE.Color {
    const s = this.pool.peek(id);
    if (s?.colourSet) return s.colour;
    return _c.set(this.colours.get(id) ?? this.colourOf(id));
  }

  /** One frame from the sample's players; `time` is the sample's room time (orbit boards turn on the room's clock). */
  update(players: readonly PlayerSample[], time: number, dt: number, clock: number): void {
    const stamp = ++this.stamp;
    const R = this.ground.R;
    this.aliveCount = 0;
    for (const p of players) {
      const fresh = !this.pool.has(p.id);
      const s = this.pool.acquire(p.id);
      if (fresh) {
        s.id = p.id;
        s.hitAt = -1e9;
        s.sparkAt = clock;
        s.colour.set(this.colours.get(p.id) ?? this.colourOf(p.id));
        s.colourSet = true;
        s.facing.set(0, 0, 0);
        s.speed = s.turn = 0;
        s.dustOwed = s.airOwed = s.carveOwed = s.contactOwed = 0;
      }
      s.prevPos.copy(s.pos);
      s.pos.set(p.pos[0], p.pos[1], p.pos[2]);
      if (p.id === this.localId) s.pos.copy(this.localPos);
      if (fresh) s.prevPos.copy(s.pos);
      s.dir.copy(s.pos).normalize();
      const r = p.to;
      s.q.set(r[4], r[5], r[6], r[7]).normalize();
      s.status = p.status;
      s.hp = p.hp;
      s.grinding = p.id === this.localId && this.localGrinding !== null ? this.localGrinding : (r[11] & REPORT_FLAGS.grinding) !== 0;
      s.standIn = (p.packTo?.length ?? 0) === 0;
      s.orbitCards = statusOrbitBoards(p.status);
      s.sparklerCards = statusSparkler(p.status);
      s.seen = stamp;
      _u.subVectors(s.pos, s.prevPos);
      if (_u.lengthSq() > 1e-6) {
        tangentFrom(s.dir, _u, _t1);
        if (s.facing.lengthSq() < 0.5) s.facing.copy(_t1);
        else s.facing.lerp(_t1, Math.min(1, dt * 8));
      }
      if (s.facing.lengthSq() < 0.5) tangentFrom(s.dir, _u.set(0.3, 0.5, 0.8), s.facing);
      tangentFrom(s.dir, s.facing, s.facing);
      // Motion for the juice: ground speed and turn rate (smoothed), height over the ground. A jump of more than
      // 40 m/s is a respawn, not speed.
      if (dt > 0 && !fresh) {
        const v = s.pos.distanceTo(s.prevPos) / dt;
        if (v < 40) s.speed += (v - s.speed) * Math.min(1, dt * 6);
        _u.crossVectors(s.prevFacing, s.facing);
        const w = Math.atan2(_u.dot(s.dir), s.prevFacing.dot(s.facing)) / dt;
        s.turn += (w - s.turn) * Math.min(1, dt * 8);
      }
      s.prevFacing.copy(s.facing);
      s.up.copy(s.dir);
      s.height = s.pos.length() - this.ground.radius(s.dir.x, s.dir.y, s.dir.z);
      if (s.status & PLAYER_STATUS.alive && this.aliveCount < this.dirs.length) this.dirs[this.aliveCount++].copy(s.dir);
    }
    this.gone.length = 0;
    for (const s of this.pool.live.values()) if (s.seen !== stamp) this.gone.push(s.id);
    for (const id of this.gone) this.pool.release(id);

    const n = this.n;
    n.figure = n.beacon = n.board = n.bubble = 0;
    this.juice.begin();
    for (const s of this.pool.live.values()) this.draw(s, time, dt, clock, R);
    for (const b of this.bursts.items) if (b.alive) this.drawBurst(b, clock);
    this.juice.drawStars(clock, this.feetOf);
    finish(this.figures, n.figure);
    finish(this.beacons, n.beacon);
    finish(this.boards, n.board);
    finish(this.bubbles, n.bubble);
    if (n.bubble) this.bubbleAlpha.needsUpdate = true;
    this.bubbleMat.uniforms.uTime.value = clock;
  }

  private draw(s: PlayerState, time: number, dt: number, clock: number, R: number): void {
    if (!(s.status & PLAYER_STATUS.alive)) return;
    const L = PLAYER_LOOK;
    this.feet(s, _p);
    const n = this.n;
    s.feet.copy(_p);
    this.juice.motion(s, dt);

    if (s.standIn && n.figure < CAPACITY.players) {
      // A little figure on a board, swaying into its carve, flashing white when hit.
      const sway = Math.sin(clock * 2.2 + hashString01(s.id) * 6) * 0.08;
      standMatrixTilted(_p, s.dir, s.facing, 0, 0, sway, 1, 1, 1, _m);
      this.figures.setMatrixAt(n.figure, _m);
      const hit = clock - s.hitAt < L.hitFlash ? 1 - (clock - s.hitAt) / L.hitFlash : 0;
      this.figures.setColorAt(n.figure, _c.copy(s.colour).lerp(WHITE, hit));
      n.figure++;
      this.shadows.push(_p, s.dir, 1.3, 1);
      // The beacon: a glowing diamond over the head in the player's colour, so the stand-in is found from afar.
      if (n.beacon < CAPACITY.players) {
        _q.copy(_p).addScaledVector(s.dir, L.beaconHeight + Math.sin(clock * 2.5 + hashString01(s.id) * 9) * 0.12);
        standMatrixTilted(_q, s.dir, s.facing, clock * 2, 0, 0, 0.26, 0.26, 0.26, _m);
        this.beacons.setMatrixAt(n.beacon, _m);
        this.beacons.setColorAt(n.beacon, s.colour);
        n.beacon++;
        this.glow.point(_q.x, _q.y, _q.z, 1.4, s.colour.r, s.colour.g, s.colour.b, 0.55);
      }
    }

    if (s.status & PLAYER_STATUS.shielded && n.bubble < CAPACITY.players) {
      _q.copy(_p).addScaledVector(s.dir, 0.85);
      const k = L.shieldRadius * (1 + 0.03 * Math.sin(clock * 6));
      standMatrix(_q, s.dir, s.facing, k, k * 1.08, k, _m);
      this.bubbles.setMatrixAt(n.bubble, _m);
      this.bubbles.setColorAt(n.bubble, SHIELD);
      (this.bubbleAlpha.array as Float32Array)[n.bubble] = 1;
      n.bubble++;
    }

    // Orbit boards: where the room cuts with them (`orbitAngle` on the room's clock, around the rider in the plane of
    // its own frame).
    const count = s.orbitCards;
    if (count > 0) {
      _inv.copy(s.q).invert();
      _u.set(1, 0, 0).applyQuaternion(_inv);
      tangentFrom(s.dir, _u, _t1);
      _t2.crossVectors(s.dir, _t1);
      const lift = 0.75;
      for (let k = 0; k < count && n.board < CAPACITY.orbitBoards; k++) {
        const a = orbitAngle(time, k, count);
        circlePoint(s.dir, _t1, _t2, UP.orbitRadius / R, a, _q);
        const gr = this.ground.radius(_q.x, _q.y, _q.z);
        // Heading along its circle: the derivative of the circle point.
        _u.copy(_t1).multiplyScalar(-Math.sin(a)).addScaledVector(_t2, Math.cos(a));
        const dirx = _q.x, diry = _q.y, dirz = _q.z;
        _q.multiplyScalar(gr + lift + Math.sin(clock * 6 + k) * 0.08);
        _t1.set(dirx, diry, dirz);
        standMatrixTilted(_q, _t1, _u, 0, 0, 0.5, 1.1, 1.1, 1.1, _m);
        this.boards.setMatrixAt(n.board, _m);
        this.boards.setColorAt(n.board, ORBIT);
        n.board++;
        this.glow.point(_q.x, _q.y, _q.z, 0.9, ORBIT.r, ORBIT.g, ORBIT.b, 0.35);
        if (Math.random() < dt * 30) this.glow.emit(_q.x, _q.y, _q.z, 0, 0, 0, 0.25, 0.3, 0.05, ORBIT.r, ORBIT.g, ORBIT.b, 0.8);
        // The circle-point helper consumed the tangent pair: rebuild it for the next board.
        _inv.copy(s.q).invert();
        _u.set(1, 0, 0).applyQuaternion(_inv);
        tangentFrom(s.dir, _u, _t1);
        _t2.crossVectors(s.dir, _t1);
      }
    }

    // Grind sparks: thrown from the board's trucks, out to the reach where they hurt; a faint ring marks the reach.
    if (s.grinding) {
      const reach = SPARK_REACH[Math.min(s.sparklerCards, 3)];
      const hot = reach > BASE_REACH + 1e-6;
      const rate = hot ? 90 : 55;
      while (s.sparkAt < clock) {
        s.sparkAt += 1 / rate;
        tangentFrom(s.dir, _u.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5), _t1);
        const sp = reach * (2 + Math.random() * 2);
        const up = 1 + Math.random() * 2.5;
        this.glow.emit(_p.x, _p.y, _p.z, _t1.x * sp + s.dir.x * up, _t1.y * sp + s.dir.y * up, _t1.z * sp + s.dir.z * up, 0.3 + Math.random() * 0.2, hot ? 0.16 : 0.12, 0.02, SPARK.r * 1.6, SPARK.g * 1.4, SPARK.b, 1, 9, 2.5);
      }
      this.effects.groundRing(s.dir, reach, 0.12, SPARK, 0.35 + 0.15 * Math.sin(clock * 20), 32, 0.05);
    } else s.sparkAt = clock;
  }

  private drawBurst(b: Burst, clock: number): void {
    const age = clock - b.t0;
    if (b.kind === 'death') {
      const t = age / 0.7;
      if (t >= 1) return void (b.alive = false);
      this.effects.groundRing(b.dir, 0.5 + easeOutCubic(t) * 4, 0.6 * (1 - t) + 0.1, DEATH, 0.8 * (1 - t), 36, 0);
    } else if (b.kind === 'saved') {
      const t = age / 0.9;
      if (t >= 1) return void (b.alive = false);
      const s = this.pool.peek(b.player);
      if (s) this.feet(s, b.at);
      // Two golden rings climbing up the skater and a bright flash.
      for (let k = 0; k < 2; k++) {
        const tt = clamp01(t * 1.4 - k * 0.3);
        if (tt <= 0 || tt >= 1) continue;
        this.effects.groundRing(b.dir, 0.9 + tt * 0.6, 0.16, SECOND, 0.9 * (1 - tt), 28, tt * 2.2, true);
        this.effects.groundRing(b.dir, 0.9 + tt * 0.6, 0.16, SECOND, 0.7 * (1 - tt), 28, tt * 2.2);
      }
      if (age < 0.15) this.glow.point(b.at.x + b.dir.x, b.at.y + b.dir.y, b.at.z + b.dir.z, 4, SECOND.r * 2, SECOND.g * 2, SECOND.b * 1.5, 1 - age / 0.15);
    } else {
      // A (re)spawn: a column of light comes down onto the spot, then a ring spreads from it.
      const T = PLAYER_LOOK.spawnTime;
      const t = age / T;
      if (t >= 1) return void (b.alive = false);
      _c.copy(this.colourFor(b.player));
      const beam = 1 - clamp01((t - 0.55) / 0.45);
      for (let i = 0; i < 6; i++) {
        const h = 0.3 + i * 1.6 * (0.4 + 0.6 * clamp01(t * 3));
        _q.copy(b.at).addScaledVector(b.dir, h);
        this.glow.point(_q.x, _q.y, _q.z, 1.3 - i * 0.12, _c.r * 1.2 + 0.3, _c.g * 1.2 + 0.3, _c.b * 1.2 + 0.3, 0.6 * beam);
      }
      this.effects.groundRing(b.dir, 0.6 + easeOutCubic(t) * 2.4, 0.25, _c, 0.8 * (1 - t), 32, 0);
      this.effects.groundRing(b.dir, 0.6, 0.3, SPAWN, 0.6 * beam, 24, 0, true);
    }
  }
}
