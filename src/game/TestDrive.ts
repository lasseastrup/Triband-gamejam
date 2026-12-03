import { anyTangent, planetHeading } from '../shared/frame';
import { cross, dot, normalize, type Vec3 } from '../shared/math';
import type { LocalSkater } from '../world/LocalSkater';
import type { GameInput, HoldAction, InputAction, InputFrame, InputSource } from './input/Input';

/** After a script, the autopilot keeps off the stick this long (the pop and the flip are read from the stick). */
const QUIET_AFTER_SCRIPT = 0.3;

/** One step of a test's input script, `at` seconds of game time after the script starts. */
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
    this.target = dir ? { dir: normalize(dir), push } : null;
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
    this.frame.move.x = Math.max(-1, Math.min(1, -2.5 * ang));
    this.frame.move.y = t.push ? 1 : 0;
    this.frame.action = own.action;
    return this.frame;
  }
}
