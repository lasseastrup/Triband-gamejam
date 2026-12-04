import './game/game.css';
import { App } from './app/App';
import { randomSeed } from './core/rng';
import { detectDefaultQuality, type QualityLevel } from './render/quality';
import { Hud } from './hud';
import { createDebugSource } from './game/debug/menu';
import { Game, terraformFrom } from './game/Game';
import { GameInput, type Command } from './game/input/Input';
import type { FollowLine, ScriptStep } from './game/TestDrive';
import { collectErrors, scriptedInput } from './game/testing';
import { DISPLAY } from './game/tuning';
import { worldSpec } from './shared/world';
import { PHYSICS_DT } from './world/PlanetWorld';
import { anyTangent, planetHeading } from './shared/frame';
import { moveAlong, normalize, scale, turnTangent, type Vec3 } from './shared/math';

/**
 * The game's page. `?seed=<n>` fixes the title's world (and the solo room's), `?quality=low|medium|high` the shading
 * (without it: the debug menu's Render quality, else what the device can do), `?solo` plays in the page,
 * `?server=<url>` and `?room=<code>` name where to play online, `?name=` fills the name, `?autoplay` presses Play at
 * once. Test knobs (solo only): `?roundSeconds=<n>` short rounds, `?ghosts=<n>` test players that ride as you do,
 * `?calm` no enemies. `?terraform=1|0` pours the planet or not (the title's and the in-page room's; online, the
 * server's rounds decide).
 */
const errors = collectErrors();
const search = new URLSearchParams(location.search);
const status = document.getElementById('status')!;

function webgl2(): boolean {
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
}

function seedFrom(text: string | null): number {
  const n = Number(text);
  return text !== null && text !== '' && Number.isInteger(n) && n >= 0 ? n >>> 0 : randomSeed();
}

function qualityFrom(text: string | null): QualityLevel {
  // The address wins; then the debug menu's Render quality (read once, at load: it says so).
  const level = text ?? DISPLAY.quality;
  return level === 'low' || level === 'medium' || level === 'high' ? level : detectDefaultQuality();
}

if (!webgl2()) {
  status.textContent = 'Shred Planet needs WebGL 2, which this browser does not have.';
  status.hidden = false;
  throw new Error('WebGL2 not supported');
}

const seed = seedFrom(search.get('seed'));
const app = new App(document.getElementById('viewport')!, worldSpec(seed, 0, terraformFrom(search)).params, qualityFrom(search.get('quality')), { externalWorld: true });
// No touch controls until Play: the title has nothing to steer (Game turns them on and off).
const input = new GameInput(window, { touch: false });
const hud = new Hud(document.body);
const game = new Game(app, hud, input, status, { seed, params: search });
// The debug menu (the backquote, or Debug on the pause screen): the board's knobs and the game's own.
hud.setDebug(createDebugSource(() => (game.match ? (game.match.solo ? 'solo' : 'online') : 'title')));
// iOS: no pinch-zoom of the page itself.
document.addEventListener('gesturestart', (e) => e.preventDefault());
app.start();

window.__game = {
  state: () => ({ ...game.state(), errors: errors.slice(-10) }),
  input: { ...scriptedInput(input), command: (c: Command) => input.command(c) },
  /**
   * Runs `seconds` of game time at once, one physics tick (0.02 s) per drawn frame, whatever the machine's load (as
   * the yard's `advance`): the board, the rider's animator, scripts and the autopilot, and in solo the room too (its
   * session runs on the game's clock). Stops the page's own clock first and leaves it stopped until `run()`; returns
   * state(). Online the server's room goes on in real time meanwhile.
   */
  advance: (seconds: number) => {
    app.manualFrames = true;
    const n = Math.max(0, Math.round(seconds / PHYSICS_DT));
    for (let i = 0; i < n; i++) app.renderOnce(PHYSICS_DT);
    return { ...game.state(), errors: errors.slice(-10) };
  },
  /** The page's own clock again (after `advance`). */
  run: () => {
    app.manualFrames = false;
  },
  /** For tests and the console. */
  debug: {
    game,
    app,
    hud,
    session: () => game.match?.session ?? null,
    skater: () => game.match?.view?.skater ?? null,
    tracker: () => game.match?.tracker ?? null,
    layer: () => game.match?.layer ?? null,
    room: () => game.loopbackRoom(),
    /** Steer toward a unit direction on the planet (null: hands off), pushing unless `push` is false. */
    drive: (dir: Vec3 | null, push = true) => game.steer.steer(game.match?.view?.skater ?? null, dir, push),
    /** Ride a line of unit directions (null: hands off): { line, closed?, ahead?, speed? } (the planet's radius is filled in). */
    follow: (o: Omit<FollowLine, 'radius'> | null) => {
      const view = game.match?.view;
      game.steer.follow(view?.skater ?? null, o && view ? { ...o, radius: view.skater.world.world.radius } : null);
    },
    /** The line follower's metres along its line and metres off it now (null when not following). */
    followed: () => game.steer.followed,
    /** Runs a script of input steps timed in game ticks: [{ at, hold: [action, s] | stick: [x, y, s] | tap }]. */
    script: (steps: ScriptStep[]) => game.steer.run(steps),
    scriptBusy: () => game.steer.busy,
    /** A point a little inland of the shore nearest to `dir`, and the heading away from the water. */
    nearestShore: (dir: Vec3) => game.match?.view?.world.nearestShore(normalize(dir)) ?? null,
    /** Put the board at a direction, facing `heading` (a planet tangent; null: any), at `speed`; tells the room. */
    place: (dir: Vec3, heading: Vec3 | null = null, speed = 0) => {
      const m = game.match;
      const sk = m?.view?.skater;
      if (!m || !sk) return false;
      const d = normalize(dir);
      sk.placeAt(scale(d, sk.world.world.groundRadius(d) + 0.05), heading, speed);
      m.session.bail(true);
      return true;
    },
    /** The board's heading on the planet (a unit tangent). */
    heading: () => {
      const sk = game.match?.view?.skater;
      if (!sk) return null;
      const c = sk.rig.board.chassis;
      const p = c.position;
      const f = c.forward;
      return planetHeading(sk.frame, [p.x, p.y, p.z], [f.x, f.y, f.z]) ?? anyTangent(sk.dir);
    },
    /** The board's planet direction. */
    dir: () => game.match?.view?.skater.dir ?? null,
    /** Enemies as the session samples them now: id, kind, unit direction, on land or not, metres along the ground from you. */
    enemies: () => {
      const m = game.match;
      const sk = m?.view?.skater;
      if (!m || !sk || !m.session.ready) return [];
      const here = sk.dir;
      const R = sk.world.R;
      const w = sk.world.world;
      return m.session.sample().enemies.map((e) => ({ id: e.id, kind: e.kind, dir: [...e.dir] as Vec3, land: w.isLand(e.dir as Vec3), metres: Math.acos(Math.min(1, e.dir[0] * here[0] + e.dir[1] * here[1] + e.dir[2] * here[2])) * R }));
    },
    /** Orbs on the ground: id, unit direction, value, metres from you, whether someone else holds it. */
    orbs: () => {
      const m = game.match;
      const sk = m?.view?.skater;
      if (!m || !sk) return [];
      const here = sk.dir;
      const R = sk.world.R;
      const now = m.session.roomTime();
      return [...m.session.orbs.values()].map((o) => {
        const d = normalize([o[1], o[2], o[3]]);
        return { id: o[0], dir: d, value: o[4], metres: Math.acos(Math.min(1, d[0] * here[0] + d[1] * here[1] + d[2] * here[2])) * R, reserved: !!o[6] && o[6] !== m.session.you && now < o[7] };
      });
    },
    /**
     * The flattest dry spot within `metres` of the board (rings every 4 m, 12 bearings), at least `fromSea` metres
     * from water: where a test can stand a board still and flip (a slope rolls it off). Its direction and a heading.
     */
    flatSpot: (metres = 40, fromSea = 8) => {
      const sk = game.match?.view?.skater;
      if (!sk) return null;
      const w = sk.world.world;
      const R = sk.world.R;
      const here = sk.dir;
      const t0 = anyTangent(here);
      const slope = (d: Vec3) => {
        const h0 = w.groundRadius(d);
        const t = anyTangent(d);
        let worst = 0;
        for (let a = 0; a < 4; a++) {
          const e = moveAlong(d, turnTangent(d, t, (a / 4) * Math.PI * 2), 2 / R);
          if (!w.isLand(e)) return Infinity;
          worst = Math.max(worst, Math.abs(w.groundRadius(e) - h0) / 2);
        }
        return worst;
      };
      const dry = (d: Vec3) => {
        if (!w.isLand(d)) return false;
        for (let a = 0; a < 8; a++) if (!w.isLand(moveAlong(d, turnTangent(d, t0, (a / 8) * Math.PI * 2), fromSea / R))) return false;
        return true;
      };
      let best: Vec3 = here;
      let bestSlope = dry(here) ? slope(here) : Infinity;
      for (let r = 4; r <= metres; r += 4) {
        for (let a = 0; a < 12; a++) {
          const d = moveAlong(here, turnTangent(here, t0, (a / 12) * Math.PI * 2), r / R);
          if (!dry(d)) continue;
          const k = slope(d);
          if (k < bestSlope - 1e-3) {
            best = d;
            bestSlope = k;
          }
        }
      }
      return { dir: best, heading: anyTangent(best), slope: bestSlope };
    },
    /** A sea direction near the board (at least `depth` metres under the water), or null. */
    seaNear: (depth = 1) => {
      const sk = game.match?.view?.skater;
      if (!sk) return null;
      const w = sk.world.world;
      const here = sk.dir;
      const t = anyTangent(here);
      for (let s = 2; s < Math.PI * sk.world.R; s += 2) {
        for (let a = 0; a < 16; a++) {
          const d = moveAlong(here, turnTangent(here, t, (a / 16) * Math.PI * 2), s / sk.world.R);
          if (!w.isLand(d) && w.groundRadius(d) < w.waterRadius - depth) return d;
        }
      }
      return null;
    },
    /** Runs the solo room ahead by `seconds` (in chunks over the next frames). */
    fastForward: (seconds: number) => {
      const room = game.loopbackRoom();
      if (!room) return false;
      let left = Math.ceil(seconds * 20);
      const chunk = () => {
        for (let i = 0; i < 40 && left > 0; i++, left -= 5) room.advance(0.25);
        if (left > 0) requestAnimationFrame(chunk);
      };
      chunk();
      return true;
    },
    /** The Hud's own snapshot (what it shows). */
    hudState: () => hud.snapshot(),
  },
};

game.boot().catch((err) => {
  errors.push(String(err?.stack ?? err));
  console.error(err);
  game.setStatus(`Shred Planet failed to load: ${err?.message ?? err}`);
});
