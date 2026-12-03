// Two players in one room on the real server (`tsx server/main.ts` on a free port with CALM=1, so no enemies; stopped
// by PID afterwards, also on a failure): the same world; each sees the other as a moving RemoteSkater (not the layer's
// stand-in); a combo banked next to the other player reaches them (a wave: their hp goes down, by the 40% rule for
// players); and when one leaves, the other sees them go.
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
async function startGameServer(port) {
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/main.ts'], {
    cwd: ROOT,
    // CALM=1: this server's rooms spawn no enemies, so nothing but A's wave hurts B (and B does not die and respawn).
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CALM: '1' },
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

export default {
  name: 'multiplayer',
  async run({ browser, base }) {
    const c = checks('multiplayer');
    const port = await freePort();
    let server = null;
    const contexts = [];
    const problems = [];
    try {
      server = await startGameServer(port);
      c.pass(`the game server runs on port ${port} (PID ${server.child.pid})`);
      const room = `smoke${Date.now() % 100000}`;
      const url = (name) => `${base}?server=${encodeURIComponent(`ws://127.0.0.1:${port}/ws`)}&room=${room}&autoplay&name=${name}&quality=low`;
      const a = await open(browser, url('Alpha'), 'multiplayer-a');
      contexts.push(a);
      problems.push(a.problems);
      const b = await open(browser, url('Bravo'), 'multiplayer-b');
      contexts.push(b);
      problems.push(b.problems);
      const playing = (s) => s.phase === 'playing' && s.spawned && s.alive;
      const [sa, sb] = await Promise.all([until(a.page, playing, 60000), until(b.page, playing, 60000)]);
      if (!sa || !sb) return c.fail(`not both playing: ${JSON.stringify(await state(a.page)).slice(0, 400)} / ${JSON.stringify(await state(b.page)).slice(0, 400)}`);
      if (sa.round.seed === sb.round.seed && sa.round.attempt === sb.round.attempt && sa.world.seed === sb.world.seed) c.pass(`one room, one world: seed ${sa.round.seed}, ${sa.world.label}`);
      else c.fail(`different worlds: ${JSON.stringify(sa.round)} vs ${JSON.stringify(sb.round)}`);
      if (sa.connection?.kind === 'server' && sb.connection?.kind === 'server' && sa.solo === false) c.pass(`online (${sa.you} and ${sb.you})`);
      else c.fail(`not online: ${JSON.stringify(sa.connection)}`);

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
      await shoot(a.page, 'multiplayer-a.png');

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
        await a.page.evaluate((st) => window.__game.debug.script(st), KICKFLIP(0));
        const landed = await until(a.page, (s) => !!s.combo?.tricks.includes('kickflip') && s.combo.linkLeft != null, 5000, 40);
        if (!landed) {
          misses.push('A landed no kickflip');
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
      await shoot(b.page, 'multiplayer-b.png');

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
  },
};
