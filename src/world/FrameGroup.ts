import * as THREE from 'three';
import { quatNormalize, type Quat, type Vec3 } from '../shared/math';
import type { Frame } from '../shared/frame';

/**
 * A group whose children are placed in a skater's flat frame F (Y up, metres), for parenting under the planet's
 * `spin` (planet space P, radius 1). Its matrix is Scale(1/R) · Rotate(q⁻¹) · Translate(−c), the inverse of
 * x_F = q · x_PM + c followed by PM → P ("Frames" in docs/ARCHITECTURE.md).
 *
 * The local skater's visuals hang under one; so does each remote skater, set from the frame its sender reported.
 */
export class FrameGroup extends THREE.Group {
  /** The frame the matrix was last set from (a copy). */
  readonly frame: Frame = { q: [0, 0, 0, 1], c: [0, 0, 0] };
  radius = 1;

  constructor() {
    super();
    this.matrixAutoUpdate = false;
  }

  /** Places the group for frame (q, c) on a planet of radius R metres. */
  setFrame(frame: Frame, R: number): this {
    copyFrame(frame, this.frame);
    this.radius = R;
    frameMatrix(frame, R, this.matrix);
    this.matrixWorldNeedsUpdate = true;
    return this;
  }

  /** Places the group between two frames (render interpolation between fixed ticks, or between snapshots). */
  setFrameLerp(a: Frame, b: Frame, t: number, R: number): this {
    return this.setFrame(lerpFrame(a, b, t, this.frame), R);
  }
}

const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

/** Scale(1/R) · Rotate(q⁻¹) · Translate(−c), written into `out`. */
export function frameMatrix(frame: Frame, R: number, out = new THREE.Matrix4()): THREE.Matrix4 {
  const [qx, qy, qz, qw] = frame.q;
  _q.set(-qx, -qy, -qz, qw);
  // Rotate(q⁻¹) · Translate(−c) = a rotation and a translation of −(q⁻¹ c); then everything scaled by 1/R.
  _p.set(-frame.c[0], -frame.c[1], -frame.c[2]).applyQuaternion(_q).multiplyScalar(1 / R);
  return out.compose(_p, _q, _s.setScalar(1 / R));
}

/** Slerp of the rotations and lerp of the centres; `out` may be `a` or `b`. */
export function lerpFrame(a: Frame, b: Frame, t: number, out: Frame = { q: [0, 0, 0, 1], c: [0, 0, 0] }): Frame {
  const qa = new THREE.Quaternion(...a.q);
  const qb = new THREE.Quaternion(...b.q);
  qa.slerp(qb, t);
  const c: Vec3 = [a.c[0] + (b.c[0] - a.c[0]) * t, a.c[1] + (b.c[1] - a.c[1]) * t, a.c[2] + (b.c[2] - a.c[2]) * t];
  out.q = quatNormalize([qa.x, qa.y, qa.z, qa.w]) as Quat;
  out.c = c;
  return out;
}

export function copyFrame(from: Frame, to: Frame): Frame {
  to.q = [from.q[0], from.q[1], from.q[2], from.q[3]];
  to.c = [from.c[0], from.c[1], from.c[2]];
  return to;
}
