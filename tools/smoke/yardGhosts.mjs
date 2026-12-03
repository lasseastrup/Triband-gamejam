// The yard with two remote bears (dev/yard.html?ghosts=2): they replay the local skater's board packs, sent at 15 Hz
// through a stand-in network with latency and jitter. They must track the skater, move smoothly (no pops, no
// freezes) and go through the same rider states (push, ollie, landing).
import { checks, open, runGameTime, shoot, state, waitFor } from './lib.mjs';
import { inOrder } from './yard.mjs';

/** Metres a ghost's board may be from where the skater's was at the ghost's playout time (15 Hz packs, blended). */
const TRACK_TOLERANCE = 0.15;

/** Was the skater rolling (over 1.5 m/s) in every frame within 0.1 s of game time `t`? */
function rolling(frames, t) {
  let seen = 0;
  for (let k = 1; k < frames.length; k++) {
    const f = frames[k], p = frames[k - 1];
    if (Math.abs(f.t - t) > 0.1) continue;
    seen++;
    if (Math.hypot(f.local[0] - p.local[0], f.local[1] - p.local[1], f.local[2] - p.local[2]) / f.dt < 1.5) return false;
  }
  return seen > 3;
}

export default {
  name: 'yard-ghosts',
  async run({ browser, base }) {
    const label = 'yard (ghosts)';
    const c = checks(label);
    const { context, page, problems } = await open(browser, `${base}dev/yard.html?ghosts=2`, label);
    try {
      if (!(await waitFor(page, () => !!window.__game, null, 60000))) return c.fail('window.__game never appeared');
      let s = await state(page);
      if (s.ghosts?.length === 2) c.pass('two ghosts');
      else return c.fail(`?ghosts=2 gave ${s.ghosts?.length ?? 'no'} ghosts`);
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 1.0);
      await page.evaluate(() => window.__game.look([-3.2, 1.4, -3.4]));
      await page.evaluate(() => window.__game.trace(true));
      const t0 = (await state(page)).time;
      // Push for 1.6 s, then an ollie, then roll on (short of the fence at the far end).
      const worst = [0, 0];
      const track = (x) => x.ghosts.forEach((g, i) => g.error !== null && (worst[i] = Math.max(worst[i], g.error)));
      await page.evaluate(() => window.__game.input.stick(0, 1, 1.6));
      await runGameTime(page, 1.6, track);
      await shoot(page, 'yard-ghosts-push.png');
      await page.evaluate(() => window.__game.input.hold('action', 0.6));
      await runGameTime(page, 0.75, track);
      await shoot(page, 'yard-ghosts-ollie.png');
      s = await runGameTime(page, 1.2, track);
      const frames = await page.evaluate(() => window.__game.trace(false));

      s.ghosts.forEach((g, i) => {
        const name = `ghost ${i + 1} (${g.drawnBehind.toFixed(2)} s behind)`;
        if (!g.seen) return c.fail(`${name} was never drawn`);
        if (worst[i] <= TRACK_TOLERANCE) c.pass(`${name} tracks the skater: ${(worst[i] * 100).toFixed(1)} cm off at worst`);
        else c.fail(`${name} strays ${worst[i].toFixed(3)} m from the skater's path (tolerance ${TRACK_TOLERANCE} m)`);
        const states = g.states.filter((x) => x.t >= t0).map((x) => x.state);
        if (inOrder(states, ['Push', 'Ollie Charge Up', 'Ollie Jump', ['Land Low', 'Land High']])) c.pass(`${name} rides like the skater: ${states.join(' > ')}`);
        else c.fail(`${name}'s rider states: ${states.join(' > ')}`);
        const types = new Set(g.events.filter((e) => e.t >= t0).map((e) => e.type));
        if (types.has('push') && types.has('ollie') && types.has('land')) c.pass(`${name} hands on its events: ${[...types].join(', ')}`);
        else c.fail(`${name}'s events: ${[...types].join(', ') || 'none'}`);
        // Smooth: per drawn frame, never much faster than the skater ever went (a pop), and never still while the
        // skater was rolling all through the stretch the ghost is showing (a freeze).
        let fastest = 0;
        let ghostFastest = 0;
        let still = 0;
        let moving = 0;
        for (let k = 1; k < frames.length; k++) {
          const f = frames[k], p = frames[k - 1];
          const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
          fastest = Math.max(fastest, d(f.local, p.local) / f.dt);
          const gv = d(f.ghosts[i], p.ghosts[i]) / f.dt;
          ghostFastest = Math.max(ghostFastest, gv);
          if (rolling(frames, f.t - g.drawnBehind)) {
            moving++;
            if (gv < 0.05) still++;
          }
        }
        if (ghostFastest <= fastest * 1.3 + 0.5) c.pass(`${name} moves smoothly: ${ghostFastest.toFixed(2)} m/s at most per frame (the skater ${fastest.toFixed(2)})`);
        else c.fail(`${name} pops: ${ghostFastest.toFixed(2)} m/s in one frame against the skater's ${fastest.toFixed(2)}`);
        if (still <= moving * 0.01) c.pass(`${name} never freezes (${still} still frames of ${moving} rolling)`);
        else c.fail(`${name} freezes: ${still} still frames of ${moving} while the skater rolled`);
      });
      if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
    } finally {
      c.report(problems);
      await context.close();
    }
  },
};
