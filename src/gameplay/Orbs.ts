/**
 * Orbs on the ground: glowing gems that bob and turn, sized and coloured by their value, blinking through their last
 * seconds, greyed while they are kept for someone else, flying to whoever took them and popping when they expire.
 * One instanced draw for the gems, one for the rings of the big ones; their glows go in the shared point batch.
 *
 * The orbs are mirrored from the session's `orbs` map every frame (so a welcome, a late join or a round change needs
 * nothing special), and `took` says who took which, for the flight.
 */
import * as THREE from 'three';
import type { OrbRow } from '../shared/protocol';
import type { PointBatch } from './batches';
import type { Ground } from './ground';
import { CAPACITY, ORB_LOOK } from './looks';
import { glowBodyMaterial } from './materials';
import { orbBlink, orbColour, orbHasRing, orbSize } from './orbLook';
import { gemGeometry, orbRingGeometry, triangles } from './shapes';
import type { Shadows } from './Shadows';
import { KeyedPool, clamp01, easeInQuad, easeOutBack, hash01, standMatrixTilted } from './util';

type OrbMode = 'lying' | 'flying' | 'popping';

interface OrbState {
  id: number;
  dir: THREE.Vector3;
  /** Seated on the ground (planet metres); fixed while it lies there. */
  ground: THREE.Vector3;
  /** Where it was drawn last (the start of a flight or a pop). */
  pos: THREE.Vector3;
  value: number;
  expires: number;
  reservedFor: string;
  reservedUntil: number;
  mode: OrbMode;
  /** Layer-clock time it appeared, and when its flight or pop began. */
  born: number;
  t0: number;
  /** Who took it. */
  by: string;
  colour: THREE.Color;
  size: number;
  phase: number;
  seen: number;
}

/** Where a player is, for an orb's flight (provided by the layer). */
export type PlayerLocator = (id: string, out: THREE.Vector3) => boolean;

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _f = new THREE.Vector3(0.2, 0.9, 0.4);
const _c = new THREE.Color();
const GREY = new THREE.Color('#9a9aa8');

export class Orbs {
  readonly group = new THREE.Group();
  private readonly gems: THREE.InstancedMesh;
  private readonly rings: THREE.InstancedMesh;
  private readonly gemTris: number;
  private readonly ringTris: number;
  private readonly pool = new KeyedPool<number, OrbState>(() => ({
    id: 0,
    dir: new THREE.Vector3(),
    ground: new THREE.Vector3(),
    pos: new THREE.Vector3(),
    value: 0,
    expires: 0,
    reservedFor: '',
    reservedUntil: 0,
    mode: 'lying',
    born: 0,
    t0: 0,
    by: '',
    colour: new THREE.Color(),
    size: 0,
    phase: 0,
    seen: 0,
  }));
  private stamp = 0;
  private nGems = 0;
  private nRings = 0;
  private readonly gone: number[] = [];

  constructor(
    private ground: Ground,
    private readonly glow: PointBatch,
    private readonly shadows: Shadows,
    private readonly locate: PlayerLocator,
  ) {
    const gemGeo = gemGeometry();
    const ringGeo = orbRingGeometry();
    this.gemTris = triangles(gemGeo);
    this.ringTris = triangles(ringGeo);
    this.gems = new THREE.InstancedMesh(gemGeo, glowBodyMaterial(0.75), CAPACITY.orbs);
    this.rings = new THREE.InstancedMesh(ringGeo, glowBodyMaterial(0.9), CAPACITY.orbs);
    for (const m of [this.gems, this.rings]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // The instance colour must exist before the first draw so the shader is built with it.
      m.setColorAt(0, _c.set(1, 1, 1));
      m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      this.group.add(m);
    }
    this.gems.name = 'orbs';
    this.rings.name = 'orb-rings';
  }

  setGround(ground: Ground): void {
    this.ground = ground;
    this.clear();
  }

  clear(): void {
    this.pool.clear();
    this.gems.count = this.rings.count = 0;
    this.nGems = this.nRings = 0;
  }

  /** Orbs lying (not flying or popping). */
  get lying(): number {
    let n = 0;
    for (const s of this.pool.live.values()) if (s.mode === 'lying') n++;
    return n;
  }

  stats(): { drawn: number; triangles: number; drawCalls: number } {
    return {
      drawn: this.nGems,
      triangles: this.nGems * this.gemTris + this.nRings * this.ringTris,
      drawCalls: (this.nGems ? 1 : 0) + (this.nRings ? 1 : 0),
    };
  }

  /** Orbs taken by `by` (they fly to that player) or expired (`by` is '': they pop). */
  took(ids: readonly number[], by: string, clock: number): void {
    for (const id of ids) {
      const s = this.pool.peek(id);
      if (!s || s.mode !== 'lying') continue;
      s.mode = by ? 'flying' : 'popping';
      s.by = by;
      s.t0 = clock;
    }
  }

  /**
   * One frame. `orbs` is the session's map (what lies on the ground now); `now` the room's clock (for expiry and
   * reservations); `you` the local player's id (orbs kept for someone else are greyed).
   */
  update(orbs: ReadonlyMap<number, OrbRow>, now: number, you: string | null, dt: number, clock: number): void {
    const stamp = ++this.stamp;
    for (const row of orbs.values()) {
      const id = row[0];
      const fresh = !this.pool.has(id);
      const s = this.pool.acquire(id);
      if (fresh) this.init(s, row, clock);
      if (s.mode === 'lying') s.seen = stamp;
    }
    this.gone.length = 0;
    for (const s of this.pool.live.values()) {
      if (s.mode === 'lying' && s.seen !== stamp) {
        // Gone without a `took` we saw (the session dropped it at expiry, or a missed message): pop it.
        s.mode = 'popping';
        s.t0 = clock;
      }
      if (s.mode === 'flying' && clock - s.t0 > ORB_LOOK.flyTime) this.gone.push(s.id);
      if (s.mode === 'popping' && clock - s.t0 > ORB_LOOK.popTime) this.gone.push(s.id);
    }
    for (const id of this.gone) this.pool.release(id);

    this.nGems = this.nRings = 0;
    for (const s of this.pool.live.values()) this.draw(s, now, you, dt, clock);
    this.finish(this.gems, this.nGems);
    this.finish(this.rings, this.nRings);
  }

  private init(s: OrbState, row: OrbRow, clock: number): void {
    s.id = row[0];
    s.dir.set(row[1], row[2], row[3]).normalize();
    this.ground.seat(s.dir, 0, s.ground);
    s.pos.copy(s.ground);
    s.value = row[4];
    s.expires = row[5];
    s.reservedFor = row[6];
    s.reservedUntil = row[7];
    s.mode = 'lying';
    s.born = clock;
    s.t0 = clock;
    s.by = '';
    orbColour(s.value, s.colour);
    s.size = orbSize(s.value);
    s.phase = hash01(s.id) * Math.PI * 2;
  }

  private draw(s: OrbState, now: number, you: string | null, dt: number, clock: number): void {
    const L = ORB_LOOK;
    const age = clock - s.born;
    const spin = s.phase + clock * L.spinRate;
    const bob = Math.sin(s.phase * 3 + clock * L.bobRate * Math.PI) * L.bob;
    const hover = L.hover + s.size * 0.6;
    let size = s.size;
    let light = 1;
    let alpha = 1;
    // Kept for someone else (a kill bonus): greyed, dimmer, smaller, until it is free for all.
    const others = s.reservedFor !== '' && s.reservedFor !== you && now < s.reservedUntil;
    const mine = s.reservedFor !== '' && s.reservedFor === you && now < s.reservedUntil;
    _c.copy(s.colour);
    if (others) {
      _c.lerp(GREY, L.reservedGrey);
      size *= 0.85;
      light = 0.6;
    }

    if (s.mode === 'lying') {
      // Arrives with a pop out of the ground, as it drops from a kill.
      const a = easeOutBack(age / L.appearTime);
      size *= a;
      light *= orbBlink(s.expires - now);
      _p.copy(s.ground).addScaledVector(s.dir, hover * Math.min(1, a) + bob);
      s.pos.copy(_p);
      this.shadows.push(s.ground, s.dir, s.size * 2.6, 0.7 * light);
    } else if (s.mode === 'flying') {
      // Into the taker: accelerates, shrinks, leaves a short trail.
      const t = clamp01((clock - s.t0) / L.flyTime);
      const k = easeInQuad(t);
      if (this.locate(s.by, _p)) _p.lerp(s.pos, 1 - k);
      else _p.copy(s.pos);
      size *= 1 - 0.7 * t;
      if (Math.random() < dt * 40) this.glow.emit(_p.x, _p.y, _p.z, 0, 0, 0, 0.25, size * 2, 0.02, _c.r, _c.g, _c.b, 0.9);
      if (t >= 1 - 1e-3) this.glow.emit(_p.x, _p.y, _p.z, 0, 0, 0, 0.2, 0.5, 1.4, _c.r, _c.g, _c.b, 0.8);
    } else {
      // Expired: swells and fades with a burst of sparkles.
      const t = clamp01((clock - s.t0) / L.popTime);
      _p.copy(s.pos);
      if (t < 0.05 || clock - s.t0 < dt * 1.5) {
        for (let i = 0; i < 6; i++) {
          this.glow.emit(_p.x, _p.y, _p.z, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, 0.35, 0.18, 0.02, _c.r, _c.g, _c.b, 1, 0, 3);
        }
      }
      size *= 1 + t * 0.8;
      alpha = 1 - t;
      light *= alpha;
    }

    if (size <= 0.001 || alpha <= 0) return;
    // The gem: upright, spinning; a soft glow behind it in the point batch.
    if (this.nGems < CAPACITY.orbs) {
      standMatrixTilted(_p, s.dir, _f, spin, 0, 0, size, size, size, _m);
      this.gems.setMatrixAt(this.nGems, _m);
      this.gems.setColorAt(this.nGems, _c.multiplyScalar(0.35 + 0.65 * light));
      this.nGems++;
    }
    if (orbHasRing(s.value) && this.nRings < CAPACITY.orbs) {
      standMatrixTilted(_p, s.dir, _f, -spin * 0.7, 0.35 * Math.sin(spin), 0, size, size, size, _m);
      this.rings.setMatrixAt(this.nRings, _m);
      this.rings.setColorAt(this.nRings, _c);
      this.nRings++;
    }
    const g = (others ? 0.35 : 0.75) * light;
    this.glow.point(_p.x, _p.y, _p.z, size * 5.5, _c.r, _c.g, _c.b, g);
    if (mine) this.glow.point(_p.x, _p.y, _p.z, size * 9, 1, 0.95, 0.6, 0.35 + 0.25 * Math.sin(clock * 8));
  }

  private finish(m: THREE.InstancedMesh, n: number): void {
    m.count = n;
    m.visible = n > 0;
    if (n > 0) {
      m.instanceMatrix.clearUpdateRanges();
      m.instanceMatrix.addUpdateRange(0, n * 16);
      m.instanceMatrix.needsUpdate = true;
      m.instanceColor!.clearUpdateRanges();
      m.instanceColor!.addUpdateRange(0, n * 3);
      m.instanceColor!.needsUpdate = true;
    }
  }
}
