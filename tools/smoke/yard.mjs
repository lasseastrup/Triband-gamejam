// The yard (dev/yard.html): the bear rides the board. Pushing goes faster than 2 m/s with the push foot on the ground
// when the push lands; an ollie (crouch, pop, air, landing) and a kickflip go through the rider's states in order; a
// grind on the flat bar plays a grind state; rolling backwards plays the mirrored (fakie) clips; the helmet takes a new
// colour. Screenshots of the telling poses go to tmp/smoke/yard-*.png.
import { checks, countPixels, open, runGameTime, shoot, state, untilPaused, waitFor } from './lib.mjs';

/** The flat bar's run-ups that land a grind (heading off the rail in degrees, seconds before the pop), tried in turn. */
const GRIND_RUNS = [[30, 0.45], [45, 0.6], [15, 0.45], [60, 0.45], [30, 0.75], [45, 0.45], [15, 0.6], [60, 0.75], [135, 0.75], [225, 0.6]];
const FLAT_BAR = { x: 4, z: 15.2 };
const GRIND_SPEED = 4.5;

/** Is `want` (each entry a state name or a list of alternatives) a subsequence of the states seen? */
export function inOrder(seen, want) {
  let i = 0;
  for (const s of seen) if (i < want.length && [want[i]].flat().includes(s)) i++;
  return i === want.length;
}

const look = (page, offset) => page.evaluate((o) => window.__game.look(o), offset);
const pauseOn = (page, what) => page.evaluate((w) => window.__game.pauseOn(w), what);
const resume = (page) => page.evaluate(() => window.__game.pause(false));
/** A screenshot with the clock stopped (taking one costs real time, in which the game would run on). */
async function still(page, name, offset = null) {
  await page.evaluate(() => window.__game.pause(true));
  if (offset) await look(page, offset);
  const png = await shoot(page, name);
  if (offset) await look(page, null);
  await page.evaluate(() => window.__game.pause(false));
  return png;
}
/** Views of the rider: from in front of it and a little ahead (it faces west, -X, riding north), inside the fence. */
const FRONT = [-1.3, 0.2, 2.6];
const FRONT_LOW = [-1.3, -0.4, 2.3];
const statesSince = (s, t0) => s.riderStates.filter((x) => x.t >= t0).map((x) => x.state);
/** Red-dominant and green-dominant pixels: the helmet in its two test colours. */
const reddish = (png, box) => countPixels(png, (r, g, b) => r > 120 && r > g * 1.8 && r > b * 1.8, box);
const greenish = (png, box) => countPixels(png, (r, g, b) => g > 120 && g > r * 1.6 && g > b * 1.6, box);

export default {
  name: 'yard',
  async run({ browser, base }) {
    const label = 'yard';
    const c = checks(label);
    const { context, page, problems, responses } = await open(browser, `${base}dev/yard.html`, label);
    try {
      if (!(await waitFor(page, () => !!window.__game, null, 60000))) return c.fail('window.__game never appeared');
      c.pass('window.__game is there');
      // A real key press: it starts the audio (browsers allow sound only after one), so the sounds are fetched too.
      await page.keyboard.press('ShiftLeft');

      // ---- The bear -------------------------------------------------------------------------------------------------
      let s = await state(page);
      const rider = s.rider;
      if (rider?.kind === 'bear' && rider.bones.length === 5) c.pass(`the bear rides, its bones found: ${rider.bones.join(', ')}`);
      else c.fail(`no bear on the board (rider: ${JSON.stringify(rider)})`);

      // A clear run down the yard's west side, heading north (+Z), away from the pieces.
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 1.0);
      s = await state(page);
      if (!s.grounded) c.fail(`the board is not on the ground after being placed (${JSON.stringify(s)})`);
      if (s.rider.state !== 'Cruise') c.fail(`standing still, the rider is in '${s.rider.state}', not 'Cruise'`);
      await shoot(page, 'yard-start.png');
      await still(page, 'yard-stand.png', FRONT);

      // ---- Push: the stick forward for 2 s --------------------------------------------------------------------------
      let top = 0;
      let t0 = s.time;
      await page.evaluate(() => window.__game.input.stick(0, 1, 2));
      s = await runGameTime(page, 1.2, (x) => (top = Math.max(top, x.speed)));
      // The foot-down frame of a push in full swing: the clock stops on the push event, and a sole is on the ground.
      await pauseOn(page, 'push');
      const atPush = await untilPaused(page);
      await pauseOn(page, null);
      if (!atPush) c.fail('no push event to stop at while pushing');
      else {
        await look(page, FRONT_LOW);
        await shoot(page, 'yard-push-foot.png');
        await look(page, null);
        if (atPush.rider.state === 'Push' && atPush.rider.sole < 0.06) c.pass(`the push lands with a foot down (lowest sole ${(atPush.rider.sole * 100).toFixed(1)} cm over the ground)`);
        else c.fail(`at the push event the rider is in '${atPush.rider.state}' with its lowest sole ${atPush.rider.sole} m up`);
        await resume(page);
      }
      s = await runGameTime(page, 0.85, (x) => (top = Math.max(top, x.speed)));
      if (top > 2) c.pass(`pushing forward for 2 s: ${top.toFixed(2)} m/s at best`);
      else c.fail(`pushing forward for 2 s only reached ${top.toFixed(2)} m/s`);
      const pushes = s.events.filter((e) => e.t > t0 && e.type === 'push').length;
      if (inOrder(statesSince(s, t0), ['Push']) && pushes >= 2) c.pass(`the rider went into 'Push' and pushed ${pushes} times`);
      else c.fail(`pushing: rider states ${statesSince(s, t0).join(' > ')}, ${pushes} push events`);
      await still(page, 'yard-push.png');

      // ---- Ollie: crouch for 0.5 s, let go, and watch the board leave the ground and come back ----------------------
      t0 = s.time;
      // Held longer than a full charge needs (the charge time depends on the physics step).
      await page.evaluate(() => window.__game.input.hold('action', 0.6));
      await runGameTime(page, 0.45);
      await page.evaluate(() => window.__game.pause(true));
      await look(page, FRONT);
      await shoot(page, 'yard-crouch.png');
      await pauseOn(page, 'ollie');
      await resume(page);
      await untilPaused(page);
      await pauseOn(page, null);
      await page.evaluate(() => window.__game.timeScale(0.25));
      await resume(page);
      await runGameTime(page, 0.22);
      await still(page, 'yard-ollie-air.png');
      await pauseOn(page, 'land');
      await untilPaused(page);
      await pauseOn(page, null);
      await shoot(page, 'yard-ollie-land.png');
      await page.evaluate(() => window.__game.timeScale(1));
      await resume(page);
      await look(page, null);
      let sawAir = false;
      s = await runGameTime(page, 1.5, (x) => {
        if (x.airborne) sawAir = true;
      });
      const after = s.events.filter((e) => e.t > t0);
      const ollie = after.find((e) => e.type === 'ollie');
      const landed = ollie && after.find((e) => (e.type === 'land' || e.type === 'ollieLanded') && e.t > ollie.t);
      if (ollie) c.pass(`ollie event at ${ollie.t.toFixed(2)} s`);
      else c.fail(`no ollie event after holding and releasing the action button (events: ${after.map((e) => e.type).join(', ') || 'none'})`);
      if (sawAir || s.lastAirborneAt > t0) c.pass(`airborne (last at ${s.lastAirborneAt.toFixed(2)} s)`);
      else c.fail('never airborne after the ollie');
      if (landed) c.pass(`landed (${landed.type} at ${landed.t.toFixed(2)} s)`);
      else c.fail(`no landing after the ollie (events: ${after.map((e) => e.type).join(', ')})`);
      if (!s.grounded) c.fail('not back on the ground 1.5 s after the ollie');
      const ollieStates = statesSince(s, t0);
      if (inOrder(ollieStates, ['Ollie Charge Up', 'Ollie Jump', ['Land Low', 'Land High'], ['Cruise', 'Push']])) c.pass(`the rider's ollie: ${ollieStates.join(' > ')}`);
      else c.fail(`the rider's states through the ollie are off: ${ollieStates.join(' > ')}`);

      // ---- Kickflip: pushing off again, the stick left just before letting go (in slow motion, so the gesture's timing
      // is exact) ------------------------------------------------------------------------------------------------------
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 0.5);
      await page.evaluate(() => window.__game.input.stick(0, 1, 1.6));
      await runGameTime(page, 1.7);
      await page.evaluate(() => window.__game.timeScale(0.25));
      t0 = (await state(page)).time;
      await page.evaluate(() => window.__game.input.hold('action', 0.6));
      await runGameTime(page, 0.5);
      await page.evaluate(() => window.__game.input.stick(-1, 0, 0.06));
      await runGameTime(page, 0.28);
      await still(page, 'yard-kickflip.png', FRONT);
      await page.evaluate(() => window.__game.timeScale(1));
      s = await runGameTime(page, 1.4);
      await look(page, null);
      const flip = s.events.find((e) => e.t > t0 && e.type === 'ollie');
      const flipLanded = s.events.find((e) => e.t > t0 && e.type === 'flipLanded');
      if (flip?.detail === 'Kickflip' && flipLanded && inOrder(statesSince(s, t0), ['Ollie Charge Up', 'Ollie Jump', ['Land Low', 'Land High']])) c.pass(`kickflip: ${flip.detail}, ${flipLanded.detail}; rider ${s.riderStates.filter((x) => x.t >= t0).map((x) => `${x.t}:${x.state}`).join(' > ')} events ${s.events.filter((e) => e.t > t0).map((e) => `${e.t}:${e.type}`).join(' ')}`);
      else c.fail(`no clean kickflip from the gesture (rider ${statesSince(s, t0).join(' > ')}; events: ${s.events.filter((e) => e.t > t0).map((e) => e.type + (e.detail ? `(${e.detail})` : '')).join(' ')})`);

      // ---- A grind on the flat bar ---------------------------------------------------------------------------------
      let grind = null;
      for (const [deg, lead] of GRIND_RUNS) {
        const a = (deg * Math.PI) / 180;
        const dist = GRIND_SPEED * lead + 0.6;
        const from = [FLAT_BAR.x - Math.cos(a) * dist, FLAT_BAR.z - Math.sin(a) * dist, Math.atan2(Math.cos(a), Math.sin(a)), GRIND_SPEED];
        await page.evaluate((f) => window.__game.launch(...f), from);
        t0 = (await state(page)).time;
        await runGameTime(page, Math.max(0, lead - 0.3));
        await page.evaluate(() => window.__game.input.hold('action', 0.3));
        await pauseOn(page, 'grindStart');
        const g = await untilPaused(page, 6000);
        await pauseOn(page, null);
        if (g?.grinding) {
          await resume(page);
          await runGameTime(page, 0.1);
          await page.evaluate(() => window.__game.pause(true));
          await look(page, [0.4, 0.5, -2.8]);
          await shoot(page, 'yard-grind.png');
          await look(page, null);
          await resume(page);
          s = await runGameTime(page, 1.5);
          grind = { style: g.grindStyle, states: statesSince(s, t0) };
          break;
        }
        await resume(page);
        await runGameTime(page, 1.0);
      }
      if (grind && grind.states.some((x) => x.startsWith('Grind'))) c.pass(`grind: ${grind.style}; rider ${grind.states.join(' > ')}`);
      else c.fail(`no grind on the flat bar in ${GRIND_RUNS.length} run-ups${grind ? ` (rider ${grind.states.join(' > ')})` : ''}`);

      // ---- Fakie: rolling backwards plays the mirrored clips ------------------------------------------------------
      await page.evaluate(() => window.__game.launch(5, 22, 0, -3.5));
      s = await runGameTime(page, 0.8);
      await still(page, 'yard-fakie.png', [-1.6, 0.1, -1.6]);
      if (s.fakie && s.rider.mirror > 0.9) c.pass(`riding fakie on the mirrored clips (weight ${s.rider.mirror})`);
      else c.fail(`rolling backwards: fakie ${s.fakie}, mirrored clips' weight ${s.rider.mirror}, rider '${s.rider.state}'`);

      // ---- The helmet's colour, changed at run time ----------------------------------------------------------------
      await page.evaluate(() => window.__game.place(5, 12, 0));
      await runGameTime(page, 0.5);
      await look(page, [-2.4, 0.7, 0.3]);
      const box = [0.25, 0.0, 0.75, 0.6];
      const red = reddish(await shoot(page, 'yard-helmet-red.png'), box);
      await page.evaluate(() => window.__game.helmet('#22cc33'));
      await runGameTime(page, 0.1);
      const shot = await shoot(page, 'yard-helmet-green.png');
      const green = greenish(shot, box);
      const redAfter = reddish(shot, box);
      await look(page, null);
      if (red > 500 && green > 500 && redAfter < red / 4) c.pass(`the helmet is red (${red} px), then green (${green} px)`);
      else c.fail(`the helmet's colour: ${red} red px, then ${green} green px and ${redAfter} red px (tmp/smoke/yard-helmet-*.png)`);

      s = await state(page);
      if (s.errors.length) c.fail(`state().errors: ${s.errors.join(' | ')}`);

      // The assets came from public/ through the engine's assetUrl.
      const ok = (part) => responses.filter((r) => r.url().includes(part) && r.status() === 200).length;
      const sounds = ok('/models/sfx/');
      if (ok('/models/SneakySasquatch_Skateboard.fbx') && ok('/models/Skatepark.fbx') && ok('/models/bear.glb')) c.pass('models loaded (board, park, bear)');
      else c.fail('the board, park or bear model was not loaded');
      if (sounds >= 20) c.pass(`${sounds} sounds loaded`);
      else c.fail(`only ${sounds} of 20 sounds loaded`);
    } finally {
      c.report(problems);
      await context.close();
    }
  },
};
