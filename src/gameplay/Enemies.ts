/**
 * The enemies: one instanced mesh per kind (three draw calls for up to 120 creatures), plus their health bars (one
 * more) and contact shadows (shared with the rest of the layer). Each enemy id keeps a small pooled record so it can
 * face where it goes, hop or lumber at the pace it moves, flinch and flash when hit, wind up before a shot, and
 * appear and die with a flourish. Nothing per enemy is in the scene graph.
 */
import * as THREE from 'three';
import type { EnemySample } from '../net/snapshots';
import { ENEMY_STATUS } from '../shared/protocol';
import { ENEMIES, ENEMY_KINDS, SPITTER, type EnemyKind } from '../shared/rules';
import type { PointBatch } from './batches';
import type { Ground } from './ground';
import { CAPACITY, ENEMY_LOOK } from './looks';
import { barMaterial, creatureMaterial } from './materials';
import { CREATURE_TOP, NOMINAL_RADIUS, creatureGeometry, triangles } from './shapes';
import type { Shadows } from './Shadows';
import { KeyedPool, clamp01, easeOutBack, hash01, smoothstep, standMatrixTilted, tangentFrom } from './util';

export interface EnemyState {
  id: number;
  kind: number;
  /** Unit direction now, and last frame. */
  dir: THREE.Vector3;
  prev: THREE.Vector3;
  /** Unit tangent it faces. */
  facing: THREE.Vector3;
  /** Seated position (planet metres) of its feet, this frame. */
  pos: THREE.Vector3;
  /** Ground speed, m/s, smoothed. */
  speed: number;
  hp: number;
  status: number;
  /** Layer-clock times: appeared, last hit, last hurt (for the bar), died, last shot (spitters). */
  born: number;
  hitAt: number;
  hurtAt: number;
  diedAt: number;
  shotAt: number;
  dying: boolean;
  killed: boolean;
  /** Animation phase (hops, steps), advanced by how fast it moves. */
  phase: number;
  /** Frame stamp it was last in the sample. */
  seen: number;
  /** Next ember / frost flake. */
  fxAt: number;
}

const KIND_SCALE = ENEMY_KINDS.map((k) => ENEMIES[k].radius / NOMINAL_RADIUS[k]);
const TOP = ENEMY_KINDS.map((k) => CREATURE_TOP[k] * KIND_SCALE[ENEMY_KINDS.indexOf(k)]);

const _up = new THREE.Vector3();
const _move = new THREE.Vector3();
const _want = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const FROST = new THREE.Color(ENEMY_LOOK.frost);
const BURN = new THREE.Color(ENEMY_LOOK.burn);

class KindMesh {
  readonly mesh: THREE.InstancedMesh;
  readonly fx: THREE.InstancedBufferAttribute;
  readonly triangles: number;
  count = 0;

  constructor(kind: EnemyKind, material: THREE.Material) {
    const g = creatureGeometry(kind);
    this.triangles = triangles(g);
    this.fx = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY.enemiesPerKind * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aFx', this.fx);
    this.mesh = new THREE.InstancedMesh(g, material, CAPACITY.enemiesPerKind);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.name = `enemies-${kind}`;
  }

  begin(): void {
    this.count = 0;
  }

  push(m: THREE.Matrix4, flash: number, frost: number, burn: number, glow: number): void {
    if (this.count >= CAPACITY.enemiesPerKind) return;
    const i = this.count++;
    this.mesh.setMatrixAt(i, m);
    const a = this.fx.array as Float32Array;
    a[i * 4] = flash;
    a[i * 4 + 1] = frost;
    a[i * 4 + 2] = burn;
    a[i * 4 + 3] = glow;
  }

  end(): void {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges();
      this.mesh.instanceMatrix.addUpdateRange(0, this.count * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
      this.fx.clearUpdateRanges();
      this.fx.addUpdateRange(0, this.count * 4);
      this.fx.needsUpdate = true;
    }
  }
}

/** Health bars: camera-facing quads, instanced. */
class Bars {
  readonly mesh: THREE.Mesh;
  private readonly center: THREE.InstancedBufferAttribute;
  private readonly bar: THREE.InstancedBufferAttribute;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private n = 0;

  constructor() {
    const g = new THREE.InstancedBufferGeometry();
    const plane = new THREE.PlaneGeometry(1, 1);
    g.index = plane.index;
    g.setAttribute('position', plane.getAttribute('position'));
    g.setAttribute('uv', plane.getAttribute('uv'));
    this.center = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY.bars * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.bar = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY.bars * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aCenter', this.center);
    g.setAttribute('aBar', this.bar);
    g.instanceCount = 0;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geometry = g;
    const mat = barMaterial(new THREE.Color(ENEMY_LOOK.barHigh), new THREE.Color(ENEMY_LOOK.barLow), new THREE.Color(ENEMY_LOOK.barBack));
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 14;
    this.mesh.name = 'enemy-bars';
  }

  get count(): number {
    return this.n;
  }

  begin(): void {
    this.n = 0;
  }

  push(p: THREE.Vector3, hp: number, alpha: number, width: number): void {
    if (this.n >= CAPACITY.bars) return;
    const i = this.n++;
    const c = this.center.array as Float32Array;
    const b = this.bar.array as Float32Array;
    c[i * 3] = p.x;
    c[i * 3 + 1] = p.y;
    c[i * 3 + 2] = p.z;
    b[i * 4] = hp;
    b[i * 4 + 1] = alpha;
    b[i * 4 + 2] = width;
    b[i * 4 + 3] = ENEMY_LOOK.barHeight;
  }

  end(): void {
    this.geometry.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) {
      this.center.needsUpdate = true;
      this.bar.needsUpdate = true;
    }
  }
}

export class Enemies {
  readonly group = new THREE.Group();
  readonly pool = new KeyedPool<number, EnemyState>(() => ({
    id: 0,
    kind: 0,
    dir: new THREE.Vector3(),
    prev: new THREE.Vector3(),
    facing: new THREE.Vector3(),
    pos: new THREE.Vector3(),
    speed: 0,
    hp: 1,
    status: 0,
    born: 0,
    hitAt: -1e9,
    hurtAt: -1e9,
    diedAt: 0,
    shotAt: -1e9,
    dying: false,
    killed: false,
    phase: 0,
    seen: 0,
    fxAt: 0,
  }));
  private readonly kinds: KindMesh[];
  private readonly bars = new Bars();
  private readonly material = creatureMaterial();
  private stamp = 0;
  private readonly gone: number[] = [];

  constructor(
    private ground: Ground,
    private readonly glow: PointBatch,
    private readonly dust: PointBatch,
    private readonly shadows: Shadows,
  ) {
    this.kinds = ENEMY_KINDS.map((k) => new KindMesh(k, this.material));
    for (const k of this.kinds) this.group.add(k.mesh);
    this.group.add(this.bars.mesh);
  }

  setGround(ground: Ground): void {
    this.ground = ground;
    this.clear();
  }

  /** Drawn creatures (alive and dying) and bars, and their triangles. */
  stats(): { drawn: number; bars: number; triangles: number; drawCalls: number } {
    let drawn = 0;
    let tris = 0;
    let calls = 0;
    for (const k of this.kinds) {
      drawn += k.count;
      tris += k.count * k.triangles;
      if (k.count) calls++;
    }
    if (this.bars.count) calls++;
    return { drawn, bars: this.bars.count, triangles: tris + this.bars.count * 2, drawCalls: calls };
  }

  /** A hit on an enemy (from `hits`): it flinches and flashes; `killed` makes its death bigger. */
  hit(id: number, killed: boolean, clock: number): void {
    const s = this.pool.peek(id);
    if (!s) return;
    s.hitAt = clock;
    s.hurtAt = clock;
    if (killed) s.killed = true;
  }

  /** A spitter near `dir` just shot (a new blob appeared there): it recoils, and its next wind-up is timed from now. */
  noteShot(dir: THREE.Vector3, clock: number): void {
    let best: EnemyState | null = null;
    let bestDot = Math.cos(4 / this.ground.R);
    for (const s of this.pool.live.values()) {
      if (s.dying || ENEMY_KINDS[s.kind] !== 'spitter') continue;
      const d = s.dir.dot(dir);
      if (d > bestDot) {
        bestDot = d;
        best = s;
      }
    }
    if (best) best.shotAt = clock;
  }

  /** Where an enemy is (its middle, planet metres) into `out`; false when it is not drawn. */
  position(id: number, out: THREE.Vector3): boolean {
    const s = this.pool.peek(id);
    if (!s) return false;
    _up.copy(s.dir);
    out.copy(s.pos).addScaledVector(_up, TOP[s.kind] * 0.55);
    return true;
  }

  /** The enemy's top (for numbers over its head). */
  top(id: number, out: THREE.Vector3): boolean {
    const s = this.pool.peek(id);
    if (!s) return false;
    out.copy(s.pos).addScaledVector(s.dir, TOP[s.kind] + 0.3);
    return true;
  }

  clear(): void {
    this.pool.clear();
    for (const k of this.kinds) {
      k.begin();
      k.end();
    }
    this.bars.begin();
    this.bars.end();
  }

  /**
   * One frame: `enemies` from the session's sample, `players` the unit directions of living players (to face a target
   * and time a spitter's wind-up), `dt` real seconds, `clock` the layer's own clock.
   */
  update(enemies: readonly EnemySample[], players: readonly THREE.Vector3[], playerCount: number, dt: number, clock: number): void {
    const stamp = ++this.stamp;
    const R = this.ground.R;
    this.playersRef = players;
    this.playersN = playerCount;
    for (const e of enemies) {
      const fresh = !this.pool.has(e.id);
      const s = this.pool.acquire(e.id);
      if (fresh) this.init(s, e, players, playerCount, clock);
      s.prev.copy(s.dir);
      s.dir.set(e.dir[0], e.dir[1], e.dir[2]);
      s.hp = e.hp;
      s.status = e.status;
      s.seen = stamp;
      // Speed and heading from how far it moved this frame.
      _move.subVectors(s.dir, s.prev);
      const moved = _move.length() * R;
      const v = dt > 0 ? moved / dt : 0;
      s.speed += (Math.min(v, 12) - s.speed) * Math.min(1, dt * 6);
      if (moved > 0.002) tangentFrom(s.dir, _move, _want);
      else if (!this.faceNearest(s, players, playerCount, _want)) _want.copy(s.facing);
      // A spitter holding its ground keeps facing its target.
      if (ENEMY_KINDS[s.kind] === 'spitter') this.faceNearest(s, players, playerCount, _want);
      tangentFrom(s.dir, s.facing, s.facing);
      s.facing.lerp(_want, Math.min(1, dt * ENEMY_LOOK.turnRate));
      tangentFrom(s.dir, s.facing, s.facing);
    }
    // Gone from the sample: dying (the room only removes enemies it killed; a round's end clears through `clear`).
    this.gone.length = 0;
    for (const s of this.pool.live.values()) {
      if (s.seen === stamp) continue;
      if (!s.dying) {
        s.dying = true;
        s.diedAt = clock;
        this.deathBurst(s);
      } else if (clock - s.diedAt > ENEMY_LOOK.dieTime) this.gone.push(s.id);
    }
    for (const id of this.gone) this.pool.release(id);

    for (const k of this.kinds) k.begin();
    this.bars.begin();
    for (const s of this.pool.live.values()) this.draw(s, dt, clock);
    for (const k of this.kinds) k.end();
    this.bars.end();
  }

  private init(s: EnemyState, e: EnemySample, players: readonly THREE.Vector3[], n: number, clock: number): void {
    s.id = e.id;
    s.kind = e.kind;
    s.dir.set(e.dir[0], e.dir[1], e.dir[2]);
    s.prev.copy(s.dir);
    s.speed = 0;
    s.born = clock;
    s.hitAt = s.hurtAt = s.shotAt = -1e9;
    s.dying = s.killed = false;
    s.phase = hash01(e.id) * Math.PI * 2;
    s.fxAt = clock;
    if (!this.faceNearest(s, players, n, s.facing)) tangentFrom(s.dir, _want.set(1, 0.3, 0.2), s.facing);
    // A ring of dust where it climbs out of the ground.
    this.ground.seat(s.dir, 0.1, _pos);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      tangentFrom(s.dir, _want.set(Math.cos(a), Math.sin(a), Math.cos(a + 1)), _move);
      this.dust.emit(_pos.x, _pos.y, _pos.z, _move.x * 2.2, _move.y * 2.2, _move.z * 2.2, 0.5, 0.3, 0.7, 0.93, 0.9, 0.81, 0.45, 0, 3);
    }
  }

  /** `out` = the tangent toward the nearest player; false when there is none. */
  private faceNearest(s: EnemyState, players: readonly THREE.Vector3[], n: number, out: THREE.Vector3): boolean {
    let best = -2;
    let bi = -1;
    for (let i = 0; i < n; i++) {
      const d = players[i].dot(s.dir);
      if (d > best) {
        best = d;
        bi = i;
      }
    }
    if (bi < 0 || best > 0.9999999) return false;
    tangentFrom(s.dir, players[bi], out);
    return true;
  }

  private nearestDistance(s: EnemyState, players: readonly THREE.Vector3[], n: number): number {
    let best = -2;
    for (let i = 0; i < n; i++) best = Math.max(best, players[i].dot(s.dir));
    return best < -1.5 ? Infinity : Math.acos(Math.min(1, best)) * this.ground.R;
  }

  private draw(s: EnemyState, dt: number, clock: number): void {
    const kind = ENEMY_KINDS[s.kind];
    const L = ENEMY_LOOK;
    const scale = KIND_SCALE[s.kind];
    const stunned = (s.status & ENEMY_STATUS.stunned) !== 0;
    const slowed = (s.status & ENEMY_STATUS.slowed) !== 0;
    const burning = (s.status & ENEMY_STATUS.burning) !== 0;
    const pace = stunned ? 0 : slowed ? 0.5 : 1;
    const seed = hash01(s.id * 7 + 3);

    // Appear: grow with a little overshoot. Die: squash flat and swell, flashing white.
    const appear = easeOutBack((clock - s.born) / L.spawnTime);
    const dieT = s.dying ? clamp01((clock - s.diedAt) / L.dieTime) : 0;
    const hitAge = clock - s.hitAt;
    const flinch = hitAge < L.flinchTime ? 1 - hitAge / L.flinchTime : 0;
    let flash = hitAge < L.flashTime ? 1 - hitAge / L.flashTime : 0;
    if (s.dying) flash = Math.max(flash, 1 - dieT * 0.6);

    let lift = 0;
    let pitch = -flinch * L.flinch;
    let roll = 0;
    let yaw = 0;
    let sx = 1;
    let sy = 1;
    let glow = 0;

    if (kind === 'grub') {
      const rate = L.grub.hopRate * clamp01(0.35 + s.speed / ENEMIES.grub.speed) * pace;
      s.phase += dt * rate * Math.PI;
      const hop = Math.abs(Math.sin(s.phase));
      lift = hop * L.grub.hopHeight * (pace > 0 ? 1 : 0);
      // Squashed on landing, stretched in the air.
      const land = 1 - smoothstep(0, 0.35, hop);
      sy = 1 - 0.22 * land + 0.1 * hop;
      sx = 1 + 0.16 * land;
      pitch += 0.15 * Math.cos(s.phase) * pace;
    } else if (kind === 'brute') {
      const rate = L.brute.stepRate * clamp01(0.3 + s.speed / ENEMIES.brute.speed) * pace;
      s.phase += dt * rate * Math.PI * 2;
      roll = Math.sin(s.phase) * L.brute.roll * (pace > 0 ? 1 : 0.2);
      lift = Math.abs(Math.cos(s.phase)) * L.brute.bob * pace;
      pitch += 0.1;
    } else {
      s.phase += dt * L.spitter.swayRate * Math.PI * 2 * (pace || 0.2);
      roll = Math.sin(s.phase) * L.spitter.sway;
      // Wind-up: in range of a skater and a shot nearly due, it leans back and its sac swells; then recoils.
      const sinceShot = clock - Math.max(s.shotAt, s.born);
      const due = SPITTER.shotEvery - sinceShot;
      const inRange = this.lastNearest(s) <= SPITTER.range;
      let wind = 0;
      if (inRange && !stunned && due < L.spitter.windup && due > -1.5) wind = clamp01(1 - due / L.spitter.windup);
      const recoil = sinceShot < 0.3 && s.shotAt > s.born ? 1 - sinceShot / 0.3 : 0;
      pitch += -0.45 * wind + 0.35 * recoil;
      sx = 1 + 0.1 * wind;
      sy = 1 + 0.08 * wind - 0.08 * recoil;
      glow = wind * 1.2;
      if (wind > 0.3 && Math.random() < dt * 20) {
        _pos.copy(s.pos).addScaledVector(s.dir, 1.6 * scale);
        this.glow.emit(_pos.x, _pos.y, _pos.z, s.dir.x, s.dir.y, s.dir.z, 0.3, 0.25, 0.05, 0.75, 1, 0.2, 0.9);
      }
    }
    if (stunned) {
      yaw = Math.sin(clock * 9 + seed * 6) * 0.25;
      roll += Math.sin(clock * 7) * 0.08;
    }

    const size = scale * appear;
    const squash = 1 - dieT * 0.8;
    const swell = 1 + dieT * 0.5;
    const gr = this.ground.radius(s.dir.x, s.dir.y, s.dir.z);
    s.pos.copy(s.dir).multiplyScalar(gr);
    _pos.copy(s.dir).multiplyScalar(gr + lift * (1 - dieT));
    standMatrixTilted(_pos, s.dir, s.facing, yaw, pitch, roll, size * sx * swell, size * sy * squash, size * sx * swell, _m);
    const frost = slowed ? 1 : 0;
    const burn = burning ? 0.55 + 0.45 * Math.sin(clock * 23 + seed * 10) : 0;
    this.kinds[s.kind].push(_m, flash, frost, burn, glow);

    // Contact shadow, shrinking as it hops.
    const radius = ENEMIES[kind].radius;
    this.shadows.push(s.pos, s.dir, radius * 2.4 * appear * (1 - lift * 0.6), 1 - dieT);

    if (s.dying) return;
    const top = TOP[s.kind];
    // Health: a small bar, only for a while after it was hurt and only while it is not at full health. A swarm of
    // untouched enemies shows no bars at all; the one you are working on does.
    const since = clock - s.hurtAt;
    if (since < L.barSeconds && s.hp < 0.999) {
      _pos.copy(s.pos).addScaledVector(s.dir, top + 0.35);
      const alpha = Math.min(1, (L.barSeconds - since) / 0.4);
      this.bars.push(_pos, s.hp, alpha, L.barWidth * (kind === 'brute' ? 1.5 : 1));
    }
    // Status effects: embers, frost flakes, circling stars.
    if (burning && clock >= s.fxAt) {
      s.fxAt = clock + 0.07;
      _pos.copy(s.pos).addScaledVector(s.dir, top * (0.3 + Math.random() * 0.5));
      const j = radius * 0.8;
      _pos.x += (Math.random() - 0.5) * j;
      _pos.y += (Math.random() - 0.5) * j;
      _pos.z += (Math.random() - 0.5) * j;
      _c.copy(BURN);
      this.glow.emit(_pos.x, _pos.y, _pos.z, s.dir.x * 2, s.dir.y * 2, s.dir.z * 2, 0.6, 0.35, 0.08, _c.r * 1.5, _c.g * 1.3, _c.b, 1);
    } else if (slowed && clock >= s.fxAt) {
      s.fxAt = clock + 0.2;
      _pos.copy(s.pos).addScaledVector(s.dir, top * (0.2 + Math.random() * 0.6));
      this.dust.emit(_pos.x, _pos.y, _pos.z, -s.dir.x * 0.4, -s.dir.y * 0.4, -s.dir.z * 0.4, 0.9, 0.16, 0.05, FROST.r, FROST.g, FROST.b, 0.9);
    }
    if (stunned) {
      tangentFrom(s.dir, s.facing, _want);
      _move.crossVectors(s.dir, _want);
      for (let i = 0; i < 3; i++) {
        const a = clock * 5 + (i * Math.PI * 2) / 3;
        const r = radius * 0.7;
        _pos.copy(s.pos)
          .addScaledVector(s.dir, top + 0.15)
          .addScaledVector(_want, Math.cos(a) * r)
          .addScaledVector(_move, Math.sin(a) * r);
        this.glow.point(_pos.x, _pos.y, _pos.z, 0.32, 1.4, 1.2, 0.3, 1);
      }
    }
  }

  /** The distance to the nearest player measured in the last update (cached per enemy through the players list). */
  private lastNearest(s: EnemyState): number {
    return this.nearestDistance(s, this.playersRef, this.playersN);
  }

  private playersRef: readonly THREE.Vector3[] = [];
  private playersN = 0;

  private deathBurst(s: EnemyState): void {
    const kind = ENEMY_KINDS[s.kind];
    const r = ENEMIES[kind].radius;
    const top = TOP[s.kind];
    _pos.copy(s.pos).addScaledVector(s.dir, top * 0.45);
    const L = ENEMY_LOOK[kind];
    _c.set(L.body);
    const n = kind === 'brute' ? 22 : 12;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random();
      tangentFrom(s.dir, _want.set(Math.cos(a), Math.sin(a * 1.3), Math.sin(a)), _move);
      const sp = (2 + Math.random() * 3) * (0.6 + r);
      const upv = 2 + Math.random() * 3;
      this.dust.emit(
        _pos.x, _pos.y, _pos.z,
        _move.x * sp + s.dir.x * upv, _move.y * sp + s.dir.y * upv, _move.z * sp + s.dir.z * upv,
        0.55 + Math.random() * 0.3, 0.3 * (0.5 + r), 0.1, _c.r, _c.g, _c.b, 1, 12, 1.5,
      );
    }
    // A white pop of light.
    this.glow.emit(_pos.x, _pos.y, _pos.z, 0, 0, 0, 0.25, r * 2.2, r * 3.5, 1, 1, 1, 0.9);
  }
}
