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

/**
 * PLANET: the board changes for the skater-terraformed planet (src/skate/GEOMETRY.md section 9), checked on lab pieces
 * built in code (`dev/yard.html?lab=1`, dev/yardLab.ts) with the page's clock stopped and the board stepped by hand at
 * the 0.02 s tick, the stick scripted: an air off a bowl's lip curved in plan lands back in; a surface's `topYAt` is what
 * the pump reads; a closed coping grinds round and round; a dead stop against a wall is one `impact` (source 'stop',
 * naming the wall, a slam), and none comes from a landing, a sideways landing (the revert), a hard brake, a grind on
 * and off, or riding a half pipe.
 */
async function labChecks(browser, base, c, problems) {
  const { context, page, problems: labProblems } = await open(browser, `${base}dev/yard.html?lab=1`, 'yard-lab');
  try {
    if (!(await waitFor(page, () => !!window.__game?.debug?.lab, null, 60000))) return c.fail('lab: window.__game.debug.lab never appeared');
    const r = await page.evaluate(() => {
      const G = window.__game, D = G.debug, rig = D.rig, bd = rig.board, S = bd.state, ch = bd.chassis, lab = D.lab;
      G.pause(true);
      const deg = Math.PI / 180, out = {};
      let tick = 0, stick = null, action = false;
      const ev = [];
      rig.onEvent((e) => ev.push({ tick, ...e }));
      rig.input = {
        sample: () => {
          let w = null;
          if (stick === 'travel') {
            const v = ch.linearVelocity, h = Math.hypot(v.x, v.z);
            w = h > 0.2 ? [v.x / h, v.z / h] : [ch.forward.x, ch.forward.z];
          } else if (typeof stick === 'function') w = stick();
          else if (stick) w = stick;
          if (!w) return { move: { x: 0, y: 0 }, action };
          const { f, r } = rig.cam.groundBasis();
          return { move: { x: r.x * w[0] + r.z * w[1], y: f.x * w[0] + f.z * w[1] }, action };
        },
      };
      const run = (n, each) => {
        const e0 = ev.length;
        for (let i = 0; i < n; i++) {
          D.tick(); // the page's own tick (the board, the world, the combo tracker) and its frame (the rider pushes)
          tick++;
          if (each && each(i) === false) break;
        }
        return ev.slice(e0);
      };
      const launch = (x, y, z, yaw, v, s = null) => {
        if (S.isGrinding) bd.grind.endGrind(false);
        stick = s;
        action = false;
        rig.place({ x, y, z }, yaw);
        ch.setLinearVelocity({ x: Math.sin(yaw) * v, y: 0, z: Math.cos(yaw) * v });
        ch.setAngularVelocity({ x: 0, y: 0, z: 0 });
      };
      const impacts = (e) => e.filter((x) => x.type === 'impact');
      const H = 3 * (1 - Math.cos(75 * deg));

      // An air off a bowl's lip curved in plan (5 m, the wall met 60° off square) lands back in, and without the fix?
      for (const follow of [true, false]) {
        lab.clear();
        bd.vert.followCurvedLip = follow;
        const C = [200, 0, 0], Rp = 5;
        lab.bowl({ at: C, planRadius: Rp, radius: 3, height: H, deckOut: 4 });
        const yaw = Math.PI / 2 + 60 * deg;
        launch(C[0] - Math.sin(yaw) * 1.5, 0, C[2] - Math.cos(yaw) * 1.5, yaw, 7, 'travel');
        const downs = [];
        run(600, () => {
          for (const e of ev) if (e.tick === tick - 1 && e.type === 'vertLanded') downs.push(Math.hypot(ch.position.x - C[0], ch.position.z - C[2]));
        });
        out[follow ? 'curve' : 'straight'] = { airs: downs.length, out: downs.filter((d) => d >= Rp).length, downs: downs.map((d) => Math.round(d * 100) / 100) };
      }
      bd.vert.followCurvedLip = true;

      // topYAt: a quarter pipe whose topY says 0.3 m (far too low), with and without a topYAt giving its lip.
      for (const at of [false, true]) {
        lab.clear();
        const qp = lab.quarterPipe({ at: [100, 0, 0], radius: 3, height: H, width: 8, deck: 3, topY: 0.3 });
        const info = D.park.surfaceOf(qp.colliders[0]);
        if (at) info.topYAt = () => H;
        else delete info.topYAt;
        let peak = -9;
        launch(100, 0, -14, 0, 7, 'travel');
        const e = run(300, () => {
          peak = Math.max(peak, ch.position.y);
          if (ch.position.z < -3 && ch.linearVelocity.z < -1) return false;
        });
        out[at ? 'topYAt' : 'topYLow'] = { peakAboveLip: Math.round((peak - H) * 100) / 100, pops: e.filter((x) => x.type === 'vertPop').length };
      }

      // A closed coping: rolled into from the deck at 20°, the board grinds round and round.
      {
        lab.clear();
        const C = [200, 0, 0], Rp = 6;
        lab.bowl({ at: C, planRadius: Rp, radius: 3, height: H, coping: true, deckOut: 4 });
        launch(C[0] + Rp + 1, H, C[2] + 2.5, Math.PI + 20 * deg, 7.5, 'travel');
        let last = Math.atan2(ch.position.z - C[2], ch.position.x - C[0]), swept = 0;
        const e = run(500, () => {
          const a = Math.atan2(ch.position.z - C[2], ch.position.x - C[0]);
          let d = a - last;
          if (d > Math.PI) d -= 2 * Math.PI;
          if (d < -Math.PI) d += 2 * Math.PI;
          last = a;
          if (S.isGrinding) swept += d;
        });
        out.coping = { starts: e.filter((x) => x.type === 'grindStart').length, laps: Math.round((Math.abs(swept) / (2 * Math.PI)) * 100) / 100, grinding: S.isGrinding };
      }

      // The dead stop: square into a 2 m wall at 8 m/s.
      {
        lab.clear();
        const wall = lab.block({ at: [200, 1, 5], half: [6, 1, 0.5] });
        launch(200, 0, 0, 0, 8);
        const e = impacts(run(60));
        out.wall = { n: e.length, sources: e.map((x) => x.source), closing: e.map((x) => Math.round((x.closing ?? 0) * 100) / 100), names: e.every((x) => x.collider === wall.colliders[0].handle) };
      }
      // ... and none from these.
      const quiet = {};
      lab.clear();
      lab.block({ at: [200, 1, -10], half: [3, 1, 10] });
      launch(200, 2.03, -4, 0, 8);
      quiet['a 2 m drop onto flat ground at 8 m/s'] = impacts(run(150)).length;
      lab.clear();
      launch(200, 1.5, 0, 90 * deg, 0);
      ch.setLinearVelocity({ x: 0, y: 0, z: 8 });
      quiet['landing turned 90° to the travel at 8 m/s (the revert)'] = impacts(run(150)).length;
      launch(200, 0, -20, 0, 8, [0, -1]);
      quiet['a hard brake from 8 m/s'] = impacts(run(150)).length;
      {
        lab.clear();
        const p = lab.block({ at: [120, 0.5, 0], half: [0.1, 0.1, 0.1], railOnly: true });
        lab.addRail(p, 'R20', [[100, 0.5, 0], [120, 0.5, 0]], false, 0.03);
        launch(98, 0, -0.9, Math.atan2(1, 0.12), 8, 'travel');
        action = true;
        let released = false;
        const e = run(250, () => {
          if (!released && Math.abs(ch.position.z) < 0.75) {
            action = false;
            released = true;
          }
        });
        quiet[`an ollie onto a 20 m rail and off its end (${e.some((x) => x.type === 'grindStart') ? 'grinds' : 'NO GRIND'})`] = impacts(e).length;
      }
      {
        lab.clear();
        lab.quarterPipe({ at: [100, 0, 1.5], yaw: 0, radius: 3, height: H, width: 8, deck: 3 });
        lab.quarterPipe({ at: [100, 0, -1.5], yaw: Math.PI, radius: 3, height: H, width: 8, deck: 3 });
        launch(100, 0, 0, 0, 6, 'travel');
        const e = run(400);
        quiet[`8 s in a half pipe (${e.filter((x) => x.type === 'vertPop').length} vert pops)`] = impacts(e).length;
      }
      {
        // A respawn: riding at 8 m/s, then put 1 m in front of a wall facing the old travel (the game's place after a
        // bail): the speed it had is not a stop against that wall.
        lab.clear();
        lab.block({ at: [200, 1, 5], half: [6, 1, 0.5] });
        launch(200, 0, -30, 0, 8);
        run(30);
        rig.place({ x: 200, y: 0, z: 3.5 }, 0);
        quiet['placed 1 m before a wall after riding at it at 8 m/s (a respawn)'] = impacts(run(40)).length;
      }
      out.quiet = quiet;

      // The carve grind (grind.js tryCarveGrind): carving along a wall just under its coping locks onto it.
      const carve = {};
      const lockOf = (e) => e.find((x) => x.type === 'grindStart');
      const along = (k) => [1 / Math.hypot(1, k), k / Math.hypot(1, k)];
      const heading = (a) => Math.atan2(Math.cos(a * deg), Math.sin(a * deg));
      {
        // A straight quarter pipe (R 3, lip 75°), met 20° off its lip line at 6.5 m/s, the stick along it turned a little
        // into the wall (0.2: harder rolls the board up over the coping into an ordinary grind); with
        // only 50-50 and Boardslide unlocked; then the combo tracker's list.
        lab.clear();
        lab.quarterPipe({ at: [120, 0, 0], radius: 3, height: H, width: 80, deck: 3, coping: true });
        bd.unlocked = new Set(['50-50', 'Boardslide']);
        const before = G.state().trickLog.tracker.length;
        launch(102, 0, -0.5, heading(20), 6.5, along(0.2));
        const e = run(320);
        const g = lockOf(e), end = g && e.find((x) => x.type === 'grindEnd' && x.tick > g.tick);
        const seconds = end ? end.seconds : g && S.isGrinding ? (tick - g.tick) * 0.02 : null;
        carve.quarter = { carve: !!g?.carve, style: g?.style ?? null, seconds: seconds === null ? null : Math.round(seconds * 100) / 100, tracker: G.state().trickLog.tracker.slice(before) };
        bd.unlocked = null;
      }
      for (const exit of ['bowl', 'deck']) {
        // Off it with an ollie, the stick into the pipe or onto the deck (the grind's own jump, turned to the stick).
        lab.clear();
        lab.quarterPipe({ at: [120, 0, 0], radius: 3, height: H, width: 80, deck: 3, coping: true });
        launch(102, 0, -0.5, heading(20), 6.5, along(0.2));
        let at = -1, endZ = null, maxY = 0, near = null;
        const e = run(320, (i) => {
          maxY = Math.max(maxY, ch.position.y);
          const pr = bd.grind.carveProbe;
          if (pr && (!near || pr.up < near.up)) near = { up: Math.round(pr.up * 100) / 100, off: Math.round(pr.off), flat: Math.round(pr.flat * 100) / 100, v: Math.round(pr.speed * 10) / 10 };
          if (at < 0 && S.isGrinding) at = i;
          if (at >= 0 && i === at + 15) stick = exit === 'bowl' ? [0.3, -1] : [0.3, 1];
          if (at >= 0) action = i >= at + 25 && i < at + 28;
          if (at >= 0 && i === at + 60) endZ = ch.position.z;
        });
        const g = lockOf(e), end = g && e.find((x) => x.type === 'grindEnd' && x.tick > g.tick);
        carve[exit] = { jumped: !!end?.jumped, z: endZ === null ? null : Math.round(endZ * 100) / 100, maxY: Math.round(maxY * 100) / 100, near, types: [...new Set(e.map((x) => x.type))].join(',') };
      }
      {
        // A miniramp (two R 2.5 m, 70° quarter pipes over 2 m of flat, coping on both).
        lab.clear();
        const Hm = 2.5 * (1 - Math.cos(70 * deg));
        lab.quarterPipe({ at: [120, 0, 1], radius: 2.5, height: Hm, width: 80, deck: 3, coping: true });
        lab.quarterPipe({ at: [120, 0, -1], yaw: Math.PI, radius: 2.5, height: Hm, width: 80, deck: 3, coping: true });
        launch(102, 0, 0, heading(20), 7.5, along(0.3));
        const g = lockOf(run(300));
        carve.miniramp = { carve: !!g?.carve, style: g?.style ?? null };
      }
      {
        // A closed coping (an 8 m bowl), carved round just inside the lip: round and round.
        lab.clear();
        const C = [200, 0, 0];
        lab.bowl({ at: C, planRadius: 8, radius: 3, height: H, coping: true, deckOut: 4 });
        launch(C[0] + 4.7, 0, C[2], Math.PI, 7, () => {
          const dx = ch.position.x - C[0], dz = ch.position.z - C[2], r = Math.hypot(dx, dz) || 1;
          const v = ch.linearVelocity, sgn = v.x * (dz / r) + v.z * (-dx / r) >= 0 ? 1 : -1;
          const w = [(dz / r) * sgn - (dx / r) * 0.2, (-dx / r) * sgn - (dz / r) * 0.2], h = Math.hypot(w[0], w[1]);
          return [w[0] / h, w[1] / h];
        });
        let last = Math.atan2(ch.position.z - C[2], ch.position.x - C[0]), swept = 0;
        const g = lockOf(run(450, () => {
          const a = Math.atan2(ch.position.z - C[2], ch.position.x - C[0]);
          let d = a - last;
          if (d > Math.PI) d -= 2 * Math.PI;
          if (d < -Math.PI) d += 2 * Math.PI;
          last = a;
          if (S.isGrinding) swept += d;
        }));
        out.carveBowl = { carve: !!g?.carve, laps: Math.round((Math.abs(swept) / (2 * Math.PI)) * 100) / 100, grinding: S.isGrinding };
      }
      // Pumping (the stick along the travel) never locks on: in bowls of 6 and 8 m, square and oblique, and at a quarter
      // pipe met from 30° off its lip line to square.
      const pumps = [];
      for (const Rp of [6, 8]) for (const yawOff of [0.5, 0]) {
        lab.clear();
        lab.bowl({ at: [200, 0, 0], planRadius: Rp, radius: 3, height: H, coping: true, deckOut: 4 });
        launch(199, 0, 0, Math.PI / 2 + yawOff, 7, 'travel');
        const g = run(500).filter((x) => x.type === 'grindStart' && x.carve);
        pumps.push(`bowl ${Rp} m${yawOff ? ' oblique' : ''}: ${g.length}`);
      }
      for (const a of [30, 50, 70, 90]) {
        lab.clear();
        lab.quarterPipe({ at: [120, 0, 0], radius: 3, height: H, width: 80, deck: 3, coping: true });
        launch(102, 0, -4, heading(a), 7.5, 'travel');
        const g = run(300).filter((x) => x.type === 'grindStart' && x.carve);
        pumps.push(`quarter pipe at ${a}°: ${g.length}`);
      }
      carve.pumps = pumps;
      out.carve = carve;
      lab.clear();
      return out;
    });
    const lip = `an air off a bowl's lip curved in plan (5 m, 60° off square)`;
    if (r.curve.airs >= 2 && r.curve.out === 0) c.pass(`${lip}: ${r.curve.airs} airs, all land back in (radii ${r.curve.downs.join(', ')}); upstream's straight air: ${r.straight.out} of ${r.straight.airs} outside`);
    else c.fail(`${lip}: ${r.curve.out} of ${r.curve.airs} airs land outside the lip (radii ${r.curve.downs.join(', ')})`);
    if (r.topYAt.pops > 0 && r.topYAt.peakAboveLip > r.topYLow.peakAboveLip + 0.2) c.pass(`a surface's topYAt is what the pump reads: ${r.topYAt.peakAboveLip} m over the lip with it, ${r.topYLow.peakAboveLip} m with a topY 1.9 m too low`);
    else c.fail(`topYAt: ${JSON.stringify(r.topYAt)} with it, ${JSON.stringify(r.topYLow)} without`);
    if (r.coping.starts >= 1 && r.coping.grinding && r.coping.laps >= 1) c.pass(`a closed coping (6 m bowl) grinds round and round: ${r.coping.laps} laps in 10 s`);
    else c.fail(`the closed coping: ${JSON.stringify(r.coping)}`);
    if (r.wall.n === 1 && r.wall.sources[0] === 'stop' && r.wall.closing[0] >= 5.5 && r.wall.names) c.pass(`square into a wall at 8 m/s: one impact, source 'stop', closing ${r.wall.closing[0]} m/s (a slam), naming the wall`);
    else c.fail(`square into a wall at 8 m/s: ${JSON.stringify(r.wall)}`);
    for (const [what, n] of Object.entries(r.quiet)) (n === 0 && !what.includes('NO GRIND') ? c.pass : c.fail)(`${what}: ${n} impacts`);
    const k = r.carve;
    const open = ['50-50', 'Boardslide'];
    if (k.quarter.carve && open.includes(k.quarter.style) && k.quarter.seconds >= 0.5 && k.quarter.tracker.some((x) => /50|slide|grind/i.test(x))) c.pass(`the carve grind on a quarter pipe's coping: ${k.quarter.style} (only ${open.join(', ')} unlocked), ${k.quarter.seconds} s, the combo tracker names ${k.quarter.tracker.join(', ')}`);
    else c.fail(`the carve grind on a quarter pipe's coping: ${JSON.stringify(k.quarter)}`);
    if (k.bowl.jumped && k.bowl.z !== null && k.bowl.z < 1.5) c.pass(`off the carve grind with an ollie into the pipe (at z ${k.bowl.z} a second later, the lip at 2.9)`);
    else c.fail(`off the carve grind into the pipe: ${JSON.stringify(k.bowl)}`);
    if (k.deck.jumped && k.deck.z !== null && k.deck.z > 3.2) c.pass(`off the carve grind with an ollie over the deck (at z ${k.deck.z} a second later, the lip at 2.9)`);
    else c.fail(`off the carve grind over the deck: ${JSON.stringify(k.deck)}`);
    if (k.miniramp.carve) c.pass(`the carve grind on a miniramp's coping: ${k.miniramp.style}`);
    else c.fail(`the carve grind on a miniramp's coping: ${JSON.stringify(k.miniramp)}`);
    if (r.carveBowl.carve && r.carveBowl.laps >= 1 && r.carveBowl.grinding) c.pass(`the carve grind on a closed coping (8 m bowl): ${r.carveBowl.laps} laps and still grinding`);
    else c.fail(`the carve grind on a closed coping: ${JSON.stringify(r.carveBowl)}`);
    (k.pumps.every((x) => x.endsWith(': 0')) ? c.pass : c.fail)(`pumping never carve-locks (${k.pumps.join('; ')})`);
  } finally {
    problems.push(...labProblems);
    await context.close();
  }
}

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

      // ---- Kickflip: pushing off again, the stick left just before letting go, then the stick right in the air for a
      // 180. Stepped in game time with the clock stopped (__game.advance), so the run is the same however loaded the
      // machine is (a wall-clock poll let the push run on for a frame or more, and the landing reached the fence) ----
      const advance = (sec) => page.evaluate((x) => window.__game.advance(x), sec);
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      await advance(0.5);
      // A short push: the yard is 17.6 m long, and a longer run-up met the north fence in the air (a slam, so no trick).
      await page.evaluate(() => window.__game.input.stick(0, 1, 0.6));
      await advance(0.9);
      t0 = (await state(page)).time;
      await page.evaluate(() => window.__game.input.hold('action', 0.6));
      await advance(0.5);
      await page.evaluate(() => window.__game.input.stick(-1, 0, 0.06));
      // The spin starts after the release (a stick right before it would draw a heelflip).
      await advance(0.12);
      await page.evaluate(() => window.__game.input.stick(1, 0, 0.6));
      await advance(0.16);
      await look(page, FRONT);
      await shoot(page, 'yard-kickflip.png');
      await look(page, null);
      await advance(0.9);
      // Landed: put the board back before it rolls into the fence.
      await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
      s = await advance(0.5);
      await resume(page);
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
        // Game time too (__game.advance), so the run-up and the pop land at the same spot however loaded the machine is.
        await page.evaluate((f) => window.__game.launch(...f), from);
        t0 = (await state(page)).time;
        if (lead > 0.3) await advance(lead - 0.3);
        await page.evaluate(() => window.__game.input.hold('action', 0.3));
        let g = null;
        for (let i = 0; i < 60 && !g?.grinding; i++) g = await advance(0.04);
        if (g?.grinding) {
          await advance(0.1);
          await look(page, [0.4, 0.5, -2.8]);
          await shoot(page, 'yard-grind.png');
          await look(page, null);
          s = await advance(1.5);
          await resume(page);
          grind = { style: g.grindStyle, states: statesSince(s, t0) };
          break;
        }
        await advance(1.0);
        await resume(page);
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

      // ---- PLANET: the board changes for the planet, on lab pieces (a page of its own) --------------------------------
      await labChecks(browser, base, c, problems);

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
