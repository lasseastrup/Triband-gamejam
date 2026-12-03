/**
 * A connection to a room on a server, over one WebSocket. Text frames of JSON both ways. It does not reconnect: a
 * dropped socket is a closed connection, and the session decides whether to open a new one.
 */
import type { ClientMessage } from '../shared/protocol';
import { CLOSE, Emitter, parseServerMessage, type Connection, type ConnectionEvents, type ConnectionState } from './Connection';

/** The part of the browser's WebSocket this uses; Node's built-in one and the `ws` package both fit. */
export interface WebSocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface WebSocketConnectionOptions {
  /** Makes the socket; the default is the global `WebSocket`. Tests pass the `ws` package to choose compression. */
  create?: (url: string) => WebSocketLike;
}

/** Messages sent before the socket opens wait here; a hello and a report or two is all that is ever expected. */
const QUEUE_MAX = 32;
const OPEN = 1;

export class WebSocketConnection implements Connection {
  readonly kind = 'websocket';
  readonly url: string;
  private readonly events = new Emitter<ConnectionEvents>();
  private readonly socket: WebSocketLike;
  private queue: string[] = [];
  private _state: ConnectionState = 'connecting';
  private closingLocally = false;

  constructor(url: string, options: WebSocketConnectionOptions = {}) {
    this.url = url;
    const create = options.create ?? ((u: string) => new WebSocket(u) as unknown as WebSocketLike);
    this.socket = create(url);
    this.socket.onopen = () => {
      if (this._state !== 'connecting') return;
      this._state = 'open';
      for (const text of this.queue) this.socket.send(text);
      this.queue = [];
      this.events.emit('open', undefined);
    };
    this.socket.onmessage = (ev) => {
      if (this._state !== 'open' || typeof ev.data !== 'string') return;
      const msg = parseServerMessage(ev.data);
      if (msg) this.events.emit('message', msg);
    };
    // An error is always followed by a close, which is where it is reported.
    this.socket.onerror = () => {};
    this.socket.onclose = (ev) => this.finish(ev.code || CLOSE.abnormal, ev.reason || '');
  }

  get state(): ConnectionState {
    return this._state;
  }

  get backlog(): number {
    return this.socket.bufferedAmount;
  }

  send(msg: ClientMessage): void {
    if (this._state === 'closed') return;
    const text = JSON.stringify(msg);
    if (this._state === 'open' && this.socket.readyState === OPEN) this.socket.send(text);
    else if (this.queue.length < QUEUE_MAX) this.queue.push(text);
  }

  close(reason = 'closed by client'): void {
    if (this._state === 'closed') return;
    this.closingLocally = true;
    try {
      this.socket.close(CLOSE.normal, reason.slice(0, 120));
    } catch {
      // Already closing.
    }
    // Report the close now rather than when the socket finishes its handshake: the caller is done with it.
    this.finish(CLOSE.normal, reason);
  }

  on<K extends keyof ConnectionEvents>(event: K, fn: (value: ConnectionEvents[K]) => void): () => void {
    return this.events.on(event, fn);
  }

  private finish(code: number, reason: string): void {
    if (this._state === 'closed') return;
    this._state = 'closed';
    this.queue = [];
    this.events.emit('close', { code, reason, local: this.closingLocally });
    this.events.clear();
  }
}
