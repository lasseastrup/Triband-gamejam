/**
 * Small allocation-free helpers the layer runs every frame: easing, colour ramps, a keyed object pool, and the
 * geometry of things sitting on a sphere (seating a direction on the terrain, building an instance matrix from an up
 * and a heading, walking a great circle).
 */
import * as THREE from 'three';

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const easeOutCubic = (t: number): number => 1 - (1 - clamp01(t)) ** 3;
export const easeInQuad = (t: number): number => clamp01(t) ** 2;
/** Overshoots a little before settling: things popping into the world. */
export const easeOutBack = (t: number): number => {
  const x = clamp01(t);
  const c = 1.9;
  return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2;
};

/** A deterministic hash of an integer to 0..1 (per-id variety without storing random numbers). */
export function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A string's hash to 0..1 (player ids). */
export function hashString01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return hash01(h);
}

/** sRGB hex to linear RGB, into `out`. */
export function linearRgb(hex: string, out: THREE.Color = new THREE.Color()): THREE.Color {
  return out.set(hex);
}

/**
 * Objects kept by key and reused: `get` hands back the one for a key, making it from the free list (or the factory)
 * the first time; `release` returns it. Nothing is allocated once the pool has grown to its working size.
 */
export class KeyedPool<K, T> {
  readonly live = new Map<K, T>();
  private readonly free: T[] = [];

  constructor(private readonly make: () => T) {}

  get size(): number {
    return this.live.size;
  }

  has(key: K): boolean {
    return this.live.has(key);
  }

  peek(key: K): T | undefined {
    return this.live.get(key);
  }

  /** The object for `key`; `fresh` tells whether it was just taken (so the caller initialises it). */
  acquire(key: K): T {
    const got = this.live.get(key);
    if (got) return got;
    const t = this.free.pop() ?? this.make();
    this.live.set(key, t);
    return t;
  }

  release(key: K): void {
    const t = this.live.get(key);
    if (t === undefined) return;
    this.live.delete(key);
    this.free.push(t);
  }

  clear(): void {
    for (const t of this.live.values()) this.free.push(t);
    this.live.clear();
  }

  /** How many objects exist in all (live and free): it stops growing once the working size is reached. */
  get allocated(): number {
    return this.live.size + this.free.length;
  }
}

/** A fixed-capacity list of reusable records (effects that are not keyed): `spawn` takes one, `kill` frees one. */
export class Slots<T extends { alive: boolean }> {
  readonly items: T[];

  constructor(capacity: number, make: () => T) {
    this.items = Array.from({ length: capacity }, make);
  }

  /** A free record (marked alive), or null when all are taken (the effect is then simply not shown). */
  spawn(): T | null {
    for (const it of this.items) {
      if (!it.alive) {
        it.alive = true;
        return it;
      }
    }
    return null;
  }

  clear(): void {
    for (const it of this.items) it.alive = false;
  }

  get count(): number {
    let n = 0;
    for (const it of this.items) if (it.alive) n++;
    return n;
  }
}

// --- On the sphere -------------------------------------------------------------------------------------------------

const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

/**
 * A tangent at `up` close to `hint` (any non-parallel vector works): the hint with its `up` part removed, normalised.
 * Falls back to any tangent when the hint is along `up`.
 */
export function tangentFrom(up: THREE.Vector3, hint: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const k = hint.dot(up);
  out.set(hint.x - up.x * k, hint.y - up.y * k, hint.z - up.z * k);
  const l = out.length();
  if (l > 1e-6) return out.multiplyScalar(1 / l);
  // Any tangent: cross with the axis least aligned with up.
  if (Math.abs(up.x) < 0.9) out.set(0, up.z, -up.y);
  else out.set(-up.z, 0, up.x);
  return out.normalize();
}

/**
 * The matrix of a thing standing at `pos` with its +Y along `up` (unit) and its +Z along `forward` (made tangent),
 * scaled by (sx, sy, sz).
 */
export function standMatrix(
  pos: THREE.Vector3,
  up: THREE.Vector3,
  forward: THREE.Vector3,
  sx: number,
  sy: number,
  sz: number,
  out: THREE.Matrix4,
): THREE.Matrix4 {
  tangentFrom(up, forward, _z);
  _x.crossVectors(up, _z);
  const e = out.elements;
  e[0] = _x.x * sx;
  e[1] = _x.y * sx;
  e[2] = _x.z * sx;
  e[3] = 0;
  e[4] = up.x * sy;
  e[5] = up.y * sy;
  e[6] = up.z * sy;
  e[7] = 0;
  e[8] = _z.x * sz;
  e[9] = _z.y * sz;
  e[10] = _z.z * sz;
  e[11] = 0;
  e[12] = pos.x;
  e[13] = pos.y;
  e[14] = pos.z;
  e[15] = 1;
  return out;
}

/**
 * Like `standMatrix`, then tilted: `pitch` leans the thing forward (+) or back (−) about its own X, `roll` sways it
 * about its own Z, `yaw` turns it about its up. Used for hops, lumbering and wind-ups without a scene graph.
 */
export function standMatrixTilted(
  pos: THREE.Vector3,
  up: THREE.Vector3,
  forward: THREE.Vector3,
  yaw: number,
  pitch: number,
  roll: number,
  sx: number,
  sy: number,
  sz: number,
  out: THREE.Matrix4,
): THREE.Matrix4 {
  tangentFrom(up, forward, _z);
  _x.crossVectors(up, _z);
  _y.copy(up);
  if (yaw !== 0) rotatePair(_z, _x, yaw);
  if (pitch !== 0) rotatePair(_y, _z, pitch);
  if (roll !== 0) rotatePair(_x, _y, roll);
  const e = out.elements;
  e[0] = _x.x * sx;
  e[1] = _x.y * sx;
  e[2] = _x.z * sx;
  e[3] = 0;
  e[4] = _y.x * sy;
  e[5] = _y.y * sy;
  e[6] = _y.z * sy;
  e[7] = 0;
  e[8] = _z.x * sz;
  e[9] = _z.y * sz;
  e[10] = _z.z * sz;
  e[11] = 0;
  e[12] = pos.x;
  e[13] = pos.y;
  e[14] = pos.z;
  e[15] = 1;
  return out;
}

/** Rotates the orthonormal pair (a, b) by `angle` within their plane: a → a cos + b sin, b → b cos − a sin. */
function rotatePair(a: THREE.Vector3, b: THREE.Vector3, angle: number): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const ax = a.x, ay = a.y, az = a.z;
  a.set(ax * c + b.x * s, ay * c + b.y * s, az * c + b.z * s);
  b.set(b.x * c - ax * s, b.y * c - ay * s, b.z * c - az * s);
}

/**
 * The unit direction `angle` radians from `centre` (unit) along the tangent `t1 cos(theta) + t2 sin(theta)`: a point
 * on a circle drawn on the sphere around `centre`. `t1`, `t2` are an orthonormal tangent pair at `centre`.
 */
export function circlePoint(
  centre: THREE.Vector3,
  t1: THREE.Vector3,
  t2: THREE.Vector3,
  angle: number,
  theta: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  return out.set(
    centre.x * ca + (t1.x * ct + t2.x * st) * sa,
    centre.y * ca + (t1.y * ct + t2.y * st) * sa,
    centre.z * ca + (t1.z * ct + t2.z * st) * sa,
  );
}

/** An orthonormal tangent pair at `up`. */
export function tangentPair(up: THREE.Vector3, t1: THREE.Vector3, t2: THREE.Vector3): void {
  _y.set(0.31, 0.83, 0.47);
  tangentFrom(up, _y, t1);
  t2.crossVectors(up, t1);
}

/** Spherical interpolation of unit vectors into `out` (normalised lerp when they are close). */
export function slerpUnit(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  const d = Math.max(-1, Math.min(1, a.dot(b)));
  const theta = Math.acos(d);
  if (theta < 1e-3) return out.set(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t).normalize();
  const s = Math.sin(theta);
  const ka = Math.sin((1 - t) * theta) / s;
  const kb = Math.sin(t * theta) / s;
  return out.set(a.x * ka + b.x * kb, a.y * ka + b.y * kb, a.z * ka + b.z * kb).normalize();
}

/** Arc length in metres between two unit directions on a sphere of radius `R`. */
export function arcMetres(a: THREE.Vector3, b: THREE.Vector3, R: number): number {
  return Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * R;
}
