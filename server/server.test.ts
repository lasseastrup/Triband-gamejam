import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket as WS } from 'ws';
import { Session } from '../src/net/Session';
import { WebSocketConnection } from '../src/net/WebSocketConnection';
import { PROTOCOL_VERSION, REPORT_FLAGS, type Report, type ServerMessage } from '../src/shared/protocol';
import { consoleLogger, silentLogger } from './log';
import { startServer, type GameServer } from './server';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(what: string, cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

/** Sessions that keep their `update` running, as a game loop would. */
class Players {
  readonly all: Session[] = [];
  private timer = setInterval(() => {
    for (const s of this.all) s.update();
  }, 1000 / 30);

  join(base: string, name: string, room?: string): Session {
    const url = room ? `${base}?room=${room}` : base;
    const s = new Session({ name, connect: () => new WebSocketConnection(url), reconnect: false });
    this.all.push(s);
    return s;
  }

  stop() {
    clearInterval(this.timer);
    for (const s of this.all) s.close();
  }
}

/** A report at some position on a planet of radius ~80 (the room relays it whatever it believes). */
const someReport = (x: number): Report => [x, 85, 0, 3, 0, 0, 0, 1, 0, -80, 0, REPORT_FLAGS.grounded];

/** A raw `ws` client that records what it is sent. */
function raw(url: string) {
  const ws = new WS(url);
  const got: ServerMessage[] = [];
  let closed: { code: number; reason: string } | null = null;
  ws.on('message', (d) => got.push(JSON.parse(d.toString())));
  ws.on('close', (code, reason) => (closed = { code, reason: reason.toString() }));
  ws.on('error', () => {});
  return {
    ws,
    got,
    closed: () => closed as { code: number; reason: string } | null,
    open: () => new Promise<void>((r) => ws.once('open', () => r())),
    send: (m: unknown) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
  };
}

function httpGet(port: number, path: string): Promise<{ status: number; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    // A raw request: fetch() would normalise the `..` away before it ever reached the server.
    const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('server', () => {
  let server: GameServer;
  let base: string;
  let dir: string;
  const players = new Players();

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'shred-static-'));
    mkdirSync(join(dir, 'site', 'assets'), { recursive: true });
    writeFileSync(join(dir, 'site', 'index.html'), '<!doctype html><title>game</title>');
    writeFileSync(join(dir, 'site', 'assets', 'app-1234.js'), 'console.log(1)');
    writeFileSync(join(dir, 'secret.txt'), 'do not serve');
    server = await startServer({
      port: 0,
      host: '127.0.0.1',
      staticDir: join(dir, 'site'),
      maxPlayers: 2,
      heartbeatMs: 300,
      helloTimeoutMs: 1500,
      roomLingerMs: 200,
      log: process.env.NET_LOG ? consoleLogger : silentLogger,
    });
    base = `ws://127.0.0.1:${server.port}/ws`;
  }, 20000);

  afterAll(async () => {
    players.stop();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('puts two clients in one room where they see each other, and a third room code apart', async () => {
    const a = players.join(base, 'Alice', 'alpha');
    const b = players.join(base, 'Bob', 'alpha');
    const c = players.join(base, 'Carol', 'beta');
    await waitFor('three welcomes', () => a.ready && b.ready && c.ready, 15000);
    expect(new Set([a.you, b.you, c.you]).size).toBe(3);
    for (const s of [a, b, c]) s.report(someReport(80), [1]);
    await waitFor('A to see B in a snapshot', () => a.snapshots.latest?.p.some((p) => p[0] === b.you) ?? false);
    await waitFor('B to see A', () => b.snapshots.latest?.p.some((p) => p[0] === a.you) ?? false);
    expect([...a.players.keys()].sort()).toEqual([a.you, b.you].sort());
    // Carol is alone in her room and never hears of them.
    await sleep(300);
    expect([...c.players.keys()]).toEqual([c.you]);
    expect(c.snapshots.latest!.p.map((p) => p[0])).toEqual([c.you]);
    expect(a.round!.seed).not.toBe(c.round!.seed);
    // The clock is in step with the room's.
    expect(Math.abs(a.roomTime() - b.roomTime())).toBeLessThan(0.15);

    const health = await (await fetch(`http://127.0.0.1:${server.port}/health`)).json();
    expect(health.game).toBe('shred-planet');
    expect(health.protocol).toBe(PROTOCOL_VERSION);
    const rooms = Object.fromEntries(health.rooms.map((r: { code: string; players: number }) => [r.code, r.players]));
    expect(rooms.alpha).toBe(2);
    expect(rooms.beta).toBe(1);
  }, 30000);

  it('fills a room: the public room spills into the next, a named room refuses', async () => {
    const p = [players.join(base, 'P1'), players.join(base, 'P2'), players.join(base, 'P3')];
    await waitFor('three public players', () => p.every((s) => s.ready), 15000);
    const rooms = server.roomList();
    expect(rooms.find((r) => r.code === 'public')!.players).toBe(2);
    expect(rooms.find((r) => r.code === 'public-2')!.players).toBe(1);
    // Whoever arrived third (sockets race) is alone; the other two see each other.
    expect(p.map((s) => s.players.size).sort()).toEqual([1, 2, 2]);
    // 'alpha' already holds two.
    const late = players.join(base, 'Late', 'alpha');
    const reasons: string[] = [];
    late.on('refused', (r) => reasons.push(r.reason));
    await waitFor('refusal', () => late.status === 'refused');
    expect(reasons).toEqual(['room full']);
  }, 30000);

  it('refuses a wrong protocol version and closes the socket', async () => {
    const c = raw(`${base}?room=versions`);
    await c.open();
    c.send({ t: 'hello', v: PROTOCOL_VERSION + 1, name: 'Future' });
    await waitFor('close', () => c.closed() !== null, 15000);
    expect(c.got.map((m) => m.t)).toEqual(['refused']);
    expect(c.closed()!.code).toBe(4001);
  }, 30000);

  it('shrugs off malformed and oversized messages without hurting the room', async () => {
    const good = players.join(base, 'Good', 'junk');
    await waitFor('good welcome', () => good.ready, 15000);
    const bad = raw(`${base}?room=junk`);
    await bad.open();
    bad.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Bad' });
    await waitFor('bad welcome', () => bad.got.some((m) => m.t === 'welcome'));
    for (const junk of ['nonsense', '{"t":"s","d":[1,2]}', '{"t":"combo","k":"x"}', '[]', '{"t":"pick","n":-1}', '{"t":"s","d":[NaN]}']) bad.send(junk);
    bad.ws.send(Buffer.from([1, 2, 3]));
    await sleep(200);
    expect(bad.closed()).toBe(null);
    // Too big: ws closes that one connection with 1009.
    bad.send({ t: 'hello', v: 1, name: 'x'.repeat(20000) });
    await waitFor('bad closed', () => bad.closed() !== null);
    expect(bad.closed()!.code).toBe(1009);
    // The room is fine: the good player still gets snapshots and can bank a combo.
    const snaps = good.snapshots.latest!.time;
    await waitFor('more snapshots', () => good.snapshots.latest!.time > snaps + 0.3);
    const badId = (bad.got.find((m) => m.t === 'welcome') as { you: string }).you;
    await waitFor('bad gone', () => !good.players.has(badId));
    good.report(someReport(80), []);
    await sleep(2500);
    let banked = 0;
    good.on('banked', (m) => (banked = m.total));
    expect(good.combo([['Ollie', 0, 0, 0]])).toBe(true);
    await waitFor('banked', () => banked > 0);
    expect(banked).toBe(50);
  }, 30000);

  it('removes a client that vanishes without a word, and one that never says hello', async () => {
    const watcher = players.join(base, 'Watcher', 'ghosts');
    await waitFor('watcher', () => watcher.ready, 15000);
    const ghost = raw(`${base}?room=ghosts`);
    await ghost.open();
    ghost.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Ghost' });
    await waitFor('ghost joined', () => watcher.players.size === 2);
    const left: string[] = [];
    watcher.on('leave', (l) => left.push(l.player?.name ?? '?'));
    // Stop reading: no pongs go back, as with a phone that lost its signal.
    (ghost.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    await waitFor('ghost removed', () => left.includes('Ghost'), 4000);
    expect(server.connections().filter((c) => c.room === 'ghosts').length).toBe(1);

    const mute = raw(`${base}?room=mute`);
    await mute.open();
    await waitFor('hello deadline', () => mute.closed() !== null, 4000);
    expect(mute.closed()!.code).toBe(4003);
    // Empty rooms go after their linger time.
    await waitFor('mute room removed', () => !server.roomList().some((r) => r.code === 'mute'), 4000);
  }, 30000);

  it('rate-limits a flood and closes a client that keeps it up', async () => {
    const flood = raw(`${base}?room=flood`);
    await flood.open();
    flood.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Flood' });
    await waitFor('flood welcome', () => flood.got.some((m) => m.t === 'welcome'), 15000);
    for (let n = 0; n < 400; n++) flood.send({ t: 'ping', n });
    await waitFor('flood closed', () => flood.closed() !== null);
    expect(flood.closed()!.code).toBe(1008);
    const pongs = flood.got.filter((m) => m.t === 'pong').length;
    expect(pongs).toBeGreaterThan(40);
    expect(pongs).toBeLessThan(120);
  }, 30000);

  it('serves the built client and nothing outside it', async () => {
    const port = server.port;
    const index = await httpGet(port, '/');
    expect(index.status).toBe(200);
    expect(index.type).toContain('text/html');
    expect(index.body).toContain('<title>game</title>');
    const js = await httpGet(port, '/assets/app-1234.js');
    expect(js.type).toContain('text/javascript');
    for (const path of ['/../secret.txt', '/assets/../../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/%00']) {
      const r = await httpGet(port, path);
      expect(r.status, path).toBe(404);
      expect(r.body).not.toContain('do not serve');
    }
    expect((await httpGet(port, '/nope.png')).status).toBe(404);
    expect((await httpGet(port, '/ws')).status).toBe(426);
  });
});
