// The game (index.html), solo (the room runs in the page), on a desktop and on a phone held sideways:
//
// desktop: the title (the name field takes every key, WASD and digits included), Play, playing within seconds; a push,
//   an ollie and a kickflip; the Hud shows the combo and it banks, and the room answers (`banked`, the score goes up);
//   enemies come and a wave of yours hits one; an orb is taken by riding over it; a level-up opens and `menu2` (the
//   2 key) picks the middle card, which shows in `me.upgrades`; the pause screen freezes the solo room; Leave goes back
//   to the title.
// poured (?terraform=1): the round on the poured planet: the room's planet built here, the spawn on the Loop facing
//   along it, enemies down into a bowl, a death there and the respawn on the Loop, a lap of the Loop by the autopilot
//   with enemies never in the sea, a fight on a plaza with orbs on dry ground and one taken, night on the Loop.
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
    // GAME_PARTS=desktop,poured,sea,phone,load,rounds runs only those (while working on one).
    const parts = process.env.GAME_PARTS?.split(',') ?? ['desktop', 'poured', 'sea', 'phone', 'load', 'rounds'];
    if (parts.includes('desktop')) await desktop(browser, base);
    if (parts.includes('poured')) await poured(browser, base);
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
 * Stands on the plaza (`window.__pour.plaza`) and lets the enemies come: one within 8 m, a double kickflip from a
 * standstill on the plaza's centre, the link window run out (the bank, the wave). Until `done(state)`; the last state.
 */
async function plazaFight(page, done, seconds) {
  const end = gameNow(page) + seconds * 1000;
  let s = await state(page);
  while (gameNow(page) < end && !done(s)) {
    if (s.offer) await page.keyboard.press('Digit2');
    const near = s.alive && !s.stunned && !s.combo && (await debug(page, () => window.__game.debug.enemies().some((e) => e.metres < 8)));
    if (near) {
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
  return s;
}

/**
 * The poured planet (?terraform=1, the in-page room, on the fixed clock): the round says it is poured and this page
 * built the room's planet; the spawn is on the Loop facing along it; the first enemies come down into a bowl, and
 * standing there you die and respawn on the Loop facing along it; from there the autopilot rides a lap of the Loop
 * (enemies never in the sea); a fight on a plaza drops orbs on dry ground, and one is taken; night on the Loop. (A round is five minutes:
 * the lap, the fight and the bowl fit in it.)
 */
async function poured(browser, base) {
  const label = 'game-poured';
  const c = checks(label);
  const { context, page, problems } = await open(browser, `${base}?seed=1234&solo&terraform=1&quality=medium&autoplay&name=Pour`, label, DESKTOP);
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
      if (again && again.poured && again.fromSpawn < 0.5 && again.along > 0.99) c.pass(`died in the bowl and respawned on the Loop, facing along it (cos ${again.along.toFixed(4)})`);
      else c.fail(`the respawn: ${JSON.stringify(again)} (${JSON.stringify(s?.counts ?? null)})`);
    }

    // A lap: the autopilot steers at the knot 14 m ahead of the nearest; nothing else touches the board.
    const lap = await page.evaluate(() => {
      const P = window.__pour;
      const D = window.__game.debug;
      const n0 = P.nearest(D.dir());
      const a = P.knot(n0.i);
      const b = P.knot(n0.i + 1);
      P.sign = P.dot([b[0] - a[0], b[1] - a[1], b[2] - a[2]], D.heading()) >= 0 ? 1 : -1;
      P.step = P.L.length / P.L.n;
      P.ahead = Math.max(1, Math.round(14 / P.step));
      P.last = n0.i;
      P.travelled = 0;
      P.off = 0;
      return { length: P.L.length };
    });
    const before = await state(page);
    let worstOff = 0;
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
        if (D.skater() && G.state().alive) {
          const n = P.nearest(D.dir());
          let di = (n.i - P.last) * P.sign;
          if (di > P.L.n / 2) di -= P.L.n;
          if (di < -P.L.n / 2) di += P.L.n;
          P.travelled += di * P.step;
          P.last = n.i;
          P.off = n.metres;
          D.drive(P.knot(n.i + P.sign * P.ahead), true);
        }
        G.advance(0.25);
        const w = P.w;
        const en = D.enemies();
        return {
          travelled: P.travelled,
          off: P.off,
          poured: w.nearPoured(D.dir(), 0),
          enemies: en.length,
          // (The wire rounds directions to 4 decimals: a walker on the waterline may read a few millimetres under.)
          wet: en.filter((e) => w.groundRadius(e.dir) < w.waterRadius - 0.05).length,
        };
      });
      spent.set(page, (spent.get(page) ?? 0) + 250);
      samples++;
      travelled = r.travelled;
      worstOff = Math.max(worstOff, r.off);
      wet = Math.max(wet, r.wet);
      enemiesSeen = Math.max(enemiesSeen, r.enemies);
      if (!r.poured) offConcrete++;
    }
    await debug(page, () => window.__game.debug.drive(null));
    s = await state(page);
    const bails = s.counts.bails - before.counts.bails;
    const lapLine = `${travelled.toFixed(0)} of ${lap.length.toFixed(0)} m in ${(samples / 4).toFixed(0)} s, ${bails} bails, at most ${worstOff.toFixed(1)} m off its centre line, off the concrete in ${offConcrete} of ${samples} samples`;
    if (travelled >= lap.length && bails === 0 && worstOff < 4 && offConcrete === 0) c.pass(`the autopilot rode a lap of the Loop: ${lapLine}`);
    else c.fail(`the lap of the Loop: ${lapLine}`);
    if (enemiesSeen > 0 && wet === 0) c.pass(`enemies on the move (up to ${enemiesSeen}), none ever in the sea`);
    else c.fail(`enemies: up to ${enemiesSeen}, up to ${wet} at once in the sea`);
    await shoot(page, 'game-poured-lap.png');

    // A fight on a plaza: waves kill, orbs drop on dry ground (an orb is a direction: the layer draws it on the ground), one is taken.
    const plaza = await page.evaluate(() => {
      const P = window.__pour;
      const w = P.w;
      const here = window.__game.debug.dir();
      const plazas = w.landforms.filter((lf) => lf.kind === 'plaza' && w.nearPoured(lf.centre, 0) && w.isLand(lf.centre));
      plazas.sort((x, y) => P.dot(y.centre, here) - P.dot(x.centre, here));
      const p = plazas[0];
      if (!p) return null;
      window.__pour.plaza = p.centre;
      window.__game.debug.place(p.centre, null, 0);
      return { name: p.name };
    });
    if (!plaza) c.fail('no plaza');
    else {
      const f0 = await state(page);
      s = await plazaFight(page, (x) => x.counts.kills > f0.counts.kills && x.orbs > 0, 90);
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
      const line = `${s.counts.kills - f0.counts.kills} kills, ${orbs.length} orbs down: ${orbs.filter((o) => o.poured).length} on concrete, ${odd.length} in the sea`;
      if (s.counts.kills > f0.counts.kills && orbs.length > 0 && odd.length === 0) c.pass(`a fight on ${plaza.name}: ${line}`);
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
    for (let i = 0; i < 40 && !(await page.locator('.sp-pausebtn').isVisible()); i++) await tick(page, 100);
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
      await tick(page, 1500);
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
