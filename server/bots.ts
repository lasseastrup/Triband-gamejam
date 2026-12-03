/**
 * Company for a human tester: n scripted players in a room of a running server.
 *
 *   npx tsx server/bots.ts --url ws://localhost:8787/ws --room x --count 4
 *
 * Options: --url (default ws://localhost:8787/ws), --room (default: the public room), --count (default 4),
 * --name (default "Bot"), --speed m/s (default 7). Ctrl-C leaves. See `bot.ts` for what a bot sends.
 */
import { parseArgs } from 'node:util';
import { WebSocketConnection } from '../src/net/WebSocketConnection';
import { memoWorlds } from '../src/net/LoopbackConnection';
import { Session } from '../src/net/Session';
import { buildGameWorld } from '../src/shared/world';
import { Bot } from './bot';
import { consoleLogger } from './log';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'ws://localhost:8787/ws' },
    room: { type: 'string' },
    count: { type: 'string', default: '4' },
    name: { type: 'string', default: 'Bot' },
    speed: { type: 'string', default: '7' },
  },
});

const url = new URL(values.url!);
if (values.room) url.searchParams.set('room', values.room);
const count = Math.max(1, Math.min(64, Number(values.count) || 4));
// One world per round, shared by every bot in this process.
const worlds = memoWorlds(buildGameWorld, 2);

const bots: Bot[] = [];
for (let i = 0; i < count; i++) {
  const name = `${values.name} ${i + 1}`;
  const session = new Session({ name, connect: () => new WebSocketConnection(url.toString()) });
  session.on('welcome', (w) => consoleLogger('info', 'bot-joined', { bot: name, id: w.you, round: w.round.label }));
  session.on('close', (c) =>
    consoleLogger('warn', 'bot-closed', { bot: name, code: c.code, reason: c.reason || undefined, retryIn: c.retryIn?.toFixed(1) }),
  );
  session.on('refused', (r) => consoleLogger('error', 'bot-refused', { bot: name, reason: r.reason }));
  bots.push(new Bot(session, worlds, { speed: Number(values.speed) || 7, seed: 1000 + i }));
}

const STEP = 1 / 30;
let last = performance.now();
const timer = setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  for (const b of bots) b.step(dt);
}, STEP * 1000);

const report = setInterval(() => {
  const s = bots[0].session;
  consoleLogger('info', 'bots', {
    ready: bots.filter((b) => b.session.ready).length,
    of: bots.length,
    phase: s.round?.phase,
    players: s.players.size,
    enemies: s.snapshots.latest?.e.length,
    combos: bots.reduce((n, b) => n + b.combos, 0),
    picks: bots.reduce((n, b) => n + b.picks, 0),
  });
}, 10_000);

const stop = () => {
  clearInterval(timer);
  clearInterval(report);
  for (const b of bots) b.session.close('bots stopping');
  setTimeout(() => process.exit(0), 200);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
consoleLogger('info', 'bots-start', { url: url.toString(), count });
