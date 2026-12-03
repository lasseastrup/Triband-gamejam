// The gameplay layer (dev/actors.html): enemies, orbs and effects drawn from a real loopback round on a real planet. A
// round runs sped up until the swarm is at least 40 strong and orbs have been dropped and taken; then every effect on
// the page's panel is triggered (each must show up in the layer's counts and none may throw), the stress mode puts 120
// enemies and 150 orbs on screen at once, and the draw calls and frame times must stay under the bounds below. No
// instance may hold a NaN. Screenshots: tmp/smoke/actors/ (chase and orbit views, each enemy kind close up, waves, orbs,
// a blob in flight, burning ground, stand-in players, the stress swarm).
//
// Run it alone: `node tools/smoke/actors.mjs [base url]` against a running dev server (default http://127.0.0.1:5220/),
// or through tools/smoke.mjs (`--only=actors`).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OUT, checks, log, open, shoot, waitFor } from './lib.mjs';

/** Bounds, generous for a headless browser on a slow machine (measured on a desktop GPU: see src/gameplay/README.md). */
const BOUNDS = {
  enemies: 40,
  /** Whole frame (planet, sea, props and the layer) in draw calls, in a normal round and in the stress mode. */
  drawCalls: 40,
  stressDrawCalls: 45,
  /** The layer's own update (CPU), 95th percentile over the last 240 frames, in ms. */
  layerMsP95: 8,
  /** The whole frame's CPU time (update and render submission), smoothed, in ms. */
  frameMs: 25,
};

const DIR = join(OUT, 'actors');
const g = (page, fn, arg) => page.evaluate(fn, arg);
const st = (page) => page.evaluate(() => window.__actors.state());
const pause = (page, ms) => page.waitForTimeout(ms);
const shot = (page, name) => shoot(page, `actors/${name}.png`);
const trigger = (page, name) => g(page, (n) => window.__actors.trigger(n), name);

async function run({ browser, base }) {
  mkdirSync(DIR, { recursive: true });
  const c = checks('actors');
  const { context, page, problems } = await open(browser, `${base}dev/actors.html?seed=7&players=8&speed=6`, 'actors: the gameplay layer');
  try {
    if (!(await waitFor(page, () => window.__actors?.ready, null, 90000))) return c.fail('the page never came up');
    c.pass('the page came up with a round on the planet');
    // A real click: the browser's rule for starting audio (the engine's one context, the sounds' and the board's).
    await page.mouse.click(420, 420);

    // ---- A sped-up round until the swarm is big and orbs have changed hands ------------------------------------
    const grown = await waitFor(
      page,
      (b) => {
        const s = window.__actors.state();
        // Brutes and spitters join some way into a round: wait for all three kinds.
        const all = s.byKind.grub > 0 && s.byKind.brute > 0 && s.byKind.spitter > 0;
        return s.enemies >= b && all && s.counts.orbsDropped > 0 && s.counts.orbsTaken > 0;
      },
      BOUNDS.enemies,
      120000,
    );
    let s = await st(page);
    log(`  round: t=${s.time.toFixed(0)} s, ${s.enemies} enemies (${JSON.stringify(s.byKind)}), ${s.orbs} orbs, counts ${JSON.stringify(s.counts)}`);
    if (grown) c.pass(`${s.enemies} enemies at once (all three kinds), orbs dropped (${s.counts.orbsDropped}) and taken (${s.counts.orbsTaken})`);
    else c.fail(`the swarm reached ${s.enemies} enemies ${JSON.stringify(s.byKind)} (wanted ${BOUNDS.enemies} of all kinds), orbs dropped ${s.counts.orbsDropped}, taken ${s.counts.orbsTaken}`);
    // Against the sample the layer was given (the session's own count can be a snapshot ahead between frames).
    if (s.layer.enemies < s.drawnSample) c.fail(`the layer draws ${s.layer.enemies} of the ${s.drawnSample} enemies it was given`);
    // Orbs the same way: against the session's table in the frame the layer drew (kills keep dropping orbs at six
    // times speed, so the table now can be ahead of the last frame). The layer also draws orbs still flying or popping.
    if (s.layer.orbs < s.orbsGiven) c.fail(`the layer draws ${s.layer.orbs} of the ${s.orbsGiven} orbs it was given`);
    if (s.counts.waves === 0) c.fail('no shockwave went off in the round');

    // Real time from here (the layer's clock follows the sim, so a quick effect would be over between frames).
    await g(page, () => window.__actors.setSpeed(1));
    await g(page, () => window.__actors.bare(true));
    await pause(page, 600);
    s = await st(page);
    if (s.drawCalls > BOUNDS.drawCalls) c.fail(`${s.drawCalls} draw calls in a round (bound ${BOUNDS.drawCalls})`);
    else c.pass(`${s.drawCalls} draw calls (layer ${s.layer.drawCalls}), ${s.triangles} triangles (layer ${s.layer.triangles}), frame ${s.frameMs.toFixed(2)} ms, layer p95 ${s.layerMsP95.toFixed(2)} ms`);
    await shot(page, 'chase-round');
    // The round's thickest crowd closing in, from above and behind.
    if (await g(page, () => window.__actors.closeUp('swarm', 20, 13))) {
      await pause(page, 250);
      await shot(page, 'round-swarm');
      await g(page, () => window.__actors.clearShot());
    } else c.fail('no crowd to look at');
    await g(page, () => window.__actors.orbitAtMe(1.35));
    await pause(page, 300);
    await shot(page, 'orbit-swarm');
    await g(page, () => window.__actors.setView('chase'));

    // ---- Each enemy kind close up --------------------------------------------------------------------------------
    for (const kind of ['grub', 'brute', 'spitter']) {
      const ok = await g(page, (k) => window.__actors.closeUp(k, k === 'grub' ? 4.5 : 6.5, k === 'grub' ? 1.6 : 2.4), kind);
      if (!ok) {
        c.fail(`no ${kind} to look at`);
        continue;
      }
      await pause(page, 250);
      await shot(page, `kind-${kind}`);
    }
    await g(page, () => window.__actors.clearShot());

    // ---- Every effect on the panel -------------------------------------------------------------------------------
    // What each one must make show up in the layer (read a moment after the trigger), and a screenshot of some.
    const EFFECTS = [
      ['wave', (x) => x.layer.waves > 0, 'wave-plain', 140],
      ['wave big', (x) => x.layer.waves > 0, 'wave-big', 160],
      ['wave fire', (x) => x.layer.waves > 0 && x.layer.fires > 0, 'wave-fire', 160],
      ['wave ice', (x) => x.layer.waves > 0, 'wave-ice', 160],
      ['aftershock', (x) => x.layer.waves > 0, null, 120],
      ['fire ground', (x) => x.layer.fires > 0, 'burning-ground', 700],
      ['arcs', (x) => x.layer.arcs > 0, 'arcs', 60],
      ['blob', (x) => x.layer.blobs > 0, 'blob-in-flight', 550],
      ['orbs', (x) => x.layer.orbs >= 9, 'orbs-values', 600],
      ['take orbs', (x, b) => x.orbs < b.orbs, 'orbs-taken', 120],
      ['expire orbs', (x, b) => x.orbs < b.orbs || b.orbs === 0, null, 120],
      ['hit', (x) => x.layer.bars > 0, 'hit-bars', 120],
      ['slow', (x) => x.fx.slow, 'slowed', 400],
      ['slow', (x) => !x.fx.slow, null, 0],
      ['stun', (x) => x.fx.stun, 'stunned', 400],
      ['stun', (x) => !x.fx.stun, null, 0],
      ['burn', (x) => x.fx.burn, 'burning', 400],
      ['burn', (x) => !x.fx.burn, null, 0],
      // Clear the orbs round the skater (kills keep dropping them) so the shield and the boards are in plain view.
      ['take orbs', () => true, null, 500],
      ['shield', (x) => x.layer.shields > 0, null, 200],
      ['orbit boards', (x) => x.layer.orbitBoards > 0, null, 200],
      ['orbit boards', (x) => x.layer.orbitBoards > 0, 'shield-orbit-boards', 300],
      ['shield', (x) => !x.fx.shield, null, 0],
      ['sparks', (x) => x.layer.particles > 0, 'sparks', 400],
      ['second wind', (x) => x.layer.particles > 0, 'second-wind', 200],
      ['death', (x) => x.layer.particles > 0, 'death', 150],
      ['spawn', (x) => x.layer.particles > 0, 'spawn', 300],
    ];
    const listed = await g(page, () => window.__actors.actions);
    for (const [name, expect, picture, wait] of EFFECTS) {
      if (!listed.includes(name)) {
        c.fail(`the panel has no "${name}"`);
        continue;
      }
      // Close-ups of the effect around the chased skater: from above for the ground ones.
      const ground = name.startsWith('wave') || name === 'aftershock' || name === 'fire ground' || name === 'orbs' || name === 'blob';
      await g(page, (gr) => (gr ? window.__actors.closeUp('above', 12, 9) : window.__actors.closeUp('me', 5, 2)), ground);
      const before = await st(page);
      await trigger(page, name);
      if (wait) await pause(page, wait);
      const x = await st(page);
      if (expect(x, before)) c.pass(`"${name}" shows`);
      else c.fail(`"${name}" did not show (layer ${JSON.stringify(x.layer)})`);
      if (picture) await shot(page, picture);
    }
    await g(page, () => window.__actors.clearShot());
    await pause(page, 1500);

    // ---- Skate juice: every board event shows, and speed, carving and grinding show without one ----------------
    // Seen through the game's own chase camera.
    await g(page, () => {
      window.__actors.clearShot();
      window.__actors.setView('chase');
    });
    for (const [name, picture] of [['push', null], ['ollie', null], ['land', null], ['land big', 'juice-land'], ['carve', null], ['bump', null], ['bail', 'juice-bail'], ['slam', 'juice-slam']]) {
      const before = (await st(page)).layer.skateEvents;
      await trigger(page, name);
      await pause(page, picture ? 180 : 60);
      const x = await st(page);
      if (x.layer.skateEvents > before && x.layer.particles > 0) c.pass(`skate "${name}" shows`);
      else c.fail(`skate "${name}" did not show (events ${before} -> ${x.layer.skateEvents})`);
      if (picture) await shot(page, picture);
    }
    if ((await st(page)).layer.skateFx > 0) c.pass('stars circle over the bailed skater');
    else c.fail('no stars after a bail');
    for (const [toggle, picture] of [['fast', 'juice-fast'], ['carving', 'juice-carve'], ['grind', 'juice-grind']]) {
      await trigger(page, toggle);
      await pause(page, 1200);
      const x = await st(page);
      if (x.layer.skateFx > 0) c.pass(`"${toggle}" shows juice (${x.layer.skateFx} skaters)`);
      else c.fail(`"${toggle}" showed no juice`);
      await shot(page, picture);
      if (toggle !== 'grind') await trigger(page, toggle);
    }
    s = await st(page);
    if (s.layer.skateEvents > 30) c.pass(`${s.layer.skateEvents} board events shown (the riders' own pushes, hops and landings)`);
    else c.fail(`only ${s.layer.skateEvents} board events shown`);

    // ---- Sounds: each one heard alone on the bus's meter, none clipping, the mute working -------------------------
    const audio = await waitFor(page, () => window.__actors.soundState().running, null, 8000);
    if (!audio) c.fail('the audio context never ran (the click should have started it)');
    else {
      await g(page, () => window.__actors.soundSolo(true));
      // The bus's state now, to say with a failure what was sounding and whether the audio clock kept up with the wall clock.
      const solo = await g(page, () => window.__actors.soundState());
      const since = (s) => `${s.voices} voices, ${s.played - solo.played} started since the round's sounds went off, ${(s.time - solo.time).toFixed(2)} s of audio in ${(s.wall - solo.wall).toFixed(2)} s`;
      // What was already sounding rings out first (a death, a respawn or a blob in the air lasts over a second, and a
      // sped-up round starts several a second): then nothing new may start.
      await waitFor(page, () => window.__actors.soundState().voices === 0, null, 6000);
      await pause(page, 400);
      const quiet = await g(page, () => window.__actors.listen(200));
      if (quiet.peak > 0.02) c.fail(`the bus is not quiet with the round's sounds off (peak ${quiet.peak.toFixed(3)}; ${since(await g(page, () => window.__actors.soundState()))})`);
      const names = await g(page, () => window.__actors.sounds);
      const levels = [];
      for (const name of names) {
        await g(page, (n) => window.__actors.sound(n), name);
        const m = await g(page, () => window.__actors.listen(name === 'blob incoming' || name === 'dead' || name === 'respawn' ? 1300 : 650));
        levels.push(`${name} ${m.peak.toFixed(2)}`);
        if (m.peak < 0.01) c.fail(`sound "${name}" is silent (peak ${m.peak.toFixed(4)})`);
        if (m.peak >= 1) c.fail(`sound "${name}" clips (peak ${m.peak.toFixed(3)})`);
        await pause(page, 150);
      }
      log(`  sound peaks: ${levels.join(', ')}`);
      await trigger(page, '20 at once');
      const many = await g(page, () => window.__actors.listen(1500));
      if (many.peak > 0.01 && many.peak < 1) c.pass(`20 sounds at once: peak ${many.peak.toFixed(3)} (no clipping)`);
      else c.fail(`20 sounds at once: peak ${many.peak.toFixed(3)}`);
      await pause(page, 1500);
      const atMute = since(await g(page, () => window.__actors.soundState()));
      log(`  at the mute: ${atMute}`);
      // The mute through a sound still ringing (as a player taps it mid-sound): silent from the end of its 10 ms ramp
      // (`quietFrom`, on the audio clock). The meter holds its last window of audio (`meterWindow`), so the listening
      // starts once that window lies wholly after the ramp, else it would read the sound from before the mute.
      await g(page, () => window.__actors.sound('blob incoming'));
      await trigger(page, 'mute');
      const fell = await waitFor(page, () => {
        const s = window.__actors.soundState();
        return s.quietFrom !== null && s.time >= s.quietFrom + s.meterWindow;
      }, null, 3000);
      if (!fell) c.fail(`the mute never fell quiet on the audio clock (${JSON.stringify(await g(page, () => window.__actors.soundState()))})`);
      await g(page, () => window.__actors.sound('wave big'));
      const muted = await g(page, () => window.__actors.listen(500));
      if (muted.peak < 0.002) c.pass('muted: silent');
      else c.fail(`muted but the bus peaks at ${muted.peak.toFixed(3)} (at the mute: ${atMute})`);
      await trigger(page, 'mute');
      await g(page, () => window.__actors.soundSolo(false));
    }

    // ---- Stand-ins: the loopback bots send no board pack -------------------------------------------------------
    s = await st(page);
    if (s.layer.standIns > 0) c.pass(`${s.layer.standIns} stand-in players`);
    else c.fail('no stand-in players for the bots');
    await g(page, () => window.__actors.orbitAtMe(1.12));
    await pause(page, 300);
    await shot(page, 'orbit-close');
    await g(page, () => window.__actors.setView('chase'));

    // ---- Stress: 120 enemies and 150 orbs ----------------------------------------------------------------------
    await trigger(page, 'stress');
    // The voice cap under a flood: 200 sounds from all around in half a second, on top of the round's own.
    if (audio) {
      await g(page, async () => {
        for (let i = 0; i < 40; i++) {
          for (const n of ['wave', 'enemy dies', 'enemy hit', 'splash', 'other dies']) window.__actors.sound(n);
          await new Promise((r) => setTimeout(r, 12));
        }
      });
    }
    const flood = audio ? await g(page, () => window.__actors.listen(800)) : null;
    await pause(page, 2700);
    s = await st(page);
    if (audio) {
      const v = await g(page, () => window.__actors.soundState());
      log(`  sound: ${v.played} played, ${v.dropped} dropped, at most ${v.peakVoices} at once (cap ${v.cap}), flood peak ${flood.peak.toFixed(3)}`);
      if (v.peakVoices <= v.cap && v.dropped > 0) c.pass(`the voice cap held (${v.peakVoices} of ${v.cap}, ${v.dropped} dropped)`);
      else c.fail(`voice cap: ${v.peakVoices} at once (cap ${v.cap}), ${v.dropped} dropped`);
      if (flood.peak >= 1) c.fail(`the flood clips (peak ${flood.peak.toFixed(3)})`);
    }
    log(`  stress: ${s.layer.enemies} enemies, ${s.layer.orbs} orbs, ${s.drawCalls} draw calls (layer ${s.layer.drawCalls}), ${s.triangles} triangles (layer ${s.layer.triangles}), ${s.layer.particles} particles, frame ${s.frameMs.toFixed(2)} ms (worst ${s.worstFrameMs.toFixed(1)}), layer ${s.layerMs.toFixed(2)} ms (p95 ${s.layerMsP95.toFixed(2)}), ${s.fps.toFixed(0)} fps`);
    if (s.layer.enemies >= 120 && s.layer.orbs >= 150) c.pass('stress: 120 enemies and 150 orbs drawn');
    else c.fail(`stress drew ${s.layer.enemies} enemies and ${s.layer.orbs} orbs`);
    if (s.drawCalls > BOUNDS.stressDrawCalls) c.fail(`stress: ${s.drawCalls} draw calls (bound ${BOUNDS.stressDrawCalls})`);
    if (s.layerMsP95 > BOUNDS.layerMsP95) c.fail(`stress: layer update p95 ${s.layerMsP95.toFixed(2)} ms (bound ${BOUNDS.layerMsP95})`);
    if (s.frameMs > BOUNDS.frameMs) c.fail(`stress: frame ${s.frameMs.toFixed(2)} ms (bound ${BOUNDS.frameMs})`);
    await shot(page, 'stress-chase');
    await g(page, () => window.__actors.closeUp('above', 26, 20));
    await pause(page, 250);
    await shot(page, 'stress-above');
    await trigger(page, 'stress');
    await g(page, () => window.__actors.clearShot());

    // ---- Whole run ---------------------------------------------------------------------------------------------
    s = await st(page);
    if (s.nan) c.fail('an instance matrix holds a NaN');
    else c.pass('no NaN in any instance');
    if (s.errors.length) c.fail(`page errors: ${s.errors.join(' | ')}`);
    c.report(problems);
    if (!problems.length) c.pass('no console errors');
  } finally {
    await context.close();
  }
}

export default { name: 'actors', run };

// Alone: node tools/smoke/actors.mjs [base]
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { chromium } = await import('playwright-core');
  const { failures } = await import('./lib.mjs');
  const { existsSync } = await import('node:fs');
  mkdirSync(OUT, { recursive: true });
  const path = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => existsSync(p));
  const browser = await chromium.launch({ executablePath: path, headless: !process.argv.includes('--headed'), args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default'] });
  try {
    await run({ browser, base: process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5220/' });
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\nactors smoke FAILED (${failures.length})` : '\nactors smoke passed');
  process.exit(failures.length ? 1 : 0);
}
