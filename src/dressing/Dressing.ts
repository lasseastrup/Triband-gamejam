import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GROUND_GROUPS } from '../skate/chassis.js';
import { SHADOW_LAYER } from '../render/SunShadow';
import type { QualityLevel } from '../render/quality';
import { normalize, type Vec3 } from '../shared/math';
import { SPOT_SHAPES, type GameWorld, type Spot } from '../shared/world';
import { DRESSING_KINDS, KIND_INFO, layoutDressing, spotLocal, type DressingItem, type DressingLayout, type DressingOptions } from './layout';
import { createDressingMaterials, type DressingLight, type DressingUniforms } from './material';
import { buntingParts, Mesher, template, type Part } from './models';
import { BUNTING, LAMP_LIGHT } from './palette';

type Rapier = typeof RAPIER_NS;

/**
 * The planet's set dressing, drawn: one merged mesh for every solid model, one for the cloth (flags and pennants,
 * waved in the vertex shader) and one for the lamps' light at night. Three draw calls for the lot (two more in the
 * sun's shadow pass, which the solid and the cloth cast into), no per-frame allocation: `update` sets two uniforms.
 *
 * The group is in planet metres: hang it under the planet the way the spots' visuals hang (PlanetWorld.visuals is
 * already scaled to planet units). Colliders for what is solid go on the planet body through `addColliders`.
 */

export interface DressingParams {
  world: GameWorld;
  quality: QualityLevel;
  /** The layout's seed; the world's own by default. */
  seed?: number;
  keepClear?: DressingOptions['keepClear'];
  /** The planet's light uniforms (PlanetView.uniforms): shared, so the dressing follows the planet's sun colour and sky. */
  light?: DressingLight;
  /**
   * Real point lights that follow the lamps nearest the point handed to `update` (they light the toon-material
   * things: riders, boards, the spots' pieces). By default 3, and 1 on low.
   */
  lights?: number;
}

export interface DressingStats {
  /** Items laid out, and drawn at this quality. */
  items: number;
  drawn: number;
  byKind: Record<string, number>;
  solids: number;
  triangles: { solid: number; cloth: number; glow: number; total: number };
  drawCalls: number;
  /** Milliseconds: the layout, baking the meshes, and the whole constructor. */
  ms: { layout: number; bake: number; total: number };
}

/** The items a quality tier draws: everything, or on low about half (every solid and light kept, small stuff thinned). */
export function itemsToDraw(items: readonly DressingItem[], quality: QualityLevel): DressingItem[] {
  if (quality !== 'low') return items.slice();
  const keep = items.filter((it) => !KIND_INFO[it.kind].detail);
  const detail = items.filter((it) => KIND_INFO[it.kind].detail);
  const room = Math.max(0, Math.floor(items.length / 2) - keep.length);
  // Spread the small things kept over the whole list (every n-th), not the first ones laid out.
  const step = room > 0 ? detail.length / room : Infinity;
  for (let k = 0; k < room && Math.floor(k * step) < detail.length; k++) keep.push(detail[Math.floor(k * step)]);
  return keep.sort((a, b) => a.id - b.id);
}

/** What baking asks of the world: the ground under the lamps' pools, and the pads they may lie on. */
export interface BakeGround {
  ground(dir: Vec3): { radius: number };
  /**
   * The poured surface (NaN where nothing is poured): where it is poured it is the ground, and it answers several
   * times faster than `ground`, which matters for the city's hundreds of lamp pools.
   */
  readonly field?: { surface(dir: Vec3): number } | null;
  readonly spots: readonly Spot[];
  readonly radius: number;
}

export interface Baked {
  solid: THREE.BufferGeometry;
  cloth: THREE.BufferGeometry;
  glow: THREE.BufferGeometry;
  /** The lamps a real light may stand in for: x, y, z (PM) and power, four floats each. */
  lamps: Float32Array;
}

const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _p = new THREE.Vector3();
const _ca = new THREE.Color();
const _cb = new THREE.Color();

/** Gamma-encoded bytes of linear values 0..1 in 4096 steps: the shader takes them back with pow(c, 2.2). */
const GAMMA = Uint8Array.from({ length: 4096 }, (_, i) => Math.round(255 * (i / 4095) ** (1 / 2.2)));
const toByte = (linear: number): number => GAMMA[Math.min(4095, Math.max(0, (linear * 4095) | 0))];

interface Out {
  pos: Float32Array;
  nor: Float32Array;
  col: Uint8Array;
  wave: Float32Array | null;
  n: number;
}

function newOut(verts: number, cloth: boolean): Out {
  return {
    pos: new Float32Array(verts * 3),
    nor: new Float32Array(verts * 3),
    col: new Uint8Array(verts * 4),
    wave: cloth ? new Float32Array(verts * 4) : null,
    n: 0,
  };
}

/** Writes a part into `out`, posed by the item's basis (or as it is when `item` is null: already in PM). */
function append(out: Out, part: Part, item: DressingItem | null, phase: number): void {
  const count = part.pos.length / 3;
  const s = item ? item.scale : 1;
  if (item) {
    _y.set(item.up[0], item.up[1], item.up[2]);
    _z.set(item.forward[0], item.forward[1], item.forward[2]);
    _x.crossVectors(_y, _z).normalize();
    _ca.setHex(item.colours[0]);
    _cb.setHex(item.colours[1]);
  }
  for (let i = 0; i < count; i++) {
    const o = out.n + i;
    const x = part.pos[i * 3];
    const y = part.pos[i * 3 + 1];
    const z = part.pos[i * 3 + 2];
    const nx = part.nor[i * 3];
    const ny = part.nor[i * 3 + 1];
    const nz = part.nor[i * 3 + 2];
    if (item) {
      out.pos[o * 3] = item.pos[0] + s * (_x.x * x + _y.x * y + _z.x * z);
      out.pos[o * 3 + 1] = item.pos[1] + s * (_x.y * x + _y.y * y + _z.y * z);
      out.pos[o * 3 + 2] = item.pos[2] + s * (_x.z * x + _y.z * y + _z.z * z);
      out.nor[o * 3] = _x.x * nx + _y.x * ny + _z.x * nz;
      out.nor[o * 3 + 1] = _x.y * nx + _y.y * ny + _z.y * nz;
      out.nor[o * 3 + 2] = _x.z * nx + _y.z * ny + _z.z * nz;
    } else {
      out.pos[o * 3] = x;
      out.pos[o * 3 + 1] = y;
      out.pos[o * 3 + 2] = z;
      out.nor[o * 3] = nx;
      out.nor[o * 3 + 1] = ny;
      out.nor[o * 3 + 2] = nz;
    }
    const slot = part.slot[i];
    const c = slot === 1 ? _ca : slot === 2 ? _cb : null;
    const k = part.shade[i];
    out.col[o * 4] = toByte((c ? c.r : part.rgb[i * 3]) * k);
    out.col[o * 4 + 1] = toByte((c ? c.g : part.rgb[i * 3 + 1]) * k);
    out.col[o * 4 + 2] = toByte((c ? c.b : part.rgb[i * 3 + 2]) * k);
    out.col[o * 4 + 3] = Math.round(255 * Math.min(1, part.emit[i]));
    if (out.wave && part.wave) {
      const wx = part.wave[i * 4];
      const wy = part.wave[i * 4 + 1];
      const wz = part.wave[i * 4 + 2];
      if (item) {
        out.wave[o * 4] = s * (_x.x * wx + _y.x * wy + _z.x * wz);
        out.wave[o * 4 + 1] = s * (_x.y * wx + _y.y * wy + _z.y * wz);
        out.wave[o * 4 + 2] = s * (_x.z * wx + _y.z * wy + _z.z * wz);
      } else {
        out.wave[o * 4] = wx;
        out.wave[o * 4 + 1] = wy;
        out.wave[o * 4 + 2] = wz;
      }
      out.wave[o * 4 + 3] = part.wave[i * 4 + 3] + phase;
    }
  }
  out.n += count;
}

function geometryOf(out: Out): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out.pos.subarray(0, out.n * 3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(out.nor.subarray(0, out.n * 3), 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(out.col.subarray(0, out.n * 4), 4, true));
  if (out.wave) g.setAttribute('aWave', new THREE.BufferAttribute(out.wave.subarray(0, out.n * 4), 4));
  g.computeBoundingSphere();
  return g;
}

/** How high a lamp's pool lies at a direction: on the ground, or on a pad's flat top where it stands over one. */
function poolRadius(ground: BakeGround | null, near: readonly Spot[], dir: Vec3, fallback: number): number {
  if (!ground) return fallback;
  const poured = ground.field ? ground.field.surface(dir) : NaN;
  let r = Number.isNaN(poured) ? ground.ground(dir).radius : poured;
  for (const spot of near) {
    const s = SPOT_SHAPES[spot.kind];
    const { x, z } = spotLocal(spot, dir);
    if (Math.abs(x) < s.halfWidth && Math.abs(z) < s.halfLength) r = Math.max(r, Math.hypot(...spot.origin));
  }
  return r + 0.12;
}

const POOL_SIDES = 14;

/**
 * Bakes items into the three geometries, in PM. `ground` seats the lamps' pools on the terrain and the pads; without it
 * (the kit page) they lie flat at the item's foot.
 */
export function bakeItems(items: readonly DressingItem[], ground: BakeGround | null): Baked {
  // Bunting first: its triangles are made per item, in PM.
  const bSolid = new Mesher(7);
  const bCloth = new Mesher(8, true);
  for (const it of items) {
    if (it.kind === 'bunting' && it.to) buntingParts(it.pos, it.up, it.to, normalize(it.to), BUNTING, it.id * 1.7, bSolid, bCloth);
  }
  let nSolid = bSolid.part.pos.length / 3;
  let nCloth = bCloth.part.pos.length / 3;
  let nGlow = 0;
  let nLamps = 0;
  for (const it of items) {
    const t = template(it.kind, it.variant);
    nSolid += t.solid.pos.length / 3;
    if (t.cloth) nCloth += t.cloth.pos.length / 3;
    for (const g of t.glows) {
      nGlow += 6 + (g.pool.radius > 0 ? POOL_SIDES * 3 : 0);
      if (g.light) nLamps++;
    }
  }
  const lamps = new Float32Array(nLamps * 4);
  let nl = 0;
  const solid = newOut(nSolid, false);
  const cloth = newOut(nCloth, true);
  const glowPos = new Float32Array(nGlow * 3);
  const glowAttr = new Float32Array(nGlow * 4);
  let ng = 0;
  const glowVertex = (x: number, y: number, z: number, a: number, b: number, c: number, d: number) => {
    glowPos[ng * 3] = x;
    glowPos[ng * 3 + 1] = y;
    glowPos[ng * 3 + 2] = z;
    glowAttr[ng * 4] = a;
    glowAttr[ng * 4 + 1] = b;
    glowAttr[ng * 4 + 2] = c;
    glowAttr[ng * 4 + 3] = d;
    ng++;
  };

  append(solid, bSolid.part, null, 0);
  append(cloth, bCloth.part, null, 0);
  for (const it of items) {
    const t = template(it.kind, it.variant);
    append(solid, t.solid, it, 0);
    if (t.cloth) append(cloth, t.cloth, it, it.id * 1.7);
    if (!t.glows.length) continue;
    _y.set(it.up[0], it.up[1], it.up[2]);
    _z.set(it.forward[0], it.forward[1], it.forward[2]);
    _x.crossVectors(_y, _z).normalize();
    const at = (x: number, y: number, z: number): THREE.Vector3 =>
      _p.set(it.pos[0], it.pos[1], it.pos[2]).addScaledVector(_x, x * it.scale).addScaledVector(_y, y * it.scale).addScaledVector(_z, z * it.scale);
    for (const g of t.glows) {
      if (g.light) {
        const l = at(g.light.at[0], g.light.at[1], g.light.at[2]);
        lamps.set([l.x, l.y, l.z, g.light.power * it.scale], nl * 4);
        nl++;
      }
      const h = at(g.head[0], g.head[1], g.head[2]);
      const size = g.size * it.scale;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) glowVertex(h.x, h.y, h.z, a, b, 1, size);
      if (g.pool.radius <= 0) continue;
      // The pads the pool may reach.
      const lamp = normalize(it.pos);
      const reach = Math.cos((g.pool.radius + Math.hypot(g.pool.x, g.pool.z) + 15) / (ground?.radius ?? 1e9));
      const near = ground ? ground.spots.filter((sp) => sp.dir[0] * lamp[0] + sp.dir[1] * lamp[1] + sp.dir[2] * lamp[2] > reach) : [];
      const ring: [number, number, number][] = [];
      for (let k = 0; k <= POOL_SIDES; k++) {
        const a = k === POOL_SIDES ? -1 : (k / POOL_SIDES) * Math.PI * 2;
        const lx = g.pool.x + (a < 0 ? 0 : Math.cos(a) * g.pool.radius);
        const lz = g.pool.z + (a < 0 ? 0 : Math.sin(a) * g.pool.radius);
        const p = at(lx, 0.12, lz);
        const dir = normalize([p.x, p.y, p.z]);
        const r = poolRadius(ground, near, dir, Math.hypot(p.x, p.y, p.z));
        ring.push([dir[0] * r, dir[1] * r, dir[2] * r]);
      }
      const c = ring[POOL_SIDES];
      for (let k = 0; k < POOL_SIDES; k++) {
        // Wound to face up (out of the ground): centre, then the ring the other way round from the angle.
        const p = ring[(k + 1) % POOL_SIDES];
        const q = ring[k];
        glowVertex(c[0], c[1], c[2], 0, 0, 0, 1);
        glowVertex(p[0], p[1], p[2], 0, 0, 0, 0);
        glowVertex(q[0], q[1], q[2], 0, 0, 0, 0);
      }
    }
  }
  const glow = new THREE.BufferGeometry();
  glow.setAttribute('position', new THREE.BufferAttribute(glowPos.subarray(0, ng * 3), 3));
  glow.setAttribute('aGlow', new THREE.BufferAttribute(glowAttr.subarray(0, ng * 4), 4));
  glow.computeBoundingSphere();
  return { solid: geometryOf(solid), cloth: geometryOf(cloth), glow, lamps };
}

/** A floodlight's point light, in metres: its strength (candela) and how far it reaches. */
const LAMP_CANDELA = 70;
const LAMP_REACH = 24;
/** Lamps further than this from the point handed to `update` get no light (metres); they fade out over the last quarter. */
const LAMP_RANGE = 48;
/** Seconds for a light to fade in on a lamp, or out of one. */
const LAMP_FADE = 0.7;

/**
 * A fixed pool of point lights on the lamps nearest a point. Always the same lights in the scene (an unused one at
 * intensity 0), so moving them never changes the shaders' light count and nothing recompiles. A light leaving a lamp
 * fades out before it fades in on the next; each is dimmed by its lamp's night (none by day) and by distance from
 * the point, so nothing pops.
 */
class LampLights {
  readonly lights: THREE.PointLight[] = [];
  /** Per light: the lamp it is on (-1: none) and its fade. */
  private readonly on: Int32Array;
  private readonly weight: Float32Array;
  /** The nearest lamps this frame and their squared distances. */
  private readonly want: Int32Array;
  private readonly wantD: Float32Array;
  private last = NaN;

  constructor(
    private readonly lamps: Float32Array,
    count: number,
    parent: THREE.Object3D,
  ) {
    this.on = new Int32Array(count).fill(-1);
    this.weight = new Float32Array(count);
    this.want = new Int32Array(count);
    this.wantD = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const light = new THREE.PointLight(LAMP_LIGHT, 0, 0, 2);
      light.name = `DressingLamp${k}`;
      light.castShadow = false;
      this.lights.push(light);
      parent.add(light);
    }
  }

  update(time: number, sunDir: THREE.Vector3, near: Vec3 | undefined, world: THREE.Matrix4): void {
    const K = this.lights.length;
    if (K === 0) return;
    const dt = Number.isNaN(this.last) ? 0 : Math.min(0.25, Math.max(0, time - this.last));
    this.last = time;
    const L = this.lamps;
    const n = L.length / 4;
    // The nearest lamps (kept sorted: K is tiny).
    this.want.fill(-1);
    this.wantD.fill(Infinity);
    if (near) {
      for (let i = 0; i < n; i++) {
        const dx = L[i * 4] - near[0];
        const dy = L[i * 4 + 1] - near[1];
        const dz = L[i * 4 + 2] - near[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > LAMP_RANGE * LAMP_RANGE || d2 >= this.wantD[K - 1]) continue;
        let j = K - 1;
        while (j > 0 && this.wantD[j - 1] > d2) {
          this.wantD[j] = this.wantD[j - 1];
          this.want[j] = this.want[j - 1];
          j--;
        }
        this.wantD[j] = d2;
        this.want[j] = i;
      }
    }
    const step = dt / LAMP_FADE;
    for (let k = 0; k < K; k++) {
      const lamp = this.on[k];
      if (lamp < 0) continue;
      const wanted = this.want.includes(lamp);
      this.weight[k] = wanted ? Math.min(1, this.weight[k] + step) : Math.max(0, this.weight[k] - step);
      if (!wanted && this.weight[k] === 0) this.on[k] = -1;
    }
    // A lamp wanted and not lit takes a light that has faded out.
    for (let j = 0; j < K; j++) {
      const lamp = this.want[j];
      if (lamp < 0 || this.on.includes(lamp)) continue;
      const free = this.on.indexOf(-1);
      if (free < 0) break;
      this.on[free] = lamp;
      this.weight[free] = 0;
    }
    // World units per metre (the group hangs under the planet's 1/R scale): three's lights attenuate in world units.
    const e = world.elements;
    const perMetre = Math.hypot(e[0], e[1], e[2]);
    for (let k = 0; k < K; k++) {
      const light = this.lights[k];
      const lamp = this.on[k];
      if (lamp < 0 || this.weight[k] === 0) {
        light.intensity = 0;
        continue;
      }
      const x = L[lamp * 4];
      const y = L[lamp * 4 + 1];
      const z = L[lamp * 4 + 2];
      light.position.set(x, y, z);
      // The lamp's own night, as its glow has it: its up (from the planet's centre, in world space) against the sun.
      const ux = e[0] * x + e[4] * y + e[8] * z;
      const uy = e[1] * x + e[5] * y + e[9] * z;
      const uz = e[2] * x + e[6] * y + e[10] * z;
      const sunDot = (ux * sunDir.x + uy * sunDir.y + uz * sunDir.z) / (Math.hypot(ux, uy, uz) || 1);
      const night = 1 - THREE.MathUtils.smoothstep(sunDot, -0.18, 0.04);
      const d = near ? Math.hypot(x - near[0], y - near[1], z - near[2]) : LAMP_RANGE;
      const range = 1 - THREE.MathUtils.smoothstep(d, LAMP_RANGE * 0.75, LAMP_RANGE);
      light.intensity = LAMP_CANDELA * L[lamp * 4 + 3] * perMetre * perMetre * this.weight[k] * night * range;
      light.distance = LAMP_REACH * perMetre;
    }
  }

  dispose(): void {
    for (const light of this.lights) {
      light.removeFromParent();
      light.dispose();
    }
  }
}

/** Layouts made while loading, for the next `new Dressing` of that world and seed to take (once). */
const laidOut = new WeakMap<GameWorld, Map<number, DressingLayout>>();
/** Their bakes for one quality ("seed:quality"), made while loading too, taken with the layout. */
const bakedOut = new WeakMap<GameWorld, Map<string, Baked>>();

/**
 * Builds every model of the kit once and bakes one of each, so a page's first `new Dressing` does not pay for them
 * (nor for its code warming up): call it while the round loads. Given the round's world (and seed, the world's own by
 * default), it lays the dressing out too and keeps the layout for the next `new Dressing` of that world and seed
 * without `keepClear`. Given the round's `quality` as well, it bakes that layout for it too, and that `new Dressing`
 * then only makes the GPU objects (a few milliseconds): the layout and the bake (about 20 to 60 ms on a city planet)
 * are paid here, behind the round's loading screen, in one piece. Milliseconds it took.
 */
export function prewarmDressing(world?: GameWorld, seed?: number, quality?: QualityLevel): number {
  const t0 = performance.now();
  if (world) {
    const s = seed ?? world.spec.params.seed;
    const byWorld = laidOut.get(world) ?? new Map<number, DressingLayout>();
    const layout = layoutDressing(world, s);
    byWorld.set(s, layout);
    laidOut.set(world, byWorld);
    if (quality) {
      const bakes = bakedOut.get(world) ?? new Map<string, Baked>();
      bakes.set(`${s}:${quality}`, bakeItems(itemsToDraw(layout.items, quality), world));
      bakedOut.set(world, bakes);
    }
  }
  const items: DressingItem[] = [];
  const item = (kind: DressingItem['kind'], variant: number, pos: Vec3, to?: Vec3): DressingItem => ({
    id: items.length,
    kind,
    pos,
    up: [0, 1, 0],
    forward: [0, 0, 1],
    scale: 1,
    colours: [0xffffff, 0x000000],
    variant,
    to,
    radius: 0,
    at: 'prewarm',
  });
  for (const kind of DRESSING_KINDS) {
    if (kind === 'bunting') continue;
    for (let v = 0; v < KIND_INFO[kind].variants; v++) items.push(item(kind, v, [0, 100, 0]));
  }
  items.push(item('bunting', 0, [-4, 100, 0], [4, 100, 0]));
  const baked = bakeItems(items, null);
  baked.solid.dispose();
  baked.cloth.dispose();
  baked.glow.dispose();
  return performance.now() - t0;
}

export class Dressing {
  /** Builds the kit's models ahead of the first dressing (see prewarmDressing). */
  static prewarm = prewarmDressing;

  /** Everything drawn, in planet metres: add it under a group scaled to planet units (PlanetWorld.visuals). */
  readonly group = new THREE.Group();
  readonly layout: DressingLayout;
  readonly prelaid: boolean;
  readonly prebaked: boolean;
  /** The items this quality draws (all of them but on low). */
  readonly drawn: readonly DressingItem[];
  readonly stats: DressingStats;
  readonly uniforms: DressingUniforms;
  readonly meshes: { solid: THREE.Mesh; cloth: THREE.Mesh; glow: THREE.Mesh };
  private readonly disposables: { dispose(): void }[] = [];
  private readonly size = new THREE.Vector2();
  private readonly lamps: LampLights;

  constructor(params: DressingParams) {
    const t0 = performance.now();
    const { world } = params;
    const seed = params.seed ?? world.spec.params.seed;
    const ready = params.keepClear ? undefined : laidOut.get(world)?.get(seed);
    if (ready) laidOut.get(world)!.delete(seed);
    const key = `${seed}:${params.quality}`;
    const prebaked = ready ? bakedOut.get(world)?.get(key) : undefined;
    bakedOut.get(world)?.delete(key);
    this.layout = ready ?? layoutDressing(world, seed, { keepClear: params.keepClear });
    /** Whether the layout came from `prewarm` (laid out while loading: not part of this build's time). */
    this.prelaid = !!ready;
    this.drawn = itemsToDraw(this.layout.items, params.quality);
    const t1 = performance.now();
    const baked = prebaked ?? bakeItems(this.drawn, world);
    /** Whether the bake came from `prewarm` too. */
    this.prebaked = !!prebaked;
    const t2 = performance.now();

    const mats = createDressingMaterials(params.light);
    this.uniforms = mats.uniforms;
    const solid = new THREE.Mesh(baked.solid, mats.solid);
    const cloth = new THREE.Mesh(baked.cloth, mats.cloth);
    const glow = new THREE.Mesh(baked.glow, mats.glow);
    solid.name = 'DressingSolid';
    cloth.name = 'DressingCloth';
    glow.name = 'DressingGlow';
    // They cast into the planet's sun shadows like the spots' pieces; the light does not.
    solid.layers.enable(SHADOW_LAYER);
    cloth.layers.enable(SHADOW_LAYER);
    glow.renderOrder = 2;
    glow.onBeforeRender = (renderer) => {
      renderer.getDrawingBufferSize(this.size);
      this.uniforms.uViewportH.value = this.size.y;
    };
    this.group.name = 'Dressing';
    for (const m of [solid, cloth, glow]) {
      m.matrixAutoUpdate = false;
      m.visible = (m.geometry.getAttribute('position')?.count ?? 0) > 0;
      this.group.add(m);
    }
    this.meshes = { solid, cloth, glow };
    this.lamps = new LampLights(baked.lamps, params.lights ?? (params.quality === 'low' ? 1 : 3), this.group);
    this.disposables.push(baked.solid, baked.cloth, baked.glow, mats.solid, mats.cloth, mats.glow);

    const byKind: Record<string, number> = {};
    for (const it of this.layout.items) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;
    const tri = (g: THREE.BufferGeometry) => (g.getAttribute('position')?.count ?? 0) / 3;
    const triangles = { solid: tri(baked.solid), cloth: tri(baked.cloth), glow: tri(baked.glow), total: 0 };
    triangles.total = triangles.solid + triangles.cloth + triangles.glow;
    this.stats = {
      items: this.layout.items.length,
      drawn: this.drawn.length,
      byKind,
      solids: this.layout.items.filter((it) => KIND_INFO[it.kind].solid).length,
      triangles,
      drawCalls: [solid, cloth, glow].filter((m) => m.visible).length,
      ms: { layout: ready ? 0 : this.layout.ms, bake: t2 - t1, total: performance.now() - t0 },
    };
  }

  /** The point lights that follow the nearest lamps (always in the scene; unused ones at intensity 0). */
  get lights(): readonly THREE.PointLight[] {
    return this.lamps.lights;
  }

  /**
   * Per frame: the time (seconds, for the flags and the lights' fades), the sun's direction in world space
   * (PlanetView's uSunDir) and, for the point lights, where light matters most in PM (the local skater). The group's
   * world matrix is last frame's, which is plenty for a light's strength.
   */
  update(time: number, sunDir: THREE.Vector3, nearPM?: Vec3): void {
    this.uniforms.uTime.value = time;
    this.uniforms.uSunDir.value.copy(sunDir);
    this.lamps.update(time, sunDir, nearPM, this.group.matrixWorld);
  }

  /**
   * Colliders for every solid item (masts, flagpoles, the shack, the monument, bleachers, barriers, speakers), whether
   * this quality draws it or not, on `body` in PM, registered with the park as plain ground. Returns them.
   */
  addColliders(
    RAPIER: Rapier,
    physics: RAPIER_NS.World,
    body: RAPIER_NS.RigidBody,
    park?: { addGround(collider: RAPIER_NS.Collider, name: string): void },
  ): RAPIER_NS.Collider[] {
    const out: RAPIER_NS.Collider[] = [];
    const basis = new THREE.Matrix4();
    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    for (const it of this.layout.items) {
      if (!KIND_INFO[it.kind].solid) continue;
      _y.set(it.up[0], it.up[1], it.up[2]);
      _z.set(it.forward[0], it.forward[1], it.forward[2]);
      _x.crossVectors(_y, _z).normalize();
      basis.makeBasis(_x, _y, _z).setPosition(it.pos[0], it.pos[1], it.pos[2]);
      const s = it.scale;
      for (const shape of template(it.kind, it.variant).colliders) {
        let desc: RAPIER_NS.ColliderDesc;
        if (shape.type === 'cylinder') {
          m.copy(basis).multiply(new THREE.Matrix4().makeTranslation(shape.centre[0] * s, shape.centre[1] * s, shape.centre[2] * s));
          desc = RAPIER.ColliderDesc.cylinder(shape.halfHeight * s, shape.radius * s);
        } else {
          m.copy(basis).multiply(new THREE.Matrix4().makeScale(s, s, s));
          if (shape.matrix) m.multiply(shape.matrix);
          m.multiply(new THREE.Matrix4().makeTranslation(shape.centre[0], shape.centre[1], shape.centre[2]));
          desc = RAPIER.ColliderDesc.cuboid(shape.half[0] * s, shape.half[1] * s, shape.half[2] * s);
        }
        m.decompose(pos, quat, scl);
        desc.setTranslation(pos.x, pos.y, pos.z).setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w }).setCollisionGroups(GROUND_GROUPS);
        const c = physics.createCollider(desc, body);
        park?.addGround(c, `dressing ${it.kind} ${it.id}`);
        out.push(c);
      }
    }
    return out;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.lamps.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
