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
import { checks, decodePng, open, shoot, state, waitFor } from './lib.mjs';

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

/** One tick of both pages' fixed step (dev/planet.ts and dev/yard.ts step at 0.02 s). */
const TICK = 0.02;

/**
 * Runs `seconds` of game time in fixed ticks (`window.__game.advance`, which leaves the clock stopped), so a ride
 * is the same ride however loaded the machine is: a wall-clock poll on a busy machine came back after a different
 * number of ticks, and a bowl line or a grind went another way. With `sample`, it sees the state after every tick.
 * Returns the last state.
 */
async function runGameTime(page, seconds, sample) {
  const n = Math.max(1, Math.round(seconds / TICK));
  if (!sample) return g(page, (t) => window.__game.advance(t), n * TICK);
  let last = null;
  for (let k = 0; k < n; k += 50) {
    const states = await g(
      page,
      ([m, dt]) => Array.from({ length: m }, () => window.__game.advance(dt)),
      [Math.min(50, n - k), TICK],
    );
    for (const x of states) {
      sample(x);
      last = x;
    }
  }
  return last;
}

/** A 4 s push (the stick forward) from standing: the top speed. */
async function push(page, seconds = 4) {
  let top = 0;
  await g(page, (s) => window.__game.input.stick(0, 1, s), seconds);
  await runGameTime(page, seconds, (s) => (top = Math.max(top, s.speed)));
  // The stick goes back and the rider finishes the push under way, so a place after this starts from standing (in
  // fixed ticks the place came on the push's last tick, and the push's kick came after it: the ollie set off at 2.5 m/s).
  await runGameTime(page, 1.5);
  return top;
}

/**
 * A full-charge ollie from standing: holds the action longer than the full charge (0.5 s; 0.7 s held), sampled in slow
 * motion the same way on both pages: the board's height (the yard's y, the planet's distance from its centre), the
 * greatest rise over where it stood, and the time it spent more than 5 cm above that. (The board's own airborne flag
 * comes up late, some 0.7 m into the pop, so it is not used.)
 */
async function ollie(page, heightOf) {
  const first = await state(page);
  const base = heightOf(first);
  await g(page, () => window.__game.input.hold('action', 0.7));
  let peak = -Infinity;
  let up = null;
  let down = null;
  const trace = [];
  await runGameTime(page, 2.2, (x) => {
    const h = heightOf(x) - base;
    if (trace.length < 200 && Math.round(x.time / 0.02) % 5 === 0) trace.push(`${round(h, 2)}@${round(x.speed, 1)}`);
    peak = Math.max(peak, h);
    if (up === null && h > 0.05) up = x.time;
    if (up !== null && down === null && h < 0.05 && x.time > up + 0.1) down = x.time;
  });
  return {
    air: round(up !== null && down !== null ? down - up : 0),
    rise: round(peak),
    from: first.time,
    /** The height over the start @ the speed, every 0.1 s. */
    trace: trace.join(' '),
  };
}

async function yardBaseline(browser, base, c) {
  const { context, page, problems } = await open(browser, `${base}dev/yard.html`, 'planet: the yard baseline');
  try {
    if (!(await waitFor(page, () => !!window.__game, null, 60000))) return (c.fail('the yard never came up'), null);
    // The yard at the planet's timestep, and a wide floor far from its fence for a 4 s push (test-only, at runtime).
    await g(page, () => {
      // Only fixed ticks move the board from here on (runGameTime).
      window.__game.pause(true);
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

/**
 * Both worlds: the planet as it was (`?terraform=0`: the board against the yard, spots, sea, props, look) and the
 * terraformed one (`?terraform=1`, terraformed() below). `PLANET_PART=classic|terraform` in the environment runs one.
 */
export async function run(ctx) {
  const part = process.env.PLANET_PART ?? 'all';
  if (part !== 'terraform') await classic(ctx);
  if (part !== 'classic') await terraformed(ctx);
}

async function classic({ browser, base }) {
  const label = 'planet';
  const c = checks(label);
  const yard = await yardBaseline(browser, base, c);
  const { context, page, problems } = await open(browser, `${base}dev/planet.html?seed=${SEED}&terraform=0`, label);
  const numbers = {};
  try {
    if (!(await waitFor(page, () => !!window.__game, null, 120000))) return c.fail('window.__game never appeared');
    // Only fixed ticks move the board from here on (runGameTime).
    await g(page, () => window.__game.pause(true));
    let s = await state(page);
    c.pass(
      `the planet is up: seed ${s.seed}, R ${s.R} m, ${s.spots} spots; built: world ${s.build.worldMs} ms, colliders ${s.build.physicsMs} ms (terrain ${s.build.terrainMs}, props ${s.build.propsMs}, spots ${s.build.spotsMs})`,
    );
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
      await g(page, (a) => window.__game.place(a.dir, a.heading), {
        dir: circle.dir,
        heading,
      });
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
      (walls.length === 0 ? c.pass : c.fail)(
        `the ollie's landing: ${imp.length ? imp.map(([v, up]) => `impact ${v} m/s, normal up ${up}`).join('; ') : 'no impact (the wheel springs took it)'}, ${walls.length} wall impacts`,
      );
    }
    numbers.speed = {
      yard: yard?.top,
      planet: round(top),
      ways: tops.map((x) => round(x)),
    };
    numbers.ollie = {
      yard: yard && { air: yard.air, rise: yard.rise },
      planet: air,
      slope: round(flat.slope),
    };
    if (yard) {
      const within = (a, b) => Math.abs(a - b) <= MATCH * b;
      (within(top, yard.top) ? c.pass : c.fail)(
        `top speed after a 4 s push: planet ${round(top, 2)} m/s (${tops.map((x) => round(x, 2)).join(' / ')} both ways), yard ${yard.top}`,
      );
      (within(air.air, yard.air) ? c.pass : c.fail)(`full ollie airtime: planet ${air.air} s, yard ${yard.air} s (height every 0.1 s: planet ${air.trace}; yard ${yard.trace})`);
      (within(air.rise, yard.rise) ? c.pass : c.fail)(
        `full ollie height: planet ${air.rise} m, yard ${yard.rise} m (planet ground slope ${round(flat.slope, 3)} rad)`,
      );
    }

    // ---- Straight along a great circle, then the whole lap ----------------------------------------------------------
    await g(page, (a) => window.__game.place(a.dir, a.heading), circle);
    await runGameTime(page, 0.6);
    // The circle crosses the sea: for the lap the board rides the sea floor (the frame and the physics are on trial).
    await g(page, () => window.__game.water(false));
    await g(page, (n) => window.__game.autopilot(n), circle.normal);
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
      if (!at20 && x.time - t0 >= 20)
        at20 = {
          travelled,
          rolled,
          off,
          grounded: groundedShare[0] / groundedShare[1],
          lowest,
          highest,
        };
      if (travelled > lap * 0.8) closest = Math.min(closest, arc(x.dir, start) * R);
      return false;
    });
    await g(page, () => window.__game.autopilot(null));
    s = await state(page);
    await shoot(page, 'planet-lap.png');
    if (at20) {
      const err = Math.abs(at20.travelled - at20.rolled) / at20.rolled;
      numbers.straight = {
        seconds: 20,
        arcMetres: round(at20.travelled, 1),
        speedTimesTime: round(at20.rolled, 1),
        offCircle: round(at20.off, 2),
        grounded: round(at20.grounded, 3),
        height: [round(at20.lowest), round(at20.highest)],
      };
      (err < 0.03 && at20.off < 1 && at20.grounded > 0.95 ? c.pass : c.fail)(
        `20 s along a great circle: ${round(at20.travelled, 1)} m of arc for ${round(at20.rolled, 1)} m of speed × time, ${round(at20.off, 2)} m off the circle at most, grounded ${round(at20.grounded * 100, 1)} % (height over the ground ${round(at20.lowest)}..${round(at20.highest)} m)`,
      );
    } else c.fail('the straight ride never reached 20 s');
    numbers.lap = {
      metres: round(lap, 1),
      travelled: round(travelled, 1),
      closestToStart: round(closest, 2),
      offCircle: round(off, 2),
      frameNormError: worstNorm,
      frameAfter: s.frame,
    };
    (closest < 2 && off < 2 && worstNorm < 1e-5 ? c.pass : c.fail)(
      `a full lap (${round(lap, 1)} m): back within ${round(closest, 2)} m of the start, at most ${round(off, 2)} m off the great circle, |q| − 1 ≤ ${worstNorm.toExponential(1)}`,
    );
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
        (res.locked && res.off ? c.pass : c.fail)(
          `${rail.name} (${spot.kind}): ${res.locked ? `locked ${res.style}, grinded ${res.seconds} s, ${res.off ? 'came off and landed' : 'never came off'}` : 'never locked on'}`,
        );
        if (rail.name.includes('FunBox')) await shoot(page, 'planet-grind.png');
      }
    }

    // The grind jump assist: an ollie 0.45 m beside the flat bar, the stick toward it, lands in a grind; without it,
    // not. One side only here: the bar's spot slopes ~9° across it and an ollie pops along the ground's normal, so the
    // downhill side grinds without the assist and the uphill side misses with it (the skate agent's finding). The
    // terraformed planet checks both sides on a level plaza bar.
    numbers.assist = await assistChecks(page, c, null, 'planet-assist.png', [0.45]);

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
      if (kind === 'quarter')
        (res.vertPop ? c.pass : c.fail)(`quarter pipe: ${res.vertPop ? `vertPop (${res.vertPop})` : 'no vertPop'}, ${res.air} s in the air`);
      else (res.air >= 0.3 ? c.pass : c.fail)(`kicker: ${res.air} s in the air, rose ${res.rise} m`);
      await shoot(page, `planet-${kind}.png`);
    }

    // ---- The sea: dropped in it, and ridden into it from the shore ---------------------------------------------------
    await g(page, (d) => window.__game.place(d), circle.dir);
    const sea = await g(page, () => window.__game.seaNear(1));
    if (!sea) c.fail('no sea near the start');
    else {
      const before = (await state(page)).bails.length;
      await g(
        page,
        (d) =>
          window.__game.placeAt(
            d.map((x) => x * (window.__game.state().waterRadius + 1)),
            null,
            0,
          ),
        sea,
      );
      s = await runGameTime(page, 2);
      const bail = s.bails[before];
      (bail?.reason === 'water' && s.land && s.grounded ? c.pass : c.fail)(
        `dropped into the sea: ${bail ? `bail '${bail.reason}'` : 'no bail'}, then ${s.land ? 'on land' : 'still at sea'}, ${s.grounded ? 'grounded' : 'not grounded'}`,
      );
      const shore = await g(page, (d) => window.__game.nearestShore(d), sea);
      await g(
        page,
        (a) =>
          window.__game.place(
            a.dir,
            a.heading.map((x) => -x),
            6,
          ),
        shore,
      );
      const n = (await state(page)).bails.length;
      s = await runGameTime(page, 6);
      const ridden = s.bails[n];
      numbers.sea = {
        dropped: bail?.reason ?? null,
        riddenIn: ridden?.reason ?? null,
      };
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
      (res.closest > lo && res.closest < hi ? c.pass : c.fail)(
        `a ${kind} (model scale ${round(prop.scale, 1)} m) stops the board ${res.closest} m from its foot at ${res.speedIn} m/s (expected ${round(lo, 2)}..${hi === Infinity ? '' : round(hi, 2)} m)`,
      );
      const wall = walls(res)[0];
      // The impact's speed is the relative velocity going in; a hit on a round trunk off its middle reads lower.
      (wall && wall[0] > 0.15 * res.speedIn && wall[0] < 1.1 * res.speedIn ? c.pass : c.fail)(
        `riding into a ${kind} at ${res.speedIn} m/s: ${wall ? `an impact at ${wall[0]} m/s (normal up ${wall[1]})` : 'no wall impact'}`,
      );
      await shoot(page, `planet-${kind}.png`);
      if (leaves !== null) {
        // Beside the trunk, through the leaves: nothing in the way.
        const aside = leaves * prop.scale;
        const past = await rideAt(page, prop, from, aside);
        numbers.props[`${kind}Leaves`] = past;
        const hit = walls(past)[0];
        (!hit && past.closest < aside + 0.5 ? c.pass : c.fail)(
          `riding through a ${kind}'s leaves, ${past.closest} m from its foot: ${hit ? `an impact at ${hit[0]} m/s` : 'nothing in the way'}`,
        );
        await shoot(page, `planet-${kind}-leaves.png`);
      }
    }

    // ---- The look: spots stand out on snow and on sand; the ground has detail near the camera -----------------------
    numbers.look = await lookChecks(page, c);

    // ---- Cost ----------------------------------------------------------------------------------------------------------
    s = await state(page);
    (s.planetLinvel === 0 ? c.pass : c.fail)(
      `the planet body's linvel and angvel read ${s.planetLinvel} at most over every tick (contacts and impacts see still ground)`,
    );
    numbers.cost = { fps: s.fps, frameMs: s.frameMs, physicsMs: s.physicsMs };
    c.pass(`frame: ${s.fps} fps, ${s.frameMs} ms per frame on the skater, ${s.physicsMs} ms per physics tick`);
    if (s.errors.length) c.fail(`page errors: ${s.errors.join(' | ')}`);
    c.report(problems);
    console.log(`  numbers ${JSON.stringify(numbers)}`);
  } finally {
    await context.close();
  }
}

/** Mean colour of a 9 × 9 pixel patch around (fx, fy), fractions of the image. */
function patch(png, fx, fy) {
  const { width, height, channels, data } = png;
  const cx = Math.round(fx * width);
  const cy = Math.round(fy * height);
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = cy - 4; y <= cy + 4; y++) {
    for (let x = cx - 4; x <= cx + 4; x++) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * channels;
      for (let k = 0; k < 3; k++) sum[k] += data[i + k];
      n++;
    }
  }
  return sum.map((v) => v / Math.max(1, n));
}
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** How busy a box of the image is: the mean brightness step between neighbouring pixels. */
function busyness(png, box) {
  const { width, height, channels, data } = png;
  let sum = 0;
  let n = 0;
  for (let y = Math.floor(box[1] * height); y < box[3] * height; y++) {
    for (let x = Math.floor(box[0] * width); x < box[2] * width - 1; x++) {
      const i = (y * width + x) * channels;
      sum += Math.abs(data[i] + data[i + 1] + data[i + 2] - data[i + channels] - data[i + channels + 1] - data[i + channels + 2]) / 3;
      n++;
    }
  }
  return sum / n;
}

/**
 * Looks at spots from 14 m above: a pad's asphalt must stand out from the ground beside it, on snow and on sand (the
 * pale grounds that washed the old pads out). Then rides open ground: the ground must be busier near the camera with
 * its near detail than without.
 */
async function lookChecks(page, c) {
  const out = { pads: [] };
  const spots = await g(page, () => window.__game.spots());
  const seen = { snow: null, sand: null };
  for (const spot of spots.slice(0, 40)) {
    if (seen.snow !== null && seen.sand !== null) break;
    await g(page, (n) => window.__game.spotRun(n, { back: 0 }), spot.i);
    await runGameTime(page, 0.5);
    await g(page, () => {
      window.__game.pause(true);
      window.__game.look([0, 14, -4]);
    });
    await page.waitForTimeout(250);
    const [pad, ground] = await g(
      page,
      (n) => {
        const p = window.__game.spotSamples(n);
        return window.__game.screenOf([p.pad, p.ground]);
      },
      spot.i,
    );
    const png = decodePng(await page.screenshot({ type: 'png' }));
    // (The clock stays stopped: only fixed ticks move the board.)
    await g(page, () => window.__game.look(null));
    if (!pad || !ground || pad.some((v) => v < 0.05 || v > 0.95) || ground.some((v) => v < 0.05 || v > 0.95)) continue;
    const pc = patch(png, ...pad);
    const gc = patch(png, ...ground);
    const [r, gg, b] = gc;
    const kind = luma(gc) > 190 && Math.max(r, gg, b) - Math.min(r, gg, b) < 40 ? 'snow' : r > b * 1.25 && gg > b * 1.15 && luma(gc) > 140 ? 'sand' : null;
    if (!kind || seen[kind] !== null) continue;
    seen[kind] = spot.i;
    const contrast = round(luma(gc) - luma(pc), 1);
    out.pads.push({
      ground: kind,
      spot: spot.kind,
      pad: pc.map(Math.round),
      beside: gc.map(Math.round),
      contrast,
    });
    await shoot(page, `planet-look-${kind}.png`);
    (contrast > 70 ? c.pass : c.fail)(
      `a ${spot.kind} pad on ${kind} stands out: asphalt ${pc.map(Math.round).join(',')} against ${gc.map(Math.round).join(',')} beside it (Δ brightness ${contrast})`,
    );
  }
  for (const kind of ['snow', 'sand']) if (seen[kind] === null) c.fail(`no spot on ${kind} found to look at (the look check could not run there)`);

  // Detail near the camera: the bottom of the screen while riding open ground, with and without it.
  const circle = await g(page, () => window.__game.flatCircle());
  const busy = {};
  for (const on of [true, false]) {
    await g(
      page,
      (a) => {
        window.__game.nearDetail(a.on);
        window.__game.place(a.dir, a.heading, 0);
      },
      { ...circle, on },
    );
    await runGameTime(page, 0.8);
    await g(page, () => window.__game.pause(true));
    await page.waitForTimeout(200);
    const png = decodePng(await page.screenshot({ type: 'png' }));
    busy[on ? 'on' : 'off'] = round(busyness(png, [0.05, 0.72, 0.95, 0.92]), 2);
    if (on) await shoot(page, 'planet-ground.png');
  }
  await g(page, () => window.__game.nearDetail(true));
  out.busy = busy;
  (busy.on > busy.off * 1.4 ? c.pass : c.fail)(
    `the ground near the camera has detail: ${busy.on} with it, ${busy.off} without (mean step between neighbouring pixels)`,
  );
  return out;
}

// ---- The terraformed planet ------------------------------------------------------------------------------------------

/** The default world (small, autumn), a snowy tiny one and a sandy (hot, dry) small one. */
const TERRAFORM_SEEDS = process.env.PLANET_TF_SEEDS?.split(',').map(Number) ?? [1234, 22, 52];
/** `PLANET_TF_ONLY=rays,spawns,orbit,lap,seams,bowl,city,plaza` in the environment runs only those parts (while tuning). */
const ONLY = process.env.PLANET_TF_ONLY?.split(',');
const want = (part) => !ONLY || ONLY.includes(part);
/** The collider and groundRadius agree within this (metres). */
const GROUND_TRUTH = 0.05;

/**
 * The terraformed planet, per seed: ground truth (rays against groundRadius), a lap of the Loop on the autopilot,
 * seams ridden at 15°, 45° and 90°, a bowl ridden wall to wall, aired and its coping grinded, the jump assist on a
 * plaza's flat bar (level ground), spawns, cost, and screenshots from orbit and the chase camera.
 */
async function terraformed({ browser, base }) {
  const c = checks('planet-terraform');
  const numbers = {};
  for (const seed of TERRAFORM_SEEDS) {
    const label = `planet-terraform-${seed}`;
    const { context, page, problems } = await open(browser, `${base}dev/planet.html?seed=${seed}&terraform=1`, label);
    const n = (numbers[seed] = {});
    const shot = (what) => shoot(page, `planet-tf-${seed}-${what}.png`);
    try {
      if (!(await waitFor(page, () => !!window.__game, null, 120000))) {
        c.fail(`seed ${seed}: window.__game never appeared`);
        continue;
      }
      await g(page, () => window.__game.pause(true));
      await runGameTime(page, 1);
      let s = await state(page);
      const t = await g(page, () => window.__game.terrain());
      const lfs = await g(page, () => window.__game.landforms());
      // The Loop: the poured landform, ridden as the whole closed line (with a city, its first stretch is the main street).
      const pouredLoop = lfs.find((l) => l.kind === 'loop');
      const loop = pouredLoop && t.loop ? { ...pouredLoop, length: t.loop.length, town: t.loop.town, townMetres: t.loop.townMetres } : pouredLoop;
      const hasCity = lfs.some((l) => l.kind === 'city');
      const kinds = lfs.reduce((o, l) => ({ ...o, [l.kind]: (o[l.kind] ?? 0) + 1 }), {});
      n.world = {
        R: s.R,
        build: s.build,
        terraformMs: t.terraformMs,
        shaped: t.shapedShare,
        kinds,
        districts: t.districts.length,
        loop: t.loop,
        triangles: t.triangles,
        spawns: t.spawns,
      };
      c.pass(
        `seed ${seed}: R ${s.R} m, ${Object.entries(kinds)
          .map(([k, v]) => `${v} ${k}`)
          .join(
            ', ',
          )}; Loop ${t.loop?.length} m with ${t.loop?.features} features; shaped ${t.shapedShare}; built: world ${s.build.worldMs} ms (terraform ${t.terraformMs}), colliders ${s.build.physicsMs} ms (landforms ${s.build.landformsMs})`,
      );
      for (const note of t.notes) console.log(`       ${note}`);
      if (!loop) {
        c.fail(`seed ${seed}: no Loop`);
        continue;
      }
      // The least of three builds (the page's own and two more): one build on a loaded machine says more about the
      // machine than about the world.
      const builds = [s.build.worldMs];
      for (let k = 0; k < 2; k++) builds.push(await page.evaluate(() => window.__game.rebuildWorldMs()));
      const least = Math.min(...builds);
      (least <= 1500 ? c.pass : c.fail)(`seed ${seed}: the shared world builds in ${least} ms, the least of ${builds.join(', ')} (budget 1500)`);

      // The same ride, whatever was ridden before: the wild bowl ridden first thing on the page, after the rays and
      // spawns, and after a lap (`sameRide`), compared at the end of the lap part.
      const sameBowl = want('same') ? (lfs.find((l) => l.kind === 'bowl' && l.shape !== 'pool') ?? lfs.find((l) => l.kind === 'bowl')) : null;
      const same = sameBowl ? [await sameRide(page, sameBowl, 'alone')] : [];
      // Ground truth: the colliders and groundRadius agree.
      if (want('rays')) {
        const rays = await g(page, () => window.__game.groundRays(3000, 7));
        n.rays = rays;
        (rays.misses === 0 && rays.worst <= GROUND_TRUTH ? c.pass : c.fail)(
          `seed ${seed}: ${rays.rays} rays down onto the terrain and the landforms: worst ${rays.worst} m from groundRadius (mean ${rays.mean}), ${rays.over3cm} over 3 cm, ${rays.misses} missed${rays.worstAt.length ? `; worst at ${JSON.stringify(rays.worstAt.slice(0, 3))}` : ''}`,
        );
        n.groundSpeed = await g(page, () => window.__game.groundSpeed());
        c.pass(`seed ${seed}: groundRadius ${n.groundSpeed.anywhere} calls/ms anywhere, ${n.groundSpeed.loop} on the Loop`);
      }
      // Spawns: on concrete, and a clear run from the first few.
      if (want('spawns')) {
        (t.spawnsPoured === t.spawns ? c.pass : c.fail)(`seed ${seed}: ${t.spawnsPoured} of ${t.spawns} spawn points on poured ground`);
        n.spawnRuns = await spawnRuns(page, 3);
        const blocked = n.spawnRuns.filter((r) => r.walls > 0 || r.metres < 8);
        (blocked.length === 0 ? c.pass : c.fail)(
          `seed ${seed}: a 3 s push from each of the first spawns: ${n.spawnRuns.map((r) => `${r.metres} m${r.walls ? `, ${r.walls} wall hits` : ''}`).join('; ')}`,
        );
      }
      if (sameBowl && (want('rays') || want('spawns'))) same.push(await sameRide(page, sameBowl, 'after the rays and spawns'));
      // From orbit, on the day side and at the terminator.
      if (want('orbit')) {
        for (const view of ['day', 'terminator']) {
          await g(page, (v) => window.__game.orbit(v, 3), view);
          await page.waitForTimeout(500);
          await shot(`orbit-${view}`);
        }
        await g(page, () => window.__game.orbit(null));
      }
      // What a fresh board costs (SkaterRig.fresh: a new board and animator): the place itself and the tick and draw after
      // it (the animator's actions are made on its first draw), the longest of ten, and the JS heap before and after.
      if (want('fresh')) {
        const cost = await g(page, () => {
          const G = window.__game;
          const w = G.debug.gameWorld;
          const heap = () => performance.memory?.usedJSHeapSize ?? 0;
          const h0 = heap();
          const place = [];
          const after = [];
          for (let k = 0; k < 10; k++) {
            let t = performance.now();
            G.place(w.spawnPoints[k % w.spawnPoints.length], w.spawnHeadings[k % w.spawnPoints.length] ?? null, 0);
            place.push(performance.now() - t);
            t = performance.now();
            G.advance(0.02);
            after.push(performance.now() - t);
          }
          const h1 = heap();
          const plain = [];
          for (let k = 0; k < 10; k++) {
            const t = performance.now();
            G.advance(0.02);
            plain.push(performance.now() - t);
          }
          return { place, after, plain, heap: (h1 - h0) / 1e6 };
        });
        n.fresh = cost;
        const r = (v) => round(v, 2);
        c.pass(`seed ${seed}: ten fresh places: the place ${r(Math.max(...cost.place))} ms at most (${cost.place.map(r).join(', ')}), the tick and draw after it ${r(Math.max(...cost.after))} ms at most (${cost.after.map(r).join(', ')}; a plain tick and draw ${r(Math.max(...cost.plain))} ms at most); JS heap ${round(cost.heap, 2)} MB more after`);
      }
      // The title's planet: the draw-only ground (no colliders, one go), timed alone (least of three) and seen from orbit.
      if (hasCity && want('title')) {
        const runs = [];
        for (let k = 0; k < 3; k++) runs.push(await g(page, () => window.__game.titleGround(true)));
        const least = runs.reduce((a, b) => (b.ms < a.ms ? b : a));
        n.title = least;
        c.pass(`seed ${seed}: the title's ground built draw-only in ${least.ms} ms, the least of ${runs.map((r) => r.ms).join(', ')} (city ${least.parts.city}, other landforms ${least.parts.landforms}, paint ${least.parts.paint}); ${least.triangles} triangles`);
        for (const view of ['day', 'terminator']) {
          await g(page, (v) => window.__game.orbit(v, 2.2), view);
          await page.waitForTimeout(500);
          await shot(`title-${view}`);
        }
        const centre = await g(page, () => window.__game.debug.gameWorld.city?.centre ?? null);
        if (centre) {
          await g(page, () => window.__game.orbit(null));
          await g(page, (d) => window.__game.overhead(d, 70, 25), centre);
          await page.waitForTimeout(500);
          await shot('title-centre');
          await g(page, () => window.__game.overhead(null));
        }
        await g(page, () => window.__game.orbit(null));
        await g(page, () => window.__game.titleGround(false));
      }
      // The Loop, all the way round on the autopilot.
      if (want('lap')) {
        n.lap = await loopLap(page, loop, shot);
        const L = n.lap;
        (L.progress >= loop.length && L.offLoop === 0 && L.maxOff <= 3 && L.bails === 0 && L.minSpeed >= 5 ? c.pass : c.fail)(
          `seed ${seed}: a lap of the Loop (${loop.length} m) on the autopilot: ${L.progress} m in ${L.seconds} s, at most ${L.maxOff} m off its centre line, ${L.offLoop} ticks off it${L.firstOff ? ` (first ${JSON.stringify(L.firstOff)})` : ''}, slowest ${L.minSpeed} m/s (at s ${L.slowAt}), ${L.bails} bails, ${L.walls} wall impacts, ${L.airTicks} ticks in the air`,
        );
        if (sameBowl) same.push(await sameRide(page, sameBowl, 'after a lap'));
      }
      if (same.length > 1) {
        n.same = same;
        const first = same[0];
        const differ = same.filter((r) => r.events !== first.events || r.end !== first.end);
        (differ.length === 0 ? c.pass : c.fail)(
          `seed ${seed}: bowl ${sameBowl.id} ridden ${same.map((r) => r.label).join(', ')}: ${differ.length === 0 ? `the same ride every time (${first.count} events, first pop at ${first.firstPop} s, ends at r ${first.end})` : same.map((r) => `${r.label}: first pop ${r.firstPop} s, ${r.count} events, ends at ${r.end}${r === first || differ.includes(r) ? '' : ' (same)'}`).join('; ')}`,
        );
      }
      // Seams: on and off the Loop's poured edge.
      if (want('seams')) {
        n.seams = {};
        for (const angle of [15, 45, 90]) {
          const res = await seamRide(page, angle, angle === 45 ? shot : null);
          n.seams[angle] = res;
          if (!res) {
            // A small planet's wild quarter can be all bends, features and steep ground beside the Loop: said, not failed.
            (hasCity ? c.pass : c.fail)(`seed ${seed}: no stretch of the Loop to cross at ${angle}°${hasCity ? ' (note: none in this wild quarter, not ridden)' : ''}`);
            continue;
          }
          // The jolt (the change in the board's climb from one 0.02 s tick to the next) as the crease that would give it
          // in one tick at 8 m/s: GEOMETRY.md 8 asks creases under 10°.
          const crease = (j) => round((Math.asin(Math.min(1, j / (0.02 * 8))) * 180) / Math.PI, 1);
          // Air: none longer than 3 ticks (a 0.06 s lift off the feather's foot at 8 m/s, a centimetre or two).
          const ok = res.impacts.length === 0 && res.airTicks <= 3 && crease(res.seamJolt) < 10 && res.crossings >= (res.across ? 2 : 1);
          (ok ? c.pass : c.fail)(
            `seed ${seed}: across the Loop at ${angle}°, 8 m/s (${res.metres} m from ${res.along} m along the poured Loop): ${res.crossings} edges crossed${res.across ? '' : ' (onto it only)'} (at ${res.edgesAt.join(', ')} m; under it ${res.under}), ${res.impacts.length} impacts${res.impacts.length ? ` (${res.impacts.map((e) => e.detail).join('; ')})` : ''}, ${res.airTicks} ticks in the air at the edges${res.airAt ? ` (in the air anywhere: ${res.airAt} m along, + on the Loop)` : ''}, the board's height change per tick at the edges at most ${res.seamStep} m, its jolt ${res.seamJolt} m/tick² (at ${res.seamJoltAt}; a ${crease(res.seamJolt)}° crease in one tick; plain ground before it ${crease(res.plainJolt)}°)`,
          );
        }
      }
      // A bowl: wall to wall, an air back in, the coping.
      if (want('bowl')) {
        // A wild bowl (the park's pool is ridden in squareChecks).
        const bowl = lfs.find((l) => l.kind === 'bowl' && l.shape !== 'pool') ?? lfs.find((l) => l.kind === 'bowl');
        if (!bowl) c.fail(`seed ${seed}: no bowl`);
        else {
          n.bowl = await bowlChecks(page, c, seed, bowl, shot);
        }
      }
      // The city: the Ring lapped, kerbs met and a kerb grinded round a corner.
      if (hasCity && want('city')) n.city = await cityChecks(page, c, seed, shot);
      // The city's skate shapes: square lines, a ledge, the park; and the paint and kerbs from above.
      if (hasCity && want('squares')) n.squares = await squareChecks(page, c, seed, shot);
      // A plaza: the jump assist on a flat bar on level ground (a planet with a city has no plazas: its squares are).
      if (!hasCity && want('plaza')) {
        const spots = await g(page, () => window.__game.spots());
        // A plaza's flat bar with a clear run-up: no other rail within 2 m of the 4 m before it (plaza pieces stand in lines).
        const ends = spots.flatMap((x) => x.rails.map((r) => ({ spot: x.i, a: r.a, b: r.b })));
        const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        const bar = spots.find((x) => {
          const r = x.rails.find((y) => y.name === 'FlatBar');
          if (x.landform < 0 || !r) return false;
          const len = near(r.a, r.b);
          const back = r.a.map((v, i) => v - ((r.b[i] - v) / len) * 4);
          return !ends.some((e) => e.spot !== x.i && Math.min(near(e.a, back), near(e.b, back), near(e.a, r.a), near(e.b, r.a)) < 2.5);
        });
        // The assist first: the plaza shot's ride may end in a bail, and a board still bailing does not ollie.
        if (bar) n.assist = await assistChecks(page, c, bar.i, `planet-tf-${seed}-bar.png`);
        else c.fail(`seed ${seed}: no flat bar on a plaza`);
        const plaza = lfs.find((l) => l.kind === 'plaza');
        if (plaza) {
          await g(page, (id) => window.__game.placeLocal(id, 0, -8, 0, 1, 4), plaza.id);
          await runGameTime(page, 1.2);
          await shot('plaza');
        } else c.fail(`seed ${seed}: no plaza`);
      }

      s = await state(page);
      n.cost = {
        fps: s.fps,
        frameMs: s.frameMs,
        physicsMs: s.physicsMs,
        drawn: s.drawn,
      };
      c.pass(
        `seed ${seed}: ${s.fps} fps, ${s.frameMs} ms per frame on the skater, ${s.physicsMs} ms per physics tick, ${s.drawn.calls} draw calls, ${s.drawn.triangles} triangles (landforms ${t.triangles})`,
      );
      if (s.errors.length) c.fail(`seed ${seed}: page errors: ${s.errors.join(' | ')}`);
      c.report(problems);
    } finally {
      await context.close();
    }
  }
  console.log(`  numbers ${JSON.stringify(numbers)}`);
}

/** Pushes for 3 s from each of the first `count` spawn points along its heading: metres made and wall impacts. */
async function spawnRuns(page, count) {
  const out = [];
  for (let k = 0; k < count; k++) {
    const ok = await g(
      page,
      (i) => {
        const G = window.__game;
        const w = G.debug.gameWorld;
        if (i >= w.spawnPoints.length) return false;
        G.place(w.spawnPoints[i], w.spawnHeadings[i] ?? null, 0);
        G.record(true);
        return true;
      },
      k,
    );
    if (!ok) break;
    await runGameTime(page, 0.3);
    await g(page, () => window.__game.input.stick(0, 1, 3));
    await runGameTime(page, 3);
    const { ticks, events } = await g(page, () => ({
      ticks: window.__game.recorded(),
      events: window.__game.recordedEvents(),
    }));
    await g(page, () => window.__game.record(false));
    let metres = 0;
    for (let i = 1; i < ticks.length; i++) metres += arc(ticks[i - 1].d, ticks[i].d) * ticks[i].r;
    out.push({
      metres: round(metres, 1),
      walls: impacts(events).filter(([, up]) => up < 0.5).length,
    });
  }
  return out;
}

/**
 * The city's rides: a lap of the Ring in its right-hand lane on the line pilot without a slam (a wall impact) or a bail;
 * a kerb met at 8 m/s at 15, 45 and 90 degrees, up and down (no bail); a kerb rail grinded round a block's corner for
 * 15 m or more.
 */
async function cityChecks(page, c, seed, shot) {
  const out = {};
  // The Ring.
  const ring = await g(page, () => window.__game.cityRing());
  if (!ring) c.fail(`seed ${seed}: no Ring`);
  else {
    await g(
      page,
      (r) => {
        const G = window.__game;
        const a = r.line[0];
        const b = r.line[3];
        G.placeOn(a, [b[0] - a[0], b[1] - a[1], b[2] - a[2]], 6);
        G.linePilot({ line: r.line, closed: true, right: r.right, speed: 7.5 });
        G.record(true);
      },
      ring,
    );
    await runGameTime(page, 3);
    await shot('ring');
    const t0 = (await state(page)).time;
    let progress = 0;
    for (;;) {
      const x = await g(page, () => ({ time: window.__game.advance(2).time, progress: window.__game.linePilotProgress() }));
      progress = x.progress;
      if (progress >= ring.length || x.time > t0 + ring.length / 4 + 20) break;
    }
    const { ticks, events } = await g(page, () => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
    await g(page, () => {
      window.__game.linePilot(null);
      window.__game.record(false);
    });
    const bails = events.filter((e) => e.type.startsWith('bail')).length;
    const walls = impacts(events).filter(([, up]) => up < 0.5);
    const slowest = Math.min(...ticks.slice(150).map((x) => x.speed));
    out.ring = { length: ring.length, progress, bails, walls: walls.length, slowest: round(slowest, 2), airTicks: ticks.filter((x) => x.airborne).length };
    (progress >= ring.length && bails === 0 && walls.length === 0 ? c.pass : c.fail)(
      `seed ${seed}: a lap of the Ring (${ring.length} m) in its right-hand lane: ${progress} m, ${bails} bails, ${walls.length} wall impacts${walls.length ? ` (${walls.map(([v, up]) => `${v} m/s up ${up}`).join('; ')})` : ''}, slowest ${out.ring.slowest} m/s, ${out.ring.airTicks} ticks in the air`,
    );
  }
  // Kerbs met at 8 m/s.
  out.kerbs = {};
  for (const up of [true, false]) {
    for (const angle of [15, 45, 90]) {
      const plan = await g(page, (a) => window.__game.kerbPlan(a.angle, a.up, 2), { angle, up });
      const label = `${up ? 'up' : 'down'} ${angle}°`;
      if (!plan) {
        c.fail(`seed ${seed}: no kerb to meet ${label}`);
        continue;
      }
      await g(
        page,
        (p) => {
          const G = window.__game;
          G.placeOn(p.start, p.heading, 8);
          G.autopilot(p.normal, false);
          G.record(true);
        },
        plan,
      );
      await runGameTime(page, Math.min(1, (plan.metres + 1) / 8));
      if (up && angle === 45) await shot('kerb');
      const { ticks, events } = await g(page, () => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
      await g(page, () => {
        window.__game.autopilot(null);
        window.__game.record(false);
      });
      const after = await state(page);
      const bails = events.filter((e) => e.type.startsWith('bail')).length;
      const hits = impacts(events);
      const r = {
        bails,
        impacts: hits.map(([v, u]) => `${v} m/s up ${u}`),
        airTicks: ticks.filter((x) => x.airborne).length,
        speed: [8, after.speed],
      };
      out.kerbs[label] = r;
      (bails === 0 ? c.pass : c.fail)(
        `seed ${seed}: a kerb met ${label} at 8 m/s: ${bails} bails, ${hits.length} impacts${hits.length ? ` (${r.impacts.join('; ')})` : ''}, ${r.airTicks} ticks in the air, 8 → ${after.speed} m/s`,
      );
    }
  }
  // A kerb is taken only after a pop: rolling 30 m beside one, and off the pavement over its edge, start no grind.
  const run = await g(page, () => window.__game.kerbRun(35));
  if (!run) c.fail(`seed ${seed}: no straight kerb to roll beside`);
  else {
    await g(
      page,
      (r) => {
        const G = window.__game;
        const p = r.line[0];
        const q = r.line[1];
        const h = q.map((x, i) => x - p[i]);
        // 0.1 m to the right of the rail: on the carriageway, the deck's edge over the kerb's.
        const right = [h[1] * p[2] - h[2] * p[1], h[2] * p[0] - h[0] * p[2], h[0] * p[1] - h[1] * p[0]];
        const n = Math.hypot(...right);
        const R = G.state().R;
        const d = p.map((x, i) => x + (right[i] / n) * (0.1 / R));
        G.placeOn(d.map((x) => x / Math.hypot(...d)), h, 6);
        G.linePilot({ line: r.line, right: 0.1, speed: 6, ahead: 2 });
        G.record(true);
      },
      run,
    );
    await runGameTime(page, 0.5);
    for (let k = 0; k < 20; k++) {
      await runGameTime(page, 0.5);
      if ((await g(page, () => window.__game.linePilotProgress())) >= 31) break;
    }
    const progress = await g(page, () => window.__game.linePilotProgress());
    const { ticks, events } = await g(page, () => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
    await g(page, () => {
      window.__game.linePilot(null);
      window.__game.record(false);
    });
    const grinds = events.filter((e) => e.type === 'grindStart').length;
    const bails = events.filter((e) => e.type.startsWith('bail')).length;
    out.beside = { rail: run.rail, progress, grinds, grindTicks: ticks.filter((x) => x.grinding).length, bails };
    (progress >= 30 && grinds === 0 && bails === 0 ? c.pass : c.fail)(
      `seed ${seed}: rolling ${progress} m beside a kerb at 0.1 m (${run.rail}), on the carriageway: ${grinds} grinds, ${bails} bails`,
    );
  }
  const off = await g(page, () => window.__game.kerbPlan(10, false, 2));
  if (!off) c.fail(`seed ${seed}: no kerb to roll off at 10°`);
  else {
    await g(
      page,
      (p) => {
        const G = window.__game;
        G.placeOn(p.start, p.heading, 8);
        G.autopilot(p.normal, false);
        G.record(true);
      },
      off,
    );
    await runGameTime(page, (off.metres + 2) / 8);
    const { ticks, events } = await g(page, () => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
    await g(page, () => {
      window.__game.autopilot(null);
      window.__game.record(false);
    });
    const grinds = events.filter((e) => e.type === 'grindStart').length;
    const unloaded = Math.max(0, ...ticks.map((x) => x.unloaded));
    out.offEdge = { rail: off.rail, grinds, unloaded };
    (grinds === 0 ? c.pass : c.fail)(
      `seed ${seed}: rolling off the pavement over a kerb's edge at 10° and 8 m/s: ${grinds} grinds, off the ground ${unloaded} s at most (a pop is one longer than ${round(Math.sqrt((4 * 0.08) / 9.81), 3)} s)`,
    );
  }
  // A kerb grinded round a corner: an ollie at 8 m/s beside its straight run-in, parallel to it.
  await g(page, () => window.__game.record(true));
  const corner = await g(page, () => window.__game.kerbOllie({ before: 8, after: 12, side: 0.6, speed: 8, hold: 0.25 }));
  if (!corner) c.fail(`seed ${seed}: no kerb corner to grind`);
  else {
    await runGameTime(page, 0.6);
    await shot('kerb-grind');
    await runGameTime(page, 3.4);
    const { ticks, events } = await g(page, () => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
    await g(page, () => window.__game.record(false));
    const popped = events.findIndex((e) => e.type === 'ollie') >= 0 && events.findIndex((e) => e.type === 'ollie') < events.findIndex((e) => e.type === 'grindStart');
    // Metres along while grinding (the longest unbroken run of grinding ticks).
    let best = 0;
    let run = 0;
    for (let i = 1; i < ticks.length; i++) {
      if (ticks[i].grinding && ticks[i - 1].grinding) {
        const a = ticks[i - 1].d;
        const b = ticks[i].d;
        run += Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * ticks[i].r;
        best = Math.max(best, run);
      } else run = 0;
    }
    out.grind = { rail: corner.rail, turn: corner.turn, railMetres: corner.metres, metres: round(best, 1) };
    (best >= 15 && popped ? c.pass : c.fail)(
      `seed ${seed}: a kerb grinded round a ${corner.turn}° corner (${corner.rail}) after an ollie at 8 m/s beside it${popped ? '' : ' (no ollie before the grind)'}: ${out.grind.metres} m unbroken (${corner.metres} m of rail from the pop)`,
    );
  }
  return out;
}

/** Pieces a board rolls over (or into and back) without an ollie: what a line can be ridden through on the ground. */
const ROLL_OVER = new Set(['manual', 'kicker', 'rollers', 'funbox', 'spine', 'pyramid', 'quarter', 'bigQuarter', 'miniramp']);

/**
 * The city's skate shapes (landforms/squares.ts, landforms/park.ts) and its paint (src/world/cityPaint.ts), every place
 * found from the world (its open ground, spots and landforms), never from a seed's coordinates:
 * - a square's line ridden into its quarter pipe, turned there and rolled back out, with no bail and no wall hit;
 * - a ledge on a square grinded;
 * - the park: its pool bowl wall to wall (bowlChecks), and the mound ridden across, up a bank, over the deck, down;
 * - screenshots from above: the middle plaza, a square, the big plaza, the market, the park, the Loop's paint at a
 *   junction and at a gate, the kerbs' district colours, and high over the centre and the park.
 */
async function squareChecks(page, c, seed, shot) {
  const out = {};
  const G = (fn, arg) => g(page, fn, arg);
  const lfs = await G(() => window.__game.landforms());
  const cityId = lfs.find((l) => l.kind === 'city')?.id;
  const open = await G(() => window.__game.openGround().map((o) => ({ id: o.id, kind: o.kind, centre: o.centre, radius: o.radius, pieces: o.pieces })));
  const spots = (await G(() => window.__game.spots())).filter((s) => s.landform === cityId);
  const count = open.reduce((o, x) => ({ ...o, [x.kind]: (o[x.kind] ?? 0) + 1 }), {});
  out.pieces = spots.length;
  out.open = count;
  (spots.length > 0 ? c.pass : c.fail)(
    `seed ${seed}: ${spots.length} pieces on the city's open ground (${Object.entries(count)
      .map(([k, v]) => `${v} ${k}`)
      .join(', ')})`,
  );
  const look = async (dir, metres, tilt, name) => {
    await G((a) => window.__game.overhead(a.dir, a.metres, a.tilt), { dir, metres, tilt });
    await page.waitForTimeout(300);
    await shot(name);
    await G(() => window.__game.overhead(null));
  };
  const near = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  // The open places from above.
  for (const kind of ['middle', 'bigPlaza', 'market']) {
    const o = open.find((x) => x.kind === kind);
    if (o) await look(o.centre, Math.max(30, o.radius * 2.6), Math.max(10, o.radius), kind);
  }

  // A square's line: the longest end of one that rolls (no rail or ledge in it) into its quarter pipe.
  const lines = new Map();
  for (const s of spots) if (s.line >= 1000) lines.set(s.line, [...(lines.get(s.line) ?? []), s]);
  let pick = null;
  for (const [line, list] of lines) {
    if (list.length < 1) continue;
    const ends = list.filter((s) => s.kind === 'quarter' || s.kind === 'bigQuarter');
    if (!ends.length) continue;
    const end = ends[0];
    // Along the line toward its quarter: the pieces in order of distance from it, farthest first.
    const order = [...list].sort((a, b) => near(b.dir, end.dir) - near(a.dir, end.dir));
    let from = order.length - 1;
    while (from > 0 && ROLL_OVER.has(order[from - 1].kind)) from--;
    const run = order.slice(from);
    const where = open.reduce((best, o) => (near(o.centre, end.dir) < near(best.centre, end.dir) ? o : best), open[0]);
    const score = run.length + (where.kind === 'square' ? 0.5 : 0);
    if (!pick || score > pick.score) pick = { line, run, all: order.map((s) => s.kind), where, score };
  }
  if (!pick) c.fail(`seed ${seed}: no square line ends in a quarter pipe`);
  else {
    await look(pick.where.centre, Math.max(30, pick.where.radius * 2.6), 12, 'square');
    const first = pick.run[0];
    const end = pick.run[pick.run.length - 1];
    // From 3 m before the first piece of the run (in the gap before it), straight at the quarter.
    const ride = await G(
      (a) => {
        const W = window.__game;
        const R = W.state().R;
        const unit = (v) => v.map((x) => x / Math.hypot(...v));
        const toward = (d, to) => {
          const k = d[0] * to[0] + d[1] * to[1] + d[2] * to[2];
          return unit(to.map((x, i) => x - d[i] * k));
        };
        const single = a.first.i === a.end.i;
        const h = single ? unit(a.end.heading) : toward(a.first.dir, a.end.dir);
        const back = single ? 8 : 3 + a.firstHalf;
        const start = unit(a.first.dir.map((x, i) => x - (h[i] * back) / R));
        W.placeOn(start, toward(start, a.end.dir), 6.5);
        // Pushed down the line at 6.5 m/s (a board coasting loses it to the kicker and the rolling), on its own from the
        // quarter pipe's foot.
        const metres = Math.acos(Math.min(1, start[0] * a.end.dir[0] + start[1] * a.end.dir[1] + start[2] * a.end.dir[2])) * R;
        const line = [];
        for (let m = 0; m <= metres; m += 1) {
          const t = m / metres;
          line.push(unit(start.map((x, i) => x * (1 - t) + a.end.dir[i] * t)));
        }
        W.linePilot({ line, closed: false, right: 0, speed: 6.5 });
        W.record(true);
        return { start, metres };
      },
      { first, end, firstHalf: first.kind === 'quarter' || first.kind === 'bigQuarter' ? 0 : { manual: 3, kicker: 1.8, rollers: 2.9, funbox: 6.4, spine: 2.5, pyramid: 4.3, miniramp: 6.5 }[first.kind] ?? 3 },
    );
    const foot = ({ quarter: 2.6, bigQuarter: 3.1 }[end.kind] ?? 2.6) + 1;
    const t0 = (await state(page)).time;
    let shotTaken = false;
    for (;;) {
      const x = await G(() => window.__game.advance(0.1));
      if (!shotTaken && x.time > t0 + 1.4) {
        await shot('square-line');
        shotTaken = true;
      }
      if (near(x.dir, end.dir) * x.R < foot || x.time > t0 + ride.metres / 4 + 3) break;
    }
    await G(() => window.__game.linePilot(null));
    await runGameTime(page, 4);
    if (!shotTaken) await shot('square-line');
    const { ticks, events } = await G(() => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
    await G(() => window.__game.record(false));
    const bails = events.filter((e) => e.type.startsWith('bail')).length;
    const walls = impacts(events).filter(([, up]) => up < 0.5);
    const dists = ticks.map((x) => near(x.d, end.dir) * x.r);
    const closest = Math.min(...dists);
    const at = dists.indexOf(closest);
    const back = Math.max(...dists.slice(at)) - closest;
    const floor = ticks[0].r;
    const climb = Math.max(...ticks.map((x) => x.r)) - floor;
    out.line = { kinds: pick.all, ridden: pick.run.map((s) => s.kind), square: pick.where.kind, bails, walls: walls.length, climb: round(climb, 2), rolledBack: round(back, 1) };
    out.line.trace = ticks.filter((_, i) => i % 10 === 0).map((x, i) => `${round(dists[i * 10], 1)}m/${round(x.r - floor, 1)}@${round(x.speed, 1)}${x.airborne ? 'A' : ''}`).join(' ');
    (bails === 0 && walls.length === 0 && back >= 4 ? c.pass : c.fail)(
      `seed ${seed}: a ${pick.where.kind}'s line (${pick.all.join(' → ')}) ridden ${pick.run.map((s) => s.kind).join(' → ')} at 6.5 m/s: ${bails} bails, ${walls.length} wall hits${walls.length ? ` (${walls.map(([v, u]) => `${v} m/s up ${u}`).join('; ')})` : ''}, ${out.line.climb} m up the ${end.kind}, then ${out.line.rolledBack} m back out; metres to it/height@speed every 0.2 s: ${out.line.trace}`,
    );
  }

  // A ledge (or a rail) on a square, grinded.
  const ledge = spots.find((s) => s.kind === 'ledge' && s.rails.length) ?? spots.find((s) => s.kind === 'rail' && s.rails.length);
  if (!ledge) c.fail(`seed ${seed}: no ledge or rail on the squares`);
  else {
    const r = await grindOnto(page, ledge.rails[0]);
    out.grind = { kind: ledge.kind, rail: ledge.rails[0].name, ...r };
    (r.locked && (r.seconds ?? 0) >= 0.3 ? c.pass : c.fail)(
      `seed ${seed}: a ${ledge.kind} on a square grinded (${ledge.rails[0].name}): ${r.locked ? `locked (${r.style}) for ${r.seconds} s, ${r.off ? 'off at the end' : 'still on'}` : 'never locked'}`,
    );
  }

  // The park.
  const mound = lfs.find((l) => l.kind === 'park');
  if (!mound) c.pass(`seed ${seed}: no park on this planet (its park cell has no room for a mound: said, not failed)`);
  else {
    const pools = lfs.filter((l) => l.kind === 'bowl' && l.shape === 'pool');
    out.park = { bowls: pools.length };
    const centre = await G((id) => window.__game.localDir(id, 0, 0), mound.id);
    await look(centre, (mound.half + mound.radius) * 2 + 30, 18, 'park');
    if (pools.length) await look(await G((id) => window.__game.localDir(id, 0, 0), pools[0].id), 9, 3, 'park-pool');
    // Ground truth round the park: its colliders against groundRadius (the city's ground is cut under the mound).
    const rays = await G((a) => window.__game.groundRays(1500, 11, a.centre, a.metres), { centre, metres: mound.half + mound.radius + 8 });
    out.park.rays = rays;
    (rays.misses === 0 && rays.worst <= GROUND_TRUTH ? c.pass : c.fail)(
      `seed ${seed}: ${rays.rays} rays down onto the park: worst ${rays.worst} m from groundRadius (mean ${rays.mean}), ${rays.over3cm} over 3 cm, ${rays.misses} missed${rays.worstAt.length ? `; worst at ${JSON.stringify(rays.worstAt.slice(0, 3))}` : ''}`,
    );
    if (pools.length) out.park.bowl = await bowlChecks(page, c, seed, pools[0], (w) => shot(`park-${w}`));
    // Across the mound along its short axis, over the deck beside a bowl (a deck chord): up a bank, over, down.
    const z = mound.half + mound.radius - 1;
    const reach = Math.sqrt(Math.max(0, mound.radius * mound.radius - (mound.radius - 1) ** 2)) + 6 + 1 + 4;
    const line = await G(
      (a) => {
        const W = window.__game;
        const pts = [];
        for (let x = -a.reach; x <= a.reach + 1e-9; x += 1) pts.push(W.localDir(a.id, x, a.z));
        W.placeOn(pts[0], pts[2].map((v, i) => v - pts[0][i]), 7);
        W.linePilot({ line: pts, closed: false, right: 0, speed: 7 });
        W.record(true);
        return pts;
      },
      { id: mound.id, z, reach },
    );
    const t0 = (await state(page)).time;
    let progress = 0;
    for (;;) {
      const x = await G(() => ({ time: window.__game.advance(1).time, progress: window.__game.linePilotProgress() }));
      progress = x.progress;
      if (progress >= 2 * reach - 2 || x.time > t0 + 12) break;
    }
    const { ticks, events } = await G(() => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
    await G(() => {
      window.__game.linePilot(null);
      window.__game.record(false);
    });
    void line;
    const bails = events.filter((e) => e.type.startsWith('bail')).length;
    const walls = impacts(events).filter(([, up]) => up < 0.5);
    const rise = Math.max(...ticks.map((x) => x.r)) - ticks[0].r;
    out.park.crossing = { metres: round(progress, 1), of: round(2 * reach, 1), bails, walls: walls.length, rise: round(rise, 2), air: ticks.filter((x) => x.airborne).length };
    (progress >= 2 * reach - 2 && bails === 0 && walls.length === 0 ? c.pass : c.fail)(
      `seed ${seed}: the park mound ridden across on its deck (${out.park.crossing.of} m at 7 m/s): ${out.park.crossing.metres} m, up ${out.park.crossing.rise} m, ${bails} bails, ${walls.length} wall hits, ${out.park.crossing.air} ticks in the air`,
    );
    await look(centre, 260, 90, 'orbit-park');
  }
  const middle = open.find((o) => o.kind === 'middle');
  if (middle) {
    await look(middle.centre, 260, 90, 'orbit-centre');
    // The middle plaza from a board: stood 7 m back from one of its pieces, looking at it.
    const R = (await state(page)).R;
    const piece = spots.find((s) => near(s.dir, middle.centre) < (middle.radius + 12) / R);
    if (piece) {
      await G((n) => window.__game.spotRun(n, { back: 7, speed: 0 }), piece.i);
      await runGameTime(page, 1);
      await shot('middle-board');
    }
  }
  // The Loop's paint, and the kerbs' colours, at a junction and at a gate.
  const paint = await G(() => window.__game.paintPlaces());
  if (paint) {
    await look(paint.junction, 26, 10, 'paint-junction');
    await look(paint.gate, 26, 10, 'paint-gate');
    await look(paint.junction, 60, 25, 'kerbs');
  }
  return out;
}

/** The Loop's longest stretch with no feature: the middle of it (arc length). */
function quietS(loop) {
  const f = [...loop.features].sort((a, b) => a.s0 - b.s0);
  if (!f.length) return 0;
  let best = { gap: -1, s: 0 };
  for (let i = 0; i < f.length; i++) {
    const next = i + 1 < f.length ? f[i + 1].s0 : f[0].s0 + loop.length;
    const gap = next - f[i].s1;
    if (gap > best.gap) best = { gap, s: (f[i].s1 + gap / 2) % loop.length };
  }
  return best.s;
}

/** One lap of the Loop on the page's Loop autopilot (7.5 m/s), recorded per tick. */
async function loopLap(page, loop, shot) {
  const s0 = quietS(loop);
  await g(page, (s) => window.__game.placeLoop(s, 0, 6), s0);
  await runGameTime(page, 0.4);
  await g(page, () => {
    window.__game.record(true);
    window.__game.loopPilot({ speed: 7.5 });
  });
  await runGameTime(page, 3);
  await shot('loop');
  // Until the recorded arc length has come round once (unwrapped), or far too long.
  const L = loop.length;
  let progress = 0;
  let last = null;
  let seen = 0;
  const deadline = (await state(page)).time + L / 4 + 30;
  for (;;) {
    // Two seconds of fixed ticks at a time, then what they recorded.
    const { ticks, time } = await g(
      page,
      (from) => ({
        time: window.__game.advance(2).time,
        ticks: window.__game.recorded().slice(from),
      }),
      seen,
    );
    seen += ticks.length;
    for (const x of ticks) {
      if (x.s === null) continue;
      if (last !== null) {
        let ds = x.s - last;
        if (ds < -L / 2) ds += L;
        if (ds > L / 2) ds -= L;
        progress += ds;
      }
      last = x.s;
    }
    if (progress >= L + 5 || time > deadline) break;
  }
  await g(page, () => window.__game.loopPilot(null));
  const { ticks, events } = await g(page, () => ({
    ticks: window.__game.recorded(),
    events: window.__game.recordedEvents(),
  }));
  await g(page, () => window.__game.record(false));
  let maxOff = 0;
  let offLoop = 0;
  let firstOff = null;
  let minSpeed = Infinity;
  let slowAt = null;
  let airTicks = 0;
  const t0 = ticks[0]?.t ?? 0;
  for (const x of ticks) {
    if (x.s === null || (x.lf !== loop.id && Math.abs(x.u) > 3.4)) {
      if (!offLoop) firstOff = { t: round(x.t - t0, 1), s: x.s, u: x.u, lf: x.lf };
      offLoop++;
    }
    if (x.u !== null) maxOff = Math.max(maxOff, Math.abs(x.u));
    if (x.airborne) airTicks++;
    // After the first 3 s (the push up from 6 m/s).
    if (x.t - t0 > 3 && x.speed < minSpeed) {
      minSpeed = x.speed;
      slowAt = x.s;
    }
  }
  return {
    progress: round(progress, 1),
    seconds: round((ticks[ticks.length - 1]?.t ?? t0) - t0, 1),
    maxOff: round(maxOff, 2),
    offLoop,
    firstOff,
    minSpeed: round(minSpeed, 2),
    slowAt,
    airTicks,
    bails: events.filter((e) => e.type.startsWith('bail')).length,
    walls: impacts(events).filter(([, up]) => up < 0.5).length,
  };
}

/**
 * Crosses the Loop at `angle` degrees on a straight line at 8 m/s (the great-circle autopilot) from plain ground to
 * plain ground: impacts, air, and the board's radius per tick, its step and its jolt (second difference) within 3 ticks
 * of each edge against the same on the plain ground before it.
 */
async function seamRide(page, angle, shot) {
  // Gentle ground beside the Loop first; else across its graded banks (20°), the seam is the same; else 5 m either side.
  const plan =
    (await g(page, (a) => window.__game.seamPlan(a), angle)) ??
    (await g(page, (a) => window.__game.seamPlan(a, 0.37), angle)) ??
    (await g(page, (a) => window.__game.seamPlan(a, 0.37, 5), angle)) ??
    (await g(page, (a) => window.__game.seamPlan(a, 0.37, 3), angle)) ??
    // Else onto the Loop only, to its centre line: one edge.
    (await g(page, (a) => window.__game.seamPlan(a, 0.37, 8, false), angle));
  if (!plan) return null;
  await g(
    page,
    (p) => {
      window.__game.place(p.dir, p.heading, 8);
      window.__game.autopilot(p.normal, true, 8);
    },
    plan,
  );
  await runGameTime(page, 0.3);
  await g(page, () => window.__game.record(true));
  // The whole line and 0.4 s more (0.3 s on along the Loop, onto it only): off the far edge onto plain ground, as far
  // as seamPlan looked (a second more ran into a valley 10 m past the edge on seed 22, and a wall impact there failed the seam).
  const seconds = plan.metres / 8 + (plan.across ? 0.4 : 0.3);
  if (shot) {
    await runGameTime(page, seconds / 2);
    await shot(`seam-${angle}`);
    await runGameTime(page, seconds / 2);
  } else await runGameTime(page, seconds);
  await g(page, () => window.__game.autopilot(null));
  const { ticks, events } = await g(page, () => ({
    ticks: window.__game.recorded(),
    events: window.__game.recordedEvents(),
  }));
  await g(page, () => window.__game.record(false));
  const on = ticks.map((x) => x.lf >= 0);
  const edges = [];
  for (let i = 1; i < ticks.length; i++) if (on[i] !== on[i - 1]) edges.push(i);
  let seamJolt = 0;
  let seamJoltAt = '';
  let seamStep = 0;
  let plainJolt = 0;
  for (let i = 2; i < ticks.length; i++) {
    const step = ticks[i].r - ticks[i - 1].r;
    const jolt = Math.abs(step - (ticks[i - 1].r - ticks[i - 2].r));
    const nearEdge = edges.some((e) => Math.abs(e - i) <= 3);
    if (nearEdge) {
      if (jolt > seamJolt) seamJoltAt = `${round(arc(plan.dir, ticks[i].d) * ticks[i].r, 1)} m, ${round(ticks[i - 1].r - ticks[i - 2].r, 4)} then ${round(step, 4)} m/tick`;
      seamJolt = Math.max(seamJolt, jolt);
      seamStep = Math.max(seamStep, Math.abs(step));
    } else if (!on[i] && edges.length && i < edges[0] - 3) plainJolt = Math.max(plainJolt, jolt);
  }
  return {
    s: plan.s,
    along: round(plan.along, 1),
    metres: round(plan.metres, 1),
    across: plan.across,
    crossings: edges.length,
    edgesAt: edges.map((i) => round(arc(plan.dir, ticks[i].d) * ticks[i].r, 1)),
    impacts: events.filter((e) => e.type === 'impact'),
    bails: events.filter((e) => e.type.startsWith('bail')).length,
    // Air the seams start: ticks of a flight that took off within 6 ticks of an edge (a landing there from a jump off the
    // ground before it is the ground's, listed in airAt).
    airTicks: ticks.filter((x, i) => {
      if (!x.airborne) return false;
      let k = i;
      while (k > 0 && ticks[k - 1].airborne) k--;
      return edges.some((e) => Math.abs(e - k) <= 6);
    }).length,
    // Where the board was in the air (metres along the line, + on the Loop): the ground's own bumps show here too.
    airAt: ticks
      .map((x, i) => (x.airborne ? `${round(arc(plan.dir, x.d) * x.r, 1)}${on[i] ? '+' : ''}` : null))
      .filter(Boolean)
      .join(' '),
    // The landforms under the board, run by run (id@metres along; -1 none).
    under: ticks
      .filter((x, i) => i === 0 || x.lf !== ticks[i - 1].lf)
      .map((x) => `${x.lf}@${round(arc(plan.dir, x.d) * x.r, 1)}`)
      .join(' '),
    seamStep: round(seamStep, 4),
    seamJolt: round(seamJolt, 4),
    seamJoltAt,
    plainJolt: round(plainJolt, 4),
  };
}

/**
 * A bowl: from the middle of its floor across it at 7 m/s (what a drop-in from the deck gives: 2.2 m of fall is
 * 6.6 m/s; from 6 the board reaches the lip barely moving and pops some runs, not others) with the stick held along
 * travel (the transition pump needs it, src/skate/GEOMETRY.md 2): wall to wall three times without losing speed (or
 * twice and then onto the coping: see below), and airs off the lip that land back in. Then its coping, got onto from the deck rolling in at 20° (GEOMETRY.md 4): a grind of 2 s or more.
 */
/**
 * The bowl ride of `bowlChecks` (from the centre at `speed`, the stick along travel), its first 8 s: the board's
 * events (type and time from the start) and where it ends, as text to compare between rides.
 */
async function sameRide(page, bowl, label, speed = 7) {
  await g(
    page,
    ({ id, speed }) => {
      window.__game.placeLocal(id, 0, 0, 1, 0, speed);
      window.__game.record(true);
      window.__game.input.stick(0, 1, 12);
    },
    { id: bowl.id, speed },
  );
  await runGameTime(page, 8);
  const { ticks, events } = await g(page, () => ({ ticks: window.__game.recorded(), events: window.__game.recordedEvents() }));
  await g(page, () => window.__game.record(false));
  const t0 = ticks[0]?.t ?? 0;
  const last = ticks[ticks.length - 1];
  const pop = events.find((e) => e.type === 'vertPop' || e.type === 'ollie');
  return {
    label,
    count: events.length,
    firstPop: pop ? round(pop.t - t0, 2) : null,
    events: events.map((e) => `${e.type}@${round(e.t - t0, 2)}`).join(' '),
    end: last ? `${last.r} ${last.d.join(',')}` : '',
  };
}

async function bowlChecks(page, c, seed, bowl, shot, speed = 7) {
  const out = {};
  await g(
    page,
    ({ id, speed }) => {
      window.__game.placeLocal(id, 0, 0, 1, 0, speed);
      window.__game.record(true);
      window.__game.input.stick(0, 1, 12);
    },
    { id: bowl.id, speed },
  );
  await runGameTime(page, 1.5);
  await shot('bowl');
  await runGameTime(page, 10.5);
  let { ticks, events } = await g(page, () => ({
    ticks: window.__game.recorded(),
    events: window.__game.recordedEvents(),
  }));
  const floor = Math.min(...ticks.map((x) => x.r));
  // Climbs: each excursion more than a metre up a wall; and the top speed over the floor between them.
  const climbs = [];
  const passes = [];
  let up = false;
  for (const x of ticks) {
    const h = x.r - floor;
    if (!up && h > 1) {
      up = true;
      climbs.push(h);
    } else if (up && h > climbs[climbs.length - 1]) climbs[climbs.length - 1] = h;
    if (up && h < 0.3) {
      up = false;
      passes.push(0);
    }
    if (!up && passes.length && h < 0.3) passes[passes.length - 1] = Math.max(passes[passes.length - 1], x.speed);
  }
  const pops = events.filter((e) => e.type === 'vertPop');
  // An air lands back in when, after the board's next landing, it rides down the wall to under a metre without leaving
  // the bowl (its walls and floor, not the deck) within 1.5 s. Pops in the last 2 s of the ride (landing after it) are not counted.
  let landedIn = 0;
  const end = ticks[ticks.length - 1].t;
  const counted = pops.filter((p) => p.t < end - 2);
  for (const p of counted) {
    const land = events.find((e) => (e.type === 'land' || e.type === 'vertLanded') && e.t > p.t);
    if (!land) continue;
    const after = ticks.filter((x) => x.t >= land.t && x.t <= land.t + 1.5);
    const down = after.findIndex((x) => x.r < floor + 1);
    if (down >= 0 && after.slice(0, down + 1).every((x) => x.lf === bowl.id)) landedIn++;
  }
  out.ride = {
    climbs: climbs.map((h) => round(h, 2)),
    floorSpeeds: passes.map((v) => round(v, 2)),
    pops: counted.length,
    landedIn,
    impacts: events.filter((e) => e.type === 'impact').map((e) => e.detail),
    bails: events.filter((e) => e.type.startsWith('bail')).length,
  };
  const W = out.ride;
  // Speed kept: every pass over the floor between walls at least the 7 m/s it started with (less 10 %: the pump's gain varies with the line). A climb that ends in
  // a grind on the coping (grind.js) is a wall reached, with no pass after it.
  const kept = W.floorSpeeds.length >= 1 && W.floorSpeeds.every((v) => v >= 0.9 * speed);
  W.trace = ticks
    .filter((_, i) => i % 10 === 0)
    .map((x) => `${round(x.r - floor, 1)}m@${round(x.speed, 1)}${x.lf === bowl.id ? '' : '*'}${x.grinding ? 'G' : x.airborne ? 'A' : ''}`)
    .join(' ');
  // Wall to wall three times, or twice and then onto the coping. A climb that tops out at the lip at a slant with
  // little speed left comes down on the coping and grinds it (grind.js, GEOMETRY.md 4), which carries the board round
  // the closed coping and ends the line. That is the board doing what the game says it does (land on a rail and it
  // grinds), not a fault of the bowl, so it counts as the last wall when it holds for 2 s or more: the walls before it
  // must still be reached with the speed kept and without a bail. Which of the two a seed gives is in the message.
  let held = 0;
  let longest = 0;
  for (const x of ticks) longest = Math.max(longest, (held = x.grinding ? held + 1 : 0));
  W.copingGrind = round(longest * 0.02, 1);
  const walls = climbs.length >= 3 || (climbs.length >= 2 && W.copingGrind >= 2);
  (walls && kept && W.bails === 0 ? c.pass : c.fail)(
    `seed ${seed}: ${bowl.shape} bowl ${bowl.name}, stick along travel from ${speed} m/s: climbs ${W.climbs.join(', ')} m${W.copingGrind ? ` (then grinds the coping ${W.copingGrind} s)` : ''}, speed over the floor ${W.floorSpeeds.join(', ')} m/s, ${W.bails} bails, impacts ${W.impacts.length ? W.impacts.join('; ') : 'none'}; height@speed every 0.2 s (* off the bowl, G grinding, A in the air): ${W.trace}; events ${events.filter((e) => !['push', 'pump'].includes(e.type)).map((e) => `${e.type}@${round(e.t - ticks[0].t, 1)}`).join(' ')}`,
  );
  (W.pops > 0 && W.landedIn === W.pops ? c.pass : c.fail)(`seed ${seed}: airs in the ${bowl.shape} bowl: ${W.pops} vert pops, ${W.landedIn} landed back in`);
  await g(page, () => window.__game.input.stick(0, 0, 0.1));

  // The coping, from the deck: 4 m back along the lip and 1.4 m out, rolling at it 20° off its line at 6 m/s.
  const rails = await g(page, () => window.__game.landformRails());
  const coping = rails.find((r) => r.landform === bowl.id);
  if (!coping || bowl.lipX === null) c.fail(`seed ${seed}: the bowl has no coping rail`);
  else {
    const a = (20 * Math.PI) / 180;
    await g(
      page,
      (o) => {
        window.__game.placeLocal(o.id, o.lip + 1.4, -4, -Math.sin(o.a), Math.cos(o.a), 6);
        window.__game.record(true);
      },
      { id: bowl.id, lip: bowl.lipX, a },
    );
    await runGameTime(page, 1.2);
    await shot('coping');
    await runGameTime(page, 3);
    ({ ticks, events } = await g(page, () => ({
      ticks: window.__game.recorded(),
      events: window.__game.recordedEvents(),
    })));
    let run = 0;
    let longest = 0;
    for (const x of ticks) {
      run = x.grinding ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    const style = events.find((e) => e.type === 'grindStart')?.detail ?? null;
    out.coping = {
      seconds: round(longest * 0.02, 2),
      style,
      bails: events.filter((e) => e.type.startsWith('bail')).length,
    };
    (longest * 0.02 >= 2 ? c.pass : c.fail)(
      `seed ${seed}: the bowl's coping (${coping.length} m round), rolled into from the deck at 20°, 6 m/s: grinded ${out.coping.seconds} s${style ? ` (${style})` : ''}`,
    );
  }
  await g(page, () => window.__game.record(false));
  return out;
}

/**
 * The grind jump assist on a flat bar (of spot `spot`, or the first one): an ollie 0.45 m to either side of it, the
 * stick toward it, grinds with the assist on and not with it off. Only a grind the ollie comes down in counts: a
 * grindStart while the board is still in the air from that ollie (dev/yard.ts's rule).
 */
async function assistChecks(page, c, spot, shot, sides = [0.45, -0.45]) {
  const out = {};
  for (const on of [true, false]) {
    for (const side of sides) {
      await g(
        page,
        (a) => {
          window.__game.jumpAssist(a.on);
          window.__game.railJump('FlatBar', {
            side: a.side,
            ...(a.spot === null ? {} : { spot: a.spot }),
          });
        },
        { on, side, spot },
      );
      const t0 = (await state(page)).time;
      // The shot is of the run-up (+ side, assist on), where a problem with the start shows.
      const first = on && side > 0 && shot;
      // Every 0.1 s: grounded (g), airborne (a) or neither (-), charging (c), height and speed: why, if no ollie.
      const trace = [];
      let last = -1;
      const sample = (s) => {
        if (s.time - last < 0.1) return;
        last = s.time;
        trace.push(`${s.grounded ? 'g' : s.airborne ? 'a' : '-'}${s.charging ? 'c' : ''}${round(s.height, 2)}@${round(s.speed, 1)}`);
      };
      if (first) {
        await runGameTime(page, 0.6, sample);
        await shoot(page, shot);
      }
      const x = await runGameTime(page, first ? 2.6 : 3.2, sample);
      const evs = x.events.filter((e) => e.t >= t0);
      const ollieAt = evs.find((e) => e.type === 'ollie')?.t;
      const landAt = evs.find((e) => e.type === 'land' && ollieAt !== undefined && e.t > ollieAt)?.t ?? Infinity;
      const grind = evs.find((e) => e.type === 'grindStart' && ollieAt !== undefined && e.t > ollieAt && e.t <= landAt);
      out[`${on ? 'on' : 'off'}${side > 0 ? '+' : '-'}`] = grind?.detail ?? null;
      ((on ? !!grind : !grind) ? c.pass : c.fail)(
        `ollie ${side} m beside the flat bar${spot === null ? '' : ` (spot ${spot})`}, stick toward it, jump assist ${on ? 'on' : 'off'}: ${grind ? `grinds (${grind.detail})` : ollieAt === undefined ? `no ollie (events ${evs.map((e) => e.type).join(' ') || 'none'}; every 0.1 s ${trace.join(' ')})` : on ? `no grind (events ${evs.map((e) => `${e.type}${e.detail ? `:${e.detail}` : ''}`).join(' ')}; every 0.1 s ${trace.join(' ')})` : 'no grind'}`,
      );
    }
  }
  await g(page, () => window.__game.jumpAssist(true));
  return out;
}

/** The impacts among events: [speed, how much the normal points up]. */
const impacts = (events) =>
  events
    .filter((e) => e.type === 'impact')
    .map((e) =>
      e.detail
        .match(/([\d.]+) m\/s up (-?[\d.]+)/)
        .slice(1)
        .map(Number),
    );

/** Runs fixed ticks until `done(state)` says so (asked every 0.1 s of game time) or `seconds` of game time pass. */
async function until(page, seconds, done) {
  const start = (await state(page)).time;
  for (;;) {
    // Ten looks per call: a lap is 2000 of them.
    const states = await g(page, (dt) => Array.from({ length: 10 }, () => window.__game.advance(dt)), 5 * TICK);
    for (const x of states) if (done(x) || x.time > start + seconds) return x;
  }
}

/** Drops the board just above a rail 15 % along it, rolling along it at 5 m/s: does it lock, grind and come off? */
async function grindOnto(page, rail) {
  const res = await g(
    page,
    (r) => {
      const G = window.__game;
      const at = r.at;
      const up = at.map((x) => x / Math.hypot(...at));
      const along = r.tangent;
      const k = along[0] * up[0] + along[1] * up[1] + along[2] * up[2];
      const h = along.map((x, i) => x - up[i] * k);
      G.placeAt(
        at.map((x, i) => x + up[i] * 0.45),
        h.map((x) => x / Math.hypot(...h)),
        5,
      );
      return G.state().events.length ? G.state().events[G.state().events.length - 1].t : 0;
    },
    rail,
  );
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
  return {
    air: round((s.airborneTicks - before.airborneTicks) * 0.02, 2),
    rise: s.lastAir?.rise ?? 0,
    vertPop: pop?.detail ?? null,
  };
}

/**
 * Rides at a prop from `from` metres away at 7 m/s, on a line that passes `aside` metres from its foot (0: straight
 * at it): how close the board got to the foot, and whether it was held off.
 */
async function rideAt(page, prop, from, aside) {
  await g(
    page,
    ({ p, from, aside }) => {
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
    },
    { p: prop, from, aside },
  );
  const t0 = (await state(page)).time;
  let closest = Infinity;
  let speedIn = 0;
  await runGameTime(page, rideSeconds(from), (x) => {
    closest = Math.min(closest, arc(x.dir, prop.dir) * x.R);
    speedIn = Math.max(speedIn, x.speed);
  });
  const evs = (await state(page)).events.filter((e) => e.t >= t0);
  return {
    closest: round(closest, 2),
    speedIn: round(speedIn, 2),
    stopped: closest > 0.4,
    impacts: impacts(evs),
  };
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
  const path = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].find((p) => existsSync(p));
  const browser = await chromium.launch({
    executablePath: path,
    headless: !process.argv.includes('--headed'),
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    await run({
      browser,
      base: process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5220/',
    });
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\nplanet smoke FAILED (${failures.length})` : '\nplanet smoke passed');
  process.exit(failures.length ? 1 : 0);
}
