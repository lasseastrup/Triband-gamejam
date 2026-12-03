/**
 * The game server: HTTP (health check and the built client) and WebSocket (`/ws`) on one port, and the rooms.
 *
 * - A client asks for a room by code (`/ws?room=<code>`); no code means the public room. Rooms are made on demand
 *   with a fresh seed, hold `maxPlayers`, and are removed `roomLingerMs` after their last player leaves (so a quick
 *   reconnect lands on the same planet). A full public room spills into the next one; a full named room refuses.
 * - Player ids are made here; a client never chooses one.
 * - The main thread owns the sockets and nothing heavy: each room runs in its own worker thread (`roomHost.ts`).
 * - Hardening: a message size cap (ws closes 1009), a per-connection message rate limit (excess dropped, a client
 *   that keeps it up is closed 1008), a hello deadline, ping/pong for dead connections, back-pressure (snapshots
 *   are dropped for a client whose socket is backed up; one that falls hopelessly behind is cut), connection caps in
 *   total and per address, and try/catch around everything a client can trigger.
 */
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type RawData, WebSocket } from 'ws';
import { CLOSE } from '../src/net/Connection';
import { cleanRoomCode } from '../src/net/choose';
import { GAME_ID, PROTOCOL_VERSION } from '../src/shared/protocol';
import { consoleLogger, type Logger } from './log';
import { RoomHost } from './roomHost';
import { OUT, errText, type OutLine, type RoomStatus } from './roomRunner';
import { staticFiles } from './static';

export interface ServerOptions {
  /** Default 8787; 0 picks a free port (tests). */
  port?: number;
  /** Interface to listen on; default all (so phones on the LAN can join). */
  host?: string;
  /** The built client to serve; default `dist/` when it exists; null serves none. */
  staticDir?: string | null;
  /** Players per room (default 16). */
  maxPlayers?: number;
  /** Rooms at once (default 32). */
  maxRooms?: number;
  /** Open sockets at once, and per remote address (defaults 512 and 40). */
  maxConnections?: number;
  maxPerAddress?: number;
  /** Each room in a worker thread (default true). */
  roomThreads?: boolean;
  /** How long an empty room is kept, ms (default 30 s). */
  roomLingerMs?: number;
  /** Ping interval, ms; a connection that misses one is closed (default 10 s). */
  heartbeatMs?: number;
  /** A connection must send its first message within this, ms (default 10 s), and be admitted within 30 s more. */
  helloTimeoutMs?: number;
  /** Largest message accepted, bytes (default 8 KiB; a report with its board pack is under 3 KiB). */
  maxMessageBytes?: number;
  /** Messages per second per connection, and the burst allowed (defaults 30 and 60; a client sends about 16/s). */
  messageRate?: number;
  messageBurst?: number;
  /** Bytes queued on a socket past which snapshots are dropped for it, and past which it is cut (64 KiB, 1 MiB). */
  sendSoftLimit?: number;
  sendHardLimit?: number;
  /** permessage-deflate (default true). */
  deflate?: boolean;
  /** Room seconds per real second. Tests only: 1 in play. */
  timeScale?: number;
  log?: Logger;
}

export interface ConnectionStats {
  id: string;
  room: string;
  address: string;
  admitted: boolean;
  /** Bytes on the wire, both ways (TCP payload: WebSocket frames, after compression). */
  bytesIn: number;
  bytesOut: number;
  deflate: boolean;
  droppedSnapshots: number;
  droppedMessages: number;
  seconds: number;
}

export interface RoomSummary {
  code: string;
  players: number;
  phase: string | null;
  round: number | null;
  label: string | null;
  time: number | null;
  enemies: number | null;
  status: RoomStatus | null;
}

export interface HealthReport {
  game: string;
  protocol: number;
  uptime: number;
  players: number;
  rooms: Array<Omit<RoomSummary, 'status'>>;
}

interface RoomEntry {
  key: string;
  code: string;
  /** For public rooms: 1, 2, ... (code 'public', 'public-2', ...). */
  index: number;
  host: RoomHost;
  conns: Set<Conn>;
  linger: ReturnType<typeof setTimeout> | null;
}

interface Conn {
  id: string;
  ws: WebSocket;
  socket: Duplex & { bytesWritten?: number; bytesRead?: number };
  address: string;
  room: RoomEntry;
  admitted: boolean;
  alive: boolean;
  opened: number;
  rate: TokenBucket;
  strikes: TokenBucket;
  droppedSnapshots: number;
  droppedMessages: number;
  /** Text messages accepted from it. */
  messages: number;
  /** We are closing it: ignore what it still sends. */
  dropping: boolean;
  helloTimer: ReturnType<typeof setTimeout> | null;
}

/** After a first message, how long a connection may go on without being admitted (a room may still be starting). */
const ADMIT_GRACE_MS = 30_000;
const DEFAULT_DIST = fileURLToPath(new URL('../dist', import.meta.url));

export class GameServer {
  private readonly opts: Required<Omit<ServerOptions, 'staticDir' | 'host'>> & { host?: string; staticDir: string | null };
  private readonly log: Logger;
  private readonly http: Server;
  private readonly wss: WebSocketServer;
  private readonly serveStatic: ReturnType<typeof staticFiles> | null;
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly conns = new Map<string, Conn>();
  private readonly perAddress = new Map<string, number>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private nextConn = 0;
  private started = Date.now();
  private closing = false;

  constructor(options: ServerOptions = {}) {
    const staticDir = options.staticDir === undefined ? (existsSync(DEFAULT_DIST) ? DEFAULT_DIST : null) : options.staticDir;
    this.opts = {
      port: options.port ?? 8787,
      host: options.host,
      staticDir,
      maxPlayers: options.maxPlayers ?? 16,
      maxRooms: options.maxRooms ?? 32,
      maxConnections: options.maxConnections ?? 512,
      maxPerAddress: options.maxPerAddress ?? 40,
      roomThreads: options.roomThreads ?? true,
      roomLingerMs: options.roomLingerMs ?? 30_000,
      heartbeatMs: options.heartbeatMs ?? 10_000,
      helloTimeoutMs: options.helloTimeoutMs ?? 10_000,
      maxMessageBytes: options.maxMessageBytes ?? 8 * 1024,
      messageRate: options.messageRate ?? 30,
      messageBurst: options.messageBurst ?? 60,
      sendSoftLimit: options.sendSoftLimit ?? 64 * 1024,
      sendHardLimit: options.sendHardLimit ?? 1024 * 1024,
      deflate: options.deflate ?? true,
      timeScale: options.timeScale ?? 1,
      log: options.log ?? consoleLogger,
    };
    this.log = this.opts.log;
    this.serveStatic = staticDir ? staticFiles(staticDir) : null;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: this.opts.maxMessageBytes,
      perMessageDeflate: this.opts.deflate
        ? {
            // Snapshots repeat most of the last one, so keeping the window between messages (context takeover,
            // the default) is where most of the saving comes from. Small messages are not worth compressing.
            threshold: 256,
            zlibDeflateOptions: { level: 6, memLevel: 8 },
          }
        : false,
    });
    this.http = createServer((req, res) => {
      this.onRequest(req, res).catch((err) => {
        this.log('error', 'http-failed', { url: req.url, error: errText(err) });
        if (!res.headersSent) res.writeHead(500).end();
        else res.destroy();
      });
    });
    this.http.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    this.http.on('clientError', (_err, socket) => socket.destroy());
  }

  /** The port it listens on (after `listen`). */
  get port(): number {
    const a = this.http.address();
    return typeof a === 'object' && a ? a.port : this.opts.port;
  }

  listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(this.opts.port, this.opts.host, () => {
        this.http.off('error', reject);
        this.started = Date.now();
        this.heartbeat = setInterval(() => this.beat(), this.opts.heartbeatMs);
        this.log('info', 'listening', {
          port: this.port,
          static: this.opts.staticDir ?? 'none',
          threads: this.opts.roomThreads,
          deflate: this.opts.deflate,
          timeScale: this.opts.timeScale === 1 ? undefined : this.opts.timeScale,
        });
        resolve(this.port);
      });
    });
  }

  /** Closes every connection (1001), stops every room and the listener. */
  async close(reason = 'server shutting down'): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const c of this.conns.values()) safe(() => c.ws.close(CLOSE.goingAway, reason));
    // Give the close frames a moment to leave, then cut whatever is left.
    await new Promise((r) => setTimeout(r, this.conns.size ? 200 : 0));
    for (const c of this.conns.values()) safe(() => c.ws.terminate());
    await Promise.all([...this.rooms.values()].map((r) => this.removeRoom(r, 'shutdown')));
    this.wss.close();
    await new Promise<void>((r) => {
      this.http.close(() => r());
      this.http.closeAllConnections();
    });
    this.log('info', 'closed', { reason });
  }

  health(): HealthReport {
    return {
      game: GAME_ID,
      protocol: PROTOCOL_VERSION,
      uptime: Math.round((Date.now() - this.started) / 1000),
      players: this.conns.size,
      rooms: this.roomList().map(({ status: _status, ...r }) => r),
    };
  }

  roomList(): RoomSummary[] {
    return [...this.rooms.values()].map((r) => {
      const s = r.host.status;
      return {
        code: r.code,
        players: r.conns.size,
        phase: s?.phase ?? null,
        round: s?.round ?? null,
        label: s?.label ?? null,
        time: s?.time ?? null,
        enemies: s?.enemies ?? null,
        status: s,
      };
    });
  }

  connections(): ConnectionStats[] {
    const now = Date.now();
    return [...this.conns.values()].map((c) => ({
      id: c.id,
      room: c.room.code,
      address: c.address,
      admitted: c.admitted,
      bytesIn: c.socket.bytesRead ?? 0,
      bytesOut: c.socket.bytesWritten ?? 0,
      deflate: c.ws.extensions.includes('permessage-deflate'),
      droppedSnapshots: c.droppedSnapshots,
      droppedMessages: c.droppedMessages,
      seconds: (now - c.opened) / 1000,
    }));
  }

  // --- HTTP ------------------------------------------------------------------------------------------------------

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/health') {
      const body = JSON.stringify(this.health());
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        // A page served from elsewhere (GitHub Pages, the dev server on another port) may ask.
        'Access-Control-Allow-Origin': '*',
      });
      res.end(body);
      return;
    }
    if (url.pathname === '/ws') {
      res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8', Upgrade: 'websocket' }).end('WebSocket only\n');
      return;
    }
    if (this.serveStatic && (await this.serveStatic(req, res, url.pathname))) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found\n');
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const reject = (status: string) => {
      safe(() => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`));
    };
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      reject('400 Bad Request');
      return;
    }
    if (url.pathname !== '/ws') return reject('404 Not Found');
    if (this.closing) return reject('503 Service Unavailable');
    const address = req.socket.remoteAddress ?? '?';
    if (this.conns.size >= this.opts.maxConnections || (this.perAddress.get(address) ?? 0) >= this.opts.maxPerAddress) {
      this.log('warn', 'refused-connection', { address, reason: 'too many connections' });
      return reject('503 Service Unavailable');
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      try {
        this.accept(ws, socket, address, url);
      } catch (err) {
        this.log('error', 'accept-failed', { address, error: errText(err) });
        safe(() => ws.terminate());
      }
    });
  }

  // --- Connections -----------------------------------------------------------------------------------------------

  private accept(ws: WebSocket, socket: Duplex, address: string, url: URL): void {
    const found = this.roomFor(cleanRoomCode(url.searchParams.get('room')));
    if (typeof found === 'string') {
      this.log('info', 'refused', { address, reason: found });
      ws.send(JSON.stringify({ t: 'refused', reason: found }));
      ws.close(CLOSE.refused, found);
      return;
    }
    const room = found;
    const conn: Conn = {
      id: this.newId(),
      ws,
      socket,
      address,
      room,
      admitted: false,
      alive: true,
      opened: Date.now(),
      rate: new TokenBucket(this.opts.messageRate, this.opts.messageBurst),
      // Dropped messages a connection may run up before it is closed: a short burst, or a slow steady excess.
      strikes: new TokenBucket(5, 50),
      droppedSnapshots: 0,
      droppedMessages: 0,
      messages: 0,
      dropping: false,
      helloTimer: null,
    };
    this.conns.set(conn.id, conn);
    this.perAddress.set(address, (this.perAddress.get(address) ?? 0) + 1);
    room.conns.add(conn);
    if (room.linger) clearTimeout(room.linger);
    room.linger = null;
    // The deadline is on the client: it must say something in time. A room still building its world is not its
    // fault, so one that did speak gets longer to be admitted (a client sending only junk is still let go).
    conn.helloTimer = setTimeout(() => {
      if (conn.admitted) return;
      if (conn.messages === 0) return this.drop(conn, CLOSE.helloTimeout, 'no hello');
      conn.helloTimer = setTimeout(() => {
        if (!conn.admitted) this.drop(conn, CLOSE.helloTimeout, 'not admitted');
      }, ADMIT_GRACE_MS);
    }, this.opts.helloTimeoutMs);
    ws.on('message', (data, isBinary) => {
      try {
        this.onMessage(conn, data, isBinary);
      } catch (err) {
        this.log('error', 'message-failed', { conn: conn.id, error: errText(err) });
      }
    });
    ws.on('pong', () => (conn.alive = true));
    ws.on('error', (err) => this.log('warn', 'socket-error', { conn: conn.id, error: errText(err) }));
    ws.on('close', (code, reason) => this.onClose(conn, code, reason.toString()));
    room.host.join(conn.id);
    this.log('info', 'connect', { conn: conn.id, room: room.code, address, players: room.conns.size });
  }

  private onMessage(conn: Conn, data: RawData, isBinary: boolean): void {
    if (conn.dropping) return;
    if (isBinary) {
      conn.droppedMessages++;
      if (!conn.strikes.take()) this.drop(conn, CLOSE.policy, 'binary messages');
      return;
    }
    if (!conn.rate.take()) {
      conn.droppedMessages++;
      if (!conn.strikes.take()) this.drop(conn, CLOSE.policy, 'too many messages');
      return;
    }
    conn.messages++;
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8');
    conn.room.host.receive(conn.id, text);
  }

  private onClose(conn: Conn, code: number, reason: string): void {
    if (!this.conns.delete(conn.id)) return;
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    const n = (this.perAddress.get(conn.address) ?? 1) - 1;
    if (n > 0) this.perAddress.set(conn.address, n);
    else this.perAddress.delete(conn.address);
    const room = conn.room;
    room.conns.delete(conn);
    room.host.leave(conn.id);
    this.log('info', 'disconnect', {
      conn: conn.id,
      room: room.code,
      code,
      reason: reason || undefined,
      seconds: ((Date.now() - conn.opened) / 1000).toFixed(0),
      kbOut: ((conn.socket.bytesWritten ?? 0) / 1024).toFixed(0),
      droppedSnapshots: conn.droppedSnapshots || undefined,
      messages: conn.messages,
      droppedMessages: conn.droppedMessages || undefined,
      players: room.conns.size,
    });
    if (room.conns.size === 0 && !this.closing && this.rooms.get(room.key) === room) {
      room.linger = setTimeout(() => {
        if (room.conns.size === 0) void this.removeRoom(room, 'empty');
      }, this.opts.roomLingerMs);
    }
  }

  /** Closes a connection on our side; the 'close' event does the bookkeeping. */
  private drop(conn: Conn, code: number, reason: string): void {
    if (conn.dropping) return;
    conn.dropping = true;
    this.log('warn', 'drop', { conn: conn.id, code, reason });
    safe(() => conn.ws.close(code, reason));
    // A peer that does not answer the close handshake is cut after a moment.
    setTimeout(() => {
      if (this.conns.has(conn.id)) safe(() => conn.ws.terminate());
    }, 2000).unref();
  }

  private beat(): void {
    for (const conn of this.conns.values()) {
      if (!conn.alive) {
        this.log('info', 'dead-connection', { conn: conn.id });
        safe(() => conn.ws.terminate());
        continue;
      }
      conn.alive = false;
      safe(() => conn.ws.ping());
    }
  }

  private newId(): string {
    // Short (ids are in every snapshot row), unique for the server's life, and not the client's to choose.
    return `${randomInt(36 * 36).toString(36).padStart(2, '0')}${(this.nextConn++).toString(36)}`;
  }

  // --- Rooms -----------------------------------------------------------------------------------------------------

  /** The room for a code (null: the public room), or why there is none. */
  private roomFor(code: string | null): RoomEntry | string {
    if (code === null || code === 'public') {
      const publics = [...this.rooms.values()].filter((r) => r.key.startsWith('#')).sort((a, b) => a.index - b.index);
      for (const r of publics) if (r.conns.size < this.opts.maxPlayers) return r;
      let index = 1;
      while (this.rooms.has(`#${index}`)) index++;
      return this.makeRoom(`#${index}`, index === 1 ? 'public' : `public-${index}`, index);
    }
    const existing = this.rooms.get(`=${code}`);
    if (existing) return existing.conns.size < this.opts.maxPlayers ? existing : 'room full';
    return this.makeRoom(`=${code}`, code, 0);
  }

  private makeRoom(key: string, code: string, index: number): RoomEntry | string {
    if (this.rooms.size >= this.opts.maxRooms) return 'server full';
    const seed = randomInt(2 ** 32 - 1);
    const entry: RoomEntry = { key, code, index, conns: new Set(), linger: null, host: null as unknown as RoomHost };
    entry.host = new RoomHost({
      seed,
      timeScale: this.opts.timeScale,
      threaded: this.opts.roomThreads,
      log: (level, event, fields) => this.log(level, event, { room: code, ...fields }),
      onLines: (lines) => this.deliver(entry, lines),
      onDied: (reason) => {
        // The room is gone: its players get a reason and reconnect into a fresh room.
        for (const c of [...entry.conns]) this.drop(c, CLOSE.roomError, 'room error');
        if (this.rooms.get(key) === entry) this.rooms.delete(key);
        this.log('error', 'room-ended', { room: code, reason });
      },
    });
    this.rooms.set(key, entry);
    this.log('info', 'room-open', { room: code, seed, rooms: this.rooms.size });
    return entry;
  }

  private async removeRoom(room: RoomEntry, why: string): Promise<void> {
    if (room.linger) clearTimeout(room.linger);
    room.linger = null;
    if (this.rooms.get(room.key) === room) this.rooms.delete(room.key);
    await room.host.stop();
    this.log('info', 'room-closed', { room: room.code, why, rooms: this.rooms.size });
  }

  private deliver(room: RoomEntry, lines: OutLine[]): void {
    for (const [ids, text, bits] of lines) {
      for (const id of ids) {
        const conn = this.conns.get(id);
        if (!conn || conn.room !== room) continue;
        try {
          this.sendTo(conn, text, bits);
        } catch (err) {
          this.log('error', 'send-failed', { conn: id, error: errText(err) });
        }
      }
    }
  }

  private sendTo(conn: Conn, text: string, bits: number): void {
    const ws = conn.ws;
    if (ws.readyState !== WebSocket.OPEN) return;
    if (bits & OUT.welcome) {
      conn.admitted = true;
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      conn.helloTimer = null;
    }
    const queued = ws.bufferedAmount;
    if (queued > this.opts.sendHardLimit) {
      this.log('warn', 'too-slow', { conn: conn.id, queuedKb: (queued / 1024).toFixed(0) });
      // Its queue is beyond saving and a close frame would wait behind it: cut it.
      ws.terminate();
      return;
    }
    if (bits & OUT.snap && queued > this.opts.sendSoftLimit) {
      conn.droppedSnapshots++;
      return;
    }
    ws.send(text);
    if (bits & OUT.refused) {
      const reason = (JSON.parse(text) as { reason?: string }).reason ?? 'refused';
      ws.close(CLOSE.refused, reason.slice(0, 120));
    }
  }
}

/** A token bucket: `rate` tokens a second, holding at most `burst`. */
export class TokenBucket {
  private readonly rate: number;
  private readonly burst: number;
  private tokens: number;
  private last = performance.now();

  constructor(rate: number, burst: number) {
    this.rate = rate;
    this.burst = burst;
    this.tokens = burst;
  }

  take(): boolean {
    const now = performance.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

function safe(fn: () => void): void {
  try {
    fn();
  } catch {
    // Closing something already closed.
  }
}

/** Creates and starts a server; resolves once it listens. */
export async function startServer(options: ServerOptions = {}): Promise<GameServer> {
  const server = new GameServer(options);
  await server.listen();
  return server;
}
