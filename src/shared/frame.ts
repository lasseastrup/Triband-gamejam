/**
 * The rolling frame ("Frames" in docs/ARCHITECTURE.md). Each skater rides in a flat frame F of its own, Y up, in
 * metres, and the planet rolls under the board. A frame is a rigid transform (q, c) from planet metres (PM) to F:
 *
 *   x_F = q · x_PM + c
 *
 * so the planet's centre sits at c in F. The rule keeps c straight below the board at depth R, which keeps gravity
 * exactly −Y at the board and the ground under it still.
 */
import {
  cross,
  dot,
  length,
  normalize,
  quatAxisAngle,
  quatConj,
  quatFromUnitVectors,
  quatMul,
  quatNormalize,
  rotate,
  sub,
  tangentToward,
  type Quat,
  type Vec3,
} from './math';

export interface Frame {
  q: Quat;
  c: Vec3;
}

/** Below this much horizontal travel in a tick the rotation axis is noise, so the planet does not turn. */
const MIN_ROLL = 1e-7;

/**
 * The rolling rule, applied once per fixed tick after the physics step, with the board's position in F:
 *
 *   d = (board.x − c.x, 0, board.z − c.z)
 *   r = clamp(board.y − c.y, 0.5 R, 2 R)
 *   q = axisAngle(normalize(d × ŷ), atan2(|d|, r)) · q        (skipped when |d| is ~0; q renormalised)
 *   c = (board.x, −R, board.z)
 *
 * The rotation turns the direction (d, r) from the old centre to the board onto +Y, so the planet point that was
 * under the board's new position is under it after the roll too.
 */
export function rollFrame(frame: Frame, board: Vec3, R: number): Frame {
  const dx = board[0] - frame.c[0];
  const dz = board[2] - frame.c[2];
  const r = Math.min(2 * R, Math.max(0.5 * R, board[1] - frame.c[1]));
  const dl = Math.hypot(dx, dz);
  let q = frame.q;
  if (dl > MIN_ROLL) {
    // d × ŷ = (−d.z, 0, d.x)
    const axis: Vec3 = [-dz / dl, 0, dx / dl];
    q = quatNormalize(quatMul(quatAxisAngle(axis, Math.atan2(dl, r)), q));
  }
  return { q, c: [board[0], -R, board[2]] };
}

/** Planet metres to F. */
export function toFlat(frame: Frame, pm: Vec3): Vec3 {
  const v = rotate(frame.q, pm);
  return [v[0] + frame.c[0], v[1] + frame.c[1], v[2] + frame.c[2]];
}

/** F to planet metres. */
export function toPlanet(frame: Frame, x: Vec3): Vec3 {
  return rotate(quatConj(frame.q), sub(x, frame.c));
}

/** A direction (or velocity) in planet space to F. */
export const dirToFlat = (frame: Frame, d: Vec3): Vec3 => rotate(frame.q, d);

/** A direction (or velocity) in F to planet space. */
export const dirToPlanet = (frame: Frame, v: Vec3): Vec3 => rotate(quatConj(frame.q), v);

/** The unit direction from the planet's centre through the flat-frame point `x`. */
export const planetDirUnder = (frame: Frame, x: Vec3): Vec3 => normalize(toPlanet(frame, x));

/**
 * The heading on the planet of the flat-frame direction `v` taken at the flat-frame point `x`: a unit tangent at
 * the planet direction under `x`, or null when `v` is vertical there.
 */
export function planetHeading(frame: Frame, x: Vec3, v: Vec3): Vec3 | null {
  const up = planetDirUnder(frame, x);
  const w = dirToPlanet(frame, v);
  const t = sub(w, [up[0] * dot(w, up), up[1] * dot(w, up), up[2] * dot(w, up)]);
  return length(t) > 1e-9 ? normalize(t) : null;
}

/**
 * The frame a skater starts in: the spawn direction `dir` straight under the origin with +Y up, the planet
 * tangent `heading` along +Z (the board's forward), and the centre at (0, −R, 0) as the rolling rule keeps it.
 * The ground at the spawn is at y = groundRadius − R.
 */
export function spawnFrame(dir: Vec3, heading: Vec3 | null, R: number): Frame {
  const up = normalize(dir);
  const q1 = quatFromUnitVectors(up, [0, 1, 0]);
  const t = (heading && tangentToward(up, addScaled(up, heading))) ?? anyTangent(up);
  const h = rotate(q1, t);
  const q2 = quatAxisAngle([0, 1, 0], -Math.atan2(h[0], h[2]));
  return { q: quatNormalize(quatMul(q2, q1)), c: [0, -R, 0] };
}

/** A tangent at `up`, for when no heading is given. */
export function anyTangent(up: Vec3): Vec3 {
  return normalize(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
}

const addScaled = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
