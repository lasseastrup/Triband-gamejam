/**
 * Where to play, decided once at start-up from the page's address:
 *
 * 1. `?solo` forces the room into the page (loopback). So does a build made with VITE_SOLO set, for a host that has
 *    no server to ask and whose address cannot carry a query string (a Claude artifact: `npm run build:artifact`).
 * 2. `?server=<ws url>` names a server (ws://, wss://, or http(s):// which is turned into ws(s)://).
 * 3. Otherwise, if the page's own origin answers `/health` as this game's server, use its `/ws` (this is how
 *    `npm run build && npm run server` and the Vite dev proxy work).
 * 4. Otherwise loopback (the static build on GitHub Pages, a file:// page, a server that is down).
 *
 * `?room=<code>` picks the room on a server; without it the server puts you in its public room.
 */
import { GAME_ID, PROTOCOL_VERSION } from '../shared/protocol';
import type { Connection } from './Connection';
import { loopback, type LoopbackOptions } from './LoopbackConnection';
import { WebSocketConnection } from './WebSocketConnection';

export { GAME_ID };

export type Target =
  | { kind: 'server'; url: string; room: string | null; why: string }
  | { kind: 'loopback'; room: string | null; why: string };

/** The parts of `window.location` this reads. */
export interface LocationLike {
  protocol: string;
  host: string;
  origin: string;
  search: string;
}

export interface ChooseOptions {
  /** Default: `globalThis.location`. */
  location?: LocationLike;
  /** Default: `globalThis.fetch`. */
  fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
  /** How long to wait for `/health` (ms, default 1500). */
  timeoutMs?: number;
}

/** Set at build time (vite.artifact.config.ts): this build always plays in the page. */
export const SOLO_BUILD = !!import.meta.env?.VITE_SOLO;

/** Room codes are short and plain: the server keeps a-z, 0-9, '-' and '_' (lower-cased) and so does this. */
export function cleanRoomCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
  return code || null;
}

export async function chooseTarget(options: ChooseOptions = {}): Promise<Target> {
  const loc = options.location ?? (globalThis as { location?: LocationLike }).location;
  const params = new URLSearchParams(loc?.search ?? '');
  const room = cleanRoomCode(params.get('room'));
  if (params.has('solo') || SOLO_BUILD) return { kind: 'loopback', room, why: '?solo' };
  const named = params.get('server');
  if (named) {
    const url = socketUrl(named, room);
    if (url) return { kind: 'server', url, room, why: '?server' };
  }
  if (!loc || !/^https?:$/.test(loc.protocol)) return { kind: 'loopback', room, why: 'no web origin' };
  const doFetch = options.fetch ?? (globalThis.fetch as ChooseOptions['fetch']);
  if (!doFetch) return { kind: 'loopback', room, why: 'no fetch' };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 1500);
  try {
    const res = await doFetch(`${loc.origin}/health`, { signal: abort.signal });
    const body = res.ok ? ((await res.json()) as { game?: unknown; protocol?: unknown }) : null;
    if (body?.game !== GAME_ID) return { kind: 'loopback', room, why: 'no game server on this origin' };
    if (body.protocol !== PROTOCOL_VERSION) {
      return { kind: 'loopback', room, why: `the server speaks protocol ${String(body.protocol)}, this page ${PROTOCOL_VERSION}` };
    }
    const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:';
    return { kind: 'server', url: socketUrl(`${scheme}//${loc.host}/ws`, room)!, room, why: 'this origin' };
  } catch {
    return { kind: 'loopback', room, why: 'no game server on this origin' };
  } finally {
    clearTimeout(timer);
  }
}

/** A connection factory for a target, for `new Session({ connect })`. */
export function connectorFor(target: Target, loopbackOptions: LoopbackOptions = {}): () => Connection {
  if (target.kind === 'server') return () => new WebSocketConnection(target.url);
  return () => loopback(loopbackOptions);
}

function socketUrl(raw: string, room: string | null): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/ws';
  if (room) url.searchParams.set('room', room);
  return url.toString();
}
