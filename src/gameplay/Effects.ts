/**
 * The one-off and lasting effects on the ground: shockwaves (and aftershocks, fire-deck and ice-deck waves), burning
 * ground, chain arcs, spitters' blobs with the ring where each will land, and their splashes. They all draw into the
 * shared batches (two ribbon batches, two point batches, the blob mesh), so a dozen at once cost no extra draws.
 */
import * as THREE from 'three';
import type { ShotSample } from '../net/snapshots';
import type { FireRow } from '../shared/protocol';
import { SPITTER } from '../shared/rules';
import type { PointBatch, RibbonBatch } from './batches';
import type { Ground } from './ground';
import { ARC_LOOK, BLOB_LOOK, CAPACITY, FIRE_LOOK, WAVE_LOOK } from './looks';
import { glowBodyMaterial } from './materials';
import { blobGeometry, triangles } from './shapes';
import type { Shadows } from './Shadows';
import { KeyedPool, Slots, circlePoint, clamp01, easeOutCubic, hash01, lerp, standMatrixTilted, tangentPair } from './util';

/** Which deck made a wave: drawn differently. */
export type WaveDeck = 'plain' | 'fire' | 'ice';

interface WaveFx {
  alive: boolean;
  centre: THREE.Vector3;
  t1: THREE.Vector3;
  t2: THREE.Vector3;
  radius: number;
  damage: number;
  after: boolean;
  deck: WaveDeck;
  /** A plain wave's colour, picked once from its strength. */
  colour: THREE.Color;
  t0: number;
  seed: number;
}

interface ArcFx {
  alive: boolean;
  from: THREE.Vector3;
  to: THREE.Vector3;
  t0: number;
  seed: number;
}

interface SplashFx {
  alive: boolean;
  dir: THREE.Vector3;
  t0: number;
}

interface FireFx {
  id: number;
  centre: THREE.Vector3;
  t1: THREE.Vector3;
  t2: THREE.Vector3;
  radius: number;
  until: number;
  born: number;
  seen: number;
  /** Ground radius at each disc vertex (rings + 1) × segments, sampled once: fire does not move. */
  heights: Float32Array;
  emberAt: number;
}

interface ShotFx {
  id: number;
  dir: THREE.Vector3;
  height: number;
  prevHeight: number;
  /** Where it will land (the skater it was aimed at, where they were when it left), or none known. */
  target: THREE.Vector3;
  hasTarget: boolean;
  seen: number;
  born: number;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c0 = new THREE.Vector3();
const _c1 = new THREE.Vector3();
const _d = new THREE.Vector3();
const _e = new THREE.Vector3();
const _f = new THREE.Vector3(0.4, 0.8, 0.1);
const _g = new THREE.Vector3();
const _h = new THREE.Vector3();
const _up = new THREE.Vector3();
const _side = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _col2 = new THREE.Color();
const _foot = new THREE.Color();

const C = {
  fire: new THREE.Color(WAVE_LOOK.fire),
  fireTop: new THREE.Color(WAVE_LOOK.fireTop),
  ice: new THREE.Color(WAVE_LOOK.ice),
  iceTop: new THREE.Color(WAVE_LOOK.iceTop),
  fireInner: new THREE.Color(FIRE_LOOK.inner),
  fireEdge: new THREE.Color(FIRE_LOOK.edge),
  blob: new THREE.Color(BLOB_LOOK.colour),
  warn: new THREE.Color(BLOB_LOOK.warn),
  arc: new THREE.Color(ARC_LOOK.colour),
  arcCore: new THREE.Color(ARC_LOOK.core),
};

/**
 * A plain wave's colour for a strength 0..1: the hue walks the long way round, cyan, blue, violet, red, gold, so every
 * step stays saturated (a straight cyan-to-gold blend passes through grey, which vanished on snow).
 */
export function waveColour(strength: number, out: THREE.Color): THREE.Color {
  const L = WAVE_LOOK;
  const h = lerp(L.weakHue, L.strongHue, clamp01(strength));
  return out.setHSL(h - Math.floor(h), L.saturation, L.lightness);
}

/** How strong a wave looks, 0..1, from its damage (logarithmic: a 9-damage wave and a 200-damage wave both read). */
export function waveStrength(damage: number): number {
  return clamp01(Math.log(Math.max(1, damage) / WAVE_LOOK.weakDamage) / Math.log(WAVE_LOOK.strongDamage / WAVE_LOOK.weakDamage));
}

/** The wave's radius `age` seconds after it went off: races out (ease-out) and holds at its full radius. */
export function waveRadiusAt(radius: number, age: number): number {
  return radius * easeOutCubic(age / WAVE_LOOK.expand);
}

/** The wave's opacity at `age`: full while it races out, fading through the hold at its edge. */
export function waveAlphaAt(age: number): number {
  if (age <= WAVE_LOOK.expand) return 1;
  return 1 - clamp01((age - WAVE_LOOK.expand) / WAVE_LOOK.hold);
}

export class Effects {
  readonly blobs: THREE.InstancedMesh;
  private readonly blobTris: number;
  private nBlobs = 0;
  private readonly waves = new Slots<WaveFx>(16, () => ({
    alive: false,
    centre: new THREE.Vector3(),
    t1: new THREE.Vector3(),
    t2: new THREE.Vector3(),
    radius: 0,
    damage: 0,
    after: false,
    deck: 'plain',
    colour: new THREE.Color(),
    t0: 0,
    seed: 0,
  }));
  private readonly arcs = new Slots<ArcFx>(32, () => ({ alive: false, from: new THREE.Vector3(), to: new THREE.Vector3(), t0: 0, seed: 0 }));
  private readonly splashes = new Slots<SplashFx>(32, () => ({ alive: false, dir: new THREE.Vector3(), t0: 0 }));
  private readonly fires = new KeyedPool<number, FireFx>(() => ({
    id: 0,
    centre: new THREE.Vector3(),
    t1: new THREE.Vector3(),
    t2: new THREE.Vector3(),
    radius: 0,
    until: 0,
    born: 0,
    seen: 0,
    heights: new Float32Array((FIRE_LOOK.rings + 1) * FIRE_LOOK.segments),
    emberAt: 0,
  }));
  private readonly shots = new KeyedPool<number, ShotFx>(() => ({
    id: 0,
    dir: new THREE.Vector3(),
    height: 0,
    prevHeight: 0,
    target: new THREE.Vector3(),
    hasTarget: false,
    seen: 0,
    born: 0,
  }));
  private stamp = 0;
  private readonly gone: number[] = [];
  /** Called with a new blob's direction (the layer tells the spitter that shot it). */
  /** A new blob seen at `dir`, aimed at `target` (unit directions; null when no skater was in range). */
  onShot: ((dir: THREE.Vector3, target: THREE.Vector3 | null) => void) | null = null;

  constructor(
    private ground: Ground,
    private readonly alpha: RibbonBatch,
    private readonly bright: RibbonBatch,
    private readonly glow: PointBatch,
    private readonly dust: PointBatch,
    private readonly shadows: Shadows,
  ) {
    const g = blobGeometry();
    this.blobTris = triangles(g);
    this.blobs = new THREE.InstancedMesh(g, glowBodyMaterial(0.9), CAPACITY.blobs);
    this.blobs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.blobs.setColorAt(0, C.blob);
    this.blobs.frustumCulled = false;
    this.blobs.count = 0;
    this.blobs.name = 'blobs';
  }

  setGround(ground: Ground): void {
    this.ground = ground;
    this.clear();
  }

  clear(): void {
    this.waves.clear();
    this.arcs.clear();
    this.splashes.clear();
    this.fires.clear();
    this.shots.clear();
    this.blobs.count = 0;
    this.nBlobs = 0;
  }

  stats(): { waves: number; fires: number; arcs: number; blobs: number; triangles: number } {
    return { waves: this.waves.count, fires: this.fires.size, arcs: this.arcs.count, blobs: this.nBlobs, triangles: this.nBlobs * this.blobTris };
  }

  /** A shockwave at the unit direction `at`. */
  wave(at: THREE.Vector3, radius: number, damage: number, after: boolean, deck: WaveDeck, clock: number): void {
    const w = this.waves.spawn();
    if (!w) return;
    w.centre.copy(at).normalize();
    tangentPair(w.centre, w.t1, w.t2);
    w.radius = radius;
    w.damage = damage;
    w.after = after;
    w.deck = deck;
    waveColour(waveStrength(damage), w.colour);
    w.t0 = clock;
    w.seed = Math.random() * 100;
  }

  /** A chain arc between two enemies' directions. */
  arc(from: THREE.Vector3, to: THREE.Vector3, clock: number): void {
    const a = this.arcs.spawn();
    if (!a) return;
    a.from.copy(from).normalize();
    a.to.copy(to).normalize();
    a.t0 = clock;
    a.seed = Math.random() * 1000;
    // Sparks where it strikes.
    this.ground.seat(a.to, ARC_LOOK.height, _a);
    for (let i = 0; i < 8; i++) {
      this.glow.emit(_a.x, _a.y, _a.z, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, 0.3, 0.2, 0.03, C.arc.r * 1.4, C.arc.g * 1.4, C.arc.b * 1.4, 1, 0, 4);
    }
  }

  /** A splash where a blob came down (also used by the demo's panel). */
  splash(dir: THREE.Vector3, clock: number): void {
    const s = this.splashes.spawn();
    if (s) {
      s.dir.copy(dir).normalize();
      s.t0 = clock;
    }
    this.ground.seat(_a.copy(dir).normalize(), 0.2, _b);
    tangentPair(_a, _c0, _c1);
    for (let i = 0; i < 14; i++) {
      const th = (i / 14) * Math.PI * 2;
      _d.copy(_c0).multiplyScalar(Math.cos(th)).addScaledVector(_c1, Math.sin(th));
      const sp = 2.5 + Math.random() * 2;
      this.dust.emit(_b.x, _b.y, _b.z, _d.x * sp + _a.x * 3.5, _d.y * sp + _a.y * 3.5, _d.z * sp + _a.z * 3.5, 0.6, 0.22, 0.08, C.blob.r, C.blob.g, C.blob.b, 1, 14, 1);
    }
  }

  /**
   * One frame: the blobs in flight (`shots` from the sample) with `players` (unit directions of living skaters) to
   * guess each new blob's target; `fires` from the session's map; `now` the room's clock (a fire's end).
   */
  update(
    shots: readonly ShotSample[],
    players: readonly THREE.Vector3[],
    playerCount: number,
    fires: ReadonlyMap<number, FireRow>,
    now: number,
    clock: number,
  ): void {
    const stamp = ++this.stamp;
    this.updateShots(shots, players, playerCount, stamp, clock);
    this.updateFires(fires, now, stamp, clock);
    for (const w of this.waves.items) if (w.alive) this.drawWave(w, clock);
    for (const a of this.arcs.items) if (a.alive) this.drawArc(a, clock);
    for (const s of this.splashes.items) if (s.alive) this.drawSplash(s, clock);
  }

  // --- Blobs ---------------------------------------------------------------------------------------------------

  private updateShots(shots: readonly ShotSample[], players: readonly THREE.Vector3[], n: number, stamp: number, clock: number): void {
    for (const sh of shots) {
      const fresh = !this.shots.has(sh.id);
      const s = this.shots.acquire(sh.id);
      if (fresh) {
        s.id = sh.id;
        s.born = clock;
        s.dir.set(sh.dir[0], sh.dir[1], sh.dir[2]);
        s.height = s.prevHeight = sh.height;
        // The room aims a blob at the skater nearest its spitter, where they are when it spits: the nearest skater
        // to where the blob first shows is that one (within the spitter's range).
        let best = Math.cos((SPITTER.range + 4) / this.ground.R);
        s.hasTarget = false;
        for (let i = 0; i < n; i++) {
          const d = players[i].dot(s.dir);
          if (d > best) {
            best = d;
            s.target.copy(players[i]);
            s.hasTarget = true;
          }
        }
        this.onShot?.(s.dir, s.hasTarget ? s.target : null);
      }
      s.dir.set(sh.dir[0], sh.dir[1], sh.dir[2]);
      s.prevHeight = s.height;
      s.height = sh.height;
      s.seen = stamp;
    }
    this.gone.length = 0;
    for (const s of this.shots.live.values()) if (s.seen !== stamp) this.gone.push(s.id);
    for (const id of this.gone) {
      const s = this.shots.peek(id)!;
      // Gone from the sample: it came down here.
      this.splash(s.dir, clock);
      this.shots.release(id);
    }

    this.nBlobs = 0;
    for (const s of this.shots.live.values()) {
      if (this.nBlobs >= CAPACITY.blobs) break;
      const gr = this.ground.radius(s.dir.x, s.dir.y, s.dir.z);
      _a.copy(s.dir).multiplyScalar(gr + s.height + BLOB_LOOK.size);
      const wob = 1 + 0.12 * Math.sin(clock * 18 + s.id);
      const size = BLOB_LOOK.size * Math.min(1, (clock - s.born) / 0.15 + 0.3);
      standMatrixTilted(_a, s.dir, _f, clock * 4, 0, 0, size * wob, size / wob, size * wob, _m);
      this.blobs.setMatrixAt(this.nBlobs++, _m);
      this.glow.point(_a.x, _a.y, _a.z, size * 4, C.blob.r, C.blob.g, C.blob.b, 0.7);
      if (Math.random() < 0.5) this.dust.emit(_a.x, _a.y, _a.z, 0, 0, 0, 0.35, size * 0.8, 0.05, C.blob.r * 0.8, C.blob.g, C.blob.b * 0.5, 0.8, 4);
      // Its shadow grows darker as it comes down, right under it.
      _b.copy(s.dir).multiplyScalar(gr);
      const fall = 1 - clamp01(s.height / SPITTER.shotArc);
      this.shadows.push(_b, s.dir, 0.9 + fall * 0.6, 0.5 + 0.5 * fall);
      // Where it will land: a red ring the size of its splash, pulsing faster as it comes down.
      if (s.hasTarget) {
        const falling = s.height < s.prevHeight;
        const urgency = falling ? 1 - clamp01(s.height / SPITTER.shotArc) : 0;
        const pulse = 0.55 + 0.45 * Math.sin(clock * (8 + urgency * 14));
        this.groundRing(s.target, SPITTER.shotRadius, 0.14, C.warn, (0.45 + 0.4 * urgency) * pulse, 32, 0);
        this.groundRing(s.target, SPITTER.shotRadius * (1 - 0.8 * urgency), 0.08, C.warn, 0.35 * pulse, 24, 0);
      }
    }
    this.blobs.count = this.nBlobs;
    this.blobs.visible = this.nBlobs > 0;
    if (this.nBlobs) {
      this.blobs.setColorAt(0, C.blob);
      for (let i = 1; i < this.nBlobs; i++) this.blobs.setColorAt(i, C.blob);
      this.blobs.instanceMatrix.needsUpdate = true;
      this.blobs.instanceColor!.needsUpdate = true;
    }
  }

  private drawSplash(s: SplashFx, clock: number): void {
    const t = (clock - s.t0) / BLOB_LOOK.splashTime;
    if (t >= 1) {
      s.alive = false;
      return;
    }
    const r = lerp(0.3, BLOB_LOOK.splashRadius, easeOutCubic(t));
    this.groundRing(s.dir, r, 0.35 * (1 - t) + 0.08, C.blob, 0.85 * (1 - t), 28, 0);
  }

  // --- Fire ----------------------------------------------------------------------------------------------------

  private updateFires(fires: ReadonlyMap<number, FireRow>, now: number, stamp: number, clock: number): void {
    for (const row of fires.values()) {
      const fresh = !this.fires.has(row[0]);
      const f = this.fires.acquire(row[0]);
      if (fresh) this.initFire(f, row, clock);
      f.until = row[5];
      f.seen = stamp;
    }
    this.gone.length = 0;
    for (const f of this.fires.live.values()) if (f.seen !== stamp || now >= f.until) this.gone.push(f.id);
    for (const id of this.gone) this.fires.release(id);
    for (const f of this.fires.live.values()) this.drawFire(f, now, clock);
  }

  private initFire(f: FireFx, row: FireRow, clock: number): void {
    f.id = row[0];
    f.centre.set(row[1], row[2], row[3]).normalize();
    tangentPair(f.centre, f.t1, f.t2);
    f.radius = row[4];
    f.born = clock;
    f.emberAt = clock;
    const R = this.ground.R;
    const S = FIRE_LOOK.segments;
    for (let ring = 0; ring <= FIRE_LOOK.rings; ring++) {
      const ang = (f.radius * (ring / FIRE_LOOK.rings)) / R;
      for (let i = 0; i < S; i++) {
        circlePoint(f.centre, f.t1, f.t2, ang, (i / S) * Math.PI * 2, _a);
        f.heights[ring * S + i] = this.ground.radius(_a.x, _a.y, _a.z);
      }
    }
  }

  private firePoint(f: FireFx, ring: number, i: number, wobble: number, lift: number, out: THREE.Vector3): THREE.Vector3 {
    const S = FIRE_LOOK.segments;
    const ii = ((i % S) + S) % S;
    const ang = ((f.radius * (ring / FIRE_LOOK.rings)) / this.ground.R) * wobble;
    circlePoint(f.centre, f.t1, f.t2, ang, (ii / S) * Math.PI * 2, out);
    return out.multiplyScalar(f.heights[ring * S + ii] + lift);
  }

  private drawFire(f: FireFx, now: number, clock: number): void {
    const L = FIRE_LOOK;
    const S = L.segments;
    const R = L.rings;
    const fade = Math.min(clamp01((clock - f.born) / L.fadeIn), clamp01((f.until - now) / L.fadeOut));
    if (fade <= 0) return;
    // A disc of burning ground seated on the terrain: charred in the middle (it reads on snow and on grass alike),
    // glowing orange toward a bright edge that wavers. Shared vertices get the same wobble so the disc never cracks.
    for (let ring = 0; ring < R; ring++) {
      const k0 = ring / R;
      const k1 = (ring + 1) / R;
      fireColour(k0, _col);
      fireColour(k1, _col2);
      const a0 = (0.5 + 0.3 * k0) * fade;
      const a1 = (0.5 + 0.3 * k1) * fade;
      for (let i = 0; i < S; i++) {
        this.firePoint(f, ring, i, fireWob(ring, i, clock), 0.12, _a);
        this.firePoint(f, ring, i + 1, fireWob(ring, i + 1, clock), 0.12, _b);
        this.firePoint(f, ring + 1, i, fireWob(ring + 1, i, clock), 0.12, _c0);
        this.firePoint(f, ring + 1, i + 1, fireWob(ring + 1, i + 1, clock), 0.12, _c1);
        this.alpha.quad(_a, _b, _c0, _c1, _col, a0 * fireFlick(ring, i, clock), a0 * fireFlick(ring, i + 1, clock), _col2, a1 * fireFlick(ring + 1, i, clock), a1 * fireFlick(ring + 1, i + 1, clock));
      }
    }
    // Flame tongues: upright flickering blades all round the edge and a few inside.
    const scaleH = fade * Math.min(1.5, 0.6 + f.radius * 0.15);
    for (let i = 0; i < S; i++) {
      const h = (0.4 + 0.6 * hash01(Math.floor(clock * 14) * 31 + i)) * scaleH;
      this.firePoint(f, R, i, fireWob(R, i, clock), 0.08, _a);
      this.firePoint(f, R, i + 1, fireWob(R, i + 1, clock), 0.08, _b);
      _c0.copy(_a).normalize();
      _e.copy(_a).lerp(_b, 0.5).addScaledVector(_c0, h);
      _g.copy(_e);
      this.alpha.quad(_a, _b, _e, _g, C.fireInner, 0.9 * fade, 0.9 * fade, C.fireEdge, 0, 0);
    }
    for (let i = 0; i < S; i += 3) {
      const ring = 1 + (i % (R - 1));
      const h = (0.3 + 0.5 * hash01(Math.floor(clock * 12) * 17 + i)) * scaleH;
      this.firePoint(f, ring, i, 1, 0.08, _a);
      this.firePoint(f, ring, i + 1, 1, 0.08, _b);
      _c0.copy(_a).normalize();
      _e.copy(_a).lerp(_b, 0.5).addScaledVector(_c0, h);
      this.alpha.quad(_a, _b, _e, _e, C.fireInner, 0.85 * fade, 0.85 * fade, C.fireEdge, 0, 0);
    }
    // Embers and a heat glow.
    const rate = L.emberRate * Math.max(0.5, f.radius / 4);
    while (f.emberAt < clock) {
      f.emberAt += 1 / rate;
      const ring = Math.sqrt(Math.random());
      circlePoint(f.centre, f.t1, f.t2, (f.radius * ring) / this.ground.R, Math.random() * Math.PI * 2, _a);
      const gr = this.ground.radius(_a.x, _a.y, _a.z) + 0.15;
      _b.copy(_a).multiplyScalar(gr);
      const up = 1.5 + Math.random() * 2;
      this.glow.emit(_b.x, _b.y, _b.z, _a.x * up, _a.y * up, _a.z * up, 0.6 + Math.random() * 0.5, 0.35, 0.06, 1.5, 0.6, 0.12, fade, 0, 1);
    }

  }

  // --- Waves ---------------------------------------------------------------------------------------------------

  private drawWave(w: WaveFx, clock: number): void {
    const L = WAVE_LOOK;
    const age = clock - w.t0;
    if (age > L.expand + L.hold) {
      w.alive = false;
      return;
    }
    const R = this.ground.R;
    const strength = waveStrength(w.damage);
    const r = Math.max(0.2, waveRadiusAt(w.radius, age));
    const fade = waveAlphaAt(age) * (w.after ? L.afterAlpha : 1);
    const height = lerp(L.minHeight, L.maxHeight, strength) * (w.after ? L.afterHeight : 1) * (0.55 + 0.45 * Math.min(1, age / (L.expand * 0.5)));
    // Colour: by damage (pale sky for a little wave, gold for a big one), or by the deck that made it.
    let base: THREE.Color;
    let top: THREE.Color;
    if (w.deck === 'fire') {
      base = C.fire;
      top = C.fireTop;
    } else if (w.deck === 'ice') {
      base = C.ice;
      top = C.iceTop;
    } else {
      base = w.colour;
      top = base;
    }
    _col.copy(base);
    _col2.copy(top);
    const S = L.segments;
    const ang = r / R;
    const inner = (r * (1 - L.band)) / R;
    for (let i = 0; i < S; i++) {
      const th0 = (i / S) * Math.PI * 2;
      const th1 = ((i + 1) / S) * Math.PI * 2;
      // The front, seated on the terrain.
      circlePoint(w.centre, w.t1, w.t2, ang, th0, _d);
      circlePoint(w.centre, w.t1, w.t2, ang, th1, _e);
      const g0 = this.ground.radius(_d.x, _d.y, _d.z) + L.lift;
      const g1 = this.ground.radius(_e.x, _e.y, _e.z) + L.lift;
      _a.copy(_d).multiplyScalar(g0);
      _b.copy(_e).multiplyScalar(g1);
      // The wall's top: jagged crystals for ice, flickering flame for fire, a smooth crest otherwise.
      let h0 = height;
      let h1 = height;
      if (w.deck === 'ice') {
        h0 *= i % 2 === 0 ? 1.15 : 0.55;
        h1 *= (i + 1) % 2 === 0 ? 1.15 : 0.55;
      } else if (w.deck === 'fire') {
        h0 *= 0.7 + 0.5 * hash01(Math.floor(clock * 20) * 131 + i);
        h1 *= 0.7 + 0.5 * hash01(Math.floor(clock * 20) * 131 + ((i + 1) % S));
      }
      // A deep-coloured foot (it reads on snow and sand), then the wall fading upward.
      const f0 = h0 * 0.2;
      const f1 = h1 * 0.2;
      _c0.copy(_d).multiplyScalar(g0 + f0);
      _c1.copy(_e).multiplyScalar(g1 + f1);
      _foot.copy(_col).multiplyScalar(0.55);
      this.alpha.quad(_a, _b, _c0, _c1, _foot, 0.95 * fade, 0.95 * fade, _col, 0.9 * fade, 0.9 * fade);
      _g.copy(_d).multiplyScalar(g0 + h0);
      _h.copy(_e).multiplyScalar(g1 + h1);
      this.alpha.quad(_c0, _c1, _g, _h, _col, 0.9 * fade, 0.9 * fade, _col2, 0, 0);
      // A brighter lip low on the wall (additive), reading as energy on grass and sand.
      _g.copy(_d).multiplyScalar(g0 + h0 * 0.22);
      _h.copy(_e).multiplyScalar(g1 + h1 * 0.22);
      this.bright.quad(_a, _b, _g, _h, _col2, 0.55 * fade, 0.55 * fade, _col2, 0, 0);
      // The band on the ground trailing inside the front: shows the area it swept.
      circlePoint(w.centre, w.t1, w.t2, inner, th0, _d);
      circlePoint(w.centre, w.t1, w.t2, inner, th1, _e);
      _c0.copy(_d).multiplyScalar(this.ground.radius(_d.x, _d.y, _d.z) + L.lift);
      _c1.copy(_e).multiplyScalar(this.ground.radius(_e.x, _e.y, _e.z) + L.lift);
      this.alpha.quad(_a, _b, _c0, _c1, _col, 0.55 * fade, 0.55 * fade, _col, 0, 0);
    }
    // Dust (or frost, or embers) thrown up along the front while it travels.
    if (age < L.expand) {
      const n = 1 + Math.floor(strength * 3);
      for (let k = 0; k < n; k++) {
        const th = Math.random() * Math.PI * 2;
        circlePoint(w.centre, w.t1, w.t2, ang, th, _d);
        _a.copy(_d).multiplyScalar(this.ground.radius(_d.x, _d.y, _d.z) + 0.2);
        // Outward along the ground and up.
        circlePoint(w.centre, w.t1, w.t2, ang + 0.01, th, _e);
        _e.sub(_d).normalize();
        const out = 3 + Math.random() * 3;
        const up = 2 + Math.random() * 3;
        if (w.deck === 'fire') {
          this.glow.emit(_a.x, _a.y, _a.z, _e.x * out + _d.x * up, _e.y * out + _d.y * up, _e.z * out + _d.z * up, 0.5, 0.35, 0.05, 1.6, 0.6, 0.12, 1, 4, 2);
        } else if (w.deck === 'ice') {
          this.dust.emit(_a.x, _a.y, _a.z, _e.x * out + _d.x * up, _e.y * out + _d.y * up, _e.z * out + _d.z * up, 0.8, 0.15, 0.06, 0.85, 0.97, 1, 1, 6, 2);
        } else {
          // Small sparks in the wave's own colour (brown dust smudged everything it crossed).
          this.glow.emit(_a.x, _a.y, _a.z, _e.x * out + _d.x * up, _e.y * out + _d.y * up, _e.z * out + _d.z * up, 0.4, 0.14, 0.05, w.colour.r * 1.4, w.colour.g * 1.4, w.colour.b * 1.4, fade, 5, 2);
        }
      }
    }
  }

  // --- Arcs ----------------------------------------------------------------------------------------------------

  private drawArc(a: ArcFx, clock: number): void {
    const L = ARC_LOOK;
    const age = clock - a.t0;
    if (age > L.life) {
      a.alive = false;
      return;
    }
    const fade = 1 - age / L.life;
    // The bolt jumps to a new jagged path every 50 ms.
    const flick = Math.floor(age * 20);
    const n = L.segments;
    for (let i = 0; i < n; i++) {
      this.boltPoint(a, i, n, flick, _a);
      this.boltPoint(a, i + 1, n, flick, _b);
      // Two crossed blades so it reads from above and from the side.
      _up.copy(_a).normalize();
      _h.subVectors(_b, _a).normalize();
      _side.crossVectors(_up, _h).normalize();
      const w = L.width * (0.6 + 0.4 * fade);
      this.bladeQuad(_a, _b, _side, w, C.arc, 0.85 * fade);
      this.bladeQuad(_a, _b, _up, w, C.arc, 0.85 * fade);
      this.brightQuad(_a, _b, _up, w * 0.35, C.arcCore, fade);
    }

  }

  private boltPoint(a: ArcFx, i: number, n: number, flick: number, out: THREE.Vector3): THREE.Vector3 {
    const t = i / n;
    // Along the great circle, lifted to chest height with a little sag, jittered sideways except at the ends.
    _c0.copy(a.from).lerp(a.to, t).normalize();
    const j = i === 0 || i === n ? 0 : ARC_LOOK.jitter;
    const h = ARC_LOOK.height + Math.sin(t * Math.PI) * 0.6;
    const gr = this.ground.radius(_c0.x, _c0.y, _c0.z);
    out.copy(_c0).multiplyScalar(gr + h + (hash01(a.seed + flick * 97 + i * 13) - 0.5) * j);
    _c1.subVectors(a.to, a.from).cross(_c0).normalize();
    out.addScaledVector(_c1, (hash01(a.seed + flick * 89 + i * 7 + 5) - 0.5) * j * 2);
    return out;
  }

  private bladeQuad(a: THREE.Vector3, b: THREE.Vector3, side: THREE.Vector3, w: number, col: THREE.Color, alpha: number): void {
    _c0.copy(a).addScaledVector(side, w);
    _c1.copy(b).addScaledVector(side, w);
    const ax = a.x, ay = a.y, az = a.z;
    _d.set(ax, ay, az).addScaledVector(side, -w);
    _e.copy(b).addScaledVector(side, -w);
    this.alpha.quad(_c0, _c1, _d, _e, col, alpha, alpha, col, alpha, alpha);
  }

  private brightQuad(a: THREE.Vector3, b: THREE.Vector3, side: THREE.Vector3, w: number, col: THREE.Color, alpha: number): void {
    _c0.copy(a).addScaledVector(side, w);
    _c1.copy(b).addScaledVector(side, w);
    _d.copy(a).addScaledVector(side, -w);
    _e.copy(b).addScaledVector(side, -w);
    this.bright.quad(_c0, _c1, _d, _e, col, alpha, alpha, col, alpha, alpha);
  }

  // --- Shared --------------------------------------------------------------------------------------------------

  /**
   * A ring on the ground around the unit direction `centre`, `radius` metres out, `width` metres wide, seated on the
   * terrain; into the alpha batch (or the additive one when `bright`).
   */
  groundRing(centre: THREE.Vector3, radius: number, width: number, col: THREE.Color, alpha: number, segments: number, lift: number, bright = false): void {
    if (alpha <= 0) return;
    const R = this.ground.R;
    const batch = bright ? this.bright : this.alpha;
    if (!batch.room(segments * 6)) return;
    _g.copy(centre).normalize();
    tangentPair(_g, _c0, _c1);
    // Keep the pair in locals: `circlePoint` reads them while `_c0`/`_c1` are reused below.
    const t1x = _c0.x, t1y = _c0.y, t1z = _c0.z, t2x = _c1.x, t2y = _c1.y, t2z = _c1.z;
    const ro = (radius + width / 2) / R;
    const ri = Math.max(0, radius - width / 2) / R;
    for (let i = 0; i < segments; i++) {
      const th0 = (i / segments) * Math.PI * 2;
      const th1 = ((i + 1) / segments) * Math.PI * 2;
      _c0.set(t1x, t1y, t1z);
      _c1.set(t2x, t2y, t2z);
      circlePoint(_g, _c0, _c1, ro, th0, _a);
      circlePoint(_g, _c0, _c1, ro, th1, _b);
      circlePoint(_g, _c0, _c1, ri, th0, _d);
      circlePoint(_g, _c0, _c1, ri, th1, _e);
      _a.multiplyScalar(this.ground.radius(_a.x, _a.y, _a.z) + 0.08 + lift);
      _b.multiplyScalar(this.ground.radius(_b.x, _b.y, _b.z) + 0.08 + lift);
      _d.multiplyScalar(this.ground.radius(_d.x, _d.y, _d.z) + 0.08 + lift);
      _e.multiplyScalar(this.ground.radius(_e.x, _e.y, _e.z) + 0.08 + lift);
      batch.quad(_a, _b, _d, _e, col, alpha, alpha, col, alpha, alpha);
    }
  }
}



/** How far a fire disc's vertex is pushed out at this moment (the same for every quad sharing it). */
function fireWob(ring: number, i: number, clock: number): number {
  const S = FIRE_LOOK.segments;
  return 1 + 0.05 * Math.sin(clock * 7 + (((i % S) + S) % S) * 1.7 + ring) * (ring / FIRE_LOOK.rings);
}

/** How bright a fire disc's vertex is at this moment. */
function fireFlick(ring: number, i: number, clock: number): number {
  const S = FIRE_LOOK.segments;
  return 0.8 + 0.2 * Math.sin(clock * 13 + (((i % S) + S) % S) * 2.3 + ring * 1.1);
}

const CHAR = new THREE.Color(FIRE_LOOK.char);

/** Burning ground's colour from its middle (0: charred) to its edge (1: bright flame). */
function fireColour(k: number, out: THREE.Color): THREE.Color {
  if (k < 0.5) return out.copy(CHAR).lerp(C.fireInner, k / 0.5);
  return out.copy(C.fireInner).lerp(C.fireEdge, (k - 0.5) / 0.5);
}
