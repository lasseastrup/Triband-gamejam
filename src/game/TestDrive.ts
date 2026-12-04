import { anyTangent, planetHeading } from '../shared/frame';
import { cross, dot, normalize, type Vec3 } from '../shared/math';
import type { LocalSkater } from '../world/LocalSkater';
import type { GameInput, GroundBasis, HoldAction, InputAction, InputFrame, InputSource } from './input/Input';

/**
 * Metres along its line a follower looks back and on from the last nearest knot for the next (by metres, not knots: a
 * lap's town knots are half a metre apart and its wild ones many). Short, so a line that crosses itself at a junction
 * or passes near itself is never jumped across: at 60 frames a second the board moves a fraction of a metre a frame.
 */
const FOLLOW_BACK = 3;
const FOLLOW_ON = 12;

/** After a script, the autopilot keeps off the stick this long (the pop and the flip are read from the stick). */
const QUIET_AFTER_SCRIPT = 0.3;

/** One step of a test's input script, `at` seconds of game time after the script starts. */
/** A line for the autopilot to ride (`SteerInput.follow`). */
export interface FollowLine {
  /** Unit directions, in riding order. */
  line: readonly Vec3[];
  /** Whether the last knot joins the first (a lap). */
  closed?: boolean;
  /** Metres on along the line to steer for (default 6). */
  ahead?: number;
  /** Metres a second it pushes up to (default 7). */
  speed?: number;
  /** The planet's radius, metres (the line's knots are spaced in metres by it). */
  radius: number;
}

export interface ScriptStep {
  at: number;
  hold?: [HoldAction, number];
  stick?: [number, number, number];
  tap?: InputAction;
}

/**
 * The player's input, unless a test drives (`window.__game.debug.drive` / `script`):
 *
 * - an autopilot that steers the board toward a point on the planet along the ground, pushing;
 * - a script of holds, stick pushes and taps timed in game ticks (a flip's gesture needs its timing to the tick,
 *   which a test talking to the page from outside cannot give).
 *
 * The GameInput's own stick wins over the autopilot when it is pushed hard, and its action button always comes through,
 * so a test can ride somewhere and do tricks on the way. While a script runs (and a moment after it) the autopilot lets
 * go of the stick: a flip gesture is read from the stick's moves, and the autopilot's steering would blend into it.
 */
export class SteerInput implements InputSource {
  private target: { dir: Vec3; push: boolean } | null = null;
  private follower: { o: FollowLine; cum: number[]; total: number; i: number; progress: number; off: number } | null = null;
  private skater: LocalSkater | null = null;
  private script: ScriptStep[] = [];
  private scriptTime = 0;
  /** Seconds the autopilot stays off the stick after a script. */
  private quiet = 0;
  private readonly frame = { move: { x: 0, y: 0 }, action: false };

  constructor(private readonly input: GameInput) {}

  /** Steer `skater` toward the unit direction `dir` (null: give the stick back). */
  steer(skater: LocalSkater | null, dir: Vec3 | null, push = true): void {
    this.skater = skater;
    this.follower = null;
    this.target = dir ? { dir: normalize(dir), push } : null;
  }

  /**
   * Ride `o.line` (null: give the stick back): every frame, the knot nearest the board (searched a little back and on
   * from the last, so a line that passes near itself is not jumped across), then steer for the point `ahead` metres
   * on along the line, pushing only while slower than `speed` (a tight bend is taken at that speed, not at whatever
   * the pushing built up). `followed` says how far along it the board has come and how far off it it is.
   */
  follow(skater: LocalSkater | null, o: FollowLine | null): void {
    this.skater = skater;
    this.target = null;
    this.follower = null;
    if (!o || !skater || o.line.length < 2) return;
    const n = o.line.length;
    const cum = [0];
    for (let k = 1; k < n; k++) cum.push(cum[k - 1] + arc(o.line[k - 1], o.line[k]) * o.radius);
    const total = cum[n - 1] + (o.closed ? arc(o.line[n - 1], o.line[0]) * o.radius : 0);
    let i = 0;
    let best = -2;
    for (let k = 0; k < n; k++) {
      const c = dot(o.line[k], skater.dir);
      if (c > best) {
        best = c;
        i = k;
      }
    }
    this.follower = { o, cum, total, i, progress: 0, off: Math.acos(Math.min(1, best)) * o.radius };
  }

  /** The line follower's metres along its line so far and metres off it now; null when not following. */
  get followed(): { metres: number; off: number } | null {
    const f = this.follower;
    return f ? { metres: f.progress, off: f.off } : null;
  }

  /** Runs these steps from the next tick (replacing a script under way). */
  run(steps: ScriptStep[]): void {
    this.script = [...steps].sort((a, b) => a.at - b.at);
    this.scriptTime = 0;
  }

  get busy(): boolean {
    return this.script.length > 0;
  }

  get steering(): boolean {
    return !!this.target;
  }

  sample(dt: number): InputFrame {
    while (this.script.length && this.script[0].at <= this.scriptTime + 1e-9) {
      const s = this.script.shift()!;
      if (s.hold) this.input.hold(s.hold[0], s.hold[1]);
      if (s.stick) this.input.stick(s.stick[0], s.stick[1], s.stick[2]);
      if (s.tap) this.input.tap(s.tap);
    }
    if (this.script.length) {
      this.scriptTime += dt;
      this.quiet = QUIET_AFTER_SCRIPT;
    } else this.quiet = Math.max(0, this.quiet - dt);
    const own = this.input.sample(dt);
    if (this.follower) this.stepFollower();
    const t = this.target;
    const sk = this.skater;
    if (!t || !sk || this.quiet > 0 || Math.hypot(own.move.x, own.move.y) > 0.5) return own;
    const up = sk.dir;
    const c = sk.rig.board.chassis;
    const p = c.position;
    const f = c.forward;
    const heading = planetHeading(sk.frame, [p.x, p.y, p.z], [f.x, f.y, f.z]) ?? anyTangent(up);
    // The great circle from here to the target: its tangent here is the way to go.
    const n = cross(up, t.dir);
    if (Math.hypot(n[0], n[1], n[2]) < 1e-6) return own;
    const want = normalize(cross(n, up));
    const ang = Math.atan2(dot(cross(heading, want), up), dot(heading, want));
    // The stick as the board's own: on (pushing) and to the side by the heading's error. The game reads a stick in the
    // skate camera's ground basis, so it is turned into that basis: the board is told the same wherever the camera
    // stands (swung, lagging round a bend, framed between two ticks), and a ride does not hang on the camera.
    const side = Math.max(-1, Math.min(1, -2.5 * ang));
    const on = t.push && (!this.follower || sk.speed < (this.follower.o.speed ?? 7)) ? 1 : 0;
    this.toCamera(side, on, f);
    this.frame.action = own.action;
    return this.frame;
  }

  /**
   * The stick that the game, reading it through the skate camera's ground basis (`toBoardInput`), takes for `on`
   * along the board's flat forward `f` plus `side` to its right (the basis's sense of right: (-f.z, f.x)).
   */
  private toCamera(side: number, on: number, f: { x: number; z: number }): void {
    const move = this.frame.move;
    const fl = Math.hypot(f.x, f.z);
    // The basis the rig reads the stick in this tick: the skate camera's (camera.js wraps the rig's `groundBasis`).
    const cam = (this.skater!.rig.skateCamera as unknown as { cam: { groundBasis(): GroundBasis } }).cam;
    if (fl < 1e-6) {
      move.x = side;
      move.y = on;
      return;
    }
    const bx = f.x / fl;
    const bz = f.z / fl;
    const wx = bx * on - bz * side;
    const wz = bz * on + bx * side;
    const { f: cf, r: cr } = cam.groundBasis();
    move.x = wx * cr.x + wz * cr.z;
    move.y = wx * cf.x + wz * cf.z;
  }

  /** The follower's nearest knot, its progress, and the target `ahead` metres on. */
  private stepFollower(): void {
    const f = this.follower!;
    const sk = this.skater;
    if (!sk) return;
    const { line, closed } = f.o;
    const n = line.length;
    const d = sk.dir;
    let bi = f.i;
    let bc = dot(line[f.i], d);
    // On, then back, while within the window's metres.
    for (const dirn of [1, -1]) {
      let gone = 0;
      let k = f.i;
      for (let s = 1; s < n; s++) {
        const j = k + dirn;
        const kk = closed ? ((j % n) + n) % n : j;
        if (kk < 0 || kk >= n) break;
        gone += arc(line[k], line[kk]) * f.o.radius;
        if (gone > (dirn > 0 ? FOLLOW_ON : FOLLOW_BACK)) break;
        k = kk;
        const c = dot(line[k], d);
        if (c > bc) {
          bc = c;
          bi = k;
        }
      }
    }
    let ds = f.cum[bi] - f.cum[f.i];
    if (closed && ds < -f.total / 2) ds += f.total;
    if (closed && ds > f.total / 2) ds -= f.total;
    f.progress += ds;
    f.i = bi;
    f.off = Math.acos(Math.min(1, bc)) * f.o.radius;
    // The point `ahead` metres on.
    let m = f.cum[bi] + (f.o.ahead ?? 6);
    if (closed) m %= f.total;
    else m = Math.min(m, f.cum[n - 1]);
    let k = bi;
    if (m < f.cum[k]) k = 0;
    while (k + 1 < n && f.cum[k + 1] <= m) k++;
    const a = line[k];
    const b = k + 1 < n ? line[k + 1] : line[closed ? 0 : k];
    const seg = (k + 1 < n ? f.cum[k + 1] : f.total) - f.cum[k];
    const u = seg > 0 ? (m - f.cum[k]) / seg : 0;
    this.target = { dir: normalize([a[0] * (1 - u) + b[0] * u, a[1] * (1 - u) + b[1] * u, a[2] * (1 - u) + b[2] * u]), push: true };
  }
}

/** Radians between two unit directions. */
function arc(a: Vec3, b: Vec3): number {
  return Math.acos(Math.min(1, Math.max(-1, dot(a, b))));
}
