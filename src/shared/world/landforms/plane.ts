/**
 * A tangent plane at a point of the planet, for landforms laid out in flat metres (plazas, bowls): local x across,
 * z forward, through the gnomonic projection (a direction meets the plane where its ray does), which is exact both
 * ways, so a mesh vertex made from (x, z) maps back to the same (x, z).
 */
import { cross, dot, normalize, sub, scale, type Vec3 } from '../../math';

export class TangentPlane {
  readonly up: Vec3;
  readonly right: Vec3;
  readonly forward: Vec3;

  constructor(
    centre: Vec3,
    forward: Vec3,
    readonly R: number,
  ) {
    this.up = normalize(centre);
    this.forward = normalize(sub(forward, scale(this.up, dot(forward, this.up))));
    // Right-handed as three.js's: x = y × z.
    this.right = normalize(cross(this.up, this.forward));
  }

  /** Local metres (x across, z forward) of a direction, or null on the far side. */
  toLocal(dir: Vec3, out: [number, number] = [0, 0]): [number, number] | null {
    const c = dir[0] * this.up[0] + dir[1] * this.up[1] + dir[2] * this.up[2];
    if (c <= 0.2) return null;
    const k = this.R / c;
    out[0] = (dir[0] * this.right[0] + dir[1] * this.right[1] + dir[2] * this.right[2]) * k;
    out[1] = (dir[0] * this.forward[0] + dir[1] * this.forward[1] + dir[2] * this.forward[2]) * k;
    return out;
  }

  /** The unit direction through local (x, z), into `out` when given (the ground's height functions allocate nothing). */
  toDir(x: number, z: number, out: Vec3 = [0, 0, 0]): Vec3 {
    const k = 1 / this.R;
    const a = this.up[0] + (this.right[0] * x + this.forward[0] * z) * k;
    const b = this.up[1] + (this.right[1] * x + this.forward[1] * z) * k;
    const c = this.up[2] + (this.right[2] * x + this.forward[2] * z) * k;
    // (normalize's own arithmetic, so the directions are bit for bit what they were.)
    const l = Math.hypot(a, b, c);
    out[0] = a / l;
    out[1] = b / l;
    out[2] = c / l;
    return out;
  }

  /** The point at local (x, z) and radius `r`, in planet metres. */
  point(x: number, z: number, r: number): Vec3 {
    return scale(this.toDir(x, z), r);
  }
}

export const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
