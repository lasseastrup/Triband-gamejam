/**
 * The dressing's models, built in code in the props' low-poly style (src/render/propGeometry.ts): flat-shaded facets
 * with a little brightness jitter each, baked ambient occlusion darker toward the ground, and few sides to a round
 * thing. Model space is metres: +Y up, the foot at y = 0, +Z forward (where a lamp shines, a sign points, a shack
 * opens). Parts that stand on uneven ground reach a little below y = 0 so a slope never shows daylight under them.
 *
 * A model is a template: plain arrays, painted with fixed colours or with the item's two paint slots (A and B), which
 * Dressing bakes per item into one merged mesh. Cloth (flags, the shack's awning fringe) goes in a template of its
 * own, with a wave per vertex, because it is drawn by a material that moves it.
 */
import * as THREE from 'three';
import { BUNTING_HEIGHT, FLOODLIGHT_HEIGHT, SHOP_BUNTING_POSTS, type DressingKind } from './layout';
import { MATERIAL, PAINT } from './palette';

export type V3 = [number, number, number];

/** A paint: a fixed colour (sRGB hex), or the item's own colour A or B. */
export type Paint = number | 'A' | 'B';

/** Triangles with what Dressing needs per vertex (three per triangle, not indexed: every facet is flat). */
export interface Part {
  pos: number[];
  nor: number[];
  /** Linear RGB of fixed paint (ignored where `slot` is 1 or 2). */
  rgb: number[];
  /** 0: the fixed `rgb`; 1: the item's colour A; 2: its colour B. */
  slot: number[];
  /** Ambient occlusion times the facet's jitter. */
  shade: number[];
  /** How much the vertex glows at night (lamp lenses, the shack's neon). */
  emit: number[];
  /** Cloth only: displacement direction times amplitude (xyz, metres) and wave phase (w), per vertex. */
  wave: number[] | null;
}

/** A lamp's light at night: a halo round its head and a pool on the ground in front of it. */
export interface GlowSpec {
  /** The halo's centre, model space. */
  head: V3;
  /** Halo size (metres, its radius on screen before the far-away floor). */
  size: number;
  /** The pool's centre on the ground (model x and z) and radius in metres; radius 0: no pool. */
  pool: { x: number; z: number; radius: number };
  /**
   * Where a real point light stands in for this lamp when it is one of the nearest (model space), and its strength
   * relative to a floodlight's. None: the lamp lights only through its pool.
   */
  light?: { at: V3; power: number };
}

/** A solid part, model space: a box (half-extents) or an upright cylinder, posed by `matrix` when given. */
export type ColliderShape =
  | { type: 'box'; centre: V3; half: V3; matrix?: THREE.Matrix4 }
  | { type: 'cylinder'; centre: V3; radius: number; halfHeight: number };

export interface Template {
  solid: Part;
  cloth: Part | null;
  glows: GlowSpec[];
  colliders: ColliderShape[];
}

const _c = new THREE.Color();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _n = new THREE.Vector3();
const _d = new THREE.Vector3();

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Small deterministic random generator for facet jitter (the props' own). */
function rand(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function emptyPart(cloth: boolean): Part {
  return { pos: [], nor: [], rgb: [], slot: [], shade: [], emit: [], wave: cloth ? [] : null };
}

/** Collects flat triangles under a transform stack, painted with the current paint. */
export class Mesher {
  readonly part: Part;
  /** Ambient occlusion by model-space position (before the transform). */
  ao: (p: V3) => number = (p) => 0.7 + 0.3 * smooth(0, 0.6, p[1]);
  /** Random brightness per facet (±). */
  facet = 0.05;
  emissive = 0;
  /** Cloth: the wave of a vertex (model space, before the transform): direction × amplitude and phase. */
  wave: ((p: V3) => [number, number, number, number]) | null = null;
  private paint: Paint = MATERIAL.steel;
  private m = new THREE.Matrix4();
  private readonly stack: THREE.Matrix4[] = [];
  private readonly rnd: () => number;

  constructor(seed: number, cloth = false) {
    this.part = emptyPart(cloth);
    this.rnd = rand(seed * 977 + 13);
  }

  colour(p: Paint): this {
    this.paint = p;
    return this;
  }

  /** Applies `m` to everything until the matching pop. */
  push(m: THREE.Matrix4): this {
    this.stack.push(this.m.clone());
    this.m.multiply(m);
    return this;
  }

  pop(): this {
    this.m = this.stack.pop() ?? new THREE.Matrix4();
    return this;
  }

  tri(a: V3, b: V3, c: V3): void {
    const P = this.part;
    const pa = _a.set(...a).applyMatrix4(this.m).toArray() as V3;
    const pb = _b.set(...b).applyMatrix4(this.m).toArray() as V3;
    const pc = _d.set(...c).applyMatrix4(this.m).toArray() as V3;
    _a.set(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
    _b.set(pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]);
    _n.crossVectors(_a, _b);
    if (_n.lengthSq() < 1e-14) return;
    _n.normalize();
    const jitter = 1 + (this.rnd() * 2 - 1) * this.facet;
    const slot = this.paint === 'A' ? 1 : this.paint === 'B' ? 2 : 0;
    if (slot === 0) _c.setHex(this.paint as number);
    const src = [a, b, c];
    [pa, pb, pc].forEach((p, k) => {
      P.pos.push(p[0], p[1], p[2]);
      P.nor.push(_n.x, _n.y, _n.z);
      P.rgb.push(_c.r, _c.g, _c.b);
      P.slot.push(slot);
      P.shade.push(this.ao(src[k]) * jitter);
      P.emit.push(this.emissive);
      if (P.wave) {
        const w = this.wave ? this.wave(src[k]) : [0, 0, 0, 0];
        _d.set(w[0], w[1], w[2]);
        const amp = _d.length();
        if (amp > 0) _d.transformDirection(this.m).multiplyScalar(amp);
        P.wave.push(_d.x, _d.y, _d.z, w[3]);
      }
    });
  }

  quad(a: V3, b: V3, c: V3, d: V3): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    const p = (x: number, y: number, z: number): V3 => [x, y, z];
    this.quad(p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1));
    this.quad(p(x1, y0, z0), p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0));
    this.quad(p(x1, y0, z1), p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1));
    this.quad(p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0));
    this.quad(p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0));
    this.quad(p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1));
  }

  /** A box without its bottom face (things that stand on the ground never show it). */
  block(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    const p = (x: number, y: number, z: number): V3 => [x, y, z];
    this.quad(p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1));
    this.quad(p(x1, y0, z0), p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0));
    this.quad(p(x1, y0, z1), p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1));
    this.quad(p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0));
    this.quad(p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0));
  }

  /** A frustum between two points (a cone when r1 = 0), sides facing out. */
  cyl(p0: V3, p1: V3, r0: number, r1: number, sides: number, caps = true, phase = 0): void {
    const ax = new THREE.Vector3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]).normalize();
    const t1 = new THREE.Vector3().crossVectors(ax, Math.abs(ax.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
    const t2 = new THREE.Vector3().crossVectors(t1, ax);
    const ring = (c: V3, r: number): V3[] =>
      Array.from({ length: sides }, (_, i) => {
        const a = phase + (i / sides) * Math.PI * 2;
        return [c[0] + (t1.x * Math.cos(a) + t2.x * Math.sin(a)) * r, c[1] + (t1.y * Math.cos(a) + t2.y * Math.sin(a)) * r, c[2] + (t1.z * Math.cos(a) + t2.z * Math.sin(a)) * r];
      });
    const lo = ring(p0, r0);
    const hi = r1 > 1e-6 ? ring(p1, r1) : null;
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      if (hi) this.quad(lo[j], lo[i], hi[i], hi[j]);
      else this.tri(lo[j], lo[i], p1);
    }
    if (!caps) return;
    for (let i = 1; i < sides - 1; i++) this.tri(lo[0], lo[i + 1], lo[i]);
    if (hi) for (let i = 1; i < sides - 1; i++) this.tri(hi[0], hi[i], hi[i + 1]);
  }

  /** A flat polygon (convex, counter-clockwise seen from where it faces) in the plane z = `z`, facing +z. */
  polyZ(points: [number, number][], z: number): void {
    for (let i = 1; i < points.length - 1; i++) {
      this.tri([points[0][0], points[0][1], z], [points[i][0], points[i][1], z], [points[i + 1][0], points[i + 1][1], z]);
    }
  }

  /** A convex polygon (x, y) extruded between z0 and z1, with sides. */
  prismZ(points: [number, number][], z0: number, z1: number): void {
    this.polyZ(points, z1);
    // The same outline the other way round faces -z.
    this.polyZ(points.slice().reverse(), z0);
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      this.quad([ax, ay, z1], [ax, ay, z0], [bx, by, z0], [bx, by, z1]);
    }
  }
}

const rotX = (a: number) => new THREE.Matrix4().makeRotationX(a);
const rotY = (a: number) => new THREE.Matrix4().makeRotationY(a);
const rotZ = (a: number) => new THREE.Matrix4().makeRotationZ(a);
const move = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);

// ---- Pieces many models share ---------------------------------------------------------------------------------

/** A skateboard deck lying along +y from y = 0 (width along x, the grip facing -z, the graphic +z), with trucks. */
function deck(m: Mesher, length: number, width: number, graphic: 'stripes' | 'chevron' | 'dot', wheels: Paint = PAINT.white): void {
  const t = width * 0.12;
  const tail = length * 0.14;
  const kick = 0.32;
  const hw = width / 2;
  const mid = length - 2 * tail;
  const save = m.ao;
  m.ao = () => 0.95;
  // The deck in three planks: tail, middle and nose, the ends kicked up toward the grip (-z).
  m.colour(MATERIAL.plank);
  m.box(-hw, hw, tail, tail + mid, -t / 2, t / 2);
  for (const [y0, dir] of [[tail, -1], [tail + mid, 1]] as const) {
    m.push(move(0, y0, 0).multiply(rotX(-dir * kick)));
    m.box(-hw * 0.96, hw * 0.96, dir < 0 ? -tail : 0, dir < 0 ? 0 : tail, -t / 2, t / 2);
    m.pop();
  }
  // Grip on top, the graphic underneath.
  m.colour(MATERIAL.grip);
  m.box(-hw * 0.97, hw * 0.97, tail, tail + mid, -t / 2 - 0.004 * length, -t / 2 + 0.001);
  m.colour('A');
  m.box(-hw * 0.97, hw * 0.97, tail, tail + mid, t / 2 - 0.001, t / 2 + 0.004 * length);
  m.colour('B');
  const g = t / 2 + 0.006 * length;
  if (graphic === 'stripes') {
    for (const f of [0.3, 0.5, 0.7]) m.box(-hw * 0.97, hw * 0.97, tail + mid * f - length * 0.025, tail + mid * f + length * 0.025, g - 0.004 * length, g);
  } else if (graphic === 'chevron') {
    // A V of two bars.
    for (const s of [-1, 1]) {
      m.push(move(s * hw * 0.38, tail + mid * 0.5, 0).multiply(rotZ(s * 0.75)));
      m.box(-hw * 0.5, hw * 0.5, -length * 0.025, length * 0.025, g - 0.004 * length, g);
      m.pop();
    }
  } else {
    const y = tail + mid * 0.5;
    const r = hw * 0.7;
    const pts: [number, number][] = [];
    for (let i = 0; i < 8; i++) pts.push([Math.cos((i / 8) * Math.PI * 2) * r, y + Math.sin((i / 8) * Math.PI * 2) * r]);
    m.polyZ(pts, g);
  }
  // Trucks and wheels under the graphic side.
  for (const y of [tail + mid * 0.08, tail + mid * 0.92]) {
    m.colour(MATERIAL.darkSteel);
    m.box(-hw * 0.35, hw * 0.35, y - length * 0.02, y + length * 0.02, t / 2, t / 2 + length * 0.06);
    m.colour(wheels);
    m.box(-hw * 1.05, -hw * 0.55, y - length * 0.035, y + length * 0.035, t / 2 + length * 0.04, t / 2 + length * 0.1);
    m.box(hw * 0.55, hw * 1.05, y - length * 0.035, y + length * 0.035, t / 2 + length * 0.04, t / 2 + length * 0.1);
  }
  m.ao = save;
}

/** A flag of `w` × `h` metres hanging from the pole at x = 0, its top edge at `top`, waving along z. */
function flagCloth(c: Mesher, w: number, h: number, top: number, design: 'band' | 'diagonal', phase: number): void {
  const nx = 6;
  const ny = 3;
  c.ao = () => 1;
  c.facet = 0.03;
  c.wave = (p) => {
    const along = Math.max(0, p[0]) / w;
    return [0, 0, 0.32 * w * along ** 1.2, phase + along * 4.2];
  };
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const x0 = (i / nx) * w;
      const x1 = ((i + 1) / nx) * w;
      const y0 = top - ((j + 1) / ny) * h;
      const y1 = top - (j / ny) * h;
      const cx = (i + 0.5) / nx;
      const cy = (j + 0.5) / ny;
      const b = design === 'band' ? Math.abs(cy - 0.5) < 0.2 : cy > cx * 0.9 + 0.05;
      c.colour(b ? 'B' : 'A');
      c.quad([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]);
    }
  }
  c.wave = null;
}

// ---- The models -------------------------------------------------------------------------------------------------

function floodlight(): Template {
  const m = new Mesher(11);
  const H = FLOODLIGHT_HEIGHT;
  m.colour(MATERIAL.concrete);
  m.ao = (p) => 0.55 + 0.45 * smooth(-0.3, 0.4, p[1]);
  m.block(-0.45, 0.45, -0.6, 0.3, -0.45, 0.45);
  m.ao = (p) => 0.75 + 0.25 * smooth(0, 3, p[1]);
  m.colour(MATERIAL.darkSteel);
  m.cyl([0, 0.3, 0], [0, H - 0.4, 0], 0.17, 0.1, 6, false, Math.PI / 6);
  // A painted foot, so a mast reads as the game's even from up the hill.
  m.colour('A');
  m.cyl([0, 0.3, 0], [0, 1.5, 0], 0.19, 0.175, 6, false, Math.PI / 6);
  m.colour('B');
  m.cyl([0, 1.5, 0], [0, 1.75, 0], 0.18, 0.172, 6, false, Math.PI / 6);
  // The cleat the bunting ties to, and a cabinet at the foot.
  m.colour(MATERIAL.steel);
  m.box(-0.16, 0.16, BUNTING_HEIGHT - 0.08, BUNTING_HEIGHT + 0.08, -0.16, 0.16);
  m.colour(MATERIAL.steel);
  m.box(-0.22, 0.22, 0.3, 1.0, 0.16, 0.38);
  // The head: a crossbar and four lamps tilted down toward where it shines (+z).
  m.ao = () => 1;
  m.colour(MATERIAL.darkSteel);
  m.box(-1.15, 1.15, H - 0.5, H - 0.36, -0.08, 0.08);
  m.box(-0.06, 0.06, H - 0.5, H + 0.25, -0.06, 0.06);
  for (const x of [-0.82, -0.27, 0.27, 0.82]) {
    m.push(move(x, H - 0.05, 0.05).multiply(rotX(0.45)));
    m.colour(PAINT.ink);
    m.box(-0.24, 0.24, -0.22, 0.22, -0.2, 0.12);
    m.colour(MATERIAL.lens);
    m.emissive = 1;
    m.box(-0.2, 0.2, -0.18, 0.18, 0.12, 0.15);
    m.emissive = 0;
    m.pop();
  }
  return {
    solid: m.part,
    cloth: null,
    // The point light hangs a little in front of and under the head, over the pool: what stands in the pool is lit
    // from above, as by the lamps, not from beside the mast.
    glows: [{ head: [0, H - 0.05, 0.45], size: 1.1, pool: { x: 0, z: 5, radius: 8.5 }, light: { at: [0, H - 1.2, 2.6], power: 1 } }],
    colliders: [{ type: 'cylinder', centre: [0, H / 2, 0], radius: 0.22, halfHeight: H / 2 }],
  };
}

function flagpole(variant: number): Template {
  const tall = variant === 0;
  // The village flags are festival-sized: their colours are what marks a village from orbit.
  const H = tall ? 11 : 5;
  const m = new Mesher(21 + variant);
  const c = new Mesher(23 + variant, true);
  m.colour(MATERIAL.concrete);
  m.ao = (p) => 0.55 + 0.45 * smooth(-0.3, 0.3, p[1]);
  m.block(-0.3, 0.3, -0.5, 0.2, -0.3, 0.3);
  m.ao = () => 0.95;
  m.colour(PAINT.white);
  m.cyl([0, 0.2, 0], [0, H, 0], tall ? 0.12 : 0.08, tall ? 0.07 : 0.05, 6, false);
  m.colour('A');
  m.cyl([0, 0.2, 0], [0, 1.1, 0], 0.095, 0.09, 6, false);
  m.colour(PAINT.yellow);
  m.cyl([0, H, 0], [0, H + 0.2, 0], 0.11, 0, 6);
  m.cyl([0, H - 0.05, 0], [0, H, 0], 0.06, 0.11, 6, false);
  m.colour(MATERIAL.steel);
  m.box(-0.1, 0.1, BUNTING_HEIGHT - 0.06, BUNTING_HEIGHT + 0.06, -0.1, 0.1);
  if (tall) flagCloth(c, 5.2, 3.2, H - 0.25, 'band', 0);
  else flagCloth(c, 1.6, 1.05, H - 0.2, 'diagonal', 1.3);
  return {
    solid: m.part,
    cloth: c.part,
    glows: [],
    colliders: [{ type: 'cylinder', centre: [0, H / 2, 0], radius: 0.12, halfHeight: H / 2 }],
  };
}

function shop(variant: number): Template {
  const m = new Mesher(31 + variant);
  const c = new Mesher(33 + variant, true);
  const wall: Paint = variant === 0 ? 'A' : 'B';
  const trim: Paint = variant === 0 ? 'B' : 'A';
  const hx = 2.4;
  const hz = 1.7;
  // Foundation and walls.
  m.colour(MATERIAL.darkConcrete);
  m.ao = (p) => 0.55 + 0.45 * smooth(-0.4, 0.15, p[1]);
  m.block(-hx - 0.15, hx + 0.15, -0.7, 0.15, -hz - 0.15, hz + 0.15);
  m.ao = (p) => 0.62 + 0.38 * smooth(0.1, 1.2, p[1]);
  m.colour(wall);
  m.block(-hx, hx, 0.15, 2.7, -hz, hz);
  m.colour(trim);
  m.block(-hx - 0.02, hx + 0.02, 0.15, 0.7, -hz - 0.02, hz + 0.02);
  m.colour(PAINT.ink);
  m.box(-hx - 0.03, hx + 0.03, 0.7, 0.8, -hz - 0.03, hz + 0.03);
  // Lean-to roof, high at the front.
  m.ao = () => 0.95;
  m.colour(MATERIAL.darkSteel);
  const rf = 3.0;
  const rb = 2.55;
  const ox = hx + 0.3;
  const zf = hz + 0.35;
  const zb = -hz - 0.3;
  m.quad([-ox, rf, zf], [ox, rf, zf], [ox, rb, zb], [-ox, rb, zb]);
  m.quad([-ox, rf - 0.12, zf], [-ox, rb - 0.12, zb], [ox, rb - 0.12, zb], [ox, rf - 0.12, zf]);
  m.quad([-ox, rf - 0.12, zf], [ox, rf - 0.12, zf], [ox, rf, zf], [-ox, rf, zf]);
  m.quad([ox, rb - 0.12, zb], [-ox, rb - 0.12, zb], [-ox, rb, zb], [ox, rb, zb]);
  m.quad([ox, rf - 0.12, zf], [ox, rb - 0.12, zb], [ox, rb, zb], [ox, rf, zf]);
  m.quad([-ox, rb - 0.12, zb], [-ox, rf - 0.12, zf], [-ox, rf, zf], [-ox, rb, zb]);
  m.colour(wall);
  m.quad([-hx, 2.7, hz], [hx, 2.7, hz], [hx, rf - 0.12, hz], [-hx, rf - 0.12, hz]);
  m.tri([hx, 2.7, hz], [hx, 2.7, -hz], [hx, rf - 0.12, hz]);
  m.tri([-hx, 2.7, -hz], [-hx, 2.7, hz], [-hx, rf - 0.12, hz]);
  // The serving hatch, its counter and the door.
  m.colour(PAINT.ink);
  m.box(-1.8, 0.8, 1.05, 2.25, hz - 0.02, hz + 0.01);
  m.colour(MATERIAL.plank);
  m.box(-1.9, 0.9, 0.95, 1.07, hz, hz + 0.35);
  m.colour(MATERIAL.wood);
  m.box(1.25, 2.05, 0.15, 2.15, hz, hz + 0.04);
  m.colour(PAINT.yellow);
  m.box(1.85, 1.95, 1.05, 1.15, hz + 0.04, hz + 0.08);
  // Striped awning over the hatch, a fringe of cloth along its edge.
  m.ao = () => 0.9;
  const ay0 = 2.5;
  const ay1 = 2.05;
  const az1 = hz + 1.15;
  const stripes = 7;
  for (let i = 0; i < stripes; i++) {
    const x0 = -2.0 + (i / stripes) * 3.0;
    const x1 = -2.0 + ((i + 1) / stripes) * 3.0;
    m.colour(i % 2 ? PAINT.white : PAINT.pink);
    m.quad([x0, ay0, hz], [x0, ay1, az1], [x1, ay1, az1], [x1, ay0, hz]);
    m.quad([x0, ay0 - 0.02, hz], [x1, ay0 - 0.02, hz], [x1, ay1 - 0.02, az1], [x0, ay1 - 0.02, az1]);
  }
  c.ao = () => 0.95;
  c.wave = (p) => [0, 0, 0.05 * (ay1 - p[1]) / 0.25, p[0] * 1.3];
  for (let i = 0; i < 12; i++) {
    const x0 = -2.0 + (i / 12) * 3.0;
    const x1 = -2.0 + ((i + 1) / 12) * 3.0;
    c.colour(i % 2 ? PAINT.white : PAINT.pink);
    c.tri([x0, ay1, az1], [(x0 + x1) / 2, ay1 - 0.25, az1], [x1, ay1, az1]);
  }
  // The sign on the roof: yellow, with a deck and two wheels painted on, and neon round its edge at night.
  m.ao = () => 1;
  m.colour(MATERIAL.darkSteel);
  m.box(-1.3, -1.2, rf - 0.1, rf + 0.3, zf - 0.25, zf - 0.15);
  m.box(1.2, 1.3, rf - 0.1, rf + 0.3, zf - 0.25, zf - 0.15);
  m.colour(PAINT.yellow);
  m.box(-1.7, 1.7, rf + 0.2, rf + 1.1, zf - 0.2, zf - 0.08);
  m.colour(PAINT.ink);
  const sz = zf - 0.08;
  const pill: [number, number][] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const cx = Math.cos(a) > 0 ? 0.95 : -0.95;
    pill.push([cx + Math.cos(a) * 0.22, rf + 0.72 + Math.sin(a) * 0.22]);
  }
  m.polyZ(pill, sz + 0.005);
  m.colour(PAINT.cyan);
  for (const x of [-0.6, 0.6]) {
    const pts: [number, number][] = [];
    for (let i = 0; i < 8; i++) pts.push([x + Math.cos((i / 8) * Math.PI * 2) * 0.13, rf + 0.38 + Math.sin((i / 8) * Math.PI * 2) * 0.13]);
    m.polyZ(pts, sz + 0.005);
  }
  m.emissive = 0.8;
  m.colour(PAINT.pink);
  m.box(-1.75, 1.75, rf + 1.1, rf + 1.16, zf - 0.21, zf - 0.04);
  m.box(-1.75, 1.75, rf + 0.14, rf + 0.2, zf - 0.21, zf - 0.04);
  m.box(-1.75, -1.69, rf + 0.14, rf + 1.16, zf - 0.21, zf - 0.04);
  m.box(1.69, 1.75, rf + 0.14, rf + 1.16, zf - 0.21, zf - 0.04);
  m.emissive = 0;
  // Two posts on the roof's front corners for the village's bunting to tie to.
  m.ao = () => 1;
  m.colour(MATERIAL.darkSteel);
  for (const [x, z] of SHOP_BUNTING_POSTS) m.cyl([x, rf - 0.1, z], [x, BUNTING_HEIGHT + 0.2, z], 0.05, 0.04, 5, true);
  // A board rack on the side wall: five decks standing in it.
  m.ao = (p) => 0.7 + 0.3 * smooth(0, 1, p[1]);
  m.colour(MATERIAL.darkSteel);
  m.box(hx, hx + 0.5, 0.15, 0.25, -1.3, 1.3);
  m.box(hx + 0.42, hx + 0.5, 0.15, 1.2, -1.3, -1.2);
  m.box(hx + 0.42, hx + 0.5, 0.15, 1.2, 1.2, 1.3);
  m.box(hx + 0.42, hx + 0.5, 1.1, 1.2, -1.3, 1.3);
  const decks: Paint[] = ['A', PAINT.cyan, 'B', PAINT.pink, PAINT.yellow];
  decks.forEach((p, i) => {
    m.push(move(hx + 0.22, 0.25, -1.0 + i * 0.5).multiply(rotZ(-0.12)).multiply(rotY(Math.PI / 2)));
    m.colour(p);
    m.box(-0.11, 0.11, 0, 0.82, -0.015, 0.015);
    m.colour(PAINT.white);
    m.box(-0.12, 0.12, 0.1, 0.16, 0.015, 0.06);
    m.box(-0.12, 0.12, 0.66, 0.72, 0.015, 0.06);
    m.pop();
  });
  return {
    solid: m.part,
    cloth: c.part,
    glows: [{ head: [0, rf + 0.65, zf + 0.25], size: 1.3, pool: { x: 0, z: hz + 2.4, radius: 4.5 }, light: { at: [0, rf + 0.4, zf + 1.4], power: 0.35 } }],
    colliders: [{ type: 'box', centre: [0, 1.4, 0], half: [hx + 0.15, 1.5, hz + 0.15] }],
  };
}

/** The monument's giant board: its pose on the plinth (a deck frozen mid-flip, standing on its tail). */
export const MONUMENT_BOARD = { length: 8.4, width: 2.3, plinthTop: 2.45 };
function monumentBoardMatrix(): THREE.Matrix4 {
  return move(0.2, MONUMENT_BOARD.plinthTop - 0.25, -0.9).multiply(rotY(0.35)).multiply(rotX(-0.38)).multiply(rotZ(0.22));
}

function monument(): Template {
  const m = new Mesher(41);
  m.facet = 0.035;
  // A stepped plinth: concrete, the pads' yellow line, a pink slab on top.
  m.colour(MATERIAL.concrete);
  m.ao = (p) => 0.55 + 0.45 * smooth(-0.6, 0.8, p[1]);
  m.block(-3.2, 3.2, -1.6, 0.9, -3.2, 3.2);
  m.colour(MATERIAL.darkConcrete);
  m.ao = (p) => 0.7 + 0.3 * smooth(0.9, 2.2, p[1]);
  m.block(-2.5, 2.5, 0.9, 2.2, -2.5, 2.5);
  m.colour(PAINT.padLine);
  m.box(-2.53, 2.53, 1.85, 2.0, -2.53, 2.53);
  m.colour('A');
  m.ao = () => 1;
  m.block(-2.65, 2.65, 2.2, MONUMENT_BOARD.plinthTop, -2.65, 2.65);
  // The board, ten metres of it, its graphic facing the way the monument faces.
  m.push(monumentBoardMatrix());
  deck(m, MONUMENT_BOARD.length, MONUMENT_BOARD.width, 'stripes', PAINT.yellow);
  m.pop();
  const board = monumentBoardMatrix().multiply(move(0, MONUMENT_BOARD.length / 2, 0));
  return {
    solid: m.part,
    cloth: null,
    // Uplights at the plinth's front corners: the monument stands out on the night side too.
    glows: [
      { head: [-2.2, 2.6, 2.2], size: 1.0, pool: { x: 0, z: 0, radius: 7 }, light: { at: [0, 4.5, 4.5], power: 0.5 } },
      { head: [2.2, 2.6, 2.2], size: 1.0, pool: { x: 0, z: 0, radius: 0 } },
    ],
    colliders: [
      { type: 'box', centre: [0, 0.82, 0], half: [3.2, 1.62, 3.2] },
      { type: 'box', centre: [0, 0, 0], half: [MONUMENT_BOARD.width / 2, MONUMENT_BOARD.length / 2, 0.25], matrix: board },
    ],
  };
}

function bleachers(): Template {
  const m = new Mesher(51);
  const hx = 3.2;
  const tiers = 4;
  const rise = 0.45;
  const run = 0.72;
  const front = 1.45;
  m.ao = (p) => 0.6 + 0.4 * smooth(-0.3, 1.6, p[1]);
  for (let k = 0; k < tiers; k++) {
    const z1 = front - k * run;
    const z0 = front - (k + 1) * run;
    const top = rise * (k + 1);
    m.colour(MATERIAL.concrete);
    m.block(-hx, hx, -0.4, top, k === tiers - 1 ? z0 - 0.05 : z0, z1);
    m.colour(k % 2 ? 'B' : 'A');
    m.box(-hx + 0.1, hx - 0.1, top, top + 0.07, z1 - 0.42, z1 - 0.05);
  }
  // Painted end walls and a rail along the back.
  m.colour('A');
  for (const x of [-hx - 0.08, hx]) m.block(x, x + 0.08, -0.4, rise * tiers + 0.15, front - tiers * run - 0.05, front);
  m.colour(MATERIAL.darkSteel);
  const zb = front - tiers * run;
  const yb = rise * tiers;
  for (const x of [-hx + 0.1, -1, 1, hx - 0.1]) m.box(x - 0.04, x + 0.04, yb, yb + 0.95, zb + 0.02, zb + 0.1);
  m.box(-hx + 0.05, hx - 0.05, yb + 0.9, yb + 0.98, zb + 0.02, zb + 0.1);
  return {
    solid: m.part,
    cloth: null,
    glows: [],
    colliders: [{ type: 'box', centre: [0, (rise * tiers) / 2 - 0.1, front - (tiers * run) / 2], half: [hx + 0.08, (rise * tiers) / 2 + 0.3, (tiers * run) / 2] }],
  };
}

function barrier(): Template {
  const m = new Mesher(61);
  // A jersey barrier along z, painted in red and white blocks.
  const profile: [number, number][] = [[0.3, -0.2], [0.3, 0.06], [0.2, 0.26], [0.11, 0.8], [-0.11, 0.8], [-0.2, 0.26], [-0.3, 0.06], [-0.3, -0.2]];
  m.ao = (p) => 0.6 + 0.4 * smooth(-0.2, 0.6, p[1]);
  const segs = 4;
  for (let i = 0; i < segs; i++) {
    const z0 = -1 + (i / segs) * 2;
    const z1 = -1 + ((i + 1) / segs) * 2;
    m.colour(i % 2 ? 'B' : 'A');
    m.prismZ(profile, z0, z1);
  }
  m.colour(MATERIAL.darkConcrete);
  m.box(-0.31, 0.31, -0.2, 0.05, -1.01, 1.01);
  return {
    solid: m.part,
    cloth: null,
    glows: [],
    colliders: [{ type: 'box', centre: [0, 0.4, 0], half: [0.3, 0.42, 1.0] }],
  };
}

function speaker(): Template {
  const m = new Mesher(71);
  m.ao = (p) => 0.65 + 0.35 * smooth(0, 1.5, p[1]);
  m.colour(PAINT.ink);
  m.block(-0.52, 0.52, -0.2, 1.0, -0.36, 0.36);
  m.block(-0.45, 0.45, 1.0, 1.8, -0.32, 0.32);
  m.colour('A');
  m.box(-0.53, 0.53, 0.95, 1.02, -0.37, 0.37);
  m.box(-0.46, 0.46, 1.78, 1.84, -0.33, 0.33);
  const cone = (x: number, y: number, z: number, r: number) => {
    const ring = (rr: number): [number, number][] => Array.from({ length: 8 }, (_, i) => [x + Math.cos((i / 8) * Math.PI * 2) * rr, y + Math.sin((i / 8) * Math.PI * 2) * rr] as [number, number]);
    m.colour('B');
    m.polyZ(ring(r), z + 0.005);
    m.colour(MATERIAL.rubber);
    m.polyZ(ring(r * 0.78), z + 0.01);
    m.colour(MATERIAL.darkSteel);
    m.polyZ(ring(r * 0.22), z + 0.015);
  };
  cone(0, 0.45, 0.36, 0.36);
  cone(-0.2, 1.4, 0.32, 0.17);
  cone(0.2, 1.4, 0.32, 0.17);
  return {
    solid: m.part,
    cloth: null,
    glows: [],
    colliders: [{ type: 'box', centre: [0, 0.9, 0], half: [0.52, 0.92, 0.36] }],
  };
}

function bench(): Template {
  const m = new Mesher(81);
  m.colour(MATERIAL.darkSteel);
  for (const x of [-0.75, 0.75]) {
    m.box(x - 0.04, x + 0.04, -0.1, 0.45, -0.18, -0.1);
    m.box(x - 0.04, x + 0.04, -0.1, 0.45, 0.12, 0.2);
    m.box(x - 0.04, x + 0.04, 0.4, 0.9, -0.24, -0.17);
  }
  m.ao = () => 0.95;
  m.colour('A');
  m.box(-0.95, 0.95, 0.43, 0.49, -0.22, 0.22);
  m.push(move(0, 0.72, -0.21).multiply(rotX(-0.18)));
  m.box(-0.95, 0.95, -0.13, 0.13, -0.03, 0.03);
  m.pop();
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

function picnicTable(): Template {
  const m = new Mesher(91);
  m.colour(MATERIAL.plank);
  m.ao = () => 0.95;
  m.box(-0.95, 0.95, 0.72, 0.78, -0.42, 0.42);
  m.box(-0.95, 0.95, 0.42, 0.47, 0.55, 0.85);
  m.box(-0.95, 0.95, 0.42, 0.47, -0.85, -0.55);
  m.ao = (p) => 0.65 + 0.35 * smooth(0, 0.7, p[1]);
  m.colour(MATERIAL.wood);
  for (const x of [-0.7, 0.7]) {
    for (const s of [1, -1]) {
      m.push(move(x, 0.36, 0).multiply(rotX(s * 0.62)));
      m.box(-0.04, 0.04, -0.52, 0.45, -0.04, 0.04);
      m.pop();
    }
    m.box(x - 0.04, x + 0.04, 0.38, 0.44, -0.85, 0.85);
  }
  // The table's paint: one board of the top in the item's colour.
  m.colour('A');
  m.box(-0.96, 0.96, 0.775, 0.785, -0.08, 0.08);
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

function cone(): Template {
  const m = new Mesher(101);
  m.colour(PAINT.orange);
  m.ao = (p) => 0.75 + 0.25 * smooth(0, 0.6, p[1]);
  m.block(-0.19, 0.19, -0.05, 0.04, -0.19, 0.19);
  m.cyl([0, 0.04, 0], [0, 0.3, 0], 0.15, 0.1, 8, false);
  m.colour(PAINT.white);
  m.cyl([0, 0.3, 0], [0, 0.44, 0], 0.1, 0.075, 8, false);
  m.colour(PAINT.orange);
  m.cyl([0, 0.44, 0], [0, 0.72, 0], 0.075, 0.02, 8, true);
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

function barrel(): Template {
  const m = new Mesher(111);
  m.ao = (p) => 0.7 + 0.3 * smooth(0, 0.8, p[1]);
  m.colour('A');
  m.cyl([0, -0.05, 0], [0, 0.9, 0], 0.3, 0.3, 10, false);
  m.colour(MATERIAL.rubber);
  m.cyl([0, 0.9, 0], [0, 0.91, 0], 0.3, 0.28, 10, true);
  m.colour('B');
  for (const y of [0.22, 0.62]) m.cyl([0, y, 0], [0, y + 0.07, 0], 0.315, 0.315, 10, false);
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

function deckLean(): Template {
  const m = new Mesher(121);
  // Three decks leaning back on the wall behind them (-z), graphics out.
  const graphics = ['stripes', 'dot', 'chevron'] as const;
  [-0.3, 0.02, 0.32].forEach((x, i) => {
    m.push(move(x, 0, 0.12 - i * 0.03).multiply(rotX(-0.22 + i * 0.03)));
    deck(m, 0.8, 0.21, graphics[i], i === 1 ? PAINT.yellow : PAINT.white);
    m.pop();
  });
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

function arrowSign(variant: number): Template {
  // Read from a board at 15 m and 8 m/s: a two-metre arrow in the pads' yellow, outlined in ink so it holds against
  // sky and grass alike, over a second, smaller arrow in the item's colours at eye height.
  const m = new Mesher(131 + variant);
  m.ao = (p) => 0.7 + 0.3 * smooth(0, 1.5, p[1]);
  m.colour(MATERIAL.darkSteel);
  m.box(-0.07, 0.07, -0.3, 3.15, -0.07, 0.07);
  m.ao = () => 1;
  /** An arrow pointing +x between heights y0 and y1, its tail at x0, its tip at x1, extruded ±t. */
  const arrow = (x0: number, x1: number, y0: number, y1: number, t: number, body: Paint, line: Paint) => {
    const mid = (y0 + y1) / 2;
    const h = (y1 - y0) / 2;
    const neck = x1 - h * 1.6;
    const o = 0.07;
    // The ink outline: the same arrow a little bigger and thinner, so its edge shows round the paint.
    m.colour(PAINT.ink);
    m.prismZ([[x0 - o, y0 - o], [neck + o, y0 - o], [neck + o, y1 + o], [x0 - o, y1 + o]], -t * 0.6, t * 0.6);
    m.prismZ([[neck - o, mid - h * 1.85 - o], [x1 + o * 1.6, mid], [neck - o, mid + h * 1.85 + o]], -t * 0.6, t * 0.6);
    m.colour(body);
    m.prismZ([[x0, y0], [neck + 0.02, y0], [neck + 0.02, y1], [x0, y1]], -t, t);
    m.prismZ([[neck, mid - h * 1.85], [x1, mid], [neck, mid + h * 1.85]], -t, t);
    m.colour(line);
    m.prismZ([[x0 + 0.15, mid - h * 0.22], [neck - 0.05, mid - h * 0.22], [neck - 0.05, mid + h * 0.22], [x0 + 0.15, mid + h * 0.22]], -t - 0.01, t + 0.01);
  };
  // Built along x and turned so +x points +z; model z (its thickness) becomes x.
  m.push(rotY(-Math.PI / 2));
  arrow(-1.0, 1.25, 2.4, 2.9, 0.045, PAINT.padLine, PAINT.ink);
  arrow(-0.7, 0.85, 1.45, 1.75, 0.04, 'A', 'B');
  m.pop();
  if (variant === 1) {
    // The monument's sign carries a deck on top, lying along the arrow.
    m.push(move(0, 3.22, 0).multiply(rotX(Math.PI / 2)).multiply(move(0, -0.5, 0)));
    deck(m, 1.0, 0.26, 'stripes');
    m.pop();
  }
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

function wallBoard(variant: number): Template {
  const m = new Mesher(141 + variant);
  // A deck hung on the wall behind it (-z), its graphic facing out, its foot 1 m up.
  m.push(move(0, 1.0, 0.03));
  deck(m, 0.85, 0.22, (['stripes', 'chevron', 'dot'] as const)[variant % 3]);
  m.pop();
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

function planter(): Template {
  const m = new Mesher(151);
  // A long concrete box along x, a ledge as high as a bench seat, its top rim painted, shrubs in it.
  m.ao = (p) => 0.6 + 0.4 * smooth(-0.1, 0.5, p[1]);
  m.colour(MATERIAL.concrete);
  m.block(-0.95, 0.95, -0.15, 0.48, -0.36, 0.36);
  m.colour('A');
  m.box(-0.97, 0.97, 0.48, 0.53, -0.38, 0.38);
  m.ao = () => 0.9;
  m.colour(MATERIAL.wood);
  m.box(-0.85, 0.85, 0.53, 0.56, -0.27, 0.27);
  m.ao = (p) => 0.7 + 0.3 * smooth(0.5, 1.3, p[1]);
  m.colour(PAINT.green);
  m.facet = 0.12;
  for (const [x, h, r] of [
    [-0.55, 1.05, 0.32],
    [0.05, 1.25, 0.36],
    [0.6, 0.95, 0.3],
  ] as const) {
    m.cyl([x, 0.5, 0], [x, 0.5 + h * 0.45, 0], r * 0.6, r, 6, false, x);
    m.cyl([x, 0.5 + h * 0.45, 0], [x, 0.5 + h, 0], r, 0, 6, false, x);
  }
  return { solid: m.part, cloth: null, glows: [], colliders: [{ type: 'box', centre: [0, 0.26, 0], half: [0.97, 0.3, 0.38] }] };
}

function vending(): Template {
  const m = new Mesher(161);
  // A drinks machine facing +z: its body in the item's colour, a lit front, a dark slot at the foot.
  m.ao = (p) => 0.65 + 0.35 * smooth(0, 1.6, p[1]);
  m.colour('A');
  m.block(-0.45, 0.45, -0.1, 1.9, -0.36, 0.36);
  m.colour('B');
  m.box(-0.46, 0.46, 1.78, 1.92, -0.37, 0.37);
  m.colour(PAINT.ink);
  m.box(-0.3, 0.3, 0.18, 0.4, 0.36, 0.38);
  m.ao = () => 1;
  m.colour(MATERIAL.lens);
  m.emissive = 0.8;
  m.box(-0.36, 0.2, 0.6, 1.68, 0.36, 0.375);
  m.emissive = 0;
  m.colour(PAINT.ink);
  for (let k = 0; k < 4; k++) m.box(0.26, 0.38, 0.95 + k * 0.16, 1.05 + k * 0.16, 0.36, 0.38);
  return { solid: m.part, cloth: null, glows: [], colliders: [{ type: 'box', centre: [0, 0.9, 0], half: [0.45, 1.0, 0.36] }] };
}

/** Leaves: two greens, the darker under. */
const LEAF = [0x4f9a45, 0x3d7d3a] as const;

/**
 * A street tree: a trunk (solid, a slim cylinder) and a crown of stacked, faceted cones (variant 0: a round lime, 1: a
 * tall poplar). The crown starts at 2.4 m, over a skater's head.
 */
function tree(variant: number): Template {
  const m = new Mesher(171 + variant);
  m.ao = (p) => 0.6 + 0.4 * smooth(0, 3, p[1]);
  m.colour(0x6b4a32);
  m.cyl([0, -0.2, 0], [0, 2.8, 0], 0.17, 0.12, 6, false);
  m.ao = (p) => 0.7 + 0.3 * smooth(2.4, 6, p[1]);
  if (variant === 1) {
    m.colour(LEAF[1]);
    m.cyl([0, 2.2, 0], [0, 4.6, 0], 0.95, 0.8, 7, true, 0.3);
    m.colour(LEAF[0]);
    m.cyl([0, 4.6, 0], [0, 7.2, 0], 0.8, 0, 7, false, 0.3);
  } else {
    m.colour(LEAF[1]);
    m.cyl([0, 2.4, 0], [0, 3.6, 0], 1.0, 1.9, 8, true, 0.2);
    m.colour(LEAF[0]);
    m.cyl([0, 3.6, 0], [0, 5.0, 0], 1.9, 1.3, 8, false, 0.2);
    m.cyl([0, 5.0, 0], [0, 5.8, 0], 1.3, 0, 8, false, 0.2);
  }
  return { solid: m.part, cloth: null, glows: [], colliders: [{ type: 'cylinder', centre: [0, 1.3, 0], radius: 0.15, halfHeight: 1.3 }] };
}

/** Low planting: a knee-high clump of leaves, nothing to hit (not solid). */
function shrub(): Template {
  const m = new Mesher(181);
  m.ao = (p) => 0.65 + 0.35 * smooth(0, 0.7, p[1]);
  m.colour(LEAF[1]);
  m.cyl([0, -0.05, 0], [0, 0.45, 0], 0.55, 0.6, 7, false, 0.4);
  m.colour(LEAF[0]);
  m.cyl([0, 0.45, 0], [0, 0.75, 0], 0.6, 0.2, 7, false, 0.4);
  return { solid: m.part, cloth: null, glows: [], colliders: [] };
}

/**
 * A market stall facing +z: a counter, four posts and a striped awning (colours A and B) sloping toward its front;
 * a string of bulbs under the awning's edge lights it at night (variant 1 sells from crates).
 */
function stall(variant: number): Template {
  const m = new Mesher(191 + variant);
  m.ao = (p) => 0.7 + 0.3 * smooth(0, 1.2, p[1]);
  m.colour(MATERIAL.wood);
  m.block(-1.2, 1.2, 0, 0.95, -0.5, 0.45);
  m.colour(MATERIAL.plank);
  m.box(-1.25, 1.25, 0.95, 1.02, -0.55, 0.55);
  if (variant === 1) {
    m.colour(PAINT.orange);
    for (const x of [-0.8, 0, 0.8]) m.box(x - 0.3, x + 0.3, 1.02, 1.3, -0.35, 0.25);
  } else {
    m.colour(PAINT.green);
    for (const x of [-0.75, -0.25, 0.25, 0.75]) m.box(x - 0.18, x + 0.18, 1.02, 1.2, -0.3, 0.1);
  }
  m.ao = () => 1;
  m.colour(MATERIAL.darkSteel);
  for (const x of [-1.2, 1.2]) for (const z of [-0.5, 0.6]) m.box(x - 0.04, x + 0.04, 0, z > 0 ? 2.05 : 2.35, z - 0.04, z + 0.04);
  // The awning: six stripes, alternately A and B, from 2.4 m at the back to 2.05 m at the front.
  for (let k = 0; k < 6; k++) {
    const x0 = -1.4 + (k * 2.8) / 6;
    const x1 = x0 + 2.8 / 6;
    m.colour(k % 2 ? 'B' : 'A');
    m.quad([x0, 2.4, -0.65], [x0, 2.05, 0.85], [x1, 2.05, 0.85], [x1, 2.4, -0.65]);
    m.quad([x1, 2.38, -0.65], [x1, 2.03, 0.85], [x0, 2.03, 0.85], [x0, 2.38, -0.65]);
  }
  m.colour(MATERIAL.lens);
  m.emissive = 1;
  for (let k = 0; k < 7; k++) m.box(-1.2 + k * 0.4 - 0.04, -1.2 + k * 0.4 + 0.04, 1.93, 2.0, 0.8, 0.88);
  m.emissive = 0;
  return {
    solid: m.part,
    cloth: null,
    glows: [{ head: [0, 1.95, 0.85], size: 0.9, pool: { x: 0, z: 1.4, radius: 2.6 } }],
    colliders: [{ type: 'box', centre: [0, 0.5, 0], half: [1.2, 0.5, 0.5] }],
  };
}

/** A quay bollard: a short iron post with a cap, for mooring (solid). */
function bollard(): Template {
  const m = new Mesher(201);
  m.ao = (p) => 0.7 + 0.3 * smooth(0, 0.7, p[1]);
  m.colour(MATERIAL.darkSteel);
  m.cyl([0, -0.1, 0], [0, 0.55, 0], 0.16, 0.13, 8, false);
  m.cyl([0, 0.55, 0], [0, 0.7, 0], 0.2, 0.2, 8, true);
  m.colour(PAINT.yellow);
  m.cyl([0, 0.3, 0], [0, 0.4, 0], 0.15, 0.145, 8, false);
  return { solid: m.part, cloth: null, glows: [], colliders: [{ type: 'cylinder', centre: [0, 0.35, 0], radius: 0.18, halfHeight: 0.35 }] };
}

/** Cargo on a quay: a stack of crates (variant 0) or a container end-on (variant 1), in colour A. */
function crate(variant: number): Template {
  const m = new Mesher(211 + variant);
  m.ao = (p) => 0.65 + 0.35 * smooth(0, 1.5, p[1]);
  if (variant === 1) {
    m.colour('A');
    m.block(-0.6, 0.6, 0, 1.3, -0.6, 0.6);
    m.colour(MATERIAL.darkSteel);
    for (const z of [-0.45, -0.15, 0.15, 0.45]) m.box(-0.62, 0.62, 0.1, 1.2, z - 0.03, z + 0.03);
    return { solid: m.part, cloth: null, glows: [], colliders: [{ type: 'box', centre: [0, 0.65, 0], half: [0.6, 0.65, 0.6] }] };
  }
  m.colour(MATERIAL.wood);
  m.block(-0.6, 0.0, 0, 0.6, -0.55, 0.05);
  m.block(0.02, 0.6, 0, 0.6, -0.5, 0.1);
  m.colour(MATERIAL.plank);
  m.block(-0.35, 0.3, 0.6, 1.15, -0.4, 0.2);
  return { solid: m.part, cloth: null, glows: [], colliders: [{ type: 'box', centre: [0, 0.55, -0.2], half: [0.6, 0.55, 0.38] }] };
}

/** A harbour crane: a painted (A) tower on a wide foot, a jib reaching over the water (+z) and a red light on top. */
function crane(): Template {
  const m = new Mesher(221);
  const H = 11;
  m.ao = (p) => 0.7 + 0.3 * smooth(0, 3, p[1]);
  m.colour(MATERIAL.concrete);
  m.block(-1.3, 1.3, -0.2, 0.5, -1.3, 1.3);
  m.ao = () => 1;
  m.colour('A');
  for (const x of [-0.6, 0.6]) for (const z of [-0.6, 0.6]) m.box(x - 0.1, x + 0.1, 0.5, H, z - 0.1, z + 0.1);
  for (let y = 1.5; y < H; y += 2) {
    m.box(-0.6, 0.6, y, y + 0.1, -0.65, -0.55);
    m.box(-0.6, 0.6, y, y + 0.1, 0.55, 0.65);
    m.box(-0.65, -0.55, y, y + 0.1, -0.6, 0.6);
    m.box(0.55, 0.65, y, y + 0.1, -0.6, 0.6);
  }
  m.colour('B');
  m.block(-0.8, 0.8, H, H + 1.3, -1.2, 1.0);
  m.colour('A');
  m.box(-0.25, 0.25, H + 0.6, H + 1.0, 1.0, 9.0);
  m.box(-0.25, 0.25, H + 0.6, H + 1.0, -4.0, -1.2);
  m.colour(MATERIAL.darkConcrete);
  m.block(-0.5, 0.5, H - 0.4, H + 0.6, -3.9, -2.6);
  m.colour(MATERIAL.darkSteel);
  m.box(-0.02, 0.02, H - 4, H + 0.6, 8.4, 8.44);
  m.box(-0.2, 0.2, H - 4.4, H - 4, 8.22, 8.62);
  m.colour(PAINT.red);
  m.emissive = 1;
  m.box(-0.12, 0.12, H + 1.3, H + 1.55, -0.12, 0.12);
  m.emissive = 0;
  return {
    solid: m.part,
    cloth: null,
    glows: [{ head: [0, H + 1.45, 0], size: 0.9, pool: { x: 0, z: 0, radius: 0 } }],
    colliders: [{ type: 'box', centre: [0, H / 2, 0], half: [0.75, H / 2, 0.75] }, { type: 'box', centre: [0, 0.15, 0], half: [1.3, 0.35, 1.3] }],
  };
}

const cache = new Map<string, Template>();

/** The template of a kind and variant, built once per page. */
/** A street lamp's height (metres) and how far its arm reaches over the pavement toward the street (+z). */
export const STREET_LAMP = { height: 5.2, arm: 1.1 };
/** A wall lamp's bracket: how high on the front, how far out. */
export const WALL_LAMP = { height: 4.3, arm: 0.85 };

/**
 * A street lamp: a slim pole with a painted foot (the district's colour), an arm toward the street and a lantern
 * whose pool lights the pavement and the kerb. Variant 1 has a second arm the other way (a boulevard's median side is
 * the street too). Its light reads from orbit at night: the street plan drawn in lamps.
 */
function streetLamp(variant: number): Template {
  const m = new Mesher(31 + variant);
  const H = STREET_LAMP.height;
  const A = STREET_LAMP.arm;
  m.ao = (p) => 0.7 + 0.3 * smooth(0, 2, p[1]);
  m.colour(MATERIAL.darkSteel);
  m.cyl([0, -0.2, 0], [0, H, 0], 0.09, 0.06, 6, false, Math.PI / 6);
  m.colour('A');
  m.cyl([0, -0.2, 0], [0, 1.0, 0], 0.12, 0.11, 6, false, Math.PI / 6);
  m.ao = () => 1;
  const arms = variant === 1 ? [1, -1] : [1];
  const glows: GlowSpec[] = [];
  for (const s of arms) {
    m.colour(MATERIAL.darkSteel);
    m.box(-0.04, 0.04, H - 0.08, H, s > 0 ? 0 : -A, s > 0 ? A : 0);
    m.colour(PAINT.ink);
    m.box(-0.2, 0.2, H - 0.22, H - 0.02, s * A - 0.24, s * A + 0.24);
    m.colour(MATERIAL.lens);
    m.emissive = 1;
    m.box(-0.16, 0.16, H - 0.28, H - 0.22, s * A - 0.2, s * A + 0.2);
    m.emissive = 0;
    glows.push({ head: [0, H - 0.3, s * A], size: 0.75, pool: { x: 0, z: s * A * 1.3, radius: 5.2 }, light: { at: [0, H - 1.2, s * A * 1.6], power: 0.45 } });
  }
  return { solid: m.part, cloth: null, glows, colliders: [{ type: 'cylinder', centre: [0, H / 2, 0], radius: 0.1, halfHeight: H / 2 }] };
}

/** A lamp on a bracket from a building's front (its foot on the facade at the pavement's back), shining on the street. */
function wallLamp(): Template {
  const m = new Mesher(37);
  const H = WALL_LAMP.height;
  const A = WALL_LAMP.arm;
  m.ao = () => 1;
  m.colour(MATERIAL.darkSteel);
  m.box(-0.12, 0.12, H - 0.35, H + 0.15, 0, 0.06);
  m.box(-0.035, 0.035, H - 0.04, H + 0.04, 0, A);
  m.colour(PAINT.ink);
  m.box(-0.17, 0.17, H - 0.2, H + 0.02, A - 0.2, A + 0.2);
  m.colour(MATERIAL.lens);
  m.emissive = 1;
  m.box(-0.14, 0.14, H - 0.26, H - 0.2, A - 0.16, A + 0.16);
  m.emissive = 0;
  return {
    solid: m.part,
    cloth: null,
    glows: [{ head: [0, H - 0.26, A], size: 0.7, pool: { x: 0, z: A + 1.4, radius: 4.8 }, light: { at: [0, H - 1.2, A + 1.2], power: 0.4 } }],
    colliders: [],
  };
}

export function template(kind: DressingKind, variant: number): Template {
  const key = `${kind}:${variant}`;
  let t = cache.get(key);
  if (t) return t;
  switch (kind) {
    case 'floodlight':
      t = floodlight();
      break;
    case 'flagpole':
      t = flagpole(variant);
      break;
    case 'shop':
      t = shop(variant);
      break;
    case 'monument':
      t = monument();
      break;
    case 'bleachers':
      t = bleachers();
      break;
    case 'barrier':
      t = barrier();
      break;
    case 'speaker':
      t = speaker();
      break;
    case 'bench':
      t = bench();
      break;
    case 'picnicTable':
      t = picnicTable();
      break;
    case 'cone':
      t = cone();
      break;
    case 'barrel':
      t = barrel();
      break;
    case 'deckLean':
      t = deckLean();
      break;
    case 'arrowSign':
      t = arrowSign(variant);
      break;
    case 'wallBoard':
      t = wallBoard(variant);
      break;
    case 'planter':
      t = planter();
      break;
    case 'vending':
      t = vending();
      break;
    case 'streetLamp':
      t = streetLamp(variant);
      break;
    case 'wallLamp':
      t = wallLamp();
      break;
    case 'tree':
      t = tree(variant);
      break;
    case 'shrub':
      t = shrub();
      break;
    case 'stall':
      t = stall(variant);
      break;
    case 'bollard':
      t = bollard();
      break;
    case 'crate':
      t = crate(variant);
      break;
    case 'crane':
      t = crane();
      break;
    case 'bunting':
      // Bunting is made per item (Dressing bakes its string between the two poles): no template.
      t = { solid: emptyPart(false), cloth: null, glows: [], colliders: [] };
      break;
  }
  cache.set(key, t);
  return t;
}

/**
 * Bunting between two points in PM (each a pole's foot) with their ups: a sagging string at BUNTING_HEIGHT and
 * pennants in the game's colours hanging from it, the pennants in the cloth part (they flutter).
 */
export function buntingParts(a: V3, upA: V3, b: V3, upB: V3, colours: readonly number[], phase: number, solid: Mesher, cloth: Mesher): void {
  const A: V3 = [a[0] + upA[0] * BUNTING_HEIGHT, a[1] + upA[1] * BUNTING_HEIGHT, a[2] + upA[2] * BUNTING_HEIGHT];
  const B: V3 = [b[0] + upB[0] * BUNTING_HEIGHT, b[1] + upB[1] * BUNTING_HEIGHT, b[2] + upB[2] * BUNTING_HEIGHT];
  const up: V3 = [upA[0] + upB[0], upA[1] + upB[1], upA[2] + upB[2]];
  const ul = Math.hypot(...up);
  up[0] /= ul;
  up[1] /= ul;
  up[2] /= ul;
  const span = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
  const sag = 0.06 * span + 0.2;
  const along: V3 = [(B[0] - A[0]) / span, (B[1] - A[1]) / span, (B[2] - A[2]) / span];
  // Across the string, level: the way the pennants flutter.
  const side: V3 = [along[1] * up[2] - along[2] * up[1], along[2] * up[0] - along[0] * up[2], along[0] * up[1] - along[1] * up[0]];
  const at = (t: number): V3 => {
    const d = -sag * 4 * t * (1 - t);
    return [A[0] + (B[0] - A[0]) * t + up[0] * d, A[1] + (B[1] - A[1]) * t + up[1] * d, A[2] + (B[2] - A[2]) * t + up[2] * d];
  };
  const segs = Math.max(4, Math.round(span / 1.2));
  solid.colour(PAINT.white);
  solid.ao = () => 1;
  const w = 0.018;
  for (let i = 0; i < segs; i++) {
    const p = at(i / segs);
    const q = at((i + 1) / segs);
    const o = (v: V3, s: number, d: V3): V3 => [v[0] + d[0] * s, v[1] + d[1] * s, v[2] + d[2] * s];
    solid.quad(o(p, -w, side), o(q, -w, side), o(q, w, side), o(p, w, side));
    solid.quad(o(p, w, up), o(q, w, up), o(q, -w, up), o(p, -w, up));
  }
  const n = Math.max(3, Math.floor(span / 0.55));
  cloth.ao = () => 1;
  cloth.facet = 0.02;
  for (let i = 0; i < n; i++) {
    const t0 = (i + 0.2) / n;
    const t1 = (i + 0.8) / n;
    const p0 = at(t0);
    const p1 = at(t1);
    const mid = at((t0 + t1) / 2);
    const tip: V3 = [mid[0] - up[0] * 0.42, mid[1] - up[1] * 0.42, mid[2] - up[2] * 0.42];
    cloth.colour(colours[i % colours.length]);
    const ph = phase + i * 0.7;
    cloth.wave = (p) => {
      const hang = Math.max(0, (p[0] - tip[0]) * up[0] + (p[1] - tip[1]) * up[1] + (p[2] - tip[2]) * up[2]);
      const k = 0.16 * (1 - Math.min(1, hang / 0.42));
      return [side[0] * k, side[1] * k, side[2] * k, ph];
    };
    cloth.tri(p0, p1, tip);
  }
  cloth.wave = null;
}
