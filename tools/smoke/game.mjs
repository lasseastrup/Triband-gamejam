// The game (index.html), solo (the room runs in the page), on a desktop and on a phone held sideways:
//
// desktop: the title (the name field takes every key, WASD and digits included), Play, playing within seconds; a push,
//   an ollie and a kickflip; the Hud shows the combo and it banks, and the room answers (`banked`, the score goes up);
//   enemies come and a wave of yours hits one; an orb is taken by riding over it; a level-up opens and `menu2` (the
//   2 key) picks the middle card, which shows in `me.upgrades`; the pause screen freezes the solo room; Leave goes back
//   to the title.
// poured (?terraform=1): the round on the poured planet: the room's planet built here, the spawn on the Loop facing
//   along it, enemies down into a bowl, a death there and the respawn on the Loop, a lap of the Loop by the autopilot
//   with enemies never in the sea, a fight on the city's big plaza (world.openGround) with orbs on dry ground and one taken, night on the Loop.
// city (?terraform=1, ?calm): the title's planet shows its city; the round's as many buildings as lots, a street between
//   fronts ridden with no slam, a wall met at speed is a slam and never ridden into; a grind is paid its first 8 s and a
//   40 s one banks; a real grind round a closed kerb ends by itself at 12 s, lands rolling and banks.
// respawn (?calm): the second after a respawn is the same ride whatever came before it; respawns leave nothing behind.
// sea (?calm: no enemies): riding into the sea puts you back on the shore, alive.
// phone (844 x 390, touch): Play by a tap, the touch controls show, the Action button ollies, a card picked by a tap,
//   the Action button hides while paused, the pause screen's sound button mutes and unmutes.
// load: two test players riding with you (?ghosts=2) and the room run ahead to 60-odd enemies: fps at medium quality.
// rounds: four short rounds (?roundSeconds=20): the next world is built each time, and what the renderer and the scene
//   hold does not pile up.
// debug: the debug menu over a solo round: the backquote opens and closes it, Debug on the pause screen opens it and
//   the round runs on; a board knob (the lens's field of view) and one of the game's (exposure) act on the next
//   frame; a slider let go of hands the focus back; keys aimed at the menu (an arrow on a slider, W on a slider and
//   on a button) reach no board, and W pushes again once the focus leaves; Wave now comes three times as big with
//   Enemies alive ×3, Clear enemies clears, Level up offers the cards; Escape in it closes it and pauses nothing;
//   Reset all puts the field of view and the exposure back; End round ends it. Then a phone held upright (375 x
//   812): opened from the pause screen it is a sheet over the lower half that fits (no sideways scroll, controls of
//   at least 34 px), the rider and the pause button in sight above it; a drag on it leaves the touch stick alone,
//   and a stick thumb let go over it lets go.
//
// GAME_TERRAFORM=1 runs every part on a poured planet (as with TERRAFORM on).
// Every context fails on console errors. Screenshots: tmp/smoke/game-*.png.
import { checks, OUT, open as openPage, pixelStats, shoot, state, waitFor } from './lib.mjs';

/**
 * GAME_TERRAFORM=1 (or 0) puts `terraform=` on every page that does not set it: the whole file on poured (city)
 * planets, as it will run once TERRAFORM is on.
 */
const open = (browser, url, ...rest) => {
  const tf = process.env.GAME_TERRAFORM;
  return openPage(browser, tf && !/[?&]terraform=/.test(url) ? url.replace('?', `?terraform=${tf}&`) : url, ...rest);
};

const KICKFLIP = (t) => [
  { at: t, hold: ['action', 0.6] },
  { at: t + 0.5, stick: [-1, 0, 0.06] },
];
/** Two kickflips in one combo: 200 + 150 (the repeat), x2 = 700, a level's worth and a wave that kills a grub. */
const DOUBLE_KICKFLIP = [...KICKFLIP(0), ...KICKFLIP(1.45)];

const DESKTOP = { viewport: { width: 1280, height: 720 } };
const PHONE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

const debug = (page, fn, arg) => page.evaluate(fn, arg);

/**
 * Pages on the game's fixed clock: from `fixedClock(page)` on, every wait in this file is game time run at once by
 * `window.__game.advance` (one physics tick per drawn frame), not wall time, so a loaded machine plays the same
 * round. The load and rounds parts stay on the real clock (they measure frames and memory).
 */
const fixed = new WeakSet();
/** Game milliseconds run on each fixed-clock page. */
const spent = new WeakMap();

/** A page's clock in ms: game time run on a fixed-clock page, else the wall clock. */
const gameNow = (page) => (fixed.has(page) ? spent.get(page) ?? 0 : Date.now());

async function fixedClock(page) {
  fixed.add(page);
  await page.evaluate(() => window.__game.advance(0));
}

/** The page's own clock again. */
async function realClock(page) {
  fixed.delete(page);
  await page.evaluate(() => window.__game.run());
}

/** `ms` of game time on a fixed-clock page (advanced in pieces of at most a second), else of wall time. */
async function tick(page, ms) {
  if (!fixed.has(page)) return page.waitForTimeout(ms);
  for (let left = ms / 1000; left > 1e-6; left -= 1) await page.evaluate((x) => window.__game.advance(x), Math.min(1, left));
  spent.set(page, (spent.get(page) ?? 0) + ms);
}

/** Polls the state until `pred(state)` holds; that state, or null after `timeout` ms. */
async function until(page, pred, timeout, every = 100) {
  const end = gameNow(page) + timeout;
  for (;;) {
    const s = await state(page);
    if (pred(s)) return s;
    if (gameNow(page) > end) return null;
    await tick(page, every);
  }
}

/** The three.js lights in the scene by rig: the title city's (Title…) and the round's skater's (Planet…). */
async function lightRigs(page) {
  return page.evaluate(() => {
    const names = [];
    window.__game.debug.app.scene.traverse((o) => o.isLight && names.push(o.name));
    return { title: names.filter((n) => n.startsWith('Title')).length, round: names.filter((n) => n.startsWith('Planet')).length };
  });
}

async function waitPlaying(page, timeout = 30000) {
  return until(page, (s) => s.phase === 'playing' && s.spawned && s.alive, timeout);
}

/** Runs an input script and waits until it is done and the board is back on the ground. */
async function runScript(page, steps) {
  await debug(page, (st) => window.__game.debug.script(st), steps);
  await tick(page, 200);
  await until(page, () => true, 0);
  const end = gameNow(page) + 8000;
  while (gameNow(page) < end && (await debug(page, () => window.__game.debug.scriptBusy()))) await tick(page, 50);
}

/** Stops the board where it is (a teleport to the same place, at rest). */
const stop = (page) => page.evaluate(() => {
  const D = window.__game.debug;
  return D.place(D.dir(), D.heading(), 0);
});

/**
 * Stopped where the board is, facing the way with the most open ground ahead (dry, and no building within 1.5 m), up
 * to 20 m: a push or a flip then rides inland and down a street, not into the sea or a wall.
 */
const faceInland = (page) => page.evaluate(() => {
  const D = window.__game.debug;
  const w = D.skater().world.world;
  const R = w.radius;
  const here = D.dir();
  const h0 = D.heading();
  const side = [here[1] * h0[2] - here[2] * h0[1], here[2] * h0[0] - here[0] * h0[2], here[0] * h0[1] - here[1] * h0[0]];
  let best = h0;
  let bestRun = -1;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const t = h0.map((x, k) => x * Math.cos(a) + side[k] * Math.sin(a));
    let run = 0;
    for (let m = 1; m <= 20; m++) {
      const b = m / R;
      const d = here.map((x, k) => x * Math.cos(b) + t[k] * Math.sin(b));
      if (!w.isLand(d) || w.lotAt(d, 1.5)) break;
      run = m;
    }
    if (run > bestRun) {
      bestRun = run;
      best = t;
    }
  }
  return D.place(here, best, 0);
});

/** Drives toward enemies and banks double kickflips next to them until `done(state)`; the last state. */
async function fight(page, done, seconds) {
  const end = gameNow(page) + seconds * 1000;
  let s = await state(page);
  while (gameNow(page) < end && !done(s)) {
    if (!s.alive || s.stunned) {
      await tick(page, 300);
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
      await tick(page, 1900); // the link window runs out: the bank, the wave
    } else {
      // Toward it; no one near: stand still and let them come (they hunt the players).
      await debug(page, (d) => window.__game.debug.drive(d), near ? near.dir : null);
      await tick(page, 250);
    }
    s = await state(page);
  }
  return s;
}

/** Rides over orbs on land (put a few metres short of the nearest, rolling at it) until one is taken or `seconds` pass; the last state. */
async function takeOrb(page, seconds) {
  const tOrb = gameNow(page);
  const orbs0 = (await state(page)).counts.orbs;
  let s = await state(page);
  while (gameNow(page) - tOrb < seconds * 1000 && s.counts.orbs === orbs0) {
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
    if (!set) {
      await fight(page, (x) => x.orbs > 0, 3);
      // An orb that cannot be ridden at (reserved, or with water before it) makes that fight return at once: the clock
      // must still run (on the fixed clock nothing else moves it, and the loop would spin for ever).
      await tick(page, 250);
    } else await until(page, (x) => x.counts.orbs > orbs0, 4000);
    s = await state(page);
  }
  return s;
}

/**
 * Banks double kickflips (700 points each) from a standstill, facing inland, until a level-up offer opens or `seconds`
 * of game time pass; the last state. Points from tricks, not kills: an offer must come once enough is banked.
 */
async function bankUntilOffer(page, seconds) {
  await debug(page, () => window.__game.debug.drive(null));
  const end = gameNow(page) + seconds * 1000;
  let s = await state(page);
  while (gameNow(page) < end && !s.offer) {
    if (s.alive && !s.stunned && !s.combo) {
      await faceInland(page);
      await tick(page, 300);
      await runScript(page, DOUBLE_KICKFLIP);
      await tick(page, 1900); // the link window runs out: the bank
    } else await tick(page, 300);
    s = await state(page);
  }
  return s;
}

export default {
  name: 'game',
  async run({ browser, base }) {
    // GAME_PARTS=desktop,poured,city,cityfight,respawn,sea,shore,phone,debug,load,rounds runs only those (while
    // working on one).
    const parts = process.env.GAME_PARTS?.split(',') ?? [
      'desktop', 'poured', 'city', 'cityfight', 'respawn', 'sea', 'shore', 'phone', 'debug', 'load', 'rounds',
    ];
    if (parts.includes('desktop')) await desktop(browser, base);
    // GAME_POURED_SEEDS=1234,52,22: the poured round on each of these page seeds (default 1234).
    if (parts.includes('poured')) for (const seed of (process.env.GAME_POURED_SEEDS ?? '1234').split(',').map(Number)) await poured(browser, base, seed);
    if (parts.includes('city')) {
      await city(browser, base);
      await cityFurniture(browser, base);
    }
    if (parts.includes('cityfight')) await cityFight(browser, base);
    // Not in the default run (a measurement): GAME_PARTS=start GAME_START_SEEDS=1234,3 for the round start's frames.
    if (parts.includes('start')) for (const seed of (process.env.GAME_START_SEEDS ?? '1234').split(',').map(Number)) await roundStart(browser, base, seed);
    // Not in the default run (a measurement): GAME_PARTS=titleboot GAME_BOOT_SEEDS=1234,207 GAME_BOOT_RUNS=3, the boot to the title.
    if (parts.includes('titleboot')) for (const seed of (process.env.GAME_BOOT_SEEDS ?? '1234').split(',').map(Number)) await titleBoot(browser, base, seed);
    if (parts.includes('respawn')) await respawn(browser, base);
    if (parts.includes('sea')) await sea(browser, base);
    if (parts.includes('shore')) await shore(browser, base);
    if (parts.includes('phone')) await phone(browser, base);
    if (parts.includes('debug')) await debugMenu(browser, base);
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
    await tick(page, 800);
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

    // How to play: its button opens the panel over the planet's side, a control is read from it; Play works while it
    // is open (the click on Play closes it and plays).
    await page.click('.sp-title-howto');
    await tick(page, 300);
    const helpRead = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.sp-title-help .sp-ctl-row')].find((r) => r.textContent.includes('Push'));
      return window.__game.debug.hudState().title.help && row?.checkVisibility() ? row.innerText.replace(/\s+/g, ' ').trim() : null;
    });
    if (helpRead) c.pass(`How to play opens on the title: "${helpRead}"`);
    else c.fail('How to play did not open on the title, or shows no Push row');

    // Play (with How to play open).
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
    // The title city's lights went with it: the round's skater's light the round alone.
    const inRound = await lightRigs(page);
    if (inRound.title === 0 && inRound.round === 3) c.pass('in the round: the skater’s 3 lights, none of the title’s');
    else c.fail(`lights in the round: ${inRound.title} of the title's, ${inRound.round} of the round's (want 0 and 3)`);
    // From here the round runs on the game's fixed clock (see fixedClock).
    await fixedClock(page);

    // Push (facing inland: a world whose spawn is on a beach would take the board into the sea).
    await faceInland(page);
    await tick(page, 300);
    await page.evaluate(() => window.__game.input.hold('forward', 2.5));
    s = await until(page, (x) => x.speed > 3, 6000);
    if (s) c.pass(`a push: ${s.speed} m/s`);
    else c.fail(`no speed from a push (${(await state(page)).speed} m/s)`);

    // Ollie: the combo shows, then banks, and the room pays it.
    // (From a rolling board, once the push is through: a pop pressed mid-push from a standstill can be swallowed.)
    await tick(page, 1500);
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
        await tick(page, 1800);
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
      await tick(page, 300);
      await runScript(page, KICKFLIP(0));
      const seen = await until(page, (x) => x.combo?.tricks.includes('kickflip') || x.counts.bails > before.counts.bails, 3000, 30);
      tries.push(seen?.combo ? seen.combo.tricks.join('+') : seen ? 'bail' : 'nothing');
      // The score comes back from the room a moment after the bank.
      if (seen?.combo) flip = await until(page, (x) => x.counts.roomPaid - before.counts.roomPaid >= 200, 6000);
    }
    if (flip) c.pass(`a kickflip banked, the room paid ${flip.counts.roomPaid - before.counts.roomPaid} (tries: ${tries.join(', ')}), ${flip.counts.wavesMine} wave(s) of yours`);
    else c.fail(`no kickflip banked (tries: ${tries.join(', ')}; score ${(await state(page)).score})`);

    // Enemies come; a wave of yours hits one; a level-up comes on the way (taken when it opens: an offer left open is
    // picked for you after a while).
    const tFight = gameNow(page);
    // (Hits, not kills: whether the hits add up to a kill depends on where the enemies happen to stand.)
    const wavesHit = (x) => x.counts.hitsDealt > 0 && x.counts.wavesMine > 0;
    let leveled = false;
    const levelUp = async () => {
      leveled = true;
      await shoot(page, 'game-cards.png');
      const now = await state(page);
      const want = now.offer.cards[1][0];
      await page.keyboard.press('Digit2');
      const took = await until(page, (x) => x.upgrades?.some(([id]) => id === want), 4000);
      if (took) c.pass(`a level-up (level ${took.level}, at ${((took.firstOfferAt - took.roundStartedAt) || 0).toFixed(0)} s into the round): the 2 key took "${want}"`);
      else c.fail(`the 2 key did not take "${want}" (${JSON.stringify((await state(page)).upgrades)})`);
    };
    s = await fight(page, (x) => wavesHit(x) || !!x.offer, 120);
    if (s.offer) {
      await levelUp();
      s = await fight(page, wavesHit, 120);
    }
    if (s.counts.wavesMine > 0 && s.counts.hitsDealt > 0) c.pass(`enemies came (${s.enemies} now), your waves hit: ${s.counts.wavesMine} waves, ${s.counts.hitsDealt} hits, ${s.counts.kills} kills in ${((gameNow(page) - tFight) / 1000).toFixed(0)} s`);
    else c.fail(`no wave of yours hit an enemy (${JSON.stringify(s.counts)}, ${s.enemies} enemies)`);
    await shoot(page, 'game-fight.png');

    // The level-up, if none came during the fight.
    if (!leveled) {
      s = await bankUntilOffer(page, 120);
      if (s.offer) await levelUp();
      else c.fail(`no level-up offer (level ${s.level}, score ${s.score})`);
    }

    // An orb, ridden over: the board put a few metres short of one on land, rolling at it, steered over it.
    const orbs0 = (await state(page)).counts.orbs;
    s = await takeOrb(page, 60);
    if (s.counts.orbs > orbs0) c.pass(`orbs taken by riding over them: ${s.counts.orbs} worth ${s.counts.orbPoints}`);
    else c.fail(`no orb taken in a minute (${s.orbs} on the ground)`);
    await debug(page, () => window.__game.debug.drive(null));

    // Pause (Escape) freezes the solo room; Escape again goes on.
    // (The room's own clock: the session's roomTime() is an estimate that runs on with the page's clock.)
    const roomClock = () => page.evaluate(() => window.__game.debug.room().time);
    await page.keyboard.press('Escape');
    await tick(page, 200);
    const tA = await roomClock();
    await tick(page, 1200);
    const p1 = await state(page);
    const tB = await roomClock();
    if (p1.paused && Math.abs(tB - tA) < 0.01) c.pass(`Escape pauses: the solo room stands still (room clock ${tA.toFixed(2)} → ${tB.toFixed(2)})`);
    else c.fail(`pause: paused ${p1.paused}, room clock ${tA} → ${tB}`);
    await page.keyboard.press('Escape');
    await tick(page, 800);
    if (!(await state(page)).paused && (await roomClock()) > tB + 0.3) c.pass('Escape again: the round goes on');
    else c.fail('the round did not go on after the pause');

    // Back on the real clock for the frame rate and the rest.
    await realClock(page);
    await page.waitForTimeout(2000);
    s = await state(page);
    const minutes = (s.roomTime - (s.roundStartedAt ?? 0)) / 60;
    c.pass(`fps ${s.fps} (worst frame ${s.worstFrameMs} ms) at ${s.quality} quality; ${s.counts.bankedPoints} banked + ${s.counts.orbPoints} orb points in ${minutes.toFixed(1)} min, ${s.counts.deaths} deaths`);
    if (s.fps < 30) c.fail(`fps ${s.fps}`);

    // Leave to the title.
    await page.keyboard.press('Escape');
    await page.click('.sp-pause .sp-btn:not(.sp-btn-go):not(.sp-pause-sound):not(.sp-pause-debug)');
    s = await until(page, (x) => x.phase === 'title', 5000);
    if (s && (await debug(page, () => window.__game.debug.hudState().title.shown))) c.pass('Leave: back on the title');
    else c.fail('Leave did not go back to the title');
    await tick(page, 300);
    const back = await lightRigs(page);
    if (back.title === 3 && back.round === 0) c.pass('back on the title: the title city’s 3 lights again, the round’s gone');
    else c.fail(`lights back on the title: ${back.title} of the title's, ${back.round} of the round's (want 3 and 0)`);
    if (s?.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/** Page-side helpers for a poured world (`window.__pour`): the Loop's knots, the nearest knot, the board against the spawn heading. */
const loopTools = (page) => page.evaluate(() => {
  const D = window.__game.debug;
  const w = D.skater().world.world;
  const L = w.loop;
  const knot = (i) => {
    const k = ((i % L.n) + L.n) % L.n;
    return [L.dirs[3 * k], L.dirs[3 * k + 1], L.dirs[3 * k + 2]];
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const nearest = (d) => {
    let best = 0;
    let bd = -2;
    for (let i = 0; i < L.n; i++) {
      const x = dot(knot(i), d);
      if (x > bd) {
        bd = x;
        best = i;
      }
    }
    return { i: best, metres: Math.acos(Math.min(1, bd)) * w.radius };
  };
  /** Where the board stands: on concrete or not, metres from the nearest spawn point, its heading against that point's. */
  const onLoop = () => {
    const d = D.dir();
    const h = D.heading();
    let sp = null;
    let bd = -2;
    for (const p of w.spawnPoints) {
      const x = dot(p, d);
      if (x > bd) {
        bd = x;
        sp = p;
      }
    }
    const along = w.spawnHeading(sp);
    return { poured: w.nearPoured(d, 0), fromSpawn: Math.acos(Math.min(1, bd)) * w.radius, along: along ? dot(along, h) : null };
  };
  window.__pour = { w, L, knot, nearest, onLoop, dot };
  return { knots: L.n, length: L.length, spawns: w.spawnPoints.length };
});

/**
 * Stands on the open ground (`window.__pour.plaza`) and lets the enemies come: one within 8 m, a double kickflip from a
 * standstill on its centre, the link window run out (the bank, the wave). Until `done(state)`; the last state.
 */
async function plazaFight(page, done, seconds) {
  const end = gameNow(page) + seconds * 1000;
  let s = await state(page);
  const how = { attacks: 0, nearest: Infinity, dead: 0, enemies: 0 };
  while (gameNow(page) < end && !done(s)) {
    if (s.offer) await page.keyboard.press('Digit2');
    if (!s.alive) how.dead++;
    const e = await debug(page, () => {
      const D = window.__game.debug;
      const en = D.enemies();
      // Back on the open ground after a respawn (the round puts the board on a spawn point).
      const d = D.dir();
      if (window.__game.state().alive && d && window.__pour.dot(d, window.__pour.plaza) < Math.cos(12 / window.__pour.w.radius)) D.place(window.__pour.plaza, null, 0);
      return { n: en.length, nearest: Math.min(Infinity, ...en.map((x) => x.metres)) };
    });
    how.enemies = Math.max(how.enemies, e.n);
    how.nearest = Math.min(how.nearest, e.nearest);
    const near = s.alive && !s.stunned && !s.combo && e.nearest < 8;
    if (near) {
      how.attacks++;
      await debug(page, () => {
        const D = window.__game.debug;
        D.drive(null);
        return D.place(window.__pour.plaza, D.heading(), 0);
      });
      await tick(page, 300);
      await runScript(page, DOUBLE_KICKFLIP);
      await tick(page, 1900);
    } else await tick(page, 250);
    s = await state(page);
  }
  s.fight = how;
  return s;
}

/**
 * The poured planet (?terraform=1, the in-page room, on the fixed clock): the round says it is poured and this page
 * built the room's planet; the spawn is on the Loop facing along it; the first enemies come down into a bowl, and
 * standing there you die and respawn on the Loop facing along it; from there the autopilot rides a lap of the Loop
 * (enemies never in the sea); a fight on the city's big plaza drops orbs on dry ground, and one is taken; night on the Loop. (A round is five minutes:
 * the lap, the fight and the bowl fit in it.)
 */
async function poured(browser, base, seed = 1234) {
  const label = seed === 1234 ? 'game-poured' : `game-poured-${seed}`;
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=${seed}&solo&terraform=1&quality=medium&autoplay&name=Pour`, label, DESKTOP);
  try {
    let s = await waitPlaying(page, 90000);
    if (!s) return c.fail(`never played (${JSON.stringify(await state(page)).slice(0, 400)})`);
    await fixedClock(page);
    const b = s.buildMs;
    const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
    if (s.round.terraform && s.world.terraform && s.round.world === s.world.fingerprint && s.counts.mismatches === 0) {
      c.pass(`a poured round: ${s.world.label}, planet ${hex(s.world.fingerprint)} as in the room; the world ${s.world.buildMs} ms (terrain, props, landforms), then physics ${b.planet} + dressing ${b.dressing} + skater ${b.skater} ms`);
    } else c.fail(`not the room's poured planet: round ${JSON.stringify(s.round)}, world ${JSON.stringify(s.world)}, mismatches ${s.counts.mismatches}`);

    // The spawn: on the Loop, facing along it.
    const tools = await loopTools(page);
    const spawn = await page.evaluate(() => window.__pour.onLoop());
    if (spawn.poured && spawn.fromSpawn < 0.5 && spawn.along > 0.99) c.pass(`spawned on a spawn point of the Loop (${spawn.fromSpawn.toFixed(2)} m from it), facing along it (cos ${spawn.along.toFixed(4)}); the Loop: ${tools.length.toFixed(0)} m, ${tools.spawns} spawn points`);
    else c.fail(`the spawn: ${JSON.stringify(spawn)}`);
    await shoot(page, 'game-poured-spawn.png');

    // A bowl: stand on its floor; the enemies come down into it and hurt you there.
    const bowl = await page.evaluate(() => {
      const P = window.__pour;
      const w = P.w;
      const D = window.__game.debug;
      const here = D.dir();
      const bowls = w.landforms.filter((lf) => lf.kind === 'bowl' && w.nearPoured(lf.centre, 0) && w.isLand(lf.centre));
      // The deepest-dug first: one whose floor's mesh vertex is under the sea, if there is one.
      bowls.sort((x, y) => Number(w.onMainland(x.centre)) - Number(w.onMainland(y.centre)) || P.dot(y.centre, here) - P.dot(x.centre, here));
      const lf = bowls[0];
      if (!lf) return null;
      const c = lf.centre;
      // The rim: the highest concrete within 12 m of the centre.
      const a0 = Math.abs(c[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
      const u0 = cross(c, a0);
      const lu = Math.hypot(...u0);
      const u = u0.map((x) => x / lu);
      const v = cross(c, u);
      let rim = -Infinity;
      for (let m = 2; m <= 12; m += 1) {
        for (let k = 0; k < 8; k++) {
          const ang = (k / 8) * Math.PI * 2;
          const s = m / w.radius;
          const d = [0, 1, 2].map((i) => c[i] + (u[i] * Math.cos(ang) + v[i] * Math.sin(ang)) * s);
          const L = Math.hypot(...d);
          const n = d.map((x) => x / L);
          if (w.nearPoured(n, 0)) rim = Math.max(rim, w.groundRadius(n));
        }
      }
      D.place(c, null, 0);
      return { name: lf.name, depth: rim - w.groundRadius(c), mainland: w.onMainland(c), aboveSea: w.groundRadius(c) - w.waterRadius };
    });
    if (!bowl) c.fail('no bowl to stand in');
    else {
      const b0 = await state(page);
      let nearest = Infinity;
      let hurt = false;
      let shot = false;
      const tBowl = gameNow(page);
      while (gameNow(page) - tBowl < 90000 && nearest >= 2.5) {
        await tick(page, 250);
        const r = await page.evaluate(() => ({ near: window.__game.debug.enemies().reduce((m, e) => Math.min(m, e.metres), Infinity), s: window.__game.state() }));
        nearest = Math.min(nearest, r.near);
        if (r.s.hp < b0.hp || !r.s.alive) hurt = true;
        if (!r.s.alive) break;
        if (nearest < 5 && !shot) {
          shot = true;
          await shoot(page, 'game-poured-bowl.png');
        }
      }
      const where = `${bowl.name}, floor ${bowl.depth.toFixed(1)} m under its rim and ${bowl.aboveSea.toFixed(1)} m above the sea${bowl.mainland ? '' : ', its mesh vertex under the sea (not "mainland")'}`;
      if (nearest < 2.5) c.pass(`enemies came down into the bowl to you (${nearest.toFixed(1)} m${hurt ? ', and hurt you' : ''}): ${where}`);
      else c.fail(`the bowl: nearest enemy ${nearest.toFixed(1)} m, hurt ${hurt} (${where})`);
    }

    // Standing there until dead: the respawn is on the Loop, facing along it.
    s = await until(page, (x) => !x.alive, 120000, 250);
    if (!s) c.fail('never died standing in the bowl');
    else {
      const spawns = s.counts.spawns;
      s = await until(page, (x) => x.alive && x.spawned && x.counts.spawns > spawns, 15000, 100);
      const again = s && (await page.evaluate(() => window.__pour.onLoop()));
      if (again && again.poured && again.fromSpawn < 0.5 && again.along > 0.99) c.pass(`died in the bowl and respawned on a spawn point (on a carriageway), facing along it (cos ${again.along.toFixed(4)})`);
      else c.fail(`the respawn: ${JSON.stringify(again)} (${JSON.stringify(s?.counts ?? null)})`);
    }

    // A lap: the line follower (`debug.follow`: every frame the nearest knot, a point 5 m on along the line, pushing up
    // to 6 m/s) rides the Loop's centre line the way the board faces; nothing else touches the board. After a death it
    // takes up the line again from the respawn (by then it may be on another street: the off-line metres say so).
    const lap = await page.evaluate(() => {
      const P = window.__pour;
      const D = window.__game.debug;
      const n0 = P.nearest(D.dir());
      const a = P.knot(n0.i);
      const b = P.knot(n0.i + 1);
      const sign = P.dot([b[0] - a[0], b[1] - a[1], b[2] - a[2]], D.heading()) >= 0 ? 1 : -1;
      // Spawn points are on any carriageway, not only the Loop's: the lap starts on the Loop's nearest knot, facing along it.
      const c = P.knot(n0.i + sign);
      const k = P.dot(c, a);
      D.place(a, [c[0] - a[0] * k, c[1] - a[1] * k, c[2] - a[2] * k], 0);
      P.line = [];
      for (let k = 0; k < P.L.n; k++) P.line.push(P.knot(n0.i + sign * k));
      P.base = 0;
      P.following = false;
      return { length: P.L.length };
    });
    const before = await state(page);
    let worstOff = 0;
    let firstOff = null;
    let wet = 0;
    let enemiesSeen = 0;
    let offConcrete = 0;
    let samples = 0;
    let travelled = 0;
    for (let t = 0; t < 150 && travelled < lap.length; t += 0.25) {
      const r = await page.evaluate(() => {
        const P = window.__pour;
        const D = window.__game.debug;
        const G = window.__game;
        const alive = !!D.skater() && G.state().alive;
        if (alive && !P.following) {
          D.follow({ line: P.line, closed: true, ahead: 5, speed: 6 });
          P.following = true;
        } else if (!alive && P.following) {
          P.base += D.followed()?.metres ?? 0;
          D.follow(null);
          P.following = false;
        }
        G.advance(0.25);
        const fl = P.following ? D.followed() : null;
        P.travelled = P.base + (fl?.metres ?? 0);
        P.off = fl?.off ?? 0;
        const w = P.w;
        const en = D.enemies();
        return {
          travelled: P.travelled,
          off: P.off,
          poured: w.nearPoured(D.dir(), 0),
          enemies: en.length,
          // (The wire rounds directions to 4 decimals: a walker on the waterline may read a few millimetres under.)
          speed: +(D.skater()?.speed ?? 0).toFixed(1),
          wet: en.filter((e) => w.groundRadius(e.dir) < w.waterRadius - 0.05).length,
        };
      });
      spent.set(page, (spent.get(page) ?? 0) + 250);
      samples++;
      travelled = r.travelled;
      worstOff = Math.max(worstOff, r.off);
      if (r.off > 4 && !firstOff) firstOff = { t: samples / 4, at: Math.round(travelled), off: +r.off.toFixed(1), speed: r.speed };
      wet = Math.max(wet, r.wet);
      enemiesSeen = Math.max(enemiesSeen, r.enemies);
      if (!r.poured) offConcrete++;
    }
    await debug(page, () => window.__game.debug.follow(null));
    s = await state(page);
    const bails = s.counts.bails - before.counts.bails;
    const lapLine = `${travelled.toFixed(0)} of ${lap.length.toFixed(0)} m in ${(samples / 4).toFixed(0)} s, ${bails} bails, at most ${worstOff.toFixed(1)} m off its centre line${firstOff ? ` (first over 4 m: ${JSON.stringify(firstOff)})` : ''}, off the concrete in ${offConcrete} of ${samples} samples`;
    if (travelled >= lap.length && bails === 0 && worstOff < 4 && offConcrete === 0) c.pass(`the autopilot rode a lap of the Loop: ${lapLine}`);
    else c.fail(`the lap of the Loop: ${lapLine}`);
    if (enemiesSeen > 0 && wet === 0) c.pass(`enemies on the move (up to ${enemiesSeen}), none ever in the sea`);
    else c.fail(`enemies: up to ${enemiesSeen}, up to ${wet} at once in the sea`);
    await shoot(page, 'game-poured-lap.png');

    // A fight on the city's open ground (`world.openGround`): its big plaza, or the entry with the largest clear circle on a
    // planet without one. Skate pieces may stand in it, so the rider stands on walkable ground 8 m or more off any spot (a piece is up to about 6 m long: a flip landed on one is a bail),
    // the centre or the nearest such point in the circle. Waves kill, orbs drop on dry ground (an orb is a direction:
    // the layer draws it on the ground), one is taken.
    await cityTools(page);
    const plaza = await page.evaluate(() => {
      const C = window.__city;
      const w = C.w;
      const list = w.openGround ?? [];
      if (!list.length) return null;
      const o = list.find((x) => x.kind === 'bigPlaza') ?? [...list].sort((a, b) => b.radius - a.radius)[0];
      const clear = (d) => w.walkable(d) && w.spots.every((sp) => C.metres(sp.dir, d) >= 8);
      const t0 = C.norm(C.cross(o.centre, Math.abs(o.centre[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const t1 = C.norm(C.cross(o.centre, t0));
      for (let i = 0; i < 2000; i++) {
        // Outward from the centre on a sunflower spiral, within the clear circle.
        const rr = Math.sqrt(i / 2000) * o.radius;
        const a = i * 2.39996;
        const t = C.norm(t0.map((x, k) => x * Math.cos(a) + t1[k] * Math.sin(a)));
        const d = C.step(o.centre, t, rr).d;
        if (!clear(d)) continue;
        window.__pour.plaza = d;
        window.__game.debug.place(d, null, 0);
        return { name: `the ${o.kind} of block ${o.block} (${Math.round(o.area)} m², a clear circle of ${o.radius.toFixed(1)} m; standing ${rr.toFixed(1)} m off its centre)` };
      }
      return { none: `no walkable point 8 m off the spots in the ${o.kind} of block ${o.block}` };
    });
    if (!plaza || plaza.none) c.fail(plaza?.none ?? 'the world lists no open ground (world.openGround is empty)');
    else {
      const f0 = await state(page);
      s = await plazaFight(page, (x) => x.counts.kills > f0.counts.kills && (x.orbs > 0 || x.counts.orbs > f0.counts.orbs), 90);
      await shoot(page, 'game-poured-plaza.png');
      const orbs = await page.evaluate(() => {
        const m = window.__game.debug.session();
        const w = window.__pour.w;
        return [...m.orbs.values()].map((o) => {
          const r = Math.hypot(o[1], o[2], o[3]);
          const d = [o[1] / r, o[2] / r, o[3] / r];
          return { land: w.isLand(d), poured: w.nearPoured(d, 0) };
        });
      });
      const odd = orbs.filter((o) => !o.land);
      // (Standing where they fall, the rider may take an orb as it drops: those count as dropped.)
      const takenHere = s.counts.orbs - f0.counts.orbs;
      const line = `${s.counts.kills - f0.counts.kills} kills, ${orbs.length} orbs down: ${orbs.filter((o) => o.poured).length} on concrete, ${odd.length} in the sea; ${takenHere} taken as they fell; ${s.fight.attacks} attacks, up to ${s.fight.enemies} enemies, the nearest ${s.fight.nearest.toFixed(1)} m, ${s.fight.dead} samples dead`;
      if (s.counts.kills > f0.counts.kills && orbs.length + takenHere > 0 && odd.length === 0) c.pass(`a fight on ${plaza.name}: ${line}`);
      else c.fail(`the fight on ${plaza.name}: ${line}`);
      if (s.offer) {
        await page.keyboard.press('Digit2');
        await tick(page, 300);
      }
      s = await takeOrb(page, 60);
      if (s.counts.orbs > f0.counts.orbs) c.pass(`orbs taken on the poured planet: ${s.counts.orbs - f0.counts.orbs} worth ${s.counts.orbPoints - f0.counts.orbPoints}`);
      else c.fail(`no orb taken in a minute (${s.orbs} on the ground)`);
      await debug(page, () => window.__game.debug.drive(null));
    }

    // Night on the Loop: on the knot farthest from the sun, facing along it.
    await page.evaluate(() => {
      const P = window.__pour;
      const D = window.__game.debug;
      const app = D.app;
      const sun = app.planet.uniforms.uSunDir.value.clone();
      app.planet.spin.updateWorldMatrix(true, false);
      const local = sun.transformDirection(app.planet.spin.matrixWorld.clone().invert()).normalize();
      let best = 0;
      let bd = 2;
      for (let i = 0; i < P.L.n; i++) {
        const k = P.knot(i);
        const x = k[0] * local.x + k[1] * local.y + k[2] * local.z;
        if (x < bd) {
          bd = x;
          best = i;
        }
      }
      const a = P.knot(best);
      const b = P.knot(best + 1);
      const t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const k = P.dot(t, a);
      const h = [t[0] - k * a[0], t[1] - k * a[1], t[2] - k * a[2]];
      const l = Math.hypot(...h);
      D.place(a, h.map((x) => x / l), 0);
    });
    await tick(page, 1500);
    const night = pixelStats(await shoot(page, 'game-poured-night.png'));
    if (night.colours >= 40) c.pass(`night on the Loop: ${night.colours} colours on screen`);
    else c.fail(`the night shot looks blank (${night.colours} colours)`);
    s = await state(page);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * Page-side helpers for a world with a city (`window.__city`), on the planet the board is on: geodesic steps, the
 * lots, and a street found from them. Nothing here knows where the city is or how many lots it has: a street is
 * searched for in front of the lots' fronts.
 */
const cityTools = (page) => page.evaluate(() => {
  const D = window.__game.debug;
  const w = D.skater().world.world;
  const R = w.radius;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  /** `metres` along the ground from `d` toward the tangent `t`: the new direction and the tangent carried there. */
  const step = (d, t, metres) => {
    const a = metres / R;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return { d: norm([d[0] * c + t[0] * s, d[1] * c + t[1] * s, d[2] * c + t[2] * s]), t: norm([t[0] * c - d[0] * s, t[1] * c - d[1] * s, t[2] * c - d[2] * s]) };
  };
  const metres = (a, b) => Math.acos(Math.min(1, dot(a, b))) * R;
  /** Free ground for a board: no lot within `margin` m, dry, poured. */
  const free = (d, margin = 1.5) => !w.lotAt(d, margin) && w.isLand(d);
  /** The round's street furniture (lamps, benches, trees...: solid): unit directions and footprint radii in metres. */
  const items = (D.game.match?.view?.dressing.drawn ?? []).flatMap((it) => [it.pos, ...(it.to ? [it.to] : [])].map((p) => ({ u: norm(p), r: Math.max(it.radius, 0.15) })));
  /** Ground for a ride's line: `free`, and no street furniture within `margin` m of its footprint either. */
  const clear = (d, margin = 1.5) => free(d, margin) && !items.some((it) => dot(d, it.u) > Math.cos((it.r + margin) / R));
  const kerbs = (D.skater().world.park.railList ?? []).filter((r) => r.kerb).flatMap((r) => r.pm.points.map((p) => norm([p.x, p.y, p.z])));
  /**
   * How near `d` is to things a board meets, metres: a building's lot (to 0.05 m, up to 8), a kerb (its rail's
   * nearest point) and street furniture (its footprint).
   */
  const gaps = (d) => {
    let lot = 8;
    if (w.lotAt(d, 0)) lot = 0;
    else if (w.lotAt(d, 8)) {
      let a = 0;
      for (let k = 0; k < 8; k++) {
        const m = (a + lot) / 2;
        if (w.lotAt(d, m)) lot = m;
        else a = m;
      }
    }
    let kerb = Infinity;
    for (const u of kerbs) kerb = Math.min(kerb, metres(d, u));
    let item = Infinity;
    for (const it of items) item = Math.min(item, metres(d, it.u) - it.r);
    return { lot, kerb, item };
  };
  /**
   * A street between fronts: from a lot's front out across the street, the free run's middle (at least 6 m of it,
   * with a lot across on the far side), and from there `length` m along the street both ways free of every lot, with
   * fronts on both sides. Lots are tried from the one nearest `near` outward; null if none of the first 200 gives one.
   */
  const street = (near, length = 20) => {
    const order = w.lots.map((l, i) => i).sort((i, j) => dot(w.lots[j].dir, near) - dot(w.lots[i].dir, near));
    for (const i of order.slice(0, 200)) {
      const lot = w.lots[i];
      const out = lot.front;
      // Out from the lot's middle past its front: the run of free ground, then the next lot.
      let first = -1;
      let last = -1;
      let across = null;
      let acrossAt = 0;
      for (let m = lot.depth / 2; m < lot.depth / 2 + 24; m += 0.5) {
        const p = step(lot.dir, out, m).d;
        const hit = w.lotAt(p, 0);
        if (hit && hit !== lot) {
          if (first >= 0) across = hit;
          acrossAt = m;
          break;
        }
        // Within a metre of a lot (the far kerb's pavement) is not the run, but the lot across may still come.
        if (!hit && free(p, 1)) {
          if (first < 0) first = m;
          last = m;
        }
      }
      if (!across || first < 0 || last - first < 6) continue;
      const mid = step(lot.dir, out, (first + last) / 2);
      const along = norm(cross(mid.d, mid.t));
      // Both ways along the street: free all the way, fronts on the way.
      let ok = true;
      const fronts = new Set([lot.id, across.id]);
      for (const sign of [1, -1]) {
        const t = along.map((x) => x * sign);
        for (let m = 0; m <= length && ok; m += 1) {
          const s = step(mid.d, t, m);
          if (!free(s.d, 2)) ok = false;
          const side = norm(cross(s.d, s.t));
          for (const k of [-1, 1]) {
            for (let o = 3; o < 14; o += 1) {
              const hit = w.lotAt(step(s.d, side.map((x) => x * k), o).d, 0);
              if (hit) {
                fronts.add(hit.id);
                break;
              }
            }
          }
        }
      }
      if (!ok || fronts.size < 4) continue;
      const a = step(mid.d, along.map((x) => -x), length);
      return { lot: lot.id, start: a.d, heading: along, mid: mid.d, end: step(mid.d, along, length).d, width: last - first, wall: acrossAt - lot.depth / 2, fronts: fronts.size, length: 2 * length, toLot: out.map((x) => -x) };
    }
    return null;
  };
  /** A tangent at `d` made of `a` metres along tangent `t1` and `b` along `t2` (small offsets: a step then a step). */
  const offset = (d, t1, a, t2, b) => {
    const s1 = step(d, t1, a);
    const k = dot(t2, s1.d);
    const t2b = norm(t2.map((x, i) => x - k * s1.d[i]));
    return step(s1.d, t2b, b).d;
  };
  /**
   * A street corner: a lot at a row's end with a street beside it as well as in front (measured: 6 to 20 m of free
   * ground off its side, then a lot across; the lots do not say which ends face streets). Three points: in the front
   * street before the lot, the junction past its corner (the side street's middle), and down the side street beside
   * it. All clear of lots and street furniture by 1.5 m (the ways between them by 1.2 m).
   */
  const corner = (near) => {
    const order = w.lots.map((l, i) => i).sort((i, j) => dot(w.lots[j].dir, near) - dot(w.lots[i].dir, near));
    for (const i of order.slice(0, 300)) {
      const lot = w.lots[i];
      const right = norm(cross(lot.front.map((x) => -x), lot.dir));
      for (const k of [0, 1]) {
        if (lot.sides[k] === 'joined') continue;
        const side = k === 1 ? right : right.map((x) => -x);
        let gap = 0;
        for (let m = lot.width / 2 + 0.2; m < lot.width / 2 + 20; m += 0.25) {
          if (w.lotAt(step(lot.dir, side, m).d, 0)) break;
          gap = m - lot.width / 2;
        }
        if (gap < 6 || gap > 19.5) continue;
        const half = lot.width / 2 + gap / 2;
        const out = lot.depth / 2 + 4;
        const a = offset(lot.dir, lot.front, out, side, -(lot.width / 2 + 14));
        const b = offset(lot.dir, lot.front, out, side, half);
        const c = offset(lot.dir, side, half, lot.front, -lot.depth / 2);
        const pts = [a, b, c];
        if (!pts.every((p) => clear(p, 1.5))) continue;
        // The ways between them free too.
        let ok = true;
        for (const [p, q] of [[a, b], [b, c]]) {
          const n = Math.ceil(metres(p, q));
          for (let m = 0; m <= n && ok; m++) {
            const t = m / n;
            if (!clear(norm(p.map((x, i) => x * (1 - t) + q[i] * t)), 1.2)) ok = false;
          }
        }
        if (ok) return { lot: lot.id, points: pts };
      }
    }
    return null;
  };
  /**
   * A square: paved open ground with no lot within 12 m, in town (a lot within 30 m), the nearest to `near`; and a way
   * onto it from a street: a start 26 m out whose line to the square is clear (of lots and street furniture by 1.5 m),
   * with a lot within 8 m of the start.
   */
  const square = (near) => {
    let best = null;
    let bd = -2;
    for (let i = 0; i < 6000; i++) {
      // Points round `near`, out to 200 m, on a sunflower spiral.
      const rr = Math.sqrt(i / 6000) * 200;
      const a = i * 2.39996;
      const t0 = norm(cross(near, Math.abs(near[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const t1 = norm(cross(near, t0));
      const t = norm(t0.map((x, k) => x * Math.cos(a) + t1[k] * Math.sin(a)));
      const d = step(near, t, rr).d;
      if (!w.isLand(d) || !w.nearPoured(d, 0) || w.lotAt(d, 12) || !w.lotAt(d, 30)) continue;
      const x = dot(d, near);
      if (x <= bd) continue;
      // A way in.
      const tt = norm(cross(d, Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const tu = norm(cross(d, tt));
      for (let j = 0; j < 24; j++) {
        const b = (j / 24) * Math.PI * 2;
        const dirOut = norm(tt.map((v, k) => v * Math.cos(b) + tu[k] * Math.sin(b)));
        let open = true;
        for (let m = 0; m <= 26 && open; m++) if (!clear(step(d, dirOut, m).d, 1.5)) open = false;
        const start = step(d, dirOut, 26).d;
        if (open && w.lotAt(start, 8)) {
          best = { centre: d, start, heading: step(d, dirOut, 26).t.map((v) => -v) };
          bd = x;
          break;
        }
      }
    }
    return best;
  };
  /**
   * The camera now, against the buildings: whether it stands inside one (below its roof, within 0.2 m of its
   * footprint) and whether one stands between it and the rider (1.3 m over the board as the camera saw it that
   * frame: `street.target`), walked every 0.25 m.
   */
  const camera = () => {
    const D = window.__game.debug;
    const view = D.game.match?.view;
    if (!view) return null;
    const g = view.buildings.group;
    g.updateWorldMatrix(true, false);
    const inv = g.matrixWorld.clone().invert();
    const cam = D.app.camera.position.clone().applyMatrix4(inv);
    const target = [view.street.target.x, view.street.target.y, view.street.target.z];
    const heights = view.street.heights;
    const inside = (p, margin) => {
      const r = Math.hypot(p[0], p[1], p[2]);
      const u = [p[0] / r, p[1] / r, p[2] / r];
      const lot = w.lotAt(u, margin);
      if (!lot) return false;
      return r - lot.level < (heights.get(lot.id) ?? lot.storeys * 3);
    };
    const c = [cam.x, cam.y, cam.z];
    const len = Math.hypot(c[0] - target[0], c[1] - target[1], c[2] - target[2]);
    let blocked = false;
    for (let m = 0.25; m < len && !blocked; m += 0.25) {
      const t = m / len;
      if (inside(target.map((x, i) => x + (c[i] - x) * t), 0)) blocked = true;
    }
    return { inside: inside(c, 0.2), blocked, metres: len, pulled: view.street.pulled };
  };
  window.__city = { w, R, dot, step, metres, free, street, norm, cross, offset, corner, square, camera, gaps };
  return { lots: w.lots.length, radius: R };
});

/** Polls on the fixed clock every 50 ms for `ms`, recording each sample of `probe` (page-side); the samples. `shot`: a screenshot at `shot.ms`. */
async function sampleWhile(page, ms, probe, shot = null) {
  const out = [];
  for (let t = 0; t < ms; t += 50) {
    if (shot && t === shot.ms) await shoot(page, shot.name);
    out.push(await page.evaluate(probe));
    await tick(page, 50);
  }
  return out;
}

/**
 * Rides through `points` (unit directions) on the fixed clock: spawned on the first facing the second (the game's own
 * spawn, `Match.respawnAt`: a fresh board and rider, the street camera from no pull, the frame's tick count from a
 * tick, so nothing of an earlier ride on the page comes along) and sent off at `o.speed` m/s (default 5), pushing at
 * each next point in turn (the next once within `reach` m), stopped at the last. `o.shift`: the start moved that many
 * metres on along the first leg (`rideMargin`). Every 50 ms: the camera against the buildings (`__city.camera`), on a lot or
 * not, how near a building, a kerb and street furniture (`__city.gaps`), the bails. `shot`: a screenshot when the ride
 * reaches point `shot.at` (plus `shot.after` ms). Up to `ms`; the samples, and whether it got to the end.
 */
async function rideThrough(page, points, ms, shot = null, reach = 3, o = {}) {
  await debug(page, ([pts, reach, o]) => {
    const P = window.__city;
    const D = window.__game.debug;
    const along = P.norm(P.cross(P.cross(pts[0], pts[1]), pts[0]));
    const s = P.step(pts[0], along, o.shift ?? 0);
    P.route = { pts, i: 1, done: false, reachedAt: {}, reach };
    D.game.match.respawnAt(s.d, s.t);
    const ch = D.skater().rig.board.chassis;
    ch.setLinearVelocity(ch.linearVelocity.clone().set(0, 0, o.speed ?? 5));
  }, [points, reach, o]);
  const out = [];
  let shotAt = null;
  for (let t = 0; t < ms; t += 50) {
    const x = await page.evaluate((drawn) => {
      const P = window.__city;
      const D = window.__game.debug;
      const r = P.route;
      const d = D.dir();
      if (!r.done) {
        while (r.i < r.pts.length && P.metres(d, r.pts[r.i]) < r.reach) {
          r.reachedAt[r.i] = true;
          r.i++;
        }
        if (r.i >= r.pts.length) {
          r.done = true;
          D.drive(null);
          D.place(d, D.heading(), 0);
        } else D.drive(r.pts[r.i]);
      }
      const s = window.__game.state();
      // The camera is judged only once a frame of this ride has been drawn: the first sample comes straight after the
      // spawn, before any, and the camera then still stands where the last frame (another ride's) put it.
      return { d, i: r.i, done: r.done, onLot: !!P.w.lotAt(d, 0), cam: drawn ? P.camera() : null, gaps: P.gaps(d), slam: s.bailsBy?.slam ?? 0, bails: s.counts.bails };
    }, t > 0);
    out.push(x);
    if (shot && shotAt === null && x.i > shot.at) shotAt = t + (shot.after ?? 0);
    if (shot && shotAt !== null && t >= shotAt && !shot.taken) {
      await shoot(page, shot.name);
      shot.taken = true;
    }
    if (x.done) break;
    await tick(page, 50);
  }
  return out;
}

/**
 * A ride's margin: the same ride sent off at 4 and at 6 m/s, and with its start 0.5 m back and on along the first leg.
 * Each must pass as the ride itself does; a ride that passes only as drawn is one tick of push timing from a bail.
 */
async function rideMargin(page, points, ms, reach) {
  const out = [];
  for (const o of [{ speed: 4 }, { speed: 6 }, { shift: -0.5 }, { shift: 0.5 }]) {
    await tick(page, 1000);
    const b = await state(page);
    const r = rideLine(await rideThrough(page, points, ms, null, reach, o), b);
    out.push({ name: o.speed ? `from ${o.speed} m/s` : `the start ${o.shift > 0 ? 'on' : 'back'} 0.5 m`, ...r });
  }
  return { ok: out.every((x) => x.ok), text: out.map((x) => `${x.name}: ${x.text}`).join('; ') };
}

/** A ride's samples in a line: how it went, the camera's worst, bails. */
function rideLine(samples, before) {
  const last = samples[samples.length - 1];
  const inside = samples.filter((x) => x.cam?.inside).length;
  const blocked = samples.filter((x) => x.cam?.blocked).length;
  const pulled = samples.filter((x) => (x.cam?.pulled ?? 0) > 0.05);
  const most = Math.max(0, ...samples.map((x) => x.cam?.pulled ?? 0));
  const near = (k) => Math.min(...samples.map((x) => x.gaps?.[k] ?? Infinity)).toFixed(2);
  return {
    ok: last.done && last.bails === before.counts.bails && inside === 0 && blocked === 0 && !samples.some((x) => x.onLot),
    text: `${last.done ? 'to the end' : `stopped short at point ${last.i}`} in ${(samples.length * 0.05).toFixed(1)} s, ${last.bails - before.counts.bails} bails; the camera: inside a building ${inside} and a building between it and you ${blocked} of ${samples.length} samples, pulled in on ${pulled.length} (at most ${most.toFixed(1)} m); the board's nearest to a building ${near('lot')}, a kerb ${near('kerb')}, street furniture ${near('item')} m`,
  };
}

/**
 * The city (?terraform=1, ?calm: nobody but the city in the way; the in-page room, on the fixed clock):
 * - the title's planet shows its city: as many buildings as the world has lots;
 * - the round: as many buildings as lots, and they are solid (a wall met at speed is a slam, and the board never gets
 *   inside a footprint); a street between fronts ridden from end to end with no slam;
 * - the grind rule: the room pays a grind its first 8 s, whether it lasted 8, 12 or 40 s, and a 40 s grind banks.
 * Nothing here depends on where the city is or how many lots it has: the street is searched for in front of the lots.
 */
async function city(browser, base) {
  const label = 'game-city';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=1234&solo&calm&terraform=1&quality=medium&name=City`, label, DESKTOP);
  try {
    if (!(await waitFor(page, () => window.__game?.state().phase === 'title', null, 90000))) return c.fail('never reached the title');
    let s = await state(page);
    const title = s.city;
    if (title && title.on === 'title' && title.lots > 0 && title.buildings === title.lots) {
      c.pass(`the title's planet shows its city: ${title.buildings} buildings on ${title.lots} lots, ${title.triangles} triangles, built in ${title.ms.total} ms (designs ${title.ms.design}, meshing ${title.ms.mesh})`);
    } else c.fail(`the title's city: ${JSON.stringify(title)}`);
    // The title's ground is built whole before the title shows (TitleCity, buildTitleGround): the first frame that drew
    // any of its meshes drew every one of them, and 1.5 s on it has neither more meshes nor more triangles.
    const g0 = s.titleGround;
    await page.waitForTimeout(1500);
    await shoot(page, 'game-city-title.png');
    const g = (await state(page)).titleGround;
    if (g0 && g && g.meshes > 0 && g.triangles > 0 && g.firstFrame >= 0 && g.drawn === g.meshes && g.meshes === g0.meshes && g.triangles === g0.triangles) {
      c.pass(`the title's ground whole on its first frame: ${g.drawn} of ${g.meshes} meshes drawn on frame ${g.firstFrame}, ${g.triangles} triangles, the same 1.5 s on; built in ${Math.round(g.ms.ground)} ms (city ${Math.round(g.ms.city)}, landforms ${Math.round(g.ms.landforms)}, paint ${Math.round(g.ms.paint)}), buildings ${Math.round(g.ms.buildings)} ms; boot() to the title ${s.boot.title - s.boot.start} ms`);
    } else c.fail(`the title's ground: at the title ${JSON.stringify(g0)}, 1.5 s on ${JSON.stringify(g)}`);

    await page.click('.sp-play');
    s = await waitPlaying(page, 90000);
    if (!s) return c.fail(`never played (${JSON.stringify(await state(page)).slice(0, 400)})`);
    await fixedClock(page);
    const b = s.buildMs;
    if (s.city.on === 'round' && s.city.lots > 0 && s.city.buildings === s.city.lots && s.city.prebaked) {
      c.pass(`the round's planet: ${s.city.buildings} buildings on ${s.city.lots} lots (${s.city.triangles} triangles); the load: world ${b.world}, buildings baked ahead ${b.bake}, physics ${b.planet}, dressing ${b.dressing}, buildings ${b.buildings} (GPU objects and colliders), skater ${b.skater} ms`);
    } else c.fail(`the round's city: ${JSON.stringify(s.city)}, load ${JSON.stringify(b)}`);
    const titleGone = await debug(page, () => !window.__game.debug.game.titleCity || !window.__game.debug.game.titleCity.group.parent);
    if (!titleGone) c.fail("the title's city is still on the planet in the round");

    // A street between fronts, near where the board is.
    await cityTools(page);
    const st = await debug(page, () => window.__city.street(window.__game.debug.dir()));
    if (!st) return c.fail('no street with fronts on both sides found in front of the first 200 lots');
    // Ridden from one end on, pushing, steered as a rider would: 6 m ahead, at the middle of the free ground across
    // the street there (so a street that bends is followed), until it has gone the street's 40 m (then it stops), or 6 s.
    let before = await state(page);
    await debug(page, (x) => {
      window.__city.ride = { start: x.start, done: false };
      return window.__game.debug.place(x.start, x.heading, 6);
    }, st);
    const ride = await sampleWhile(page, 6000, () => {
      const P = window.__city;
      const D = window.__game.debug;
      const d = D.dir();
      if (P.ride.done || P.metres(P.ride.start, d) >= 40) {
        if (!P.ride.done) {
          D.drive(null);
          D.place(d, D.heading(), 0);
        }
        P.ride.done = true;
        const s = window.__game.state();
        return { d, onLot: false, slam: s.bailsBy?.slam ?? 0, bails: s.counts.bails, by: s.bailsBy, done: true };
      }
      const h = D.heading();
      const ahead = P.step(d, h, 6);
      const side = P.norm(P.cross(ahead.d, ahead.t));
      let lo = null;
      let hi = null;
      for (let o = -6; o <= 6; o += 0.25) {
        if (!P.free(P.step(ahead.d, side, o).d, 1.5)) continue;
        if (lo === null) lo = o;
        hi = o;
      }
      D.drive(lo === null ? ahead.d : P.step(ahead.d, side, (lo + hi) / 2).d);
      const s = window.__game.state();
      return { d, cam: P.camera(), onLot: !!P.w.lotAt(d, 0), nearLot: !!P.w.lotAt(d, 1.5), slam: s.bailsBy?.slam ?? 0, bails: s.counts.bails, by: s.bailsBy, ground: P.w.groundRadius(d) - P.R, poured: P.w.nearPoured(d, 0) };
    }, { ms: 2000, name: 'game-city-street.png' });
    await debug(page, () => window.__game.debug.drive(null));
    s = await state(page);
    let rode = 0;
    for (let i = 1; i < ride.length; i++) rode += await debug(page, (x) => window.__city.metres(x.a, x.b), { a: ride[i - 1].d, b: ride[i].d });
    const firstBail = ride.findIndex((x) => x.bails > before.counts.bails);
    const slams = (s.bailsBy.slam ?? 0) - (before.bailsBy.slam ?? 0);
    const bails = s.counts.bails - before.counts.bails;
    const camBad = ride.filter((x) => x.cam && (x.cam.inside || x.cam.blocked)).length;
    if (camBad) c.fail(`the camera in the street: inside a building or one in the way on ${camBad} of ${ride.length} samples`);
    if (slams === 0 && bails === 0 && rode > 35 && ride.some((x) => x.done) && !ride.some((x) => x.onLot)) {
      c.pass(`a street ${st.wall.toFixed(1)} m front to front (${st.width.toFixed(1)} m clear of the pavements) between ${st.fronts} fronts, ridden ${rode.toFixed(0)} m to its end (${(ride.findIndex((x) => x.done) * 0.05).toFixed(1)} s): no slam, no bail, never on a lot`);
    } else c.fail(`the street ride: ${rode.toFixed(1)} m, ${slams} slams, ${bails} bails (the first at ${(firstBail * 0.05).toFixed(2)} s: ${JSON.stringify(ride[firstBail] ?? null)}), on a lot ${ride.filter((x) => x.onLot).length} of ${ride.length} samples (street ${JSON.stringify({ width: st.width, fronts: st.fronts, lot: st.lot })})`);

    // A wall met at speed: from the street's middle straight at the lot's front, pushing.
    await tick(page, 1000);
    before = await state(page);
    await debug(page, (x) => {
      const D = window.__game.debug;
      const lot = window.__city.w.lots.find((l) => l.id === x.lot);
      D.place(x.mid, x.toLot, 8);
      D.drive(lot.dir);
    }, st);
    const hit = await sampleWhile(page, 3000, () => {
      const P = window.__city;
      const d = window.__game.debug.dir();
      const s = window.__game.state();
      return { slam: s.bailsBy?.slam ?? 0, near: !!P.w.lotAt(d, 1.5), inside: !!P.w.lotAt(d, -0.5) };
    });
    await debug(page, () => window.__game.debug.drive(null));
    const at = hit.findIndex((x) => x.slam > (before.bailsBy.slam ?? 0));
    if (at >= 0 && hit[at].near && !hit.some((x) => x.inside)) c.pass(`a wall met at 8 m/s is a slam, ${(at * 0.05).toFixed(2)} s after the push, at the wall; the board never got inside the footprint`);
    else c.fail(`the wall: slam at sample ${at} (${at >= 0 ? JSON.stringify(hit[at]) : 'none'}), inside a footprint ${hit.filter((x) => x.inside).length} times`);
    await tick(page, 2500);

    // The chase camera among the buildings (StreetCamera: it pulls in before a wall). Round a corner at a junction, and
    // out of a street onto a square: never inside a building, never one between it and you.
    // Searched from the street's middle, not from wherever the wall left the board: the same corner and square every run.
    const here = st.mid;
    const turn = await debug(page, (d) => window.__city.corner(d), here);
    if (!turn) c.fail('no street corner found by the first 300 lots');
    else {
      before = await state(page);
      const ride = await rideThrough(page, turn.points, 12000, { at: 1, after: 300, name: 'game-city-junction.png' }, 5);
      const r = rideLine(ride, before);
      if (r.ok) c.pass(`round a street corner (lot ${turn.lot}) at a junction: ${r.text}`);
      else {
        // Where it got to: the nearest it came to each point, and where it ended, metres off the last.
        const R = await debug(page, () => window.__city.R);
        const m = (p, q) => Math.acos(Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])) * R;
        const nearest = turn.points.map((p) => Math.min(...ride.map((x) => m(x.d, p))).toFixed(1));
        c.fail(`the corner (lot ${turn.lot}, legs ${m(turn.points[0], turn.points[1]).toFixed(1)} and ${m(turn.points[1], turn.points[2]).toFixed(1)} m): ${r.text}; nearest to each point ${nearest.join(', ')} m, ended ${m(ride[ride.length - 1].d, turn.points[2]).toFixed(1)} m off the last`);
      }
      // A ride from a spawn on the fixed clock is the same ride whatever came before it on the page: the corner again,
      // after the first, must say the same line to the last digit (a difference is something off the clock).
      await tick(page, 1000);
      const before2 = await state(page);
      const r2 = rideLine(await rideThrough(page, turn.points, 12000, null, 5), before2);
      if (r2.text === r.text) c.pass('the corner ridden again from a spawn: the same ride, to the last digit');
      else c.fail(`the corner ridden again from a spawn is another ride: first "${r.text}", again "${r2.text}"`);
      const mc = await rideMargin(page, turn.points, 12000, 5);
      if (mc.ok) c.pass(`the corner with room to spare: ${mc.text}`);
      else c.fail(`the corner without room to spare: ${mc.text}`);
    }
    await tick(page, 1000);
    const sq = await debug(page, (d) => window.__city.square(d), here);
    if (!sq) c.fail('no square (open paved ground 12 m from any lot, in town) within 200 m');
    else {
      before = await state(page);
      const ride = await rideThrough(page, [sq.start, sq.centre], 10000, { at: 0, after: 2600, name: 'game-city-square.png' });
      const r = rideLine(ride, before);
      if (r.ok) c.pass(`out of a street onto a square: ${r.text}`);
      else c.fail(`onto the square: ${r.text}`);
      const mq = await rideMargin(page, [sq.start, sq.centre], 10000, 3);
      if (mq.ok) c.pass(`onto the square with room to spare: ${mq.text}`);
      else c.fail(`onto the square without room to spare: ${mq.text}`);
    }
    await tick(page, 1000);

    // The grind rule, through this match's tracker and the room: a 50-50 that lasted 8, 12 and 40 s (the tracker reports
    // 12 s at most: the board itself is made to leave the line then, below), each run in one go on a board standing on a rail, then the link window: the room pays the same for all three.
    const paid = [];
    for (const seconds of [8, 12, 40]) {
      // Standing still in the street's middle (not by a kerb, whose rail the board could be grinding for real). The room
      // takes no combo that lasted longer than the time since your last bank ('too fast'): let that much pass.
      await debug(page, (x) => window.__game.debug.place(x.mid, null, 0), st);
      await tick(page, (seconds + 1) * 1000);
      before = await state(page);
      const live = await debug(page, (secs) => {
        const t = window.__game.debug.tracker();
        const already = t.tricks.length;
        const dt = 1 / 60;
        const board = { heading: 0, state: { isGrinding: true, anyProbeGrounded: true, airborne: false } };
        t.step(dt, board, [{ type: 'grindStart', style: '50-50' }]);
        for (let x = dt; x < secs; x += dt) t.step(dt, board, []);
        const reported = t.tricks[t.tricks.length - 1]?.seconds ?? null;
        const ground = { heading: 0, state: { isGrinding: false, anyProbeGrounded: true, airborne: false } };
        t.step(dt, ground, [{ type: 'grindEnd', seconds: secs, jumped: false }]);
        const atEnd = t.tricks[t.tricks.length - 1]?.seconds ?? null;
        // The link window runs out on the ground: the bank.
        for (let x = 0; x < 3; x += dt) t.step(dt, ground, []);
        return { already, reported, atEnd };
      }, seconds);
      const after = await until(page, (x) => x.counts.roomPaid > before.counts.roomPaid || x.counts.banks > before.counts.banks + 1, 3000);
      await tick(page, 500);
      s = await state(page);
      paid.push({ seconds, ...live, banks: s.counts.banks - before.counts.banks, paid: s.counts.roomPaid - before.counts.roomPaid, ok: !!after });
    }
    const [p8, p12, p40] = paid;
    if (paid.every((x) => x.already === 0) && p8.paid > 0 && p12.paid === p8.paid && p40.paid === p8.paid && p40.banks === 1 && p40.reported <= 12 && p40.atEnd <= 12) {
      c.pass(`a grind is paid its first 8 s: the room paid ${p8.paid} for 8 s, ${p12.paid} for 12 s and ${p40.paid} for 40 s (it banked; the tracker reported ${p40.reported.toFixed(1)} s live and ${p40.atEnd} s at its end)`);
    } else c.fail(`the grind rule: ${JSON.stringify(paid)}`);
    // A grind lasts 12 s at most (GRIND_MAX_SECONDS), for real: the board dropped 0.5 m onto a closed kerb (a straight
    // stretch of the nearest kerb round a block) along it at 5 m/s and left alone. At 12 s the line lets go: the board
    // pops off (grindEnd jumped, no ollie), lands rolling with no bail, and the combo banks a link window after the
    // landing, paid by the room. Dropped on again, it grinds again.
    const cap = await debug(page, () => {
      const D = window.__game.debug;
      const m = D.game.match, sk = D.skater(), park = sk.world.park, tr = m.tracker;
      const here = sk.boardPM;
      let best = null;
      for (const r of park.railList) {
        if (!r.closed || !r.kerb) continue;
        const p = r.pm.points;
        const j = Math.max(2, Math.ceil(2 / (r.length / p.length)));
        for (let k = j; k + j < p.length; k++) {
          const a = p[k].clone().sub(p[k - j]), b = p[k + j].clone().sub(p[k]);
          if (a.angleTo(b) > 0.06) continue;
          const d = (p[k].x - here[0]) ** 2 + (p[k].y - here[1]) ** 2 + (p[k].z - here[2]) ** 2;
          if (!best || d < best.d) best = { d, r, k, j };
        }
      }
      if (!best) return null;
      const { r, k, j } = best;
      const q = r.pm.points[k], dir = q.clone().normalize(), tan = r.pm.points[k + j].clone().sub(q);
      tan.addScaledVector(dir, -tan.dot(dir)).normalize();
      const C = (window.__grindCap = { log: [], banks: [], bails: [], drop: { pm: dir.clone().multiplyScalar(q.length() + 0.5).toArray(), heading: tan.toArray() } });
      const tick = sk.tick;
      const onBank = tr.onBank, onBail = tr.onBail;
      C.restore = () => { delete sk.tick; tr.onBank = onBank; tr.onBail = onBail; };
      sk.tick = () => {
        const ev = tick.call(sk);
        for (const e of ev) if (['grindStart', 'grindEnd', 'land', 'ollie'].includes(e.type)) C.log.push({ t: sk.time - C.t0, type: e.type, seconds: e.seconds, jumped: e.jumped, rail: e.type === 'grindStart' ? e.rail : undefined });
        return ev;
      };
      tr.onBank = (t) => { C.banks.push({ t: sk.time - C.t0, tricks: t.map((x) => ({ id: x.id, seconds: x.seconds })) }); onBank?.(t); };
      tr.onBail = (why, lost) => { C.bails.push({ t: sk.time - C.t0, why }); onBail?.(why, lost); };
      sk.placeAt(C.drop.pm, C.drop.heading, 5);
      m.session.bail(true);
      C.t0 = sk.time;
      return { rail: r.name, metres: Math.round(r.length) };
    });
    if (!cap) c.fail('the grind cap: no closed kerb near the street');
    else {
      before = await state(page);
      await tick(page, 13000);
      await shoot(page, 'game-grind-cap-13s.png');
      await tick(page, 3500);
      s = await state(page);
      const run = await debug(page, () => {
        const C = window.__grindCap;
        const D = window.__game.debug, sk = D.skater();
        // Dropped on again: grinds again.
        C.again = C.log.length;
        sk.placeAt(C.drop.pm, C.drop.heading, 3);
        D.game.match.session.bail(true);
        return { log: C.log.slice(), banks: C.banks.slice(), bails: C.bails.slice() };
      });
      await tick(page, 1500);
      const again = await debug(page, () => {
        const C = window.__grindCap;
        const out = { grinding: window.__game.debug.skater().grinding, log: C.log.slice(C.again) };
        C.restore();
        return out;
      });
      const r2 = (x) => Math.round(x * 100) / 100;
      const start = run.log.find((e) => e.type === 'grindStart');
      const end = run.log.find((e) => e.type === 'grindEnd');
      const landing = end && run.log.find((e) => e.type === 'land' && e.t > end.t);
      const bank = run.banks[0];
      const text = `${cap.rail} (${cap.metres} m round): grind from ${start ? r2(start.t) : '-'} s, ended ${end ? `${r2(end.seconds)} s in${end.jumped ? ', a pop' : ''} at ${r2(end.t)} s` : 'never'}, landed ${landing ? r2(landing.t) : 'never'} s, banked ${bank ? `${bank.tricks.map((x) => `${x.id} ${r2(x.seconds)} s`).join(', ')} at ${r2(bank.t)} s` : 'never'}, the room paid ${s.counts.roomPaid - before.counts.roomPaid}; after the pop ${end ? run.log.filter((e) => e.t > end.t).map((e) => `${e.type}${e.rail ? ' ' + e.rail : ''}@${r2(e.t)}`).join(' ') || 'nothing' : '-'}; ollies ${run.log.filter((e) => e.type === 'ollie').length}, bails ${run.bails.length ? JSON.stringify(run.bails) : 'none'}; dropped on again: ${again.grinding ? 'grinding' : 'not grinding'}`;
      const ok =
        start && end && end.jumped && end.seconds >= 11.9 && end.seconds <= 12.2 && end.t - start.t <= 12.2 && landing && landing.t - end.t < 2 &&
        !run.log.some((e) => e.type === 'grindStart' && e.t > end.t) && bank && bank.tricks.length === 1 && Math.abs(bank.tricks[0].seconds - 12) < 0.05 && Math.abs(bank.t - landing.t - 1.6) < 0.15 &&
        s.counts.roomPaid > before.counts.roomPaid && run.bails.length === 0 && !run.log.some((e) => e.type === 'ollie') &&
        again.grinding && again.log.some((e) => e.type === 'grindStart');
      (ok ? c.pass : c.fail)(`a grind lasts 12 s at most, for real: ${text}`);
    }
    // Night in a street: the street nearest the point farthest from the sun, facing along it.
    const dark = await page.evaluate(() => {
      const P = window.__city;
      const D = window.__game.debug;
      const app = D.app;
      const sun = app.planet.uniforms.uSunDir.value.clone();
      app.planet.spin.updateWorldMatrix(true, false);
      const local = sun.transformDirection(app.planet.spin.matrixWorld.clone().invert()).normalize();
      const st = P.street([-local.x, -local.y, -local.z]);
      if (!st) return null;
      D.drive(null);
      D.place(st.mid, st.heading, 0);
      return { sunDot: P.dot(st.mid, [local.x, local.y, local.z]) };
    });
    if (!dark) c.fail('no street for the night shot');
    else {
      await tick(page, 1500);
      const night = pixelStats(await shoot(page, 'game-city-night.png'));
      const cam = await debug(page, () => window.__city.camera());
      if (night.colours >= 40 && !cam.inside && !cam.blocked) c.pass(`night in a street (the sun ${(Math.acos(dark.sunDot) * 57.3).toFixed(0)}° round the planet): ${night.colours} colours on screen, the camera clear`);
      else c.fail(`the night street: ${night.colours} colours, camera ${JSON.stringify(cam)}`);
    }

    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * The chase camera and the street furniture (StreetCamera with the dressing's FurnitureSight; ?terraform=1, ?calm, seed
 * 18, on the fixed clock): the ride into the middle plaza toward the landmark that put a tree's crown in front of the
 * camera in a play-test (and the camera in the crown), ridden twice from the same standstill: with the furniture left
 * out of the camera (`street.furniture = false`, the camera as it was) the crown must still come between, or the ride
 * no longer tests anything; with it, every frame the rider's chest (`street.target`) is in sight past everything but
 * thin poles and trunks, the camera stands in nothing, and the camera's move for the furniture changes by at most
 * 0.3 m in a frame (no visible jump). A screenshot where the second ride ends.
 */
async function cityFurniture(browser, base) {
  const label = 'game-city-furniture';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=18&solo&calm&terraform=1&quality=medium&autoplay&name=Furniture`, label, DESKTOP);
  try {
    if (!(await waitPlaying(page, 180000))) return c.fail('never got to play');
    await fixedClock(page);
    await debug(page, () => {
      const G = window.__game;
      const D = G.debug;
      const view = D.game.match.view;
      const st = view.street;
      const w = view.world;
      const sight = st.sight;
      const R = w.radius;
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
      const tangent = (d, v) => { const k = dot(d, v); return norm([v[0] - d[0] * k, v[1] - d[1] * k, v[2] - d[2] * k]); };
      const move = (d, t, m) => { const b = m / R; return norm([0, 1, 2].map((k) => d[k] * Math.cos(b) + t[k] * Math.sin(b))); };
      // Toward the landmark from the side 240° round from the sun (as the play-test rode it).
      const app = D.app;
      app.planet.spin.updateWorldMatrix(true, false);
      const l = app.planet.uniforms.uSunDir.value.clone().transformDirection(app.planet.spin.matrixWorld.clone().invert());
      const lmId = w.city?.landmarks?.[0] ?? w.city?.landmark;
      const lm = w.lots.find((x) => x.id === lmId) ?? w.lots.find((x) => x.use === 'landmark');
      const centre = lm ? lm.dir : w.openGround.find((o) => o.kind === 'middle').centre;
      const t0 = tangent(centre, [l.x, l.y, l.z]);
      const side = norm([centre[1] * t0[2] - centre[2] * t0[1], centre[2] * t0[0] - centre[0] * t0[2], centre[0] * t0[1] - centre[1] * t0[0]]);
      const a = (2 / 3) * Math.PI * 2;
      const t = norm(t0.map((x, k) => x * Math.cos(a) + side[k] * Math.sin(a)));
      const line = [30, 24, 18, 13].map((m) => move(centre, t, m));
      const near = new Int32Array(512);
      const hit = { enter: -1, distance: 0, at: 0, over: -1, leave: -1, startInside: false, endInside: false };
      const inv = new st.target.constructor();
      window.__furniture = (furniture) => {
        st.furniture = furniture;
        D.follow(null);
        D.place(line[0], tangent(line[0], line[1]), 0);
        G.advance(1);
        st.reset();
        D.place(line[0], tangent(line[0], line[1]), 4);
        G.advance(0.02);
        D.follow({ line, closed: false, ahead: 5, speed: 5 });
        const out = { frames: 0, hidden: 0, inside: 0, by: {}, step: 0, worst: -1, worstFrame: 0, snaps0: st.furnitureSnaps, lifted: 0, pulled: 0 };
        const m = D.app.camera.matrixWorld.clone();
        const prev = new st.target.constructor();
        const corr = new st.target.constructor();
        const placed = new st.target.constructor();
        const orig = st.apply;
        let have = false;
        st.apply = function (camera, toScene, boardPM, dt) {
          m.copy(toScene).invert();
          placed.copy(camera.position).applyMatrix4(m);
          orig.call(this, camera, toScene, boardPM, dt);
          inv.copy(camera.position).applyMatrix4(m);
          corr.subVectors(inv, placed);
          if (have) out.step = Math.max(out.step, corr.distanceTo(prev));
          prev.copy(corr);
          have = true;
          out.lifted = Math.max(out.lifted, Math.abs(st.lifted));
          out.pulled = Math.max(out.pulled, st.furniturePulled);
          const T = st.target;
          const n = sight.near(T.x, T.y, T.z, inv.x, inv.y, inv.z, 0.2, near);
          let worst = 0;
          let hidden = false;
          let inside = false;
          for (let k = 0; k < n; k++) {
            const i = near[k];
            sight.test(i, T.x, T.y, T.z, inv.x, inv.y, inv.z, 0, hit);
            if (hit.startInside) continue;
            const kind = sight.kind(i) + (sight.partOf(i) === 'body' ? '' : ':' + sight.partOf(i));
            if (hit.endInside) {
              inside = true;
              out.by[kind] = (out.by[kind] ?? 0) + 1;
            } else if (hit.enter > 0 && !sight.thin[i]) {
              hidden = true;
              out.by[kind] = (out.by[kind] ?? 0) + 1;
              worst = Math.max(worst, sight.width(i) / Math.max(0.05, (1 - hit.enter) * T.distanceTo(inv)));
            }
          }
          if (hidden) out.hidden++;
          if (inside) out.inside++;
          if (worst > out.worst) {
            out.worst = worst;
            out.worstFrame = out.frames;
          }
          out.frames++;
        };
        for (let i = 0; i < 200; i++) G.advance(0.02);
        st.apply = orig;
        D.follow(null);
        out.snaps = st.furnitureSnaps - out.snaps0;
        return out;
      };
      return true;
    });
    const old = await debug(page, () => window.__furniture(false));
    const now = await debug(page, () => window.__furniture(true));
    const text = (r) => `chest hidden on ${r.hidden} and the camera inside an item on ${r.inside} of ${r.frames} frames (${Object.entries(r.by).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing'})`;
    if (old.hidden + old.inside === 0) c.fail(`the ride into the middle plaza no longer meets furniture with the camera as it was: ${text(old)} (the check tests nothing: pick another ride)`);
    else if (now.hidden === 0 && now.inside === 0 && now.step <= 0.3) {
      c.pass(`the chase camera past the street furniture (seed 18, into the middle plaza): as it was, ${text(old)}; now ${text(now)}, lifted up to ${now.lifted.toFixed(2)} m and in up to ${now.pulled.toFixed(2)} m, its move changing by at most ${now.step.toFixed(2)} m a frame, ${now.snaps} snaps`);
    } else c.fail(`the chase camera past the street furniture: ${text(now)}, its move changing by up to ${now.step.toFixed(2)} m a frame (at most 0.3), ${now.snaps} snaps; as it was, ${text(old)}`);
    await shoot(page, 'game-city-furniture.png');
    await cityWall(page);
    const s = await state(page);
    if (s.errors?.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * On the seed-18 page of `cityFurniture`: the board standing 0.3 m in front of a wall on a lane, facing away from it,
 * the skate camera's place inside the building. Once with the camera as it was (pulled in to 0.9 m: the bear's back
 * fills the screen), once as it is: the rider whole on screen on every frame (the bear's bones, the helmet's top and
 * the board's corners inside the view), the camera never in the building nor a wall between it and the chest.
 */
async function cityWall(page) {
  const c = checks('game-city-wall');
  await debug(page, () => {
    const G = window.__game;
    const D = G.debug;
    const view = D.game.match.view;
    const st = view.street;
    const w = view.world;
    const R = w.radius;
    const rig = view.skater.rig;
    const camera = D.app.camera;
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
    const tangent = (d, v) => { const k = dot(d, v); return norm([v[0] - d[0] * k, v[1] - d[1] * k, v[2] - d[2] * k]); };
    const move = (d, t, m) => { const b = m / R; return norm([0, 1, 2].map((k) => d[k] * Math.cos(b) + t[k] * Math.sin(b))); };
    const toLot = (d, t, most) => { for (let m = 0.05; m <= most; m += 0.05) if (w.lotAt(move(d, t, m), 0)) return m; return Infinity; };
    const nearest = (d, most) => {
      const t0 = tangent(d, [0.3, 0.8, 0.5]);
      const s0 = norm([d[1] * t0[2] - d[2] * t0[1], d[2] * t0[0] - d[0] * t0[2], d[0] * t0[1] - d[1] * t0[0]]);
      let b = null, m = Infinity;
      for (let k = 0; k < 72; k++) {
        const a = (k / 72) * Math.PI * 2;
        const t = norm(t0.map((x, i) => x * Math.cos(a) + s0[i] * Math.sin(a)));
        const x = toLot(d, t, Math.min(most, m));
        if (x < m) { m = x; b = t; }
      }
      return { b, m };
    };
    // The middle of lane `k`, then 0.3 m off its nearest wall, facing away from it (null: no wall near).
    const lanes = w.streets.filter((s) => s.cls === 'lane').concat(w.streets.filter((s) => s.cls === 'street'));
    const spot = (k) => {
      const lane = lanes[k];
      if (!lane) return null;
      const i = Math.floor(lane.line.length / 6) * 3;
      const d0 = norm([lane.line[i], lane.line[i + 1], lane.line[i + 2]]);
      const first = nearest(d0, 8);
      if (!first.b) return null;
      const p = move(d0, first.b, first.m - 0.3);
      const again = nearest(p, 2);
      const q = move(p, again.b ?? first.b, again.m - 0.3);
      if (w.lotAt(q, 0)) return null;
      return { q, heading: tangent(q, move(q, again.b ?? first.b, -2)), name: lane.name };
    };
    const bones = [];
    rig.bear?.model.traverse((o) => { if (o.isBone) bones.push(o); });
    const head = rig.bear?.model.getObjectByName('Head') ?? null;
    const parts = [];
    rig.model.traverse((o) => { if (o.isMesh && o.geometry) { o.geometry.computeBoundingBox(); parts.push(o); } });
    const V3 = st.target.constructor;
    const v = new V3(), u = new V3(), b = new V3(), o = new V3(), at = new V3(), prev = new V3();
    const inLot = (x) => { const r = x.length(); const lot = w.lotAt([x.x / r, x.y / r, x.z / r], 0); return !!lot && r - lot.level < (st.heights.get(lot.id) ?? lot.storeys * 3); };
    window.__wall = (swing, k) => {
      const at0 = spot(k);
      if (!at0) return null;
      const { q, heading } = at0;
      st.swing = swing;
      D.follow(null);
      // A spawn there (a fresh board and rider, the frame's tick count from a tick): nothing of the furniture ride or
      // of the last stand comes along, so the two stands differ only in the camera.
      D.game.match.respawnAt(q, heading);
      G.advance(1);
      st.reset();
      const out = { name: at0.name, frames: 0, notWhole: 0, inBuilding: 0, wallBetween: 0, nearest: Infinity, move: 0, least: 0, swung: 0 };
      const orig = st.apply;
      st.apply = function (cam, toScene, boardPM, dt) {
        orig.call(this, cam, toScene, boardPM, dt);
        cam.updateMatrixWorld();
        const inv = toScene.clone().invert();
        at.copy(cam.position).applyMatrix4(inv);
        b.copy(boardPM).applyMatrix4(toScene);
        o.set(0, 0, 0).applyMatrix4(toScene);
        u.copy(b).sub(o).normalize();
        const sc = v.set(1, 0, 0).applyMatrix4(toScene).sub(o).length();
        const tanV = Math.tan((cam.fov * Math.PI) / 360), tanH = tanV * cam.aspect;
        let whole = true;
        const fits = (x, rr) => {
          v.copy(x).applyMatrix4(cam.matrixWorldInverse);
          const z = -v.z;
          if (z <= 1e-6 || Math.abs(v.x) + rr * sc > z * tanH || Math.abs(v.y) + rr * sc > z * tanV) whole = false;
        };
        for (const bone of bones) fits(bone.getWorldPosition(v.clone()), 0.12);
        if (head) fits(head.getWorldPosition(v.clone()).addScaledVector(u, 0.3 * sc), 0.12);
        for (const m of parts) {
          const bb = m.geometry.boundingBox;
          for (let k = 0; k < 8; k++) fits(new V3(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z).applyMatrix4(m.matrixWorld), 0);
        }
        if (!whole) out.notWhole++;
        if (inLot(at)) out.inBuilding++;
        const T = st.target;
        const len = at.distanceTo(T);
        for (let t = 0.2; t < len - 0.05; t += 0.2) if (inLot(v.copy(at).sub(T).multiplyScalar(t / len).add(T))) { out.wallBetween++; break; }
        out.nearest = Math.min(out.nearest, len);
        if (out.frames > 0) out.move = Math.max(out.move, at.distanceTo(prev));
        prev.copy(at);
        out.least = st.least ?? 0;
        out.swung = Math.max(out.swung, st.swung ?? 0);
        out.frames++;
      };
      for (let k = 0; k < 60; k++) G.advance(0.02);
      st.apply = orig;
      st.swing = true;
      return out;
    };
  });
  // The first lane where the camera as it was cuts the rider (the first one does, on seed 18 today).
  let old = null;
  let k = 0;
  for (; k < 8; k++) {
    old = await debug(page, (k) => window.__wall(false, k), k);
    if (old && old.notWhole > 0) break;
  }
  if (!old || k === 8) return c.fail('no lane of seed 18 with a wall that cuts the rider with the camera as it was (the check tests nothing)');
  const now = await debug(page, (k) => window.__wall(true, k), k);
  const text = (r) => `rider not whole on screen on ${r.notWhole}, camera in the building on ${r.inBuilding}, a wall between it and the chest on ${r.wallBetween} of ${r.frames} frames, ${r.nearest.toFixed(2)} m from the chest at the nearest`;
  if (old.notWhole === 0) c.fail(`the board against the seed-18 lane's wall no longer cuts the rider with the camera as it was: ${text(old)} (the check tests nothing: pick another place)`);
  else if (now.notWhole === 0 && now.inBuilding === 0 && now.wallBetween === 0 && now.nearest >= now.least - 0.05) {
    c.pass(`the chase camera with a wall at the rider's back (seed 18, 0.3 m off ${now.name}'s wall): as it was, ${text(old)}; now ${text(now)} (least ${now.least.toFixed(2)} m), swung up ${((now.swung * 180) / Math.PI).toFixed(0)}°, moving at most ${now.move.toFixed(2)} m a frame`);
  } else c.fail(`the chase camera with a wall at the rider's back: ${text(now)} (least ${now.least.toFixed(2)} m); as it was, ${text(old)}`);
  await shoot(page, 'game-city-wall.png');
}

/**
 * A fight among the buildings (?terraform=1, waves on; the in-page room, on the fixed clock): standing in a street, the
 * enemies come to the board by the streets, within 6 m; none ever stands on a lot (the room's own enemies, read every
 * 250 ms); a spitter's shot that meets a building stops there (its `cut` under 1) and hurts nobody. A screenshot when
 * the first one is close. Up to 60 s of game time; the board is put back in the street after a respawn.
 */
async function cityFight(browser, base) {
  const label = 'game-city-fight';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=1234&solo&terraform=1&quality=medium&autoplay&name=Fight`, label, DESKTOP);
  try {
    if (!(await waitPlaying(page, 90000))) return c.fail('never played');
    await fixedClock(page);
    await cityTools(page);
    const st = await debug(page, () => window.__city.street(window.__game.debug.dir()));
    if (!st) return c.fail('no street with fronts on both sides found in front of the first 200 lots');
    await debug(page, (x) => window.__game.debug.place(x.mid, x.heading, 0), st);
    let closest = Infinity;
    let onLot = 0;
    let seen = 0;
    let most = 0;
    let shot = false;
    const cut = new Set();
    let lives = 0;
    for (let t = 0; t < 60000; t += 250) {
      const x = await debug(page, (mid) => {
        const P = window.__city;
        const D = window.__game.debug;
        const room = D.room().authority;
        const me = D.dir();
        const s = window.__game.state();
        // Back in the street after a respawn (the round puts the board on a spawn point).
        if (s.alive && P.metres(me, mid) > 12) D.place(mid, null, 0);
        const es = room.enemies.map((e) => ({ m: P.metres(e.dir, me), lot: !!P.w.lotAt(e.dir, e.def.radius * 0.99) }));
        const shots = room.shots.filter((q) => q.cut < 1).map((q) => `${q.t0}:${q.from.join(',')}`);
        return { n: es.length, lots: es.filter((e) => e.lot).length, near: Math.min(Infinity, ...es.map((e) => e.m)), shots, alive: s.alive };
      }, st.mid);
      seen += x.n;
      most = Math.max(most, x.n);
      onLot += x.lots;
      for (const k of x.shots) cut.add(k);
      if (!x.alive) lives++;
      if (x.near < closest) closest = x.near;
      if (!shot && x.alive && x.near < 6) {
        await shoot(page, 'game-city-fight.png');
        shot = true;
      }
      if (shot && t > 20000) break;
      await tick(page, 250);
    }
    if (!shot) await shoot(page, 'game-city-fight.png');
    const line = `up to ${most} enemies, the nearest ${closest.toFixed(1)} m; ${onLot} enemy-samples on a lot of ${seen}; ${cut.size} spit shots stopped at a building; ${lives} samples dead`;
    if (closest < 6 && onLot === 0 && seen > 0) c.pass(`a fight in a street ${st.wall.toFixed(1)} m front to front: ${line}`);
    else c.fail(`the fight among the buildings: ${line}`);
    const s2 = await state(page);
    if (s2.errors.length) c.fail(`state().errors: ${s2.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * The boot to the title (a measurement): the page opened GAME_BOOT_RUNS times (default 3) on a poured planet; for each,
 * milliseconds from boot() to its title city built and to phase 'title' (`state().boot`), and what the title city
 * took (`state().titleGround`). The least of the runs is what the code costs; the rest is the machine.
 */
async function titleBoot(browser, base, seed) {
  const label = `game-boot-${seed}`;
  const c = checks(label);
  const runs = [];
  for (let i = 0; i < Number(process.env.GAME_BOOT_RUNS ?? 3); i++) {
    const { context, page } = await open(browser, `${base}?seed=${seed}&solo&terraform=1&quality=medium&name=Boot`, label, DESKTOP);
    try {
      if (!(await waitFor(page, () => window.__game?.state().phase === 'title', null, 90000))) return c.fail('never reached the title');
      const s = await state(page);
      runs.push({ city: s.boot.city - s.boot.start, title: s.boot.title - s.boot.start, ground: s.titleGround });
    } finally {
      await context.close();
    }
  }
  const least = (k) => Math.min(...runs.map((r) => r[k]));
  c.pass(`seed ${seed}, ${runs.length} boots: boot() to the title city built ${runs.map((r) => r.city).join(', ')} ms (least ${least('city')}), to the title ${runs.map((r) => r.title).join(', ')} ms (least ${least('title')}); the city: ${JSON.stringify(runs[0].ground)}`);
}

/**
 * The round start's frames on a poured planet at medium (a measurement, not a check of the look): every frame's
 * milliseconds from the Play click to 5 s into the round (requestAnimationFrame on the real clock), the longest and
 * where they fall, and the load's own parts.
 */
async function roundStart(browser, base, seed) {
  const label = `game-start-${seed}`;
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=${seed}&solo&terraform=1&quality=medium&name=Start`, label, DESKTOP);
  try {
    if (!(await waitFor(page, () => window.__game?.state().phase === 'title', null, 90000))) return c.fail('never reached the title');
    await page.waitForTimeout(3000);
    await page.evaluate(() => {
      const out = (window.__frames = []);
      let last = performance.now();
      // Each frame's JavaScript in parts: the game (Game.update: the match, its ticks, the room), the shadow pass, the
      // render; and the heap (a drop is a collection), the enemies, the names of new shader programs.
      const D0 = window.__game.debug;
      const ms = (window.__partMs = { game: 0, shadows: 0, render: 0 });
      const timed = (obj, key, part) => {
        const f = obj[key].bind(obj);
        obj[key] = (...a) => {
          const t0 = performance.now();
          try {
            return f(...a);
          } finally {
            ms[part] += performance.now() - t0;
          }
        };
      };
      timed(D0.game, 'update', 'game');
      timed(D0.app.planet, 'renderShadows', 'shadows');
      timed(D0.app.post, 'render', 'render');
      const seen = new Set((D0.app.renderer.info.programs ?? []).map((p) => p.name + '|' + p.cacheKey));
      const loop = (t) => {
        const D = window.__game.debug;
        const info = D.app.renderer.info;
        const city = D.game.match?.view?.pw?.landforms?.city;
        const m = D.game.match;
        const st = { phase: m ? (m.isBuilding ? 'building' : !m.session.ready ? 'joining' : m.session.round?.phase ?? 'joining') : D.game.phase, spawned: !!m?.spawned };
        const fresh = [];
        for (const p of info.programs ?? []) {
          const k = p.name + '|' + p.cacheKey;
          if (!seen.has(k)) {
            seen.add(k);
            fresh.push(p.name);
          }
        }
        const heap = performance.memory?.usedJSHeapSize ?? 0;
        const parts = `game ${ms.game.toFixed(0)}, shadows ${ms.shadows.toFixed(0)}, render ${ms.render.toFixed(0)} ms; heap ${(heap / 1048576).toFixed(0)} MB; ${D.game.match?.session?.sample?.()?.enemies.length ?? 0} enemies${fresh.length ? '; new: ' + fresh.join(', ') : ''}`;
        ms.game = ms.shadows = ms.render = 0;
        // The in-page room's ticks, timed (wrapped once it exists): milliseconds of them in this frame.
        const room = D.room()?.authority;
        if (room && !room.__timed) {
          room.__timed = true;
          const tick = room.tick.bind(room);
          room.tick = (dt) => {
            const a = performance.now();
            tick(dt);
            window.__roomMs = (window.__roomMs ?? 0) + performance.now() - a;
          };
        }
        const roomMs = window.__roomMs ?? 0;
        window.__roomMs = 0;
        out.push([t, t - last, st.phase + (st.spawned ? '' : ', loading') + `, room ${roomMs.toFixed(0)} ms; ${parts}`, info.programs?.length ?? 0, info.memory.geometries, info.memory.textures, city ? city.built : -1]);
        last = t;
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    // GAME_START_TRACE=1: a Chrome trace of the round's start, tmp/smoke/game-start-<seed>-<n>.json (what a long frame
    // was, when the page's own parts do not add up to it: the GPU, a collection, painting).
    const trace = process.env.GAME_START_TRACE ? `${OUT}/game-start-${seed}-${Date.now()}.json` : null;
    if (trace) await browser.startTracing(page, { path: trace, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'v8', 'v8.execute', 'blink', 'cc', 'gpu', 'viz', 'toplevel', 'disabled-by-default-v8.gc', 'disabled-by-default-v8.cpu_profiler'] });
    await page.click('.sp-play');
    const s = await waitPlaying(page, 90000);
    if (!s) return c.fail('never played');
    await page.waitForTimeout(5000);
    if (trace) {
      await browser.stopTracing();
      console.log(`  info trace: ${trace}`);
    }
    const fr = await page.evaluate(() => window.__frames);
    const t0 = fr[0][0];
    // Each long frame with what changed in it: shader programs, geometries and textures uploaded, city tiles built.
    const idx = new Map(fr.map((x, i) => [x, i]));
    const worst = [...fr].sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => {
      const p = fr[idx.get(x) - 1] ?? x;
      return `${x[1].toFixed(0)} ms at ${((x[0] - t0) / 1000).toFixed(2)} s (${x[2]}; +${x[3] - p[3]} programs, +${x[4] - p[4]} geometries, +${x[5] - p[5]} textures, +${x[6] - p[6]} tiles)`;
    });
    // In control: the round playing and the board placed (before that the loading line shows: the world, the view and
    // the city's tiles are built behind it). No frame there over 120 ms (50 is the aim on an idle machine; 120 leaves
    // room for a busy one), and the real numbers printed. A frame's milliseconds are the time since the frame before it:
    // the first frame in control ends the time the last of the load took (the loading line was still on screen), so a
    // frame counts once the frame before it was in control too.
    const inControl = (x) => x && x[2].startsWith('playing') && !x[2].includes('loading');
    const playing = fr.filter((x, i) => inControl(x) && inControl(fr[i - 1]));
    const worstPlaying = Math.max(0, ...playing.map((x) => x[1]));
    const over50 = playing.filter((x) => x[1] > 50).length;
    const firstPlaying = playing[0]?.[0] ?? t0;
    for (const x of playing.filter((y) => y[1] > 40)) {
      const p = fr[idx.get(x) - 1] ?? x;
      console.log(`  info ${label}: ${x[1].toFixed(0)} ms ${((x[0] - firstPlaying) / 1000).toFixed(2)} s into control (${x[2]}; +${x[3] - p[3]} programs, +${x[4] - p[4]} geometries, +${x[5] - p[5]} textures)`);
    }
    (worstPlaying < 120 ? c.pass.bind(c) : c.fail.bind(c))(`in control: the longest frame ${worstPlaying.toFixed(0)} ms over ${playing.length} frames, ${over50} over 50 ms`);
    c.pass(`round start on ${s.world.label} (R ${s.world.radiusMetres} m, ${s.city?.lots} lots) at medium: longest frames ${worst.join(', ')}; the load ${JSON.stringify(s.buildMs)}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * A respawn starts with a fresh board (?calm, on the fixed clock): at the round's first spawn point P, facing its H,
 * the same second of input (forward, the stick a little right, an ollie at 0.6 s) is ridden after a spawn at P three
 * times, each after a different ride (none, a right-hand carve with ollies, a long left-hand push); the board's planet
 * position every tick of that second must be the same to the millimetre (`Match.respawnAt`: the room's spawn path).
 * The same with the old spawn that moved the board it had (`freshSpawns = false`) is reported, to show what it
 * changed. Then 20 respawns: geometries, textures and scene objects must be the same after as before. The spawn's own
 * milliseconds (`spawnMs`) are reported (least and most of all of them).
 */
async function respawn(browser, base) {
  const label = 'game-respawn';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=1234&solo&calm&terraform=1&quality=medium&name=Respawn`, label, DESKTOP);
  try {
    if (!(await waitFor(page, () => window.__game?.state().phase === 'title', null, 90000))) return c.fail('never reached the title');
    await page.click('.sp-play');
    if (!(await waitPlaying(page, 90000))) return c.fail('never played');
    await fixedClock(page);
    await tick(page, 500);
    const at = await debug(page, () => ({ dir: window.__game.debug.dir(), heading: window.__game.debug.heading() }));
    const RIDES = {
      none: [],
      carve: [{ at: 0, hold: ['forward', 2.5] }, { at: 0, stick: [0.8, 1, 2.5] }, { at: 0.8, tap: 'action' }, { at: 1.8, tap: 'action' }],
      push: [{ at: 0, hold: ['forward', 3.5] }, { at: 0, stick: [-0.5, 1, 3.5] }],
    };
    const SECOND = [{ at: 0, hold: ['forward', 1] }, { at: 0, stick: [0.3, 1, 1] }, { at: 0.6, tap: 'action' }];
    // A ride, then the spawn at P and a second of SECOND, its board position each tick (planet metres).
    const trial = async (ride, fresh) => {
      if (ride.length) {
        await debug(page, (st) => window.__game.debug.script(st), ride);
        await tick(page, 4000);
      }
      return debug(page, (x) => {
        const g = window.__game;
        const m = g.debug.game.match;
        m.freshSpawns = x.fresh;
        if (!m.respawnAt(x.at.dir, x.at.heading)) return null;
        const ms = m.spawnMs;
        g.debug.script(x.second);
        const path = [];
        const frames = [];
        for (let i = 0; i < 50; i++) {
          const t0 = performance.now();
          g.debug.app.renderOnce(0.02);
          frames.push(performance.now() - t0);
          path.push(g.debug.skater().boardPM);
        }
        m.freshSpawns = true;
        return { path, ms, first: frames[0], rest: frames.slice(1).sort((a, b) => a - b)[24], fresh: x.fresh };
      }, { at, second: SECOND, fresh });
    };
    const apart = (a, b) => Math.max(...a.path.map((p, i) => Math.hypot(p[0] - b.path[i][0], p[1] - b.path[i][1], p[2] - b.path[i][2])));
    const fresh = [];
    for (const name of ['none', 'carve', 'push']) fresh.push(await trial(RIDES[name], true));
    if (fresh.some((t) => !t)) return c.fail('a respawn could not be made');
    await tick(page, 300);
    const old = [];
    for (const name of ['none', 'carve', 'push']) old.push(await trial(RIDES[name], false));
    const worst = Math.max(apart(fresh[0], fresh[1]), apart(fresh[0], fresh[2]));
    const oldWorst = Math.max(apart(old[0], old[1]), apart(old[0], old[2]));
    const moved = Math.hypot(...fresh[0].path[49].map((v, i) => v - fresh[0].path[0][i]));
    const line = `the board ${moved.toFixed(2)} m on in the second; the old spawn (the board moved) ${(oldWorst * 1000).toFixed(1)} mm apart`;
    if (moved > 1 && worst < 0.001) c.pass(`the second after a respawn is the same ride whatever was ridden before: 50 ticks after no ride, a carve and a push at most ${(worst * 1000).toFixed(3)} mm apart; ${line}`);
    else c.fail(`the second after a respawn differs: ${(worst * 1000).toFixed(1)} mm apart; ${line}`);

    // Twenty respawns: nothing left behind by any of them.
    const count = () => debug(page, () => {
      const s = window.__game.state();
      return { geometries: s.memory.geometries, textures: s.memory.textures, objects: s.memory.sceneObjects };
    });
    const before = await count();
    const all = [...fresh, ...old];
    for (let i = 0; i < 20; i++) all.push(await trial(i % 2 ? RIDES.none : [{ at: 0, hold: ['forward', 0.5] }], true));
    const after = await count();
    const same = before.geometries === after.geometries && before.textures === after.textures && before.objects === after.objects;
    const span = (xs) => `${Math.min(...xs).toFixed(1)} to ${Math.max(...xs).toFixed(1)} ms`;
    const fr = all.filter((t) => t.fresh);
    const msLine = `a fresh spawn ${span(fr.map((t) => t.ms))}, then its first frame ${span(fr.map((t) => t.first))} against a median frame of ${span(fr.map((t) => t.rest))} (${fr.length} fresh spawns; first frames ${fr.map((t) => t.first.toFixed(0)).join(' ')}; old spawns' first frames ${old.map((t) => t.first.toFixed(0)).join(' ')}); the old spawn ${span(old.map((t) => t.ms))}`;
    if (same) c.pass(`20 respawns leave nothing behind: ${JSON.stringify(after)}; ${msLine}`);
    else c.fail(`20 respawns: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}; ${msLine}`);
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
    await fixedClock(page);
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
      await tick(page, 300);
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

/**
 * The shore a water bail puts you back on, on seed 53 poured, where a bot riding whole rounds bailed into the sea again
 * and again (the board, set down on a steep beach, rolled straight back in while the rider was stunned): at the two
 * places it did, the board put in the sea comes back on dry ground off every lot, is held while the rider is stunned,
 * lets go when the stun ends, and left alone for 4 s it stays within a couple of metres and out of the water. Only a
 * water bail holds the board: after another (a flip caught too early) it coasts on.
 */
async function shore(browser, base) {
  const label = 'game-shore';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=53&solo&terraform=1&calm&quality=low&autoplay&name=Shore`, label, DESKTOP);
  try {
    if (!(await waitPlaying(page, 90000))) return c.fail('never played');
    await fixedClock(page);
    // Just off the beach at the two places (a metre or so out, 0.3 m deep and more).
    const places = [
      ['the south beach', [0.00323, -0.9685, -0.24898]],
      ['the east beach', [0.80541, -0.18746, 0.5623]],
    ];
    for (const [name, entry] of places) {
      const r = await debug(page, (entry) => {
        const G = window.__game;
        const D = G.debug;
        const sk = D.skater();
        const w = sk.world.world;
        const R = w.radius;
        const arc = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * R;
        const wet = (d) => !w.walkable(d) && !w.lotAt(d, 0);
        D.drive(null);
        D.follow(null);
        const b0 = G.state().counts.waterBails;
        D.place(entry, null, 0);
        for (let k = 0; k < 50 && G.state().counts.waterBails === b0; k++) G.advance(0.02);
        if (G.state().counts.waterBails === b0) return { err: 'no water bail in the sea' };
        const at = D.dir();
        const shore = w.nearestShore(entry);
        const heldAtFirst = sk.held && G.state().stunned;
        let heldFor = 0;
        let most = 0;
        let wetSeen = false;
        for (let k = 0; k < 200; k++) {
          G.advance(0.02);
          if (sk.held) heldFor += 0.02;
          const d = D.dir();
          most = Math.max(most, arc(d, at));
          if (wet(d)) wetSeen = true;
        }
        const s = G.state();
        return {
          fromShore: arc(at, shore.dir), lot: !!w.lotAt(at, 0), heldAtFirst, heldFor, heldNow: sk.held, most,
          backIn: s.counts.waterBails - b0 - 1, wetSeen, alive: s.alive,
        };
      }, entry);
      if (r.err) {
        c.fail(`${name}: ${r.err}`);
        continue;
      }
      const seen = `${name}: put back ${r.fromShore.toFixed(2)} m from nearestShore, held ${r.heldFor.toFixed(2)} s, rolled at most ${r.most.toFixed(2)} m in 4 s, back in ${r.backIn}`;
      if (r.fromShore < 0.5 && !r.lot && r.heldAtFirst && r.heldFor > 0.5 && r.heldFor < 1.2 && !r.heldNow && r.most < 2.5 && r.backIn === 0 && !r.wetSeen && r.alive) c.pass(seen);
      else c.fail(`${seen} (${JSON.stringify(r)})`);
    }
    await shoot(page, 'game-shore.png');
    // A caught flip at speed on a spawn point's clear run: stunned, but the board is not held and rolls on.
    const coast = await debug(page, () => {
      const G = window.__game;
      const D = G.debug;
      const sk = D.skater();
      const w = sk.world.world;
      const p = w.spawnPoints[0];
      D.place(p, w.spawnHeading(p), 7);
      G.advance(0.1);
      const before = G.state().speed;
      D.tracker().bail('catch');
      G.advance(0.3);
      return { before, after: G.state().speed, stunned: G.state().stunned, held: sk.held };
    });
    const said = `a caught flip at ${coast.before} m/s: stunned ${coast.stunned}, held ${coast.held}, ${coast.after} m/s 0.3 s on`;
    if (coast.stunned && !coast.held && coast.after > coast.before * 0.6) c.pass(said);
    else c.fail(said);
    const s = await state(page);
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
    // How to play by touch: a tap opens it, a control is read from it, a tap on Close closes it.
    const steps = (await page.evaluate(() => window.__game.debug.hudState().title.steps)) ?? '';
    await page.tap('.sp-title-howto');
    await tick(page, 300);
    const helpRead = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.sp-title-help .sp-ctl-row')].find((r) => r.textContent.includes('Crouch'));
      return window.__game.debug.hudState().title.help && row?.checkVisibility() ? row.innerText.replace(/\s+/g, ' ').trim() : null;
    });
    await page.tap('.sp-title-help-close');
    await tick(page, 200);
    const helpOpen = await page.evaluate(() => window.__game.debug.hudState().title.help);
    if (helpRead && !helpOpen && steps.startsWith('Drag on the left')) c.pass(`How to play by touch: a tap opens it ("${helpRead}"), a tap on Close closes it; the line says "${steps}"`);
    else c.fail(`How to play by touch: read "${helpRead}", open after Close ${helpOpen}, line "${steps}"`);
    await page.tap('.sp-play');
    let s = await waitPlaying(page);
    if (!s) return c.fail('a tap on Play never reached a round');
    c.pass(`a tap on Play: playing (${s.world.label})`);
    await fixedClock(page);
    await tick(page, 300);
    const action = page.locator('.touch-action');
    if (await action.isVisible()) c.pass('the Action button shows');
    else c.fail('no Action button while playing');

    // The Action button: a tap ollies.
    await page.evaluate(() => window.__game.input.hold('forward', 2));
    await tick(page, 1200);
    // A thumb on the button for a moment (charge), then off (pop): the ollie is seen in the combo, counted in the page.
    const box = await action.boundingBox();
    const touch = { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, bubbles: true };
    await action.dispatchEvent('pointerdown', touch);
    await tick(page, 300);
    await action.dispatchEvent('pointerup', touch);
    const air = await until(page, (x) => x.combo?.tricks.includes('Ollie') || x.counts.banks > 0, 4000, 50);
    if (air) c.pass('the Action button (held, let go) pops an ollie');
    else c.fail('the Action button did not ollie');

    // A level-up: a tap on the middle card.
    s = await bankUntilOffer(page, 120);
    if (s.offer) {
      const want = s.offer.cards[1][0];
      await tick(page, 400); // the cards come in
      await shoot(page, 'game-phone-cards.png');
      await page.locator('.sp-card').nth(1).tap();
      s = await until(page, (x) => x.upgrades?.some(([id]) => id === want), 4000);
      if (s) c.pass(`a tap on the middle card took "${want}"`);
      else c.fail(`tapping the middle card did not take "${want}"`);
    } else c.fail(`no level-up on the phone (score ${s.score})`);
    await debug(page, () => window.__game.debug.drive(null));

    // Paused: the Action button hides. (The pause button shows once no card is up; the clock is fixed, so run it.)
    // A second level's offer may follow the first (a big bank): its middle card too.
    for (let i = 0; i < 40 && !(await page.locator('.sp-pausebtn').isVisible()); i++) {
      if ((await state(page)).offer && (await page.locator('.sp-card').count())) await page.locator('.sp-card').nth(1).tap();
      await tick(page, 100);
    }
    if (!(await page.locator('.sp-pausebtn').isVisible())) {
      s = await state(page);
      return c.fail(`the pause button never showed (phase ${s.phase}, round ${s.round?.phase}, alive ${s.alive}, offer ${!!s.offer}, paused ${s.paused})`);
    }
    await page.tap('.sp-pausebtn');
    await tick(page, 300);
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
    await tick(page, 200);
    if (s && (await action.isVisible())) c.pass('resumed: the Action button is back');
    else c.fail('no Action button after Resume');
    await shoot(page, 'game-phone.png');
    await realClock(page);
    await page.waitForTimeout(2000);
    s = await state(page);
    c.pass(`phone fps ${s.fps} at ${s.quality} quality`);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * Clicks a slider of the debug menu `share` of the way along (0: its left end, 1: its right end) with the mouse, as a
 * player would: scrolled into sight, and only where nothing lies over it (else a failure, and no click).
 */
async function clickSlider(page, c, selector, share) {
  const slider = page.locator(selector);
  await slider.scrollIntoViewIfNeeded();
  const box = await slider.boundingBox();
  const x = box.x + 1 + share * (box.width - 2);
  const y = box.y + box.height / 2;
  const top = await slider.evaluate((e, [px, py]) => {
    const hit = document.elementFromPoint(px, py);
    return hit === e ? null : `${hit?.tagName}.${hit?.className}`;
  }, [x, y]);
  if (top) return c.fail(`${selector} lies under ${top} at ${share} of its length`);
  await page.mouse.click(x, y);
}

/** Lets the debug menu's 180 ms way in finish (wall time: the page's animations run on it) before a picture. */
const settled = (page) => page.waitForTimeout(300);

/** The number in a debug menu row's value ('81°', '×2.30', '0.40 m'). */
const rowNumber = async (page, id) => {
  const text = await page.textContent(`[data-id="${id}"] .sp-debug-value`);
  return Number(text.replace(/[^\d.-]/g, ''));
};

/**
 * The debug menu over a solo round (desktop), then on a phone held upright. See the header for what it checks.
 */
async function debugMenu(browser, base) {
  const label = 'game-debug';
  const c = checks(label);
  const url = `${base}?seed=1234&solo&quality=medium&name=Debug&autoplay`;
  const { context, page, problems } = await open(browser, url, label, DESKTOP);
  try {
    let s = await waitPlaying(page, 60000);
    if (!s) return c.fail(`never reached a round (state: ${JSON.stringify(await state(page)).slice(0, 400)})`);
    await fixedClock(page);
    const menu = () => debug(page, () => window.__game.debug.hudState().debug);

    // The backquote opens it over the round, which runs on; the backquote again closes it.
    await page.keyboard.press('Backquote');
    await tick(page, 100);
    let m = await menu();
    s = await state(page);
    if (m?.shown && m.mode === 'solo' && m.page === null && !s.paused && s.phase === 'playing') {
      c.pass(`the backquote opens the debug menu over the round (mode ${m.mode}, ${m.rows} shortcuts); it runs on`);
    } else c.fail(`the backquote: menu ${JSON.stringify(m)}, paused ${s.paused}, phase ${s.phase}`);
    await settled(page);
    await shoot(page, 'game-debug.png');
    await page.keyboard.press('Backquote');
    await tick(page, 100);
    if (!(await menu()).shown) c.pass('the backquote closes it again');
    else c.fail('the backquote did not close the menu');

    // Debug on the pause screen: the menu opens and the round runs on with it at its side.
    await page.keyboard.press('Escape');
    await tick(page, 100);
    const onPause = (await state(page)).paused && (await page.locator('.sp-pause-debug').isVisible());
    await page.click('.sp-pause-debug');
    await tick(page, 100);
    m = await menu();
    s = await state(page);
    const pauseGone = !(await page.locator('.sp-pause').isVisible());
    if (onPause && m.shown && !s.paused && pauseGone) {
      c.pass('Debug on the pause screen opens the menu, and the round runs on');
    } else {
      c.fail(`Debug on the pause screen: offered ${onPause}, menu ${JSON.stringify(m)}, paused ${s.paused}`);
    }

    // A board knob (the lens's field of view, read by the skate camera every frame): on the next frame.
    await page.click('.sp-debug-feature[data-feature="Camera"]');
    const fovId = 'skate-camera.fov';
    const fovKnob0 = await rowNumber(page, fovId);
    const fov0 = await debug(page, () => window.__game.debug.app.camera.fov);
    await clickSlider(page, c, `[data-id="${fovId}"] .sp-debug-slider`, 0.85);
    await tick(page, 20);
    const fovKnob1 = await rowNumber(page, fovId);
    const fov1 = await debug(page, () => window.__game.debug.app.camera.fov);
    const handedBack = await debug(page, () => new Promise((done) => {
      setTimeout(() => done(document.activeElement === document.body), 20);
    }));
    if (Math.abs(fov1 - fov0 - (fovKnob1 - fovKnob0)) < 2 && fovKnob1 > fovKnob0 + 10) {
      const fov = `${fov0.toFixed(1)}° → ${fov1.toFixed(1)}°`;
      c.pass(`a board knob: Lens field of view ${fovKnob0}° → ${fovKnob1}°, the camera's fov ${fov} one frame later`);
    } else c.fail(`field of view: knob ${fovKnob0} → ${fovKnob1}, camera ${fov0} → ${fov1}`);
    if (handedBack) c.pass('let go of, the slider hands the focus back to the page');
    else c.fail(`the slider kept the focus (${await debug(page, () => document.activeElement?.className)})`);

    // One of the game's (exposure, on the renderer): on the next frame.
    await page.click('.sp-debug-back');
    await page.click('.sp-debug-feature[data-feature="Look"]');
    const exId = 'shred-look.exposure';
    const ex0 = await debug(page, () => window.__game.debug.app.renderer.toneMappingExposure);
    await clickSlider(page, c, `[data-id="${exId}"] .sp-debug-slider`, 0.15);
    await tick(page, 20);
    const exKnob = await rowNumber(page, exId);
    const ex1 = await debug(page, () => window.__game.debug.app.renderer.toneMappingExposure);
    if (exKnob !== 1 && Math.abs(ex1 / ex0 - exKnob) < 1e-6) {
      const ex = `${ex0.toFixed(3)} → ${ex1.toFixed(3)}`;
      c.pass(`a knob of the game's: Exposure ×${exKnob}, the renderer's exposure ${ex} one frame later`);
    } else c.fail(`exposure: knob ×${exKnob}, renderer ${ex0} → ${ex1}`);
    await shoot(page, 'game-debug-look.png');

    // Keys aimed at the menu never reach the board: a slider takes the arrows, a button W; the board stands.
    await faceInland(page);
    await tick(page, 300);
    const slider = page.locator(`[data-id="${exId}"] .sp-debug-slider`);
    await slider.focus();
    await page.keyboard.press('ArrowLeft');
    const exKnob2 = await rowNumber(page, exId);
    await page.keyboard.down('KeyW');
    await tick(page, 800);
    const held1 = await debug(page, () => [...window.__game.debug.game.input.down]);
    await page.keyboard.up('KeyW');
    await page.locator('.sp-debug-back').focus();
    await page.keyboard.down('KeyW');
    await tick(page, 800);
    const held2 = await debug(page, () => [...window.__game.debug.game.input.down]);
    await page.keyboard.up('KeyW');
    s = await state(page);
    const held = `${JSON.stringify(held1)} / ${JSON.stringify(held2)}`;
    if (exKnob2 < exKnob && held1.length === 0 && held2.length === 0 && s.speed < 0.5) {
      c.pass(`keys aimed at the menu stay there: the arrow moved the slider (×${exKnob} → ×${exKnob2}), W on a slider`
        + ` and on a button reached no board (speed ${s.speed} m/s)`);
    } else c.fail(`keys in the menu: slider ×${exKnob} → ×${exKnob2}, held ${held}, speed ${s.speed}`);
    // The focus leaves the menu (a click on the game beside it): the board's keys work at once.
    await page.mouse.click(320, 420);
    await page.keyboard.down('KeyW');
    await tick(page, 1500);
    await page.keyboard.up('KeyW');
    s = await state(page);
    const stillOpen = (await menu()).shown;
    if (s.speed > 1.5 && stillOpen) c.pass(`the focus out of the menu (it stays open): W pushes again, ${s.speed} m/s`);
    else c.fail(`after the focus left the menu W gave ${s.speed} m/s (menu shown ${stillOpen})`);
    await stop(page);

    // The round: a wave called at ×1, then with Enemies alive ×3, comes three times as big; Clear enemies clears.
    await page.click('.sp-debug-back');
    const shortcut = (key) => page.click(`.sp-debug-shortcut[data-id="shred-solo.${key}"]`);
    const wave = async () => {
      await shortcut('clear');
      await until(page, (x) => x.enemies === 0, 1000);
      await shortcut('wave');
      await until(page, (x) => x.enemies > 0, 2000);
      await tick(page, 200);
      return (await state(page)).enemies;
    };
    const n1 = await wave();
    await page.click('.sp-debug-feature[data-feature="Round"]');
    await clickSlider(page, c, '[data-id="shred-solo.enemies"] .sp-debug-slider', 1);
    const times = await rowNumber(page, 'shred-solo.enemies');
    await page.click('.sp-debug-back');
    const n3 = await wave();
    await shortcut('clear');
    const cleared = await until(page, (x) => x.enemies === 0, 1000);
    if (n1 > 0 && times === 3 && n3 >= 2.5 * n1 && cleared) {
      c.pass(`the round: Wave now brought ${n1} enemies, with Enemies alive ×${times} ${n3};`
        + ' Clear enemies cleared them');
    } else c.fail(`the round: wave ${n1}, ×${times} wave ${n3}, cleared ${!!cleared}`);
    // Level up: the cards come.
    const level0 = (await state(page)).level;
    await shortcut('levelUp');
    s = await until(page, (x) => !!x.offer, 2000);
    if (s) c.pass(`Level up: level ${level0} → ${s.level}, the cards offered`);
    else c.fail('Level up offered no cards');
    if (s?.offer) await page.keyboard.press('Digit2');
    await tick(page, 300);

    // Escape in the menu closes it and pauses nothing.
    await page.locator('.sp-debug-close').focus();
    await page.keyboard.press('Escape');
    await tick(page, 100);
    s = await state(page);
    if (!(await menu()).shown && !s.paused) c.pass('Escape in the menu closes it, and pauses nothing');
    else c.fail(`Escape in the menu: shown ${(await menu()).shown}, paused ${s.paused}`);

    // Reset all (asked twice): the field of view, the exposure and the enemies back to the game's.
    await page.keyboard.press('Backquote');
    await tick(page, 100);
    const changed = (await menu()).changed;
    await page.click('.sp-debug-reset');
    await page.click('.sp-debug-reset');
    await tick(page, 20);
    m = await menu();
    const fov2 = await debug(page, () => window.__game.debug.app.camera.fov);
    const ex2 = await debug(page, () => window.__game.debug.app.renderer.toneMappingExposure);
    if (changed === 3 && m.changed === 0 && Math.abs(fov2 - fov0) < 2 && ex2 === ex0) {
      c.pass(`Reset all: ${changed} changes → 0, the fov back to ${fov2.toFixed(1)}°,`
        + ` the exposure to ${ex2.toFixed(3)}`);
    } else {
      c.fail(`Reset all: ${changed} → ${m.changed} changed, fov ${fov2} (was ${fov0}), exposure ${ex2} (was ${ex0})`);
    }

    // End round: the results.
    await shortcut('endRound');
    s = await until(page, (x) => x.round?.phase === 'results', 3000);
    if (s) c.pass('End round: the results');
    else c.fail(`End round: the round is ${(await state(page)).round?.phase}`);
    s = await state(page);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
  await debugMenuPhone(browser, base);
}

/** The debug menu on a phone held upright (375 × 812): a sheet over the lower half, and never the touch stick's. */
async function debugMenuPhone(browser, base) {
  const label = 'game-debug-phone';
  const c = checks(label);
  const PORTRAIT = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
  const url = `${base}?seed=1234&solo&quality=low&name=Phone&autoplay`;
  const { context, page, problems } = await open(browser, url, label, PORTRAIT);
  try {
    let s = await waitPlaying(page, 60000);
    if (!s) return c.fail('never reached a round');
    await fixedClock(page);
    await tick(page, 300);
    // The pause button, then Debug: the menu, and the round runs on.
    await page.tap('.sp-pausebtn');
    await tick(page, 100);
    await page.tap('.sp-pause-debug');
    await tick(page, 100);
    await settled(page);
    const menu = await debug(page, () => window.__game.debug.hudState().debug);
    s = await state(page);
    const layout = await debug(page, () => {
      const r = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
      const sheet = r('.sp-debug');
      const pause = r('.sp-pausebtn');
      const body = document.querySelector('.sp-debug-body');
      // Where the board is on the screen (the rider stands on it): its flat-frame place through the skater's group.
      const D = window.__game.debug;
      const sk = D.skater();
      const p = sk.rig.board.chassis.position;
      const cam = D.app.camera;
      const mul = (m, a) => [0, 1, 2, 3].map((i) => m[i] * a[0] + m[4 + i] * a[1] + m[8 + i] * a[2] + m[12 + i] * a[3]);
      const scene = mul(sk.group.matrixWorld.elements, [p.x, p.y, p.z, 1]);
      const q = mul(cam.projectionMatrix.elements, mul(cam.matrixWorldInverse.elements, scene));
      const rider = { x: ((q[0] / q[3] + 1) / 2) * innerWidth, y: ((1 - q[1] / q[3]) / 2) * innerHeight };
      const small = [...document.querySelectorAll('.sp-debug button, .sp-debug input, .sp-debug select')]
        .filter((e) => e.checkVisibility() && e.type !== 'checkbox')
        .filter((e) => e.getBoundingClientRect().height < 34 || e.getBoundingClientRect().width < 34)
        .map((e) => e.className || e.tagName);
      const off = (e) => e.getBoundingClientRect().left < -1 || e.getBoundingClientRect().right > innerWidth + 1;
      const outside = [...document.querySelectorAll('.sp-debug *')]
        .filter((e) => e.checkVisibility() && off(e))
        .map((e) => e.className || e.tagName);
      const apart = (a, b) =>
        !a || !b || a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left;
      const sideways = body.scrollWidth > body.clientWidth + 1;
      const scrolls = body.scrollHeight > body.clientHeight;
      return { sheet, rider, sideways, scrolls, small, outside, clear: apart(sheet, pause) };
    });
    const { sheet, rider } = layout;
    const sheetOk = sheet && sheet.bottom <= 812 && sheet.top > 812 * 0.45 && sheet.width > 300;
    const inSight = rider.y > 0 && rider.y < sheet.top - 10;
    if (menu?.shown && !s.paused && sheetOk && inSight && layout.clear) {
      const size = `${Math.round(sheet.width)} × ${Math.round(sheet.height)} px from ${Math.round(sheet.top)} px down`;
      c.pass(`the menu on a phone: a sheet over the lower half (${size}), the rider (${Math.round(rider.y)} px down)`
        + ' and the pause button in sight above it, the round running');
    } else c.fail(`the menu on a phone: ${JSON.stringify({ menu, paused: s.paused, layout })}`);
    if (!layout.sideways && layout.small.length === 0 && layout.outside.length === 0) {
      c.pass('it fits: no sideways scroll, nothing off the screen, every control at least 34 px'
        + ` (the list scrolls: ${layout.scrolls})`);
    } else {
      const [small, outside] = [layout.small.join(', '), layout.outside.join(', ')];
      c.fail(`fit: sideways ${layout.sideways}, small ${small}, outside ${outside}`);
    }
    await shoot(page, 'game-debug-phone.png');

    // A drag over the menu never moves the stick; a stick thumb let go over the menu lets go.
    const stick = () => debug(page, () => {
      const t = window.__game.debug.game.input.touch;
      return { id: t.pointerId, value: t.read() };
    });
    const body = page.locator('.sp-debug-body');
    const b = await body.boundingBox();
    const at = (x, y, id) => ({
      pointerType: 'touch', pointerId: id, isPrimary: true, clientX: x, clientY: y, bubbles: true,
    });
    await body.dispatchEvent('pointerdown', at(60, b.y + 40, 11));
    await body.dispatchEvent('pointermove', at(120, b.y + 10, 11));
    const onMenu = await stick();
    await body.dispatchEvent('pointerup', at(120, b.y + 10, 11));
    const canvas = page.locator('#viewport canvas').first();
    await canvas.dispatchEvent('pointerdown', at(80, layout.sheet.top - 60, 12));
    await canvas.dispatchEvent('pointermove', at(80, layout.sheet.top - 120, 12));
    const riding = await stick();
    await body.dispatchEvent('pointerup', at(90, b.y + 40, 12));
    const after = await stick();
    const still = onMenu.id === null && onMenu.value.x === 0 && onMenu.value.y === 0;
    if (still) c.pass('a drag on the menu leaves the touch stick alone');
    else c.fail(`a drag on the menu moved the stick: ${JSON.stringify(onMenu)}`);
    if (riding.id === 12 && riding.value.y > 0 && after.id === null && after.value.y === 0) {
      c.pass(`a stick thumb (pushed ${riding.value.y.toFixed(2)}) let go over the menu lets go`);
    } else c.fail(`stick over the menu: ${JSON.stringify(riding)} then ${JSON.stringify(after)}`);

    await page.tap('.sp-debug-close');
    await tick(page, 100);
    if (!(await debug(page, () => window.__game.debug.hudState().debug.shown))) c.pass('a tap on × closes it');
    else c.fail('× did not close the menu');
    s = await state(page);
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
    await tick(page, 5000);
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

/**
 * Growth allowed in the heap with no round alive (objects + array buffers, after a collection) from after round 2 to
 * after round 4, in MB. Measured 2026-12-03 on seed 555: 0.6 to 3.4 MB (the solo room keeps the last two worlds, which
 * differ in size). One round kept on the JS side (its view, layer and world held by a reference) added 46 MB at the
 * next change and 69 MB by round 4: a leak of one round is far over this, the planets' spread well under it.
 */
const HELD_GROWTH_MB = 8;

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
    // What the renderer took on from here and never let go (to name what outlives a round): three adds a 'dispose'
    // listener to a geometry or texture when it first uploads it and removes it on dispose, so the hook keeps those.
    await page.evaluate(() => {
      let p = window.__game.debug.app.scene;
      while (p && !Object.prototype.hasOwnProperty.call(p, 'addEventListener')) p = Object.getPrototypeOf(p);
      const live = (window.__uploads = new Map());
      const add = p.addEventListener;
      const remove = p.removeEventListener;
      p.addEventListener = function (type, fn) {
        if (type === 'dispose' && (this.isTexture || this.isBufferGeometry)) {
          const what = this.isTexture ? `texture ${this.constructor.name} ${this.name || ''} ${this.image?.width ?? '?'}x${this.image?.height ?? '?'}` : `geometry ${this.constructor.name} ${this.name || ''} ${this.attributes?.position?.count ?? 0} vertices`;
          live.set(this, { what, round: window.__game.state().round?.index ?? 0 });
        }
        return add.call(this, type, fn);
      };
      p.removeEventListener = function (type, fn) {
        if (type === 'dispose') live.delete(this);
        return remove.call(this, type, fn);
      };
    });
    // The heap where no round is alive: each change of world waits (`holdBetween`, tests only) at the moment the old
    // view is dropped and the new one not built; there the check collects garbage and reads the heap, then lets it go on.
    const held = [];
    // The JS heap (V8's objects) plus the array buffers' backing stores (typed arrays: terrain, meshes, physics' wasm
    // memory), after a collection, in MB. performance.memory is coarse and cached in Chrome: not used.
    const mb = (n) => Math.round(n / 104857.6) / 10;
    const heapNow = async () => {
      const u = await cdp.send('Runtime.getHeapUsage');
      return { heapMb: mb(u.usedSize + (u.backingStorageSize ?? 0)), objectsMb: mb(u.usedSize), buffersMb: mb(u.backingStorageSize ?? 0) };
    };
    await page.evaluate(() => {
      window.__game.debug.game.holdBetween = () => new Promise((go) => (window.__betweenGo = go));
    });
    const holdAt = async (after) => {
      const t0 = Date.now();
      while (Date.now() - t0 < 40000) {
        if (await page.evaluate(() => !!window.__betweenGo)) break;
        await new Promise((go) => setTimeout(go, 100));
      }
      if (!(await page.evaluate(() => !!window.__betweenGo))) return false;
      const h0 = Date.now();
      await cdp.send('HeapProfiler.collectGarbage');
      await cdp.send('HeapProfiler.collectGarbage');
      held.push({ after, ...(await heapNow()), ms: Date.now() - h0 });
      await page.evaluate(() => {
        const go = window.__betweenGo;
        window.__betweenGo = null;
        go();
      });
      return true;
    };
    for (let r = 1; r <= 5 && s; r++) {
      await tick(page, 1500);
      await cdp.send('HeapProfiler.collectGarbage');
      const m = (await state(page)).memory;
      mem.push({ round: s.round.index, seed: s.round.seed, ...m, ...(await heapNow()) });
      seen = s.round.index;
      if (r === 5) break;
      const res = await until(page, (x) => x.phase === 'results', 40000, 200);
      if (!res) return c.fail(`round ${seen} never ended`);
      if (r === 1) {
        const hud = await debug(page, () => window.__game.debug.hudState());
        if (hud.results.shown) c.pass('results: the scoreboard shows');
        else c.fail('no results screen');
        await shoot(page, 'game-results.png');
      }
      if (!(await holdAt(seen))) return c.fail(`no change of world held after round ${seen}`);
      s = await until(page, (x) => x.phase === 'playing' && x.round.index > seen && x.spawned, 40000, 200);
    }
    await page.evaluate(() => {
      window.__game.debug.game.holdBetween = null;
    });
    if (mem.length < 5) return c.fail(`only ${mem.length} rounds: ${JSON.stringify(mem)}`);
    const seeds = new Set(mem.map((m) => m.seed));
    if (seeds.size === mem.length) c.pass(`${mem.length} rounds on ${seeds.size} worlds: ${mem.map((m) => m.round).join(', ')}`);
    else c.fail(`worlds repeat: ${JSON.stringify(mem)}`);
    // What a round leaves behind, counted where no round's view is alive: at each change of world, the old view dropped
    // and the new one not yet built (`state().between`; the first is the title's, before any round). Every change after
    // the first round must find the same geometries, textures, scene objects and landform resources alive (`liveLandformResources`:
    // only the title city's then, kept for the title; a disposed round's are 0): anything of a round that outlives it
    // shows as growth. Shader programs are the renderer's cache (a variant compiled once stays): reported, not held.
    // Counts inside a round do not compare (planets differ in size, the city's tiles stream in after the first frame).
    const between = (await state(page)).between.slice(1);
    const bline = between.map((m, i) => `after r${i + 1}: ${m.geometries} geometries, ${m.textures} textures, ${m.programs} programs, ${m.sceneObjects} objects, ${m.landforms} landform resources`).join(' | ');
    // What the renderer took on in an earlier round and still holds in the last (window.__uploads), by what it is. A
    // cache fills once (models first drawn in some round, the toon gradient); a leak is the same kind of thing held from
    // two or more rounds. The counts themselves wobble by what the gameplay layer happens to show at the change (orbs,
    // enemies, shots), so they are reported, not held; the landform resources alive must be the same every time.
    const kept = await page.evaluate(() => {
      const now = window.__game.state().round?.index ?? 0;
      const by = new Map();
      for (const { what, round } of window.__uploads.values()) {
        if (round >= now) continue;
        if (!by.has(what)) by.set(what, []);
        by.get(what).push(round);
      }
      return [...by].map(([what, rounds]) => ({ what, rounds: [...new Set(rounds)].sort(), n: rounds.length }));
    });
    const leaks = kept.filter((k) => k.rounds.length >= 2);
    const keptLine = kept.map((k) => `${k.n} x ${k.what} (r${k.rounds.join(',')})`).join('; ') || 'nothing';
    const sameLandforms = between.every((m) => m.landforms === between[0].landforms);
    if (between.length >= 3 && sameLandforms && leaks.length === 0) c.pass(`nothing of a round outlives it (kept once, as caches: ${keptLine}): ${bline}`);
    else c.fail(`something of a round outlives it: ${leaks.map((k) => `${k.what} from rounds ${k.rounds.join(', ')}`).join('; ') || 'landform resources change'}; all kept: ${keptLine}; ${bline}`);
    // The heap inside each round follows the planet's size (every city tile of it is built): reported, not held.
    const line = mem.map((m) => `r${m.round}: ${m.geometries} geometries, ${m.textures} textures, ${m.programs} programs, ${m.sceneObjects} objects, ${m.heapMb} MB (${m.objectsMb} objects + ${m.buffersMb} buffers)`).join(' | ');
    console.log(`  info the heap in each round (not held): ${line}`);
    // The heap with no round alive, after a collection: flat from after round 2 to after round 4 (after round 1 still
    // fills caches: shader variants, models first drawn). HELD_GROWTH_MB: see the note at the constant.
    const hline = held.map((h) => `after r${h.after}: ${h.heapMb} MB (${h.objectsMb} + ${h.buffersMb}, held ${h.ms} ms)`).join(' | ');
    const at = (n) => held.find((h) => h.after === n)?.heapMb;
    const grow = at(4) - at(2);
    if (Number.isFinite(grow) && grow < HELD_GROWTH_MB) c.pass(`the heap with no round alive holds (${grow.toFixed(1)} MB from after r2 to after r4, under ${HELD_GROWTH_MB}): ${hline}`);
    else c.fail(`the heap with no round alive grows (${Number.isFinite(grow) ? grow.toFixed(1) : '?'} MB from after r2 to after r4, limit ${HELD_GROWTH_MB}): ${hline}`);
    s = await state(page);
    c.pass(`an idle player over ${mem.length} short rounds: ${s.counts.deaths} deaths`);
    if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}
