// The yard (dev/yard.html): the bear rides the board. Pushing goes faster than 2 m/s with the push foot on the ground
// when the push lands; an ollie (crouch, pop, air, landing) and a kickflip go through the rider's states in order; a
// grind on the flat bar plays a grind state; rolling backwards plays the mirrored (fakie) clips; the helmet takes a new
// colour. The first push from Cruise has a foot down; each take-off goes into Ollie Jump once (no flip-flop); no impact
// on open ground, and every impact names a collider at the chassis. Screenshots of the telling poses go to
// tmp/smoke/yard-*.png.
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
/** How far (m) the collider an impact names may be from the chassis at the event: the backstop stops the board short. */
const IMPACT_NEAR = 0.3;
/**
 * The board's own events as they come (the page's log keeps only their type): every impact with what it names and how
 * far that collider is from the chassis then, and a pause on the first animated push (not the kick start) when armed.
 */
const watchEvents = (page) => page.evaluate(() => {
  const G = window.__game, D = G.debug, W = (window.__smoke = { impacts: [], pausePush: false });
  D.rig.onEvent((e) => {
    const t = G.state().time;
    if (e.type === 'push' && !e.kick && W.pausePush) {
      W.pausePush = false;
      G.pause(true);
    }
    if (e.type !== 'impact') return;
    const other = e.collider != null ? D.world.getCollider(e.collider) : null;
    let near = null;
    if (other) for (const c of D.rig.board.chassis.colliders) {
      const hit = c.contactCollider(other, 1);
      if (hit) near = Math.min(near ?? Infinity, Math.max(0, hit.distance));
    }
    W.impacts.push({ t: Math.round(t * 100) / 100, speed: Math.round(e.speed * 100) / 100, source: e.source, collider: other ? e.collider : null, near: near == null ? null : Math.round(near * 1000) / 1000 });
  });
});
const impactsSince = (page, t0) => page.evaluate((t) => window.__smoke.impacts.filter((e) => e.t >= t), t0);
/** One take-off: into the jump once, no Ollie Jump > Land > Ollie Jump flip-flop. */
function takeOff(c, what, seen) {
  const jumps = seen.filter((x) => x === 'Ollie Jump').length;
  if (jumps === 1) c.pass(`${what}: one take-off, no flip-flop`);
  else c.fail(`${what}: the take-off went into 'Ollie Jump' ${jumps} times: ${seen.join(' > ')}`);
}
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
      await watchEvents(page);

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
      let t0 = (await state(page)).time;
      // The first push from Cruise: the clock stops on its event (the clip's foot-down frame; the kick start before it is
      // a silent physics push with no event of its own in Featherless), and a sole is on the ground.
      await page.evaluate(() => (window.__smoke.pausePush = true));
      await page.evaluate(() => window.__game.input.stick(0, 1, 2));
      const firstPush = await untilPaused(page);
      await page.evaluate(() => (window.__smoke.pausePush = false));
      if (!firstPush) c.fail('no first push event after the stick went forward');
      else {
        await look(page, FRONT_LOW);
        await shoot(page, 'yard-push-first.png');
        await look(page, null);
        if (firstPush.rider.sole < 0.06) c.pass(`the first push lands with a foot down (${firstPush.rider.state}, lowest sole ${(firstPush.rider.sole * 100).toFixed(1)} cm over the ground, ${(firstPush.time - t0).toFixed(2)} s after the stick)`);
        else c.fail(`at the first push the rider is in '${firstPush.rider.state}' with its lowest sole ${firstPush.rider.sole} m up`);
        await resume(page);
      }
      s = await runGameTime(page, Math.max(0.2, 1.2 - ((firstPush?.time ?? t0) - t0)), (x) => (top = Math.max(top, x.speed)));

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
      // From the start of the lane again with a short push, so the board is not at the north fence (a slam there is a
      // bail, and the stun would swallow the ollie).
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 0.5);
      await page.evaluate(() => window.__game.input.stick(0, 1, 0.8));
      await runGameTime(page, 1.0);
      t0 = (await state(page)).time;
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
      takeOff(c, 'ollie', ollieStates);
      if (inOrder(ollieStates, ['Ollie Charge Up', 'Ollie Jump', ['Land Low', 'Land High'], ['Cruise', 'Push']])) c.pass(`the rider's ollie: ${ollieStates.join(' > ')}`);
      else c.fail(`the rider's states through the ollie are off: ${ollieStates.join(' > ')}`);

      // ---- Kickflip: pushing off again, the stick left just before letting go (in slow motion, so the gesture's timing
      // is exact), then the stick right in the air for a 180 ----------------------------------------------------------
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 0.5);
      await page.evaluate(() => window.__game.input.stick(0, 1, 1.6));
      await runGameTime(page, 1.7);
      await page.evaluate(() => window.__game.timeScale(0.25));
      t0 = (await state(page)).time;
      await page.evaluate(() => window.__game.input.hold('action', 0.6));
      await runGameTime(page, 0.5);
      await page.evaluate(() => window.__game.input.stick(-1, 0, 0.06));
      // The spin starts after the release (a stick right before it would draw a heelflip).
      await runGameTime(page, 0.12);
      await page.evaluate(() => window.__game.input.stick(1, 0, 0.6));
      await runGameTime(page, 0.16);
      await still(page, 'yard-kickflip.png', FRONT);
      await page.evaluate(() => window.__game.timeScale(1));
      s = await runGameTime(page, 1.4);
      await look(page, null);
      takeOff(c, 'kickflip', statesSince(s, t0));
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

      // ---- Impacts: none on open ground (a short push and an ollie, clear of the fences), and each one names a collider
      // that is there, at the chassis --------------------------------------------------------------------------------
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await runGameTime(page, 0.5);
      t0 = (await state(page)).time;
      await page.evaluate(() => window.__game.input.stick(0, 1, 0.8));
      await runGameTime(page, 0.9);
      await page.evaluate(() => window.__game.input.hold('action', 0.4));
      await runGameTime(page, 1.6);
      const quiet = await impactsSince(page, t0);
      if (!quiet.length) c.pass('no impact from a push and an ollie on open ground');
      else c.fail(`a push and an ollie on open ground reported impacts: ${JSON.stringify(quiet)}`);
      const impacts = await impactsSince(page, 0);
      const stray = impacts.filter((e) => e.collider == null || e.near == null || e.near > IMPACT_NEAR);
      if (!stray.length) c.pass(`every impact names what it hit (${impacts.length}: ${impacts.map((e) => `${e.t}:${e.source}#${e.collider}`).join(' ') || 'none'})`);
      else c.fail(`impacts with nothing hit: ${JSON.stringify(stray)}`);

      // ---- The game's combo tracker names the same tricks as upstream's TrickScorer (the whole run: the ollies, the
      // kickflip with its 180, the grind) ------------------------------------------------------------------------------
      s = await state(page);
      const log = s.trickLog;
      const same = log.tracker.length === log.upstream.length && log.tracker.every((x, i) => x === log.upstream[i]);
      const hasAll = log.tracker.includes('Ollie') && log.tracker.some((x) => /Kickflip/.test(x)) && log.tracker.some((x) => /grind|slide|50/i.test(x));
      if (same && hasAll) c.pass(`the combo tracker names what upstream's TrickScorer names: ${log.tracker.join(', ')}`);
      else c.fail(`the combo tracker and upstream differ: tracker [${log.tracker.join(', ')}], upstream [${log.upstream.join(', ')}]`);

      // ---- A locked flip pops as a plain ollie: the heelflip with the starting tricks only ----------------------------
      await page.evaluate(() => {
        const D = window.__game.debug;
        D.rig.board.unlocked = new Set(['Ollie', 'kickflip', 'shoveit', '50-50', 'Boardslide']);
        window.__game.place(-1.2, 8.6, 0);
      });
      await runGameTime(page, 0.5);
      await page.evaluate(() => window.__game.timeScale(0.25));
      t0 = (await state(page)).time;
      await page.evaluate(() => window.__game.input.hold('action', 0.6));
      await runGameTime(page, 0.5);
      await page.evaluate(() => window.__game.input.stick(1, 0, 0.06));
      await runGameTime(page, 0.3);
      await page.evaluate(() => window.__game.timeScale(1));
      s = await runGameTime(page, 1.2);
      await page.evaluate(() => (window.__game.debug.rig.board.unlocked = null));
      const locked = s.events.find((e) => e.t > t0 && e.type === 'ollie');
      if (locked && !locked.detail) c.pass('a locked heelflip pops as a plain ollie');
      else c.fail(`the locked heelflip: ${locked ? `ollie (${locked.detail})` : 'no ollie'}`);

      // ---- The grind jump assist from either side of the flat bar: an ollie 0.6 m off it with the stick held at it
      // comes down in a grind, from the right and from the left, regular and fakie; without the assist, it does not. The
      // flat bar rides solo (the ledge stands 0.2 m off its right side) --------------------------------------------------
      const jumps = [
        { side: 0.6, dir: 1, fakie: false, on: true },
        { side: -0.6, dir: 1, fakie: false, on: true },
        { side: 0.6, dir: -1, fakie: true, on: true },
        { side: -0.6, dir: -1, fakie: true, on: true },
        { side: 0.6, dir: 1, fakie: false, on: false },
        { side: -0.6, dir: 1, fakie: false, on: false },
      ];
      for (const j of jumps) {
        t0 = (await state(page)).time;
        await page.evaluate((o) => {
          window.__game.jumpAssist(o.on);
          window.__game.railJump('FlatBar', { side: o.side, dir: o.dir, fakie: o.fakie, speed: 6 });
        }, j);
        s = await runGameTime(page, 2.2);
        // Only a grind the ollie comes down in counts (not riding into the bar after landing beside it).
        const after = s.events.filter((e) => e.t > t0);
        const pop = after.findIndex((e) => e.type === 'ollie');
        const down = after.findIndex((e, i) => i > pop && (e.type === 'land' || e.type === 'grindStart'));
        const grind = pop >= 0 && down >= 0 && after[down].type === 'grindStart' ? after[down].detail || 'grind' : null;
        const what = `ollie 0.6 m to the flat bar's ${j.side > 0 ? 'right' : 'left'}, ${j.fakie ? 'fakie' : 'regular'}, ${j.dir > 0 ? 'along' : 'back along'} it, stick at it, assist ${j.on ? 'on' : 'off'}`;
        if (pop < 0) c.fail(`${what}: no ollie`);
        else ((j.on ? !!grind : !grind) ? c.pass : c.fail)(`${what}: ${grind ? `grinds (${grind})` : 'no grind'}`);
      }
      await page.evaluate(() => {
        window.__game.jumpAssist(true);
        window.__game.place(-1.2, 8.6, 0);
      });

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
