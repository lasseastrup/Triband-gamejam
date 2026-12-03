/**
 * Vectors and quaternions on plain tuples, so they cross the wire and the worker boundary as they are and
 * need no three.js. Functions return new tuples unless they take an `out`.
 */
export type Vec3 = [number, number, number];
/** [x, y, z, w]: the same layout as three.js and Rapier. */
export type Quat = [number, number, number, number];

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => [x, y, z];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Unit vector along `a`, or `fallback` when `a` is (nearly) zero. */
export function normalize(a: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const l = length(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [fallback[0], fallback[1], fallback[2]];
}

export const isFiniteVec = (a: readonly number[]): boolean => a.every((x) => Number.isFinite(x));

/** Angle in radians between two unit vectors; stable for tiny angles, where acos is not. */
export function angleBetween(a: Vec3, b: Vec3): number {
  return 2 * Math.atan2(distance(a, b), length(add(a, b)));
}

/** Great-circle distance in metres between two unit directions on a sphere of radius `r`. */
export const arcMetres = (a: Vec3, b: Vec3, r: number): number => angleBetween(a, b) * r;

/**
 * The unit tangent at `from` pointing along the great circle toward `to`, or null when they coincide or are
 * antipodal (no single way to go).
 */
export function tangentToward(from: Vec3, to: Vec3): Vec3 | null {
  const d = dot(from, to);
  const t: Vec3 = [to[0] - from[0] * d, to[1] - from[1] * d, to[2] - from[2] * d];
  const l = length(t);
  return l > 1e-9 ? [t[0] / l, t[1] / l, t[2] / l] : null;
}

/** Walks the unit direction `dir` along the unit tangent `t` by `angle` radians (exact great-circle step). */
export function moveAlong(dir: Vec3, t: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return normalize([dir[0] * c + t[0] * s, dir[1] * c + t[1] * s, dir[2] * c + t[2] * s]);
}

/** Rotates the tangent `t` at `dir` about `dir` by `angle` radians (turning on the spot). */
export function turnTangent(dir: Vec3, t: Vec3, angle: number): Vec3 {
  const b = cross(dir, t);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return normalize([t[0] * c + b[0] * s, t[1] * c + b[1] * s, t[2] * c + b[2] * s]);
}

// --- Quaternions -----------------------------------------------------------------------------------------------

export const quatIdentity = (): Quat => [0, 0, 0, 1];

export function quatAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/** a · b: rotate by b first, then by a. */
export function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export const quatConj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function quatNormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 1e-12 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
}

/** Rotates `v` by the unit quaternion `q`. */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  // t = 2 (q.xyz × v); v' = v + w t + q.xyz × t
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + qy * tz - qz * ty,
    v[1] + qw * ty + qz * tx - qx * tz,
    v[2] + qw * tz + qx * ty - qy * tx,
  ];
}

/** The shortest rotation taking unit vector `a` to unit vector `b`. */
export function quatFromUnitVectors(a: Vec3, b: Vec3): Quat {
  const d = dot(a, b);
  if (d < -1 + 1e-9) {
    // Opposite: any axis perpendicular to a does.
    const axis = normalize(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]));
    return [axis[0], axis[1], axis[2], 0];
  }
  const c = cross(a, b);
  return quatNormalize([c[0], c[1], c[2], 1 + d]);
}

/** Angle in radians of the rotation between two unit quaternions. */
export function quatAngle(a: Quat, b: Quat): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, d));
}
