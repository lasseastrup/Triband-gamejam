// The planet (dev/planet.html): one skater on a round's world. The board must ride on the planet as it rides in the
// yard (top speed after a 4 s push and a full-charge ollie's airtime and height within 5 % of the yard's, both worlds
// stepped at 0.02 s), ride straight along a great circle on the ground, come round a full lap to where it started with
// the frame still a unit rotation, lock onto the spots' rails and ledges and come off them, pop off a quarter pipe and
// fly off a kicker, bail in the sea and come back on land, stop at houses and tree trunks, and ride through leaves.
// Screenshots: tmp/smoke/planet-*.
//
// Run it alone: `node tools/smoke/planet.mjs [base url]` against a running dev server (default http://127.0.0.1:5220/),
// or through tools/smoke.mjs (`--only=planet`).
import { pathToFileURL } from 'node:url';
import { checks, open, runGameTime, shoot, state, waitFor } from './lib.mjs';

const SEED = 1234;
/** How close the planet must ride to the yard (fraction). */
const MATCH = 0.05;

const g = (page, fn, arg) => page.evaluate(fn, arg);
const round = (v, n = 3) => Math.round(v * 10 ** n) / 10 ** n;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => a.map((x) => x / norm(a));
const arc = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));
const neg = (a) => a.map((x) => -x);

/** A 4 s push (the stick forward) from standing: the top speed. */
async function push(page, seconds = 4) {
  let top = 0;
  await g(page, (s) => window.__game.input.stick(0, 1, s), seconds);
  await runGameTime(page, seconds, (s) => (top = Math.max(top, s.speed)));
  return top;
}

/**
 * A full-charge ollie from standing: holds the action longer than the full charge (0.5 s; 0.7 s held), sampled in slow
 * motion the same way on both pages: the board's height (the yard's y, the planet's distance from its centre), the
 * greatest rise over where it stood, and the time it spent more than 5 cm above that. (The board's own airborne flag
 * comes up late, some 0.7 m into the pop, so it is not used.)
 */
async function ollie(page, heightOf) {
  await g(page, () => window.__game.timeScale(0.25));
  const first = await state(page);
  const base = heightOf(first);
  await g(page, () => window.__game.input.hold('action', 0.7));
  let peak = -Infinity;
  let up = null;
  let down = null;
  await runGameTime(page, 2.2, (x) => {
    const h = heightOf(x) - base;
    peak = Math.max(peak, h);
    if (up === null && h > 0.05) up = x.time;
    if (up !== null && down === null && h < 0.05 && x.time > up + 0.1) down = x.time;
  });
  await g(page, () => window.__game.timeScale(1));
  return { air: round(up !== null && down !== null ? down - up : 0), rise: round(peak), from: first.time };
}

async function yardBaseline(browser, base, c) {
  const { context, page, problems } = await open(browser, `${base}dev/yard.html`, 'planet: the yard baseline');
  try {
    if (!(await waitFor(page, () => !!window.__game, null, 60000))) return c.fail('the yard never came up'), null;
    // The yard at the planet's timestep, and a wide floor far from its fence for a 4 s push (test-only, at runtime).
    await g(page, () => {
      window.__game.debug.world.timestep = 0.02;
      window.__game.debug.park.box({ x: 400, y: -0.05, z: 400 }, { x: 150, y: 0.05, z: 150 });
      window.__game.place(400, 300, 0);
    });
    await runGameTime(page, 1);
    const top = await push(page);
    await g(page, () => window.__game.place(400, 300, 0));
    await runGameTime(page, 1);
    const air = await ollie(page, (x) => x.position[1]);
    // Requests the yard still had in flight when this context closes early are not the yard's fault.
    c.report(problems.filter((p) => !p.includes('ERR_ABORTED')));
    return { top: round(top), ...air };
  } finally {
    await context.close();
  }
}

export async function run({ browser, base }) {
  const label = 'planet';
  const c = checks(label);
  const yard = await yardBaseline(browser, base, c);
  const { context, page, problems } = await open(browser, `${base}dev/planet.html?seed=${SEED}`, label);
  const numbers = {};
  try {
    if (!(await waitFor(page, () => !!window.__game, null, 120000))) return c.fail('window.__game never appeared');
    let s = await state(page);
    c.pass(`the planet is up: seed ${s.seed}, R ${s.R} m, ${s.spots} spots; built: world ${s.build.worldMs} ms, colliders ${s.build.physicsMs} ms (terrain ${s.build.terrainMs}, props ${s.build.propsMs}, spots ${s.build.spotsMs})`);
    await runGameTime(page, 1);
    s = await state(page);
    if (s.grounded && Math.abs(s.height) < 0.2) c.pass(`spawned on the ground (${s.height} m above it)`);
    else c.fail(`not on the ground after spawning (${JSON.stringify({ grounded: s.grounded, height: s.height })})`);
    await shoot(page, 'planet-start.png');

    // ---- Top speed and ollie against the yard -----------------------------------------------------------------------
    // On a bare planet (no props or spots) along its flattest great circle, both ways (the slopes cancel out).
    const circle = await g(page, () => window.__game.flatCircle());
    await g(page, () => window.__game.solids(false));
    const tops = [];
    for (const heading of [circle.heading, neg(circle.heading)]) {
      await g(page, (a) => window.__game.place(a.dir, a.heading), { dir: circle.dir, heading });
      await runGameTime(page, 0.6);
      tops.push(await push(page));
    }
    const top = (tops[0] + tops[1]) / 2;
    const flat = await g(page, () => window.__game.flattest());
    await g(page, (d) => window.__game.place(d), flat.dir);
    await runGameTime(page, 1);
    const air = await ollie(page, (x) => Math.hypot(...x.pm));
    await shoot(page, 'planet-ollie.png');
    {
      const imp = impacts((await state(page)).events.filter((e) => e.t >= air.from));
      const walls = imp.filter(([, up]) => up < 0.5);
      numbers.ollieImpacts = imp;
      (walls.length === 0 ? c.pass : c.fail)(`the ollie's landing: ${imp.length ? imp.map(([v, up]) => `impact ${v} m/s, normal up ${up}`).join('; ') : 'no impact (the wheel springs took it)'}, ${walls.length} wall impacts`);
    }
    numbers.speed = { yard: yard?.top, planet: round(top), ways: tops.map((x) => round(x)) };
    numbers.ollie = { yard: yard && { air: yard.air, rise: yard.rise }, planet: air, slope: round(flat.slope) };
    if (yard) {
      const within = (a, b) => Math.abs(a - b) <= MATCH * b;
      (within(top, yard.top) ? c.pass : c.fail)(`top speed after a 4 s push: planet ${round(top, 2)} m/s (${tops.map((x) => round(x, 2)).join(' / ')} both ways), yard ${yard.top}`);
      (within(air.air, yard.air) ? c.pass : c.fail)(`full ollie airtime: planet ${air.air} s, yard ${yard.air} s`);
      (within(air.rise, yard.rise) ? c.pass : c.fail)(`full ollie height: planet ${air.rise} m, yard ${yard.rise} m (planet ground slope ${round(flat.slope, 3)} rad)`);
    }

    // ---- Straight along a great circle, then the whole lap ----------------------------------------------------------
    await g(page, (a) => window.__game.place(a.dir, a.heading), circle);
    await runGameTime(page, 0.6);
    // The circle crosses the sea: for the lap the board rides the sea floor (the frame and the physics are on trial).
    await g(page, () => window.__game.water(false));
    await g(page, (n) => window.__game.autopilot(n), circle.normal);
    await g(page, () => window.__game.timeScale(3));
    const start = (await state(page)).dir;
    const R = s.R;
    const lap = 2 * Math.PI * R;
    let last = start;
    let travelled = 0;
    let rolled = 0;
    let prevT = null;
    let off = 0;
    let lowest = Infinity;
    let highest = -Infinity;
    let groundedShare = [0, 0];
    let at20 = null;
    let closest = Infinity;
    let worstNorm = 0;
    const t0 = (await state(page)).time;
    await until(page, 200, (x) => {
      if (travelled > lap * 1.02) return true;
      travelled += arc(last, x.dir) * R;
      last = x.dir;
      if (prevT !== null) rolled += x.speed * (x.time - prevT);
      prevT = x.time;
      off = Math.max(off, Math.abs(dot(x.dir, circle.normal)) * R);
      worstNorm = Math.max(worstNorm, Math.abs(x.frame.norm - 1));
      if (!x.airborne) {
        lowest = Math.min(lowest, x.height);
        highest = Math.max(highest, x.height);
      }
      groundedShare[0] += x.grounded ? 1 : 0;
      groundedShare[1]++;
      if (!at20 && x.time - t0 >= 20) at20 = { travelled, rolled, off, grounded: groundedShare[0] / groundedShare[1], lowest, highest };
      if (travelled > lap * 0.8) closest = Math.min(closest, arc(x.dir, start) * R);
      return false;
    });
    await g(page, () => {
      window.__game.timeScale(1);
      window.__game.autopilot(null);
    });
    s = await state(page);
    await shoot(page, 'planet-lap.png');
    if (at20) {
      const err = Math.abs(at20.travelled - at20.rolled) / at20.rolled;
      numbers.straight = { seconds: 20, arcMetres: round(at20.travelled, 1), speedTimesTime: round(at20.rolled, 1), offCircle: round(at20.off, 2), grounded: round(at20.grounded, 3), height: [round(at20.lowest), round(at20.highest)] };
      (err < 0.03 && at20.off < 1 && at20.grounded > 0.95 ? c.pass : c.fail)(`20 s along a great circle: ${round(at20.travelled, 1)} m of arc for ${round(at20.rolled, 1)} m of speed × time, ${round(at20.off, 2)} m off the circle at most, grounded ${round(at20.grounded * 100, 1)} % (height over the ground ${round(at20.lowest)}..${round(at20.highest)} m)`);
    } else c.fail('the straight ride never reached 20 s');
    numbers.lap = { metres: round(lap, 1), travelled: round(travelled, 1), closestToStart: round(closest, 2), offCircle: round(off, 2), frameNormError: worstNorm, frameAfter: s.frame };
    (closest < 2 && off < 2 && worstNorm < 1e-5 ? c.pass : c.fail)(`a full lap (${round(lap, 1)} m): back within ${round(closest, 2)} m of the start, at most ${round(off, 2)} m off the great circle, |q| − 1 ≤ ${worstNorm.toExponential(1)}`);
    await g(page, () => {
      window.__game.solids(true);
      window.__game.water(true);
    });

    // ---- Rails and ledges: drop onto each kind, lock, grind, come off -------------------------------------------------
    const spots = await g(page, () => window.__game.spots());
    const tried = new Set();
    numbers.grinds = [];
    for (const spot of spots) {
      for (const rail of spot.rails) {
        if (tried.has(rail.name)) continue;
        tried.add(rail.name);
        const res = await grindOnto(page, rail);
        numbers.grinds.push({ rail: rail.name, ...res });
        (res.locked && res.off ? c.pass : c.fail)(`${rail.name} (${spot.kind}): ${res.locked ? `locked ${res.style}, grinded ${res.seconds} s, ${res.off ? 'came off and landed' : 'never came off'}` : 'never locked on'}`);
        if (rail.name.includes('FunBox')) await shoot(page, 'planet-grind.png');
      }
    }

    // The grind jump assist: an ollie 0.6 m beside the flat bar, the stick toward it, lands in a grind; without it, not.
    numbers.assist = {};
    for (const on of [true, false]) {
      await g(page, (a) => {
        window.__game.jumpAssist(a);
        window.__game.railJump('FlatBar', { side: 0.6 });
      }, on);
      const t0 = (await state(page)).time;
      const x = await runGameTime(page, 3.2);
      const grind = x.events.find((e) => e.t >= t0 && e.type === 'grindStart');
      numbers.assist[on ? 'on' : 'off'] = grind?.detail ?? null;
      ((on ? !!grind : !grind) ? c.pass : c.fail)(`ollie 0.6 m beside the flat bar, stick toward it, jump assist ${on ? 'on' : 'off'}: ${grind ? `grinds (${grind.detail})` : 'no grind'}`);
      if (on) await shoot(page, 'planet-assist.png');
    }
    await g(page, () => window.__game.jumpAssist(true));

    // ---- Quarter pipe and kicker ---------------------------------------------------------------------------------------
    for (const kind of ['quarter', 'kicker']) {
      const spot = spots.find((x) => x.kind === kind);
      if (!spot) {
        c.fail(`no ${kind} on seed ${SEED}`);
        continue;
      }
      // The small quarter wants speed: at 9 m/s the board stalls at its lip (as in the yard); at 12 it pops.
      const res = await rideInto(page, spot.i, kind === 'quarter' ? 12 : 7, kind === 'quarter' ? 6 : 9);
      numbers[kind] = res;
      if (kind === 'quarter') (res.vertPop ? c.pass : c.fail)(`quarter pipe: ${res.vertPop ? `vertPop (${res.vertPop})` : 'no vertPop'}, ${res.air} s in the air`);
      else (res.air >= 0.3 ? c.pass : c.fail)(`kicker: ${res.air} s in the air, rose ${res.rise} m`);
      await shoot(page, `planet-${kind}.png`);
    }

    // ---- The sea: dropped in it, and ridden into it from the shore ---------------------------------------------------
    await g(page, (d) => window.__game.place(d), circle.dir);
    const sea = await g(page, () => window.__game.seaNear(1));
    if (!sea) c.fail('no sea near the start');
    else {
      const before = (await state(page)).bails.length;
      await g(page, (d) => window.__game.placeAt(d.map((x) => x * (window.__game.state().waterRadius + 1)), null, 0), sea);
      s = await runGameTime(page, 2);
      const bail = s.bails[before];
      (bail?.reason === 'water' && s.land && s.grounded ? c.pass : c.fail)(`dropped into the sea: ${bail ? `bail '${bail.reason}'` : 'no bail'}, then ${s.land ? 'on land' : 'still at sea'}, ${s.grounded ? 'grounded' : 'not grounded'}`);
      const shore = await g(page, (d) => window.__game.nearestShore(d), sea);
      await g(page, (a) => window.__game.place(a.dir, a.heading.map((x) => -x), 6), shore);
      const n = (await state(page)).bails.length;
      s = await runGameTime(page, 6);
      const ridden = s.bails[n];
      numbers.sea = { dropped: bail?.reason ?? null, riddenIn: ridden?.reason ?? null };
      (ridden?.reason === 'water' ? c.pass : c.fail)(`rode off the shore into the sea: ${ridden ? `bail '${ridden.reason}', back on land` : 'no bail'}`);
      await shoot(page, 'planet-shore.png');
    }

    // ---- Houses, tree trunks and the middle of a conifer stop the board; leaves do not -----------------------------
    // A tree is one that stands alone (nothing else solid within 7 m of it): in a wood its neighbours are met first.
    numbers.props = {};
    const walls = (res) => res.impacts.filter(([, up]) => up < 0.5).sort((a, b) => b[0] - a[0]);
    // How far from its foot each kind holds the board (the board's middle is 0.6 m behind its nose), in metres per
    // metre of the prop's scale; and where its leaves are ridden through.
    const PROPS = [
      { kind: 'house', clear: 0, from: 9, held: [0.4, Infinity], leaves: null },
      { kind: 'conifer', clear: 7, from: 6, held: [0.2, 0.36], leaves: 0.36 },
      { kind: 'broadleaf', clear: 7, from: 6, held: [0.03, 0.3], leaves: 0.24 },
    ];
    for (const { kind, clear, from, held, leaves } of PROPS) {
      await g(page, (d) => window.__game.place(d), circle.dir);
      const prop = await g(page, (a) => window.__game.propNear(a.kind, a.clear), { kind, clear });
      if (!prop) {
        c.fail(`no ${kind} ${clear ? 'stands alone' : 'at all'} on this planet`);
        continue;
      }
      const res = await rideAt(page, prop, from, 0);
      numbers.props[kind] = { scale: round(prop.scale, 2), ...res };
      const [lo, hi] = [held[0] * (kind === 'house' ? 1 : prop.scale), held[1] * prop.scale];
      (res.closest > lo && res.closest < hi ? c.pass : c.fail)(`a ${kind} (model scale ${round(prop.scale, 1)} m) stops the board ${res.closest} m from its foot at ${res.speedIn} m/s (expected ${round(lo, 2)}..${hi === Infinity ? '' : round(hi, 2)} m)`);
      const wall = walls(res)[0];
      // The impact's speed is the relative velocity going in; a hit on a round trunk off its middle reads lower.
      (wall && wall[0] > 0.15 * res.speedIn && wall[0] < 1.1 * res.speedIn ? c.pass : c.fail)(`riding into a ${kind} at ${res.speedIn} m/s: ${wall ? `an impact at ${wall[0]} m/s (normal up ${wall[1]})` : 'no wall impact'}`);
      await shoot(page, `planet-${kind}.png`);
      if (leaves !== null) {
        // Beside the trunk, through the leaves: nothing in the way.
        const aside = leaves * prop.scale;
        const past = await rideAt(page, prop, from, aside);
        numbers.props[`${kind}Leaves`] = past;
        const hit = walls(past)[0];
        (!hit && past.closest < aside + 0.5 ? c.pass : c.fail)(`riding through a ${kind}'s leaves, ${past.closest} m from its foot: ${hit ? `an impact at ${hit[0]} m/s` : 'nothing in the way'}`);
        await shoot(page, `planet-${kind}-leaves.png`);
      }
    }

    // ---- Cost ----------------------------------------------------------------------------------------------------------
    s = await state(page);
    (s.planetLinvel === 0 ? c.pass : c.fail)(`the planet body's linvel and angvel read ${s.planetLinvel} at most over every tick (contacts and impacts see still ground)`);
    numbers.cost = { fps: s.fps, frameMs: s.frameMs, physicsMs: s.physicsMs };
    c.pass(`frame: ${s.fps} fps, ${s.frameMs} ms per frame on the skater, ${s.physicsMs} ms per physics tick`);
    if (s.errors.length) c.fail(`page errors: ${s.errors.join(' | ')}`);
    c.report(problems);
    console.log(`  numbers ${JSON.stringify(numbers)}`);
  } finally {
    await context.close();
  }
}

/** The impacts among events: [speed, how much the normal points up]. */
const impacts = (events) => events.filter((e) => e.type === 'impact').map((e) => e.detail.match(/([\d.]+) m\/s up (-?[\d.]+)/).slice(1).map(Number));

/** Polls the page's state until `done(state)` says so or `seconds` of game time pass. */
async function until(page, seconds, done) {
  const start = (await state(page)).time;
  for (;;) {
    const s = await state(page);
    if (done(s) || s.time > start + seconds) return s;
    await page.waitForTimeout(30);
  }
}

/** Drops the board just above a rail 15 % along it, rolling along it at 5 m/s: does it lock, grind and come off? */
async function grindOnto(page, rail) {
  const res = await g(page, (r) => {
    const G = window.__game;
    const at = r.at;
    const up = at.map((x) => x / Math.hypot(...at));
    const along = r.tangent;
    const k = along[0] * up[0] + along[1] * up[1] + along[2] * up[2];
    const h = along.map((x, i) => x - up[i] * k);
    G.placeAt(at.map((x, i) => x + up[i] * 0.45), h.map((x) => x / Math.hypot(...h)), 5);
    return G.state().events.length ? G.state().events[G.state().events.length - 1].t : 0;
  }, rail);
  void res;
  const t0 = (await state(page)).time;
  const s = await runGameTime(page, 3);
  const evs = s.events.filter((e) => e.t >= t0);
  const start = evs.find((e) => e.type === 'grindStart');
  const end = evs.find((e) => e.type === 'grindEnd');
  return {
    locked: !!start,
    style: start?.detail ?? null,
    seconds: start && end ? round(end.t - start.t, 2) : null,
    off: !!end && !s.grinding,
  };
}

/** Rides into a spot along its heading from `back` metres at `speed`: the air time, the rise, and a vertPop if any. */
async function rideInto(page, n, speed, back) {
  await g(page, (a) => window.__game.spotRun(a.n, { back: a.back, speed: a.speed }), { n, speed, back });
  const before = await state(page);
  const s = await runGameTime(page, 4);
  const evs = s.events.filter((e) => e.t > before.time);
  const pop = evs.find((e) => e.type === 'vertPop');
  return { air: round((s.airborneTicks - before.airborneTicks) * 0.02, 2), rise: s.lastAir?.rise ?? 0, vertPop: pop?.detail ?? null };
}

/**
 * Rides at a prop from `from` metres away at 7 m/s, on a line that passes `aside` metres from its foot (0: straight
 * at it): how close the board got to the foot, and whether it was held off.
 */
async function rideAt(page, prop, from, aside) {
  await g(page, ({ p, from, aside }) => {
    const G = window.__game;
    const here = G.state().dir;
    const R = G.state().R;
    const unit = (v) => v.map((x) => x / (Math.hypot(...v) || 1));
    // Start on the board's side of the prop, heading at it.
    const away = unit(p.dir.map((x, i) => here[i] - x * (here[0] * p.dir[0] + here[1] * p.dir[1] + here[2] * p.dir[2])));
    const a = from / R;
    const d = p.dir.map((x, i) => x * Math.cos(a) + away[i] * Math.sin(a));
    const k = p.dir[0] * d[0] + p.dir[1] * d[1] + p.dir[2] * d[2];
    const heading = unit(p.dir.map((x, i) => x - d[i] * k));
    // The same line moved sideways.
    const side = [d[1] * heading[2] - d[2] * heading[1], d[2] * heading[0] - d[0] * heading[2], d[0] * heading[1] - d[1] * heading[0]];
    const start = unit(d.map((x, i) => x + (side[i] * aside) / R));
    const hk = heading[0] * start[0] + heading[1] * start[1] + heading[2] * start[2];
    G.place(start, unit(heading.map((x, i) => x - start[i] * hk)), 7);
  }, { p: prop, from, aside });
  const t0 = (await state(page)).time;
  let closest = Infinity;
  let speedIn = 0;
  await runGameTime(page, rideSeconds(from), (x) => {
    closest = Math.min(closest, arc(x.dir, prop.dir) * x.R);
    speedIn = Math.max(speedIn, x.speed);
  });
  const evs = (await state(page)).events.filter((e) => e.t >= t0);
  return { closest: round(closest, 2), speedIn: round(speedIn, 2), stopped: closest > 0.4, impacts: impacts(evs) };
}

/** Seconds of riding that take the board from `from` metres to the prop and a little past it. */
const rideSeconds = (from) => from / 7 + 1.6;

export default { name: 'planet', run };

// Alone: node tools/smoke/planet.mjs [base]
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { chromium } = await import('playwright-core');
  const { failures, OUT } = await import('./lib.mjs');
  const { mkdirSync, existsSync } = await import('node:fs');
  mkdirSync(OUT, { recursive: true });
  const path = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => existsSync(p));
  const browser = await chromium.launch({ executablePath: path, headless: !process.argv.includes('--headed'), args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default', '--autoplay-policy=no-user-gesture-required'] });
  try {
    await run({ browser, base: process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5220/' });
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\nplanet smoke FAILED (${failures.length})` : '\nplanet smoke passed');
  process.exit(failures.length ? 1 : 0);
}
