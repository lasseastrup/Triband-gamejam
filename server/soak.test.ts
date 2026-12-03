/**
 * Sixteen scripted players on the real server for most of a round, reporting at 15 Hz: no errors, bounded memory,
 * and what a player costs in bandwidth with and without permessage-deflate. Half the bots ask for compression and
 * half do not, in one room, so both halves receive exactly the same stream.
 *
 * The round runs `TIME_SCALE` times faster than real time so it reaches its late, crowded minutes in seconds. Byte
 * counts are therefore divided by the time scale: they are bytes per second of ROOM time, which is what a player
 * gets in a real round (snapshots, events and the rest all happen per room second). The bots run on the same scaled
 * clock (they ride, ping and report at 15 Hz of room time), so every snapshot carries fresh player rows, as in play.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { WebSocket as WS } from 'ws';
import { memoWorlds } from '../src/net/LoopbackConnection';
import { Session } from '../src/net/Session';
import { WebSocketConnection, type WebSocketLike } from '../src/net/WebSocketConnection';
import { buildGameWorld } from '../src/shared/world';
import { Bot } from './bot';
import type { LogLevel } from './log';
import { startServer } from './server';

/**
 * A full collection, so a heap reading is what is live and not when the collector last ran. Vitest's workers are not
 * started with --expose-gc; the flag set at run time makes `gc` available in a fresh context, which is enough.
 */
function collect(): void {
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
}

/** The test process's live heap (MB-exact bytes), after a full collection. */
function liveHeap(): number {
  collect();
  collect();
  return process.memoryUsage().heapUsed;
}

const TIME_SCALE = 6;
const REAL_SECONDS = 30;
/** Measured over the last stretch, when the round is crowded. */
const MEASURE_SECONDS = 10;
const PLAYERS = 16;

/** A stand-in for `packBoard`'s 34 fields: numbers that change every report, a couple of strings. */
function fakePack(seed: number): () => unknown[] {
  let t = seed;
  return () => {
    t += 0.07;
    const n = (k: number, d = 100) => Math.round(Math.sin(t * k + seed) * 3 * d) / d;
    return [
      1 + (Math.floor(t) % 4) * 512, n(1, 1000), n(1.1, 1000), n(1.2, 1000), n(0.3, 1e4), n(0.4, 1e4), n(0.5, 1e4), n(0.6, 1e4),
      n(2), n(2.1), n(2.2), n(0.7), n(0.9), 0, 0, 1, n(1.3), 0, 1, 0, n(0.2), n(0.25), 0, 0, '', '', 0, 0, 0, 0, 0, 0, 0, 0,
    ];
  };
}

describe('soak', () => {
  it(`${PLAYERS} bots for most of a round on the real server`, async () => {
    const problems: string[] = [];
    const server = await startServer({
      port: 0,
      host: '127.0.0.1',
      staticDir: null,
      timeScale: TIME_SCALE,
      // The bots report at 15 Hz of room time, so the rate limit scales with it.
      messageRate: 30 * TIME_SCALE,
      messageBurst: 60 * TIME_SCALE,
      log: (level: LogLevel, event, fields) => {
        if (level === 'error' || (level === 'warn' && event !== 'clock-stall')) problems.push(`${event} ${JSON.stringify(fields)}`);
      },
    });
    const url = `ws://127.0.0.1:${server.port}/ws?room=soak`;
    const worlds = memoWorlds(buildGameWorld, 2);
    // The bots live in room time: they ride, report (15 Hz), ping, bank and pick on the scaled clock.
    const roomClock = () => (performance.now() / 1000) * TIME_SCALE;
    const bots: Bot[] = [];
    for (let i = 0; i < PLAYERS; i++) {
      const deflate = i % 2 === 0;
      const create = (u: string) => new WS(u, { perMessageDeflate: deflate }) as unknown as WebSocketLike;
      const session = new Session({ name: `Soak ${i}`, connect: () => new WebSocketConnection(url, { create }), reconnect: false, now: roomClock });
      session.on('close', (c) => {
        if (!c.local) problems.push(`bot ${i} closed ${c.code} ${c.reason}`);
      });
      bots.push(new Bot(session, worlds, { seed: i + 1, speed: 4 + (i % 4), pack: fakePack(i) }));
    }
    let last = performance.now();
    const loop = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      for (const b of bots) b.step(dt * TIME_SCALE);
    }, 1000 / 30);

    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await sleep((REAL_SECONDS - MEASURE_SECONDS) * 1000);
    const heapBefore = liveHeap();
    const before = new Map(server.connections().map((c) => [c.id, c]));
    const t0 = performance.now();
    await sleep(MEASURE_SECONDS * 1000);
    const seconds = (performance.now() - t0) / 1000;
    const after = server.connections();
    const room = server.roomList().find((r) => r.code === 'soak')!;
    const heapAfter = liveHeap();
    clearInterval(loop);

    const rate = (deflate: boolean) => {
      const rows = after.filter((c) => c.deflate === deflate && before.has(c.id));
      const total = rows.reduce((s, c) => s + c.bytesOut - before.get(c.id)!.bytesOut, 0);
      return total / rows.length / seconds / TIME_SCALE;
    };
    const down = { plain: rate(false), deflate: rate(true) };
    const upPerBot =
      after.reduce((s, c) => s + c.bytesIn - (before.get(c.id)?.bytesIn ?? 0), 0) / after.length / seconds;
    const dropped = after.reduce((s, c) => s + c.droppedSnapshots, 0);
    const latest = bots[0].session.snapshots.latest!;
    console.log(
      `soak: ${PLAYERS} bots, room time ${room.time?.toFixed(0)} s (${room.phase}), ${latest.e.length} enemies, ` +
        `${bots.reduce((s, b) => s + b.combos, 0)} combos, ${bots.reduce((s, b) => s + b.picks, 0)} picks; ` +
        `down per player per room second: ${(down.plain / 1024).toFixed(1)} KB plain, ${(down.deflate / 1024).toFixed(1)} KB deflate ` +
        `(${((1 - down.deflate / down.plain) * 100).toFixed(0)} % saved); up ${(upPerBot / TIME_SCALE / 1024).toFixed(2)} KB per bot per room second; ` +
        `room heap ${room.status?.heapMB} MB, slowest tick ${room.status?.slowestTickMs} ms; ` +
        `test process live heap (collected) ${(heapBefore / 1e6).toFixed(1)} -> ${(heapAfter / 1e6).toFixed(1)} MB; dropped snapshots ${dropped}`,
    );

    for (const b of bots) b.session.close();
    await server.close();

    expect(problems).toEqual([]);
    expect(after.length).toBe(PLAYERS);
    expect(bots.every((b) => b.session.status === 'closed')).toBe(true);
    expect(room.phase).toBe('playing');
    expect(latest.e.length).toBeGreaterThan(20);
    expect(bots.reduce((s, b) => s + b.combos, 0)).toBeGreaterThan(PLAYERS);
    expect(down.deflate).toBeLessThan(down.plain * 0.6);
    // Bounded: the room's own heap, and no growth in the process that holds the server and all the clients (live
    // heap after a full collection: measured 31.1 -> 30.4 MB; a leak of a few KB per snapshot would show here).
    expect(room.status!.heapMB).toBeLessThan(200);
    expect(heapAfter - heapBefore).toBeLessThan(20e6);
  }, 120_000);
});
