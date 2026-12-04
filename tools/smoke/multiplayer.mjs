// Two players in one room on the real server (`tsx server/main.ts` on a free port with CALM=1, so no enemies; stopped
// by PID afterwards, also on a failure): the same world; each sees the other as a moving RemoteSkater (not the layer's
// stand-in); a combo banked next to the other player reaches them (a wave: their hp goes down, by the 40% rule for
// players); and when one leaves, the other sees them go. On the classic pass B's debug menu (the backquote) shows the
// round's knobs and shortcuts greyed, saying why: the server's room takes no tuning from a page.
//
// Twice: on the classic planet (TERRAFORM=0) and on the poured one (TERRAFORM=1, the pages asking for ?terraform=0:
// a page joined to a server plays what the server's rounds say). The poured pass also checks that both pages built
// the room's planet (its fingerprint) and spawned on the Loop, facing along it.
//
// The pages come from the smoke's server (Vite, or dist/ with --dist) and talk to the game server by
// `?server=ws://127.0.0.1:<port>/ws&room=<code>`. Screenshots: tmp/smoke/multiplayer-*.png.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { checks, open, ROOT, shoot, state, waitFor } from './lib.mjs';

const KICKFLIP = (t) => [
  { at: t, hold: ['action', 0.6] },
  { at: t + 0.5, stick: [-1, 0, 0.06] },
];

function freePort() {
  return new Promise((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

/** The game server as a child process; resolves once it says it is ready. */
async function startGameServer(port, terraform) {
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/main.ts'], {
    cwd: ROOT,
    // CALM=1: this server's rooms spawn no enemies, so nothing but A's wave hurts B (and B does not die and respawn).
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CALM: '1', TERRAFORM: terraform ? '1' : '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const ready = new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`the game server did not start: ${out.slice(-800)}`)), 30000);
    const read = (b) => {
      out += b;
      if (/ready|listening/.test(out)) {
        clearTimeout(timer);
        done();
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (code) => {
      clearTimeout(timer);
      fail(new Error(`the game server exited (${code}): ${out.slice(-800)}`));
    });
  });
  await ready;
  return { child, output: () => out };
}

function stopGameServer(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    child.once('exit', () => done());
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGTERM');
    setTimeout(done, 5000);
  });
}

async function until(page, pred, timeout, every = 150) {
  const end = Date.now() + timeout;
  for (;;) {
    const s = await state(page);
    if (pred(s)) return s;
    if (Date.now() > end) return null;
    await page.waitForTimeout(every);
  }
}

/** Where a page's board stands against the Loop: on concrete, metres from the nearest spawn point, cos to its heading. */
const onLoop = (page) => page.evaluate(() => {
  const D = window.__game.debug;
  const w = D.skater().world.world;
  const d = D.dir();
  const h = D.heading();
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let sp = null;
  let bd = -2;
  for (const p of w.spawnPoints) {
    if (dot(p, d) > bd) {
      bd = dot(p, d);
      sp = p;
    }
  }
  const along = w.spawnHeading(sp);
  return { poured: w.nearPoured(d, 0), fromSpawn: Math.acos(Math.min(1, bd)) * w.radius, along: along ? dot(along, h) : null };
});

export default {
  name: 'multiplayer',
  async run({ browser, base }) {
    await pass(browser, base, false);
    await pass(browser, base, true);
  },
};

/** A page's debug menu in an online round: the round's knobs and its shortcuts are off, and say why. */
async function debugOnline(page, c) {
  const menu = () => page.evaluate(() => window.__game.debug.hudState().debug);
  await page.keyboard.press('Backquote');
  await page.waitForTimeout(300);
  const home = await menu();
  const why = (await page.textContent('.sp-debug-why'))?.trim() ?? '';
  await page.click('.sp-debug-feature[data-feature="Round"]');
  const round = await menu();
  const hints = await page.$$eval('.sp-debug-row .sp-debug-hint', (es) => es.map((e) => e.textContent));
  const inputs = await page.$$eval('.sp-debug-row input', (es) => es.map((e) => e.disabled));
  await page.keyboard.press('Backquote');
  await page.waitForTimeout(300);
  const closed = !(await menu()).shown;
  const says = (t) => /room decides/.test(t);
  const off = home?.mode === 'online' && home.rows > 0 && home.disabled === home.rows && round.disabled === 5;
  if (off && inputs.length === 5 && inputs.every(Boolean) && hints.every(says) && says(why) && closed) {
    c.pass(`the debug menu online: the round's ${round.rows} knobs and ${home.rows} shortcuts greyed ("${why}");`
      + ' the backquote closes it');
  } else c.fail(`the debug menu online: ${JSON.stringify({ home, round, why, hints, inputs, closed })}`);
}

async function pass(browser, base, terraform) {
  const tag = terraform ? 'multiplayer-poured' : 'multiplayer';
  const c = checks(tag);
  const port = await freePort();
  let server = null;
  const contexts = [];
  const problems = [];
  try {
    server = await startGameServer(port, terraform);
    c.pass(`the game server runs on port ${port} (PID ${server.child.pid}), TERRAFORM=${terraform ? 1 : 0}`);
    const room = `smoke${Date.now() % 100000}`;
    // The poured pass's pages ask for the classic planet: the server's round must win.
    const url = (name) => `${base}?server=${encodeURIComponent(`ws://127.0.0.1:${port}/ws`)}&room=${room}&autoplay&name=${name}&quality=low${terraform ? '&terraform=0' : ''}`;
    const a = await open(browser, url('Alpha'), `${tag}-a`);
    contexts.push(a);
    problems.push(a.problems);
    const b = await open(browser, url('Bravo'), `${tag}-b`);
    contexts.push(b);
    problems.push(b.problems);
    const playing = (s) => s.phase === 'playing' && s.spawned && s.alive;
    const [sa, sb] = await Promise.all([until(a.page, playing, 60000), until(b.page, playing, 60000)]);
    if (!sa || !sb) return c.fail(`not both playing: ${JSON.stringify(await state(a.page)).slice(0, 400)} / ${JSON.stringify(await state(b.page)).slice(0, 400)}`);
    if (sa.round.seed === sb.round.seed && sa.round.attempt === sb.round.attempt && sa.world.seed === sb.world.seed) c.pass(`one room, one world: seed ${sa.round.seed}, ${sa.world.label}`);
    else c.fail(`different worlds: ${JSON.stringify(sa.round)} vs ${JSON.stringify(sb.round)}`);
    const built = [sa, sb].every((x) => x.round.terraform === terraform && x.world.terraform === terraform && x.world.fingerprint === x.round.world && x.counts.mismatches === 0);
    if (built) c.pass(`both pages built the room's ${terraform ? 'poured' : 'classic'} planet (fingerprint ${(sa.round.world >>> 0).toString(16)})`);
    else c.fail(`the room's planet: A ${JSON.stringify([sa.round, sa.world, sa.counts.mismatches])}, B ${JSON.stringify([sb.round, sb.world, sb.counts.mismatches])}`);
    if (terraform) {
      const [la, lb] = [await onLoop(a.page), await onLoop(b.page)];
      const ok = (x) => x.poured && x.fromSpawn < 0.5 && x.along > 0.99;
      if (ok(la) && ok(lb)) c.pass(`both spawned on the Loop facing along it (cos ${la.along.toFixed(4)}, ${lb.along.toFixed(4)})`);
      else c.fail(`spawns: A ${JSON.stringify(la)}, B ${JSON.stringify(lb)}`);
    }
    if (sa.connection?.kind === 'server' && sb.connection?.kind === 'server' && sa.solo === false) c.pass(`online (${sa.you} and ${sb.you})`);
    else c.fail(`not online: ${JSON.stringify(sa.connection)}`);
    if (!terraform) await debugOnline(b.page, c);

    // B rides; A sees a RemoteSkater (not a stand-in) that moves.
    await b.page.evaluate(() => window.__game.input.hold('forward', 4));
    const seen = await until(a.page, (s) => s.remotes.some((r) => r.id === sb.you && r.seen && r.visible && r.speed > 1.5), 15000);
    if (seen) c.pass(`A sees B as a riding RemoteSkater: ${JSON.stringify(seen.remotes)}, ${seen.standIns} stand-ins`);
    else c.fail(`A does not see B riding: ${JSON.stringify((await state(a.page)).remotes)}`);
    if (seen && seen.standIns > 0) c.fail(`B is drawn as a stand-in too (${seen.standIns})`);
    await a.page.evaluate(() => window.__game.input.hold('forward', 3));
    const seenB = await until(b.page, (s) => s.remotes.some((r) => r.id === sa.you && r.seen && r.visible), 15000);
    if (seenB) c.pass('B sees A as a RemoteSkater');
    else c.fail(`B does not see A: ${JSON.stringify((await state(b.page)).remotes)}`);
    await shoot(a.page, `${tag}-a.png`);

    // A rides up to B and banks two kickflips next to them: the wave reaches B.
    const hp0 = (await state(b.page)).hp;
    let hurt = null;
    const misses = [];
    for (let tries = 0; tries < 8 && !hurt; tries++) {
      // B unshielded (the spawn shield) and A ready.
      await until(b.page, (s) => s.alive && s.shield === 0 && !s.offer, 8000);
      await until(a.page, (s) => s.alive && !s.stunned, 8000);
      // A flips a kickflip where it is (200 points: a wave of ~4.5 m); once they have landed (the link window runs, ~1.6 s), B is put a metre and a
      // half from A, standing. The wave goes off where A is when the window runs out (a board on a slope rolls on, so
      // B goes to A, not A to B).
      // A's flip runs on A's fixed clock (`advance`: one physics tick per drawn frame), so a loaded machine flips it
      // the same; the server's room goes on in real time meanwhile.
      // A stands still first, on the flattest dry ground near it (on a slope a standing board rolls off and the flip
      // bails), so it is still where it landed when its wave goes off.
      const landed = await a.page.evaluate((st) => {
        const D = window.__game.debug;
        D.drive(null);
        const spot = D.flatSpot(40, 8);
        D.place(spot.dir, spot.heading, 0);
        window.__game.advance(0.4);
        D.script(st);
        for (let i = 0; i < 80; i++) {
          const s = window.__game.advance(0.05);
          if (s.combo?.tricks.includes('kickflip') && s.combo.linkLeft != null) return s;
        }
        return null;
      }, KICKFLIP(0));
      if (!landed) {
        await a.page.evaluate(() => window.__game.run());
        const sa3 = await state(a.page);
        misses.push(`A landed no kickflip (combo ${JSON.stringify(sa3.combo)}, bails ${sa3.counts.bails}, alive ${sa3.alive}, stunned ${sa3.stunned}, offer ${!!sa3.offer}, phase ${sa3.phase}, speed ${sa3.speed}, rider ${sa3.riderState ?? ''})`);
        continue;
      }
      const [aDir, aHeading, R] = await a.page.evaluate(() => {
        const D = window.__game.debug;
        return [D.dir(), D.heading(), window.__game.state().world.radiusMetres];
      });
      await b.page.evaluate(([d, h, k]) => {
        const D = window.__game.debug;
        D.drive(null);
        return D.place([d[0] + h[0] * k, d[1] + h[1] * k, d[2] + h[2] * k], h, 0);
      }, [aDir, aHeading, 1.5 / R]);
      // A's link window runs out on A's clock: the bank goes to the room, and its wave goes off where A is.
      await a.page.evaluate(() => {
        const w0 = window.__game.state().counts.banks;
        for (let i = 0; i < 40 && window.__game.state().counts.banks === w0; i++) window.__game.advance(0.1);
        window.__game.run();
      });
      hurt = await until(b.page, (s) => s.counts.hurtByPlayers > 0, 7000);
      if (!hurt) {
        const [x, y] = [await state(a.page), await state(b.page)];
        const gap = x.pm && y.pm ? Math.hypot(x.pm[0] - y.pm[0], x.pm[1] - y.pm[1], x.pm[2] - y.pm[2]) : null;
        misses.push(`A ${x.counts.wavesMine} waves, paid ${x.counts.roomPaid}, ${gap?.toFixed(1)} m from B; B alive ${y.alive}, offer ${!!y.offer}, shield ${y.shield}, hp ${y.hp}`);
      }
    }
    const sa2 = await state(a.page);
    if (hurt) c.pass(`A banked next to B (${sa2.counts.banks} banks, ${sa2.counts.wavesMine} waves): B took ${hurt.counts.hurtByPlayers} from A's waves, hp ${hp0} → ${hurt.hp}`);
    else c.fail(`B was never hit by A's wave: ${misses.join(' | ')}`);
    await shoot(b.page, `${tag}-b.png`);

    // A leaves (the page closes): B sees them go.
    const aId = sa.you;
    await a.context.close();
    contexts.shift();
    const gone = await until(b.page, (s) => !s.remotes.some((r) => r.id === aId) && s.players === 1, 15000);
    if (gone) c.pass('A left: B no longer has A, one player in the room');
    else {
      const sb3 = await state(b.page);
      c.fail(`B still has A: ${sb3.players} players, ${JSON.stringify(sb3.remotes)}`);
    }
    const sb4 = await state(b.page);
    c.pass(`B: ${sb4.fps} fps, ${sb4.enemies} enemies (the server is calm)`);
    if (sb4.enemies !== 0) c.fail(`CALM=1, yet ${sb4.enemies} enemies`);
    if (sb4.errors.length) c.fail(`state().errors: ${sb4.errors.join(' | ')}`);
  } finally {
    c.report(problems.flat());
    for (const x of contexts) await x.context.close().catch(() => {});
    await stopGameServer(server?.child);
  }
}
