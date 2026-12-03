/**
 * A session whose server goes away comes back by itself, as a new player, once a server answers again. Runs the
 * rooms inline (on the main thread), which also covers that mode.
 */
import { describe, expect, it } from 'vitest';
import { Session } from '../src/net/Session';
import { WebSocketConnection } from '../src/net/WebSocketConnection';
import { silentLogger } from './log';
import { startServer } from './server';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Polls until `cond` holds, with no deadline of its own: the test checks what happened (who it is, which round, the
 * statuses), not how soon; a busy machine only makes it slower, and the test's timeout is the backstop.
 */
async function waitFor(_what: string, cond: () => boolean): Promise<void> {
  while (!cond()) await sleep(20);
}

describe('reconnect', () => {
  it('reconnects after the server restarts, as a new player', async () => {
    const options = { host: '127.0.0.1', staticDir: null, roomThreads: false, log: silentLogger } as const;
    const first = await startServer({ ...options, port: 0 });
    const port = first.port;
    const s = new Session({ name: 'Phoenix', connect: () => new WebSocketConnection(`ws://127.0.0.1:${port}/ws?room=r`) });
    const statuses: string[] = [];
    const closes: Array<number | null> = [];
    s.on('status', (x) => statuses.push(x));
    s.on('close', (c) => closes.push(c.retryIn));
    const tick = setInterval(() => s.update(), 33);
    try {
      await waitFor('first welcome', () => s.ready);
      const firstId = s.you;
      const firstSeed = s.round!.seed;
      await first.close();
      await waitFor('reconnecting', () => s.status === 'reconnecting');
      expect(closes[0]).toBeGreaterThan(0);
      // Nobody answers for a while: it keeps trying, backing off.
      await sleep(1500);
      expect(s.status).toBe('reconnecting');
      const second = await startServer({ ...options, port });
      try {
        await waitFor('second welcome', () => s.ready);
        expect(s.you).not.toBe(firstId);
        expect(s.round!.seed).not.toBe(firstSeed);
        expect(s.me!.score).toBe(0);
        expect(statuses[0]).toBe('joining');
        expect(statuses).toContain('reconnecting');
        expect(statuses[statuses.length - 1]).toBe('ready');
      } finally {
        s.close();
        await second.close();
      }
    } finally {
      clearInterval(tick);
    }
    expect(s.status).toBe('closed');
  }, 120000);
});
