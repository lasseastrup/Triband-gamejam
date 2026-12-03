/**
 * A scripted player for company and for load: it rides great circles over the room's world (turning a little at
 * random, turning back at the shore), reports at REPORT_HZ, banks plausible combos from the tricks it has unlocked,
 * and picks cards after a moment's thought. It uses the same `Session` as the game.
 *
 * What it sends: a real PM position on the ground (+0.3 m), its speed, the flat frame `spawnFrame` gives for where
 * it is (a valid frame, re-made each report rather than rolled), the `grounded` flag, and an EMPTY board pack (`[]`).
 * An empty pack is how the game knows there is no board to draw: show such a player as a simple marker.
 */
import { Rng } from '../src/core/rng';
import { spawnFrame } from '../src/shared/frame';
import { add, moveAlong, normalize, scale, tangentToward, turnTangent, type Vec3 } from '../src/shared/math';
import { REPORT_FLAGS, type Report, type WireTrick } from '../src/shared/protocol';
import { trickDef } from '../src/shared/rules';
import { GameWorld, worldSpec } from '../src/shared/world';
import type { Session } from '../src/net/Session';

export interface BotOptions {
  /** Metres per second it rides at (default 7: fast enough to ram grubs). */
  speed?: number;
  seed?: number;
  /** The board pack it reports (default: none, `[]`). The soak test sends a stand-in the size of a real one. */
  pack?: () => unknown[];
}

export class Bot {
  readonly session: Session;
  private readonly rng: Rng;
  private readonly speed: number;
  private readonly pack: () => unknown[];
  private readonly worldOf: (seed: number) => GameWorld;
  /** A round's world when `worldOf` built another (the room pours and it did not, or the other way). */
  private own: GameWorld | null = null;
  private dir: Vec3 | null = null;
  private heading: Vec3 | null = null;
  private nextCombo = 0;
  private pickAt: number | null = null;
  combos = 0;
  picks = 0;

  constructor(session: Session, worldOf: (seed: number) => GameWorld, options: BotOptions = {}) {
    this.session = session;
    this.worldOf = worldOf;
    this.rng = new Rng(options.seed ?? Math.floor(Math.random() * 2 ** 31));
    this.speed = options.speed ?? 7;
    this.pack = options.pack ?? (() => []);
    session.on('spawn', (s) => {
      if (s.id !== session.you) return;
      this.dir = s.dir;
      this.heading = s.heading;
    });
    session.on('welcome', () => {
      this.dir = this.heading = null;
      this.pickAt = null;
    });
    session.on('offer', () => (this.pickAt = session.roomTime() + this.rng.range(0.5, 2)));
  }

  /** The round's world: `worldOf`'s when it is the one the round names, else built from the round's spec. */
  private worldFor(round: { seed: number; attempt: number; terraform: boolean }): GameWorld {
    const w = this.worldOf(round.seed);
    if (w.spec.attempt === round.attempt && w.spec.terraform === round.terraform) return w;
    const o = this.own;
    if (o && o.spec.seed === round.seed && o.spec.attempt === round.attempt && o.spec.terraform === round.terraform) return o;
    return (this.own = new GameWorld(worldSpec(round.seed, round.attempt, round.terraform)));
  }

  /** One step of `dt` real seconds: ride, report, and now and then bank a combo or pick a card. */
  step(dt: number): void {
    const s = this.session;
    s.update(dt);
    if (!s.ready || !s.round || !this.dir || !this.heading) return;
    const world = this.worldFor(s.round);
    const R = world.radius;
    const alive = s.me?.alive ?? false;
    if (alive) this.ride(world, dt);
    const p = scale(this.dir, world.groundRadius(this.dir) + 0.3);
    const f = spawnFrame(this.dir, this.heading, R);
    const report: Report = [p[0], p[1], p[2], alive ? this.speed : 0, ...f.q, ...f.c, REPORT_FLAGS.grounded];
    s.report(report, this.pack());

    const now = s.roomTime();
    if (s.offer && this.pickAt !== null && now >= this.pickAt) {
      if (s.pick(this.rng.int(0, s.offer.cards.length - 1))) this.picks++;
      this.pickAt = null;
    }
    if (now >= this.nextCombo && alive && s.round.phase === 'playing') {
      this.nextCombo = now + this.rng.range(4, 9);
      if (s.combo(this.makeCombo())) this.combos++;
    }
  }

  private ride(world: GameWorld, dt: number): void {
    let dir = this.dir!;
    // Re-project the heading onto this point's tangent plane (it drifts a little each step).
    let t = tangentToward(dir, add(dir, this.heading!)) ?? this.heading!;
    t = turnTangent(dir, t, this.rng.range(-0.6, 0.6) * dt);
    const a = (this.speed * dt) / world.radius;
    const next = moveAlong(dir, t, a);
    if (world.onMainland(next)) {
      // Along a great circle the heading at the new point is d/da (dir cos a + t sin a).
      t = normalize(add(scale(dir, -Math.sin(a)), scale(t, Math.cos(a))));
      dir = next;
    } else {
      t = turnTangent(dir, t, Math.PI * this.rng.range(0.6, 1.4));
    }
    this.dir = dir;
    this.heading = t;
  }

  /** One to four tricks it has unlocked, with amounts the room finds plausible. */
  private makeCombo(): WireTrick[] {
    const unlocked = this.session.me?.stats.tricks ?? ['Ollie', 'kickflip'];
    const n = this.rng.int(1, 4);
    const out: WireTrick[] = [];
    for (let i = 0; i < n; i++) {
      const id = unlocked[this.rng.int(0, unlocked.length - 1)];
      const family = trickDef(id)?.family;
      if (family === 'grind') out.push([id, 0, Math.round(this.rng.range(0.3, 1.8) * 100) / 100, 0]);
      else if (family === 'spin') out.push([id, 180 * this.rng.int(1, 2), 0, 0]);
      else if (family === 'air') out.push([id, 0, 0, Math.round(this.rng.range(0.6, 2.5) * 10) / 10]);
      else out.push([id, 0, 0, 0]);
    }
    return out;
  }
}
