// The yard on a phone: the touch stick pushes, the Action button ollies (touches sent as the browser's own).
import { checks, open, runGameTime, shoot, state, waitFor } from './lib.mjs';

export default {
  name: 'yard-phone',
  async run({ browser, base }) {
    const label = 'yard (phone)';
    const c = checks(label);
    const phone = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
    const { context, page, problems } = await open(browser, `${base}dev/yard.html`, label, phone);
    try {
      if (!(await waitFor(page, () => !!window.__game, null, 60000))) return c.fail('window.__game never appeared');
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 0.6);
      const cdp = await context.newCDPSession(page);
      const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      if (!(await page.evaluate(() => !document.querySelector('.touch-action')?.hidden))) c.fail('no Action button on a touch screen');
      else c.pass('the Action button shows');
      // Drag the stick up from a thumb's spot on the left half and hold it there for 2 s of game time.
      await touch('touchStart', [{ x: 200, y: 300, id: 1 }]);
      for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: 200, y: 300 - i * 15, id: 1 }]);
      let top = 0;
      await runGameTime(page, 2, (x) => (top = Math.max(top, x.speed)));
      await shoot(page, 'yard-phone.png');
      await touch('touchEnd', []);
      if (top > 2) c.pass(`the touch stick pushes: ${top.toFixed(2)} m/s at best`);
      else c.fail(`the touch stick only reached ${top.toFixed(2)} m/s`);
      // The ollie is tried from rest with room around it, wherever the push ended (at Featherless's real speeds two
      // seconds of pushing reach the far fence).
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 0.6);
      const box = await page.evaluate(() => {
        const r = document.querySelector('.touch-action').getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      const t0 = (await state(page)).time;
      await touch('touchStart', [{ x: box.x, y: box.y, id: 2 }]);
      await runGameTime(page, 0.4);
      await touch('touchEnd', []);
      const s = await runGameTime(page, 1.5);
      const types = s.events.filter((e) => e.t > t0).map((e) => e.type);
      if (types.includes('ollie')) c.pass('the Action button ollies');
      else c.fail(`no ollie from the Action button (events: ${types.join(', ') || 'none'})`);
    } finally {
      c.report(problems);
      await context.close();
    }
  },
};
