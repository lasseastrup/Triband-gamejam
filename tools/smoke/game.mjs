// The game (index.html), solo (the room runs in the page), on a desktop and on a phone held sideways:
//
// desktop: the title (the name field takes every key, WASD and digits included), Play, playing within seconds; a push,
//   an ollie and a kickflip; the Hud shows the combo and it banks, and the room answers (`banked`, the score goes up);
//   enemies come and a wave of yours hits one; an orb is taken by riding over it; a level-up opens and `menu2` (the
//   2 key) picks the middle card, which shows in `me.upgrades`; the pause screen freezes the solo room; Leave goes back
//   to the title.
// sea (?calm: no enemies): riding into the sea puts you back on the shore, alive.
// phone (844 x 390, touch): Play by a tap, the touch controls show, the Action button ollies, a card picked by a tap,
//   the Action button hides while paused, the pause screen's sound button mutes and unmutes.
// load: two test players riding with you (?ghosts=2) and the room run ahead to 60-odd enemies: fps at medium quality.
// rounds: four short rounds (?roundSeconds=20): the next world is built each time, and what the renderer and the scene
//   hold does not pile up.
//
// Every context fails on console errors. Screenshots: tmp/smoke/game-*.png.
import { checks, open, pixelStats, shoot, state, waitFor } from './lib.mjs';

const KICKFLIP = (t) => [
  { at: t, hold: ['action', 0.6] },
  { at: t + 0.5, stick: [-1, 0, 0.06] },
];
/** Two kickflips in one combo: 200 + 150 (the repeat), x2 = 700, a level's worth and a wave that kills a grub. */
const DOUBLE_KICKFLIP = [...KICKFLIP(0), ...KICKFLIP(1.45)];

const DESKTOP = { viewport: { width: 1280, height: 720 } };
const PHONE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

const debug = (page, fn, arg) => page.evaluate(fn, arg);

/** Polls the state until `pred(state)` holds; that state, or null after `timeout` ms. */
async function until(page, pred, timeout, every = 100) {
  const end = Date.now() + timeout;
  for (;;) {
    const s = await state(page);
    if (pred(s)) return s;
    if (Date.now() > end) return null;
    await page.waitForTimeout(every);
  }
}

async function waitPlaying(page, timeout = 30000) {
  return until(page, (s) => s.phase === 'playing' && s.spawned && s.alive, timeout);
}

/** Runs an input script and waits until it is done and the board is back on the ground. */
async function runScript(page, steps) {
  await debug(page, (st) => window.__game.debug.script(st), steps);
  await page.waitForTimeout(200);
  await until(page, () => true, 0);
  const end = Date.now() + 8000;
  while (Date.now() < end && (await debug(page, () => window.__game.debug.scriptBusy()))) await page.waitForTimeout(50);
}

/** Stops the board where it is (a teleport to the same place, at rest). */
const stop = (page) => page.evaluate(() => {
  const D = window.__game.debug;
  return D.place(D.dir(), D.heading(), 0);
});

/** Stopped where the board is, facing away from the nearest sea (a push or a flip then rides inland, not into it). */
const faceInland = (page) => page.evaluate(() => {
  const D = window.__game.debug;
  const here = D.dir();
  const sea = D.seaNear(0.2);
  if (!sea) return D.place(here, D.heading(), 0);
  const away = here.map((x, i) => x - sea[i]);
  const k = away.reduce((a, x, i) => a + x * here[i], 0);
  const t = away.map((x, i) => x - k * here[i]);
  const l = Math.hypot(...t);
  return D.place(here, l > 1e-9 ? t.map((x) => x / l) : D.heading(), 0);
});

/** Drives toward enemies and banks double kickflips next to them until `done(state)`; the last state. */
async function fight(page, done, seconds) {
  const end = Date.now() + seconds * 1000;
  let s = await state(page);
  while (Date.now() < end && !done(s)) {
    if (!s.alive || s.stunned) {
      await page.waitForTimeout(300);
      s = await state(page);
      continue;
    }
    // The nearest enemy on land, not too far (a chase over the sea is a swim).
    const enemies = (await debug(page, () => window.__game.debug.enemies())).filter((e) => e.land && e.metres < 40);
    enemies.sort((x, y) => x.metres - y.metres);
    const near = enemies[0];
    if (near && near.metres < 10 && !s.combo) {
      // Stop and flip on the spot (a flip from a standstill lands cleanly on a slope too), then let the window run out.
      await debug(page, () => window.__game.debug.drive(null));
      await stop(page);
      await runScript(page, DOUBLE_KICKFLIP);
      await page.waitForTimeout(1900); // the link window runs out: the bank, the wave
    } else {
      // Toward it; no one near: stand still and let them come (they hunt the players).
      await debug(page, (d) => window.__game.debug.drive(d), near ? near.dir : null);
      await page.waitForTimeout(250);
    }
    s = await state(page);
  }
  return s;
}

export default {
  name: 'game',
  async run({ browser, base }) {
    // GAME_PARTS=desktop,sea,phone,load,rounds runs only those (while working on one).
    const parts = process.env.GAME_PARTS?.split(',') ?? ['desktop', 'sea', 'phone', 'load', 'rounds'];
    if (parts.includes('desktop')) await desktop(browser, base);
    if (parts.includes('sea')) await sea(browser, base);
    if (parts.includes('phone')) await phone(browser, base);
    if (parts.includes('load')) await load(browser, base);
    if (parts.includes('rounds')) await rounds(browser, base);
  },
};

async function desktop(browser, base) {
  const label = 'game';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=1234&solo&quality=medium`, label, DESKTOP);
  try {
    if (!(await waitFor(page, () => window.__game?.state().phase === 'title', null, 60000))) return c.fail('never reached the title');
    let s = await state(page);
    const hud0 = await debug(page, () => window.__game.debug.hudState());
    if (hud0.title.shown) c.pass(`the title: ${s.world.label}, radius ${s.world.radiusMetres} m, connection "${hud0.title.status}"`);
    else c.fail('the title screen is not shown');
    await page.waitForTimeout(800);
    const stats = pixelStats(await shoot(page, 'game-title.png'));
    if (stats.colours < 40) c.fail(`the title looks blank (${stats.colours} colours)`);

    // The name field: WASD, Space and the digits are the field's, not the game's (no Play from Space, no card keys).
    await page.fill('.sp-title .sp-input', '');
    await page.click('.sp-title .sp-input');
    await page.keyboard.type('wasd 123');
    s = await state(page);
    const typed = (await debug(page, () => window.__game.debug.hudState())).title.name;
    if (typed === 'wasd 123' && s.phase === 'title') c.pass('the name field takes WASD, Space and digits; the game ignores them');
    else c.fail(`typing in the name field: "${typed}", phase ${s.phase}`);
    await page.fill('.sp-title .sp-input', 'Smoke');

    // Play.
    const t0 = Date.now();
    await page.click('.sp-play');
    s = await waitPlaying(page);
    if (!s) return c.fail(`Play never reached a round (state: ${JSON.stringify(await state(page)).slice(0, 600)})`);
    const playMs = Date.now() - t0;
    if (playMs < 8000) c.pass(`playing ${(playMs / 1000).toFixed(1)} s after Play (world ${s.buildMs.world} ms + physics and skater ${s.buildMs.physics} ms): ${s.world.label}`);
    else c.fail(`playing only ${(playMs / 1000).toFixed(1)} s after Play`);
    if (s.unlocked === 7 && s.level === 1) c.pass('a fresh start: level 1, the starting tricks');
    else c.fail(`not a fresh start: level ${s.level}, ${s.unlocked} tricks`);
    await shoot(page, 'game-play.png');

    // Push (facing inland: a world whose spawn is on a beach would take the board into the sea).
    await faceInland(page);
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__game.input.hold('forward', 2.5));
    s = await until(page, (x) => x.speed > 3, 6000);
    if (s) c.pass(`a push: ${s.speed} m/s`);
    else c.fail(`no speed from a push (${(await state(page)).speed} m/s)`);

    // Ollie: the combo shows, then banks, and the room pays it.
    // (From a rolling board, once the push is through: a pop pressed mid-push from a standstill can be swallowed.)
    await page.waitForTimeout(1500);
    let before = await state(page);
    // Watched from the moment the script starts (a short combo can bank before a script's end); up to three tries.
    const ollieTries = [];
    s = null;
    for (let i = 0; i < 3 && !s; i++) {
      before = await state(page);
      await debug(page, (st) => window.__game.debug.script(st), [{ at: 0, hold: ['action', 0.35] }, { at: 0, hold: ['forward', 1] }]);
      s = await until(page, (x) => x.combo?.tricks.includes('Ollie') || x.counts.banks > before.counts.banks, 4000, 30);
      ollieTries.push(s ? 'ollie' : 'nothing');
      if (!s) {
        await page.evaluate(() => window.__game.input.hold('forward', 1.5));
        await page.waitForTimeout(1800);
      }
    }
    const shown = await debug(page, () => window.__game.debug.hudState().combo);
    if (s) c.pass(`an ollie (tries: ${ollieTries.join(', ')}): the combo is ${JSON.stringify(s.combo?.tricks ?? 'banked')}; the Hud shows ${JSON.stringify(shown).slice(0, 160)}`);
    else c.fail(`no ollie in the combo (tries: ${ollieTries.join(', ')})`);
    s = await until(page, (x) => x.counts.banks > before.counts.banks && x.counts.roomPaid > 0 && x.score > before.score, 5000);
    if (s) c.pass(`the ollie banked: the room paid ${s.counts.roomPaid}, score ${before.score} → ${s.score}`);
    else c.fail(`the ollie never banked or was not paid (${JSON.stringify((await state(page)).counts)})`);

    // Kickflip.
    // From a standstill, hands off the stick (a flip is drawn with the stick: a held push would blend into the
    // gesture). Three tries: a flip can still be caught short, which is a bail, not a fault.
    let flip = null;
    const tries = [];
    for (let i = 0; i < 3 && !flip; i++) {
      before = await state(page);
      await faceInland(page);
      await page.waitForTimeout(300);
      await runScript(page, KICKFLIP(0));
      const seen = await until(page, (x) => x.combo?.tricks.includes('kickflip') || x.counts.bails > before.counts.bails, 3000, 30);
      tries.push(seen?.combo ? seen.combo.tricks.join('+') : seen ? 'bail' : 'nothing');
      // The score comes back from the room a moment after the bank.
      if (seen?.combo) flip = await until(page, (x) => x.counts.roomPaid - before.counts.roomPaid >= 200, 6000);
    }
    if (flip) c.pass(`a kickflip banked, the room paid ${flip.counts.roomPaid - before.counts.roomPaid} (tries: ${tries.join(', ')}), ${flip.counts.wavesMine} wave(s) of yours`);
    else c.fail(`no kickflip banked (tries: ${tries.join(', ')}; score ${(await state(page)).score})`);

    // Enemies come; a wave of yours hits one; a level-up comes on the way.
    const tFight = Date.now();
    s = await fight(page, (x) => x.counts.kills > 0 && x.counts.hitsDealt > 0 && x.counts.wavesMine > 0, 120);
    if (s.counts.wavesMine > 0 && s.counts.hitsDealt > 0) c.pass(`enemies came (${s.enemies} now), your waves hit: ${s.counts.wavesMine} waves, ${s.counts.hitsDealt} hits, ${s.counts.kills} kills in ${((Date.now() - tFight) / 1000).toFixed(0)} s`);
    else c.fail(`no wave of yours hit an enemy (${JSON.stringify(s.counts)}, ${s.enemies} enemies)`);
    await shoot(page, 'game-fight.png');

    // A level-up: the middle card with the 2 key, while skating.
    s = s.offer ? s : await fight(page, (x) => !!x.offer, 60);
    if (s.offer) {
      // The offer as it is now (an offer left too long is picked for you, and the next one may be up).
      await shoot(page, 'game-cards.png');
      s = (await state(page)).offer ? await state(page) : s;
      const want = s.offer.cards[1][0];
      await page.keyboard.press('Digit2');
      s = await until(page, (x) => x.upgrades?.some(([id]) => id === want), 4000);
      if (s) c.pass(`a level-up (level ${s.level}, at ${((s.firstOfferAt - s.roundStartedAt) || 0).toFixed(0)} s into the round): the 2 key took "${want}"`);
      else c.fail(`the 2 key did not take "${want}" (${JSON.stringify((await state(page)).upgrades)})`);
    } else c.fail(`no level-up offer (level ${s.level}, score ${s.score})`);

    // An orb, ridden over: the board put a few metres short of one on land, rolling at it, steered over it.
    const tOrb = Date.now();
    const orbs0 = (await state(page)).counts.orbs;
    s = await state(page);
    while (Date.now() - tOrb < 60000 && s.counts.orbs === orbs0) {
      const set = await debug(page, () => {
        const D = window.__game.debug;
        const sk = D.skater();
        if (!sk) return false;
        const w = sk.world.world;
        const R = sk.world.R;
        const o = D.orbs().filter((x) => !x.reserved && w.isLand(x.dir)).sort((p, q) => p.metres - q.metres)[0];
        if (!o) return false;
        // From the orb back toward where the board is, 4 m along the ground; facing the orb.
        const here = D.dir();
        const d = o.dir;
        const k = here[0] * d[0] + here[1] * d[1] + here[2] * d[2];
        let t = [here[0] - d[0] * k, here[1] - d[1] * k, here[2] - d[2] * k];
        const n = Math.hypot(t[0], t[1], t[2]);
        if (n < 1e-6) return false;
        t = t.map((x) => x / n);
        const a = 4 / R;
        const back = [d[0] * Math.cos(a) + t[0] * Math.sin(a), d[1] * Math.cos(a) + t[1] * Math.sin(a), d[2] * Math.cos(a) + t[2] * Math.sin(a)];
        if (!w.isLand(back)) return false;
        D.place(back, t.map((x) => -x), 3);
        D.drive(d);
        return true;
      });
      if (!set) await fight(page, (x) => x.orbs > 0, 3);
      else await until(page, (x) => x.counts.orbs > orbs0, 4000);
      s = await state(page);
    }
    if (s.counts.orbs > orbs0) c.pass(`orbs taken by riding over them: ${s.counts.orbs} worth ${s.counts.orbPoints}`);
    else c.fail(`no orb taken in a minute (${s.orbs} on the ground)`);
    await debug(page, () => window.__game.debug.drive(null));

    // Pause (Escape) freezes the solo room; Escape again goes on.
    // (The room's own clock: the session's roomTime() is an estimate that runs on with the page's clock.)
    const roomClock = () => page.evaluate(() => window.__game.debug.room().time);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const tA = await roomClock();
    await page.waitForTimeout(1200);
    const p1 = await state(page);
    const tB = await roomClock();
    if (p1.paused && Math.abs(tB - tA) < 0.01) c.pass(`Escape pauses: the solo room stands still (room clock ${tA.toFixed(2)} → ${tB.toFixed(2)})`);
    else c.fail(`pause: paused ${p1.paused}, room clock ${tA} → ${tB}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    if (!(await state(page)).paused && (await roomClock()) > tB + 0.3) c.pass('Escape again: the round goes on');
    else c.fail('the round did not go on after the pause');

    s = await state(page);
    const minutes = (s.roomTime - (s.roundStartedAt ?? 0)) / 60;
    c.pass(`fps ${s.fps} (worst frame ${s.worstFrameMs} ms) at ${s.quality} quality; ${s.counts.bankedPoints} banked + ${s.counts.orbPoints} orb points in ${minutes.toFixed(1)} min, ${s.counts.deaths} deaths`);
    if (s.fps < 30) c.fail(`fps ${s.fps}`);

    // Leave to the title.
    await page.keyboard.press('Escape');
    await page.click('.sp-pause .sp-btn:not(.sp-btn-go):not(.sp-pause-sound)');
    s = await until(page, (x) => x.phase === 'title', 5000);
    if (s && (await debug(page, () => window.__game.debug.hudState().title.shown))) c.pass('Leave: back on the title');
    else c.fail('Leave did not go back to the title');
    if (s?.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * The sea, in a calm room (?calm: no enemies, so nothing but the water can take the board): from the shore straight
 * in, a water bail, and the board back on land, alive.
 */
async function sea(browser, base) {
  const label = 'game-sea';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=1234&solo&calm&quality=low&autoplay&name=Swim`, label, DESKTOP);
  try {
    if (!(await waitPlaying(page, 60000))) return c.fail('never played');
    const tries = [];
    let ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      const water = await debug(page, () => window.__game.debug.seaNear(1.5));
      const shore = water && (await debug(page, (d) => window.__game.debug.nearestShore(d), water));
      if (!shore) {
        tries.push('no sea found near the board');
        break;
      }
      const before = await state(page);
      await debug(page, (sh) => window.__game.debug.place(sh.dir, sh.heading.map((x) => -x), 6), shore);
      await debug(page, (d) => window.__game.debug.drive(d), water);
      const bailed = await until(page, (x) => x.counts.waterBails > before.counts.waterBails, 15000);
      await debug(page, () => window.__game.debug.drive(null));
      if (!bailed) {
        tries.push('rode at the sea, no water bail');
        continue;
      }
      await page.waitForTimeout(300);
      const after = await state(page);
      const onLand = await debug(page, () => {
        const sk = window.__game.debug.skater();
        return sk.world.world.isLand(sk.dir);
      });
      const seen = `on land ${onLand}, alive ${after.alive}, deaths ${before.counts.deaths} → ${after.counts.deaths}, enemies ${after.enemies}`;
      tries.push(seen);
      ok = onLand && after.alive;
    }
    if (ok) c.pass(`ridden into the sea: a water bail, back on the shore (${tries.join(' | ')})`);
    else c.fail(`the water bail: ${tries.join(' | ')}`);
    const s = await state(page);
    if (s.enemies !== 0) c.fail(`?calm, yet ${s.enemies} enemies`);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

async function phone(browser, base) {
  const label = 'game-phone';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=77&solo&quality=low&name=Phone`, label, PHONE);
  try {
    if (!(await waitFor(page, () => window.__game?.state().phase === 'title' && !!window.__game.state().connection, null, 60000))) return c.fail('never reached the title');
    if (await page.locator('.touch-action').count()) c.fail('touch controls on the title');
    await page.tap('.sp-play');
    let s = await waitPlaying(page);
    if (!s) return c.fail('a tap on Play never reached a round');
    c.pass(`a tap on Play: playing (${s.world.label})`);
    await page.waitForTimeout(300);
    const action = page.locator('.touch-action');
    if (await action.isVisible()) c.pass('the Action button shows');
    else c.fail('no Action button while playing');

    // The Action button: a tap ollies.
    await page.evaluate(() => window.__game.input.hold('forward', 2));
    await page.waitForTimeout(1200);
    // A thumb on the button for a moment (charge), then off (pop): the ollie is seen in the combo, counted in the page.
    const box = await action.boundingBox();
    const touch = { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, bubbles: true };
    await action.dispatchEvent('pointerdown', touch);
    await page.waitForTimeout(300);
    await action.dispatchEvent('pointerup', touch);
    const air = await until(page, (x) => x.combo?.tricks.includes('Ollie') || x.counts.banks > 0, 4000, 50);
    if (air) c.pass('the Action button (held, let go) pops an ollie');
    else c.fail('the Action button did not ollie');

    // A level-up: a tap on the middle card.
    s = await fight(page, (x) => !!x.offer, 90);
    if (s.offer) {
      const want = s.offer.cards[1][0];
      await page.waitForTimeout(400); // the cards come in
      await shoot(page, 'game-phone-cards.png');
      await page.locator('.sp-card').nth(1).tap();
      s = await until(page, (x) => x.upgrades?.some(([id]) => id === want), 4000);
      if (s) c.pass(`a tap on the middle card took "${want}"`);
      else c.fail(`tapping the middle card did not take "${want}"`);
    } else c.fail(`no level-up on the phone (score ${s.score})`);
    await debug(page, () => window.__game.debug.drive(null));

    // Paused: the Action button hides.
    await page.tap('.sp-pausebtn');
    await page.waitForTimeout(300);
    s = await state(page);
    if (s.paused && !(await action.isVisible())) c.pass('paused: the Action button hides');
    else c.fail(`pause on the phone: paused ${s.paused}, action visible ${await action.isVisible()}`);
    await shoot(page, 'game-phone-pause.png');
    // Touch has no M key: the pause screen's sound button mutes and unmutes.
    const muted0 = s.muted;
    await page.tap('.sp-pause-sound');
    const m1 = await state(page);
    await page.tap('.sp-pause-sound');
    const m2 = await state(page);
    const label = await page.textContent('.sp-pause-sound');
    const shows = await debug(page, () => window.__game.debug.hud.snapshot().paused.sound);
    if (m1.muted === !muted0 && m2.muted === muted0 && shows === !muted0) c.pass(`the pause screen's sound button: muted ${muted0} → ${m1.muted} → ${m2.muted} ("${label}")`);
    else c.fail(`sound button: muted ${muted0} → ${m1.muted} → ${m2.muted}, shows on ${shows}`);
    await page.tap('.sp-pause .sp-btn-go');
    s = await until(page, (x) => !x.paused && x.alive && x.phase === 'playing', 8000);
    await page.waitForTimeout(200);
    if (s && (await action.isVisible())) c.pass('resumed: the Action button is back');
    else c.fail('no Action button after Resume');
    await shoot(page, 'game-phone.png');
    s = await state(page);
    c.pass(`phone fps ${s.fps} at ${s.quality} quality`);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

async function load(browser, base) {
  const label = 'game-load';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=4321&solo&quality=medium&ghosts=2&autoplay&name=Load`, label, DESKTOP);
  try {
    let s = await waitPlaying(page, 60000);
    if (!s) return c.fail('never played');
    s = await until(page, (x) => x.remotesAlive >= 2 && x.remotes.filter((r) => r.seen).length >= 2, 15000);
    if (s) c.pass(`two test players drawn as remote skaters (not stand-ins): ${JSON.stringify(s.remotes.map((r) => r.state))}`);
    else c.fail(`the test players are not drawn as remote skaters: ${JSON.stringify((await state(page)).remotes)}`);
    // Four minutes on: (8 + 6 x 4) x 2 enemies for three players.
    await debug(page, () => window.__game.debug.fastForward(235));
    s = await until(page, (x) => x.enemies >= 55, 60000);
    if (!s) return c.fail(`the room never reached 55 enemies (${(await state(page)).enemies})`);
    await debug(page, () => {
      const sk = window.__game.debug.skater();
      return sk && window.__game.debug.drive(sk.world.world.spawnPoints[0]);
    });
    await page.waitForTimeout(5000);
    s = await state(page);
    await shoot(page, 'game-load.png');
    const msg = `${s.fps} fps (worst frame ${s.worstFrameMs} ms) at ${s.quality} quality with ${s.enemies} enemies, ${s.remotesAlive} remote skaters, ${s.layer.drawCalls} layer draws`;
    if (s.fps >= 55) c.pass(msg);
    else c.fail(msg);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

async function rounds(browser, base) {
  const label = 'game-rounds';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=555&solo&quality=low&roundSeconds=20&autoplay&name=Idle`, label, DESKTOP);
  try {
    const mem = [];
    let seen = 0;
    let s = await waitPlaying(page, 60000);
    if (!s) return c.fail('never played');
    // A click, as any player makes one: it starts the audio. Until then the engine queues every round's board sounds
    // (onAudio), and with them each old board, its physics and its world: that would look like a leak here.
    await page.mouse.click(640, 200);
    // The heap is read after a collection (Chrome's, through the DevTools protocol), so garbage does not count.
    const cdp = await context.newCDPSession(page);
    for (let r = 1; r <= 4 && s; r++) {
      await page.waitForTimeout(1500);
      await cdp.send('HeapProfiler.collectGarbage');
      const m = (await state(page)).memory;
      mem.push({ round: s.round.index, seed: s.round.seed, ...m });
      seen = s.round.index;
      if (r === 4) break;
      const res = await until(page, (x) => x.phase === 'results', 40000, 200);
      if (!res) return c.fail(`round ${seen} never ended`);
      if (r === 1) {
        const hud = await debug(page, () => window.__game.debug.hudState());
        if (hud.results.shown) c.pass('results: the scoreboard shows');
        else c.fail('no results screen');
        await shoot(page, 'game-results.png');
      }
      s = await until(page, (x) => x.phase === 'playing' && x.round.index > seen && x.spawned, 40000, 200);
    }
    if (mem.length < 4) return c.fail(`only ${mem.length} rounds: ${JSON.stringify(mem)}`);
    const seeds = new Set(mem.map((m) => m.seed));
    if (seeds.size === 4) c.pass(`four rounds on four worlds: ${mem.map((m) => m.round).join(', ')}`);
    else c.fail(`worlds repeat: ${JSON.stringify(mem)}`);
    const a = mem[1];
    const b = mem[3];
    const grow = (k) => b[k] - a[k];
    const line = mem.map((m) => `r${m.round}: ${m.geometries} geometries, ${m.textures} textures, ${m.programs} programs, ${m.sceneObjects} objects, ${m.heapMb} MB`).join(' | ');
    // A world kept by mistake is ~15 MB of heap.
    if (grow('geometries') <= 4 && grow('textures') <= 2 && grow('sceneObjects') <= 10 && grow('heapMb') < 12) c.pass(`nothing piles up over the rounds: ${line}`);
    else c.fail(`things pile up over the rounds: ${line}`);
    s = await state(page);
    c.pass(`an idle player over ${mem.length} short rounds: ${s.counts.deaths} deaths`);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}
