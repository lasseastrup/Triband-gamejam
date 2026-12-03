import './game/game.css';
import { App } from './app/App';
import { randomSeed } from './core/rng';
import { detectDefaultQuality, type QualityLevel } from './render/quality';
import { Hud } from './hud';
import { Game } from './game/Game';
import { GameInput } from './game/input/Input';
import type { ScriptStep } from './game/TestDrive';
import { collectErrors, scriptedInput } from './game/testing';
import { worldSpec } from './shared/world';
import { anyTangent, planetHeading } from './shared/frame';
import { moveAlong, normalize, scale, turnTangent, type Vec3 } from './shared/math';

/**
 * The game's page. `?seed=<n>` fixes the title's world (and the solo room's), `?quality=low|medium|high` the shading,
 * `?solo` plays in the page, `?server=<url>` and `?room=<code>` name where to play online, `?name=` fills the name,
 * `?autoplay` presses Play at once. Test knobs (solo only): `?roundSeconds=<n>` short rounds, `?ghosts=<n>` test
 * players that ride as you do, `?calm` no enemies.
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
  return text === 'low' || text === 'medium' || text === 'high' ? text : detectDefaultQuality();
}

if (!webgl2()) {
  status.textContent = 'Shred Planet needs WebGL 2, which this browser does not have.';
  status.hidden = false;
  throw new Error('WebGL2 not supported');
}

const seed = seedFrom(search.get('seed'));
const app = new App(document.getElementById('viewport')!, worldSpec(seed, 0).params, qualityFrom(search.get('quality')), { externalWorld: true });
// No touch controls until Play: the title has nothing to steer (Game turns them on and off).
const input = new GameInput(window, { touch: false });
const hud = new Hud(document.body);
const game = new Game(app, hud, input, status, { seed, params: search });
// iOS: no pinch-zoom of the page itself.
document.addEventListener('gesturestart', (e) => e.preventDefault());
app.start();

window.__game = {
  state: () => ({ ...game.state(), errors: errors.slice(-10) }),
  input: { ...scriptedInput(input), command: (c: 'pause' | 'mute') => input.command(c) },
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
