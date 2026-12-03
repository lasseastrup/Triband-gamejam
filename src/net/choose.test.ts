import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../shared/protocol';
import { chooseTarget, cleanRoomCode, type LocationLike } from './choose';

const at = (href: string): LocationLike => {
  const u = new URL(href);
  return { protocol: u.protocol, host: u.host, origin: u.origin, search: u.search };
};

const health = (body: unknown, ok = true) => async () => ({ ok, json: async () => body });
const GAME = { game: 'shred-planet', protocol: PROTOCOL_VERSION };

describe('chooseTarget', () => {
  it('uses the page origin when it answers /health as the game server', async () => {
    let asked = '';
    const t = await chooseTarget({
      location: at('http://192.168.1.20:8787/?room=Fun!Room'),
      fetch: async (url) => {
        asked = url;
        return { ok: true, json: async () => GAME };
      },
    });
    expect(asked).toBe('http://192.168.1.20:8787/health');
    expect(t).toMatchObject({ kind: 'server', url: 'ws://192.168.1.20:8787/ws?room=funroom', room: 'funroom' });
    const secure = await chooseTarget({ location: at('https://example.org/game/'), fetch: health(GAME) });
    expect(secure).toMatchObject({ kind: 'server', url: 'wss://example.org/ws' });
  });

  it('falls back to loopback for anything that is not this game server', async () => {
    const pages = at('https://someone.github.io/shred/');
    expect((await chooseTarget({ location: pages, fetch: health(null, false) })).kind).toBe('loopback');
    expect((await chooseTarget({ location: pages, fetch: health({ hello: 'world' }) })).kind).toBe('loopback');
    expect((await chooseTarget({ location: pages, fetch: health({ ...GAME, protocol: 99 }) })).why).toContain('protocol 99');
    const thrown = await chooseTarget({ location: pages, fetch: async () => Promise.reject(new Error('offline')) });
    expect(thrown.kind).toBe('loopback');
    const slow = await chooseTarget({
      location: pages,
      timeoutMs: 50,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    });
    expect(slow.kind).toBe('loopback');
    expect((await chooseTarget({ location: at('file:///C:/game/index.html') })).kind).toBe('loopback');
  });

  it('honours ?server and ?solo', async () => {
    const never = async () => {
      throw new Error('should not ask');
    };
    expect(await chooseTarget({ location: at('http://localhost:5173/?solo&room=x'), fetch: never })).toMatchObject({
      kind: 'loopback',
      why: '?solo',
    });
    expect(await chooseTarget({ location: at('http://localhost:5173/?server=ws://10.0.0.5:8787/ws&room=abc'), fetch: never }))
      .toMatchObject({ kind: 'server', url: 'ws://10.0.0.5:8787/ws?room=abc' });
    expect(await chooseTarget({ location: at('http://localhost:5173/?server=https://game.example.org'), fetch: never }))
      .toMatchObject({ kind: 'server', url: 'wss://game.example.org/ws' });
  });

  it('cleans room codes', () => {
    expect(cleanRoomCode('  Lan-Party_2!  ')).toBe('lan-party_2');
    expect(cleanRoomCode('###')).toBe(null);
    expect(cleanRoomCode('x'.repeat(40))!.length).toBe(24);
  });
});
