// The title page (index.html, `?solo`: no server is asked): reaches `phase: 'title'` with the seed asked for, shows the
// title screen with the solo line, and draws a planet.
import { checks, open, pixelStats, shoot, state, waitFor } from './lib.mjs';

export default {
  name: 'title',
  async run({ browser, base }) {
    const label = 'title';
    const c = checks(label);
    const { context, page, problems } = await open(browser, `${base}?seed=1234&solo`, label);
    try {
      if (!(await waitFor(page, () => !!window.__game, null, 30000))) return c.fail('window.__game never appeared');
      c.pass('window.__game is there');
      if (!(await waitFor(page, () => window.__game.state().phase === 'title', null, 120000))) {
        return c.fail(`never reached phase 'title' (state: ${JSON.stringify(await state(page))})`);
      }
      const s = await state(page);
      c.pass(`phase 'title': seed ${s.world.seed}, radius ${s.world.radiusMetres} m, ${s.quality} quality`);
      if (s.world.seed !== 1234) c.fail(`?seed=1234 gave seed ${s.world.seed}`);
      if (!(s.world.radiusMetres > 20 && s.world.radiusMetres < 400)) c.fail(`radius ${s.world.radiusMetres} m is off`);
      const title = await page.evaluate(() => window.__game.debug.hudState().title);
      if (title.shown && s.connection?.kind === 'loopback') c.pass(`the title screen: "${title.status}"`);
      else c.fail(`title screen shown ${title.shown}, connection ${JSON.stringify(s.connection)}`);
      if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
      await page.waitForTimeout(1500); // the planet fades in
      const stats = pixelStats(await shoot(page, 'title.png'));
      if (stats.colours < 40 || stats.spread < 8) c.fail(`the planet looks blank (${stats.colours} colours, brightness spread ${stats.spread.toFixed(1)})`);
      else c.pass(`the planet is drawn (${stats.colours} colours, brightness spread ${stats.spread.toFixed(1)}): tmp/smoke/title.png`);
    } finally {
      c.report(problems);
      await context.close();
    }
  },
};
