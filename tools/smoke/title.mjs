// The title page (index.html, `?solo`: no server is asked): reaches `phase: 'title'` with the seed asked for, shows the
// title screen with the solo line, and draws a planet: whole, in the room right of the title's column (nothing over
// it). How to play is closed; by keyboard, Tab from Play reaches its button, Enter opens it (and does not play), a
// control is read from it and Esc closes it; a click outside the panel closes it too. The city's ground is drawn and
// lit (the title's own lights in the scene; 48 points on the disc neither one dark colour nor dim).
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

      // The planet's disc (sea level, projected by the live camera): whole on the screen, right of the column.
      const disc = await page.evaluate(() => {
        const cam = window.__game.debug.app.camera;
        const v = cam.position.clone().set(0, 0, 0).project(cam);
        const x = ((v.x + 1) / 2) * innerWidth;
        const y = ((1 - v.y) / 2) * innerHeight;
        const full = cam.view?.enabled ? cam.view.fullHeight / cam.view.height : 1;
        const r = (Math.tan(Math.asin(1 / cam.position.length())) / Math.tan((cam.fov * Math.PI) / 360)) * (innerHeight / 2) * full;
        const col = document.querySelector('.sp-title-main').getBoundingClientRect();
        return { x, y, r, col: col.right, w: innerWidth, h: innerHeight };
      });
      const whole = disc.x - disc.r >= 0 && disc.x + disc.r <= disc.w && disc.y - disc.r >= 0 && disc.y + disc.r <= disc.h;
      const where = `centre (${disc.x.toFixed(0)}, ${disc.y.toFixed(0)}), radius ${disc.r.toFixed(0)} px; the column ends at ${disc.col.toFixed(0)} px`;
      if (whole && disc.x - disc.r >= disc.col) c.pass(`the planet is whole and clear of the column: ${where}`);
      else c.fail(`the planet is cut or under the column: ${where}`);

      // The city's ground: its meshes drawn, the title's lights in the scene, and lit. 48 points on the disc, on rings
      // from 0.15 to 0.6 of its radius (the city, clear of the limb and the atmosphere's rim): unlit, the ground is one
      // dark navy (measured: mean brightness 63 to 75, 17 to 24 colours); lit by day, 127 and 20.
      const ground = await page.evaluate(() => {
        const s = window.__game.state().titleGround;
        const lights = [];
        window.__game.debug.app.scene.traverse((o) => o.isLight && lights.push(o.name));
        return { drawn: s?.drawn ?? 0, meshes: s?.meshes ?? 0, lights };
      });
      const png = await shoot(page, 'title-ground.png');
      const colours = new Set();
      let lum = 0;
      const n = 48;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const rr = disc.r * (0.15 + (0.45 * ((i * 7) % 10)) / 9);
        const x = Math.round(disc.x + Math.cos(a) * rr);
        const y = Math.round(disc.y + Math.sin(a) * rr);
        const k = (y * png.width + x) * png.channels;
        const [r, g, b] = [png.data[k], png.data[k + 1], png.data[k + 2]];
        colours.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
        lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      lum /= n;
      const titleLights = ground.lights.filter((l) => l.startsWith('Title'));
      const said = `${ground.drawn} of ${ground.meshes} ground meshes drawn, lights ${titleLights.join(' ') || 'none'}, ${colours.size} colours, mean brightness ${lum.toFixed(0)} on the disc`;
      if (ground.meshes > 0 && ground.drawn === ground.meshes && titleLights.length === 3 && colours.size >= 12 && lum >= 100) c.pass(`the title's city ground is lit: ${said}: tmp/smoke/title-ground.png`);
      else c.fail(`the title's city ground is not lit (want all meshes drawn, the 3 title lights, 12+ colours, brightness 100+): ${said}`);

      // How to play, by keyboard: Tab from Play, Enter opens (no Play), a control in it, Esc closes.
      const help = () => page.evaluate(() => window.__game.debug.hudState().title.help);
      if (await help()) c.fail('How to play is open on arrival');
      await page.focus('.sp-play');
      await page.keyboard.press('Tab');
      const focused = await page.evaluate(() => document.activeElement?.className ?? '');
      if (!focused.includes('sp-title-howto')) c.fail(`Tab from Play reaches "${focused}", not How to play`);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      const read = await page.evaluate(() => {
        const row = [...document.querySelectorAll('.sp-title-help .sp-ctl-row')].find((r) => r.textContent.includes('Push'));
        return row && row.checkVisibility() ? row.innerText.replace(/\s+/g, ' ').trim() : null;
      });
      const phase = (await state(page)).phase;
      if (!(await help()) || !read || phase !== 'title') c.fail(`Enter on How to play: open ${await help()}, read "${read}", phase ${phase}`);
      await shoot(page, 'title-help.png');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      const back = await page.evaluate(() => document.activeElement?.className ?? '');
      if (await help()) c.fail('Esc did not close How to play');
      else c.pass(`How to play by keyboard: Tab from Play, Enter opens it (no Play), it reads "${read}", Esc closes it (focus back on "${back}"): tmp/smoke/title-help.png`);
      // A click outside the panel (on the tagline) closes it.
      await page.click('.sp-title-howto');
      await page.waitForTimeout(300);
      const opened = await help();
      await page.click('.sp-tagline');
      await page.waitForTimeout(200);
      if (opened && !(await help())) c.pass('How to play opens by a click on its button and closes by a click outside it');
      else c.fail(`click: opened ${opened}, still open after a click outside ${await help()}`);
    } finally {
      c.report(problems);
      await context.close();
    }
  },
};
