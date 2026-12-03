/**
 * What the game sees of "a room somewhere": a pipe for typed messages that opens, carries messages both ways in
 * order, and closes with a reason. Two implementations: `WebSocketConnection` (a server) and `LoopbackConnection`
 * (a `Room` running in the page). The game never needs to know which one it holds.
 */
import type { ClientMessage, ServerMessage } from '../shared/protocol';

export type ConnectionState = 'connecting' | 'open' | 'closed';

export interface CloseInfo {
  /** WebSocket close code (see `CLOSE`); 1006 when the socket just dropped. */
  code: number;
  reason: string;
  /** True when this side asked for the close (`close()`). */
  local: boolean;
}

export interface ConnectionEvents {
  open: void;
  message: ServerMessage;
  close: CloseInfo;
}

export interface Connection {
  readonly kind: 'websocket' | 'loopback';
  readonly state: ConnectionState;
  /** Bytes queued on this side and not yet sent; a client that sees this grow should send less (0 for loopback). */
  readonly backlog: number;
  /** Sends one message. Messages sent while connecting are queued and go out on open. */
  send(msg: ClientMessage): void;
  close(reason?: string): void;
  /** Subscribes to an event; returns the unsubscribe function. */
  on<K extends keyof ConnectionEvents>(event: K, fn: (value: ConnectionEvents[K]) => void): () => void;
  /**
   * Only on a loopback connection that owns its room: advance the room's clock by `dt` real seconds (it runs whole
   * 1/20 s ticks and keeps the remainder). The session calls this from its `update`.
   */
  advance?(dt: number): void;
}

/**
 * Close codes the server uses (and the loopback, where they apply). 4xxx are ours. `refused` means "do not come
 * back as you are" (a protocol mismatch, a full room); everything else is worth a reconnect.
 */
export const CLOSE = {
  normal: 1000,
  goingAway: 1001,
  abnormal: 1006,
  policy: 1008,
  tooBig: 1009,
  roomError: 1011,
  refused: 4001,
  helloTimeout: 4003,
  tooSlow: 4004,
} as const;

/** A small typed event emitter. A listener that throws is logged, never allowed to break the caller's loop. */
export class Emitter<E> {
  private readonly listeners = new Map<keyof E, Set<(value: never) => void>>();

  on<K extends keyof E>(event: K, fn: (value: E[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn as (value: never) => void);
    return () => {
      set.delete(fn as (value: never) => void);
    };
  }

  emit<K extends keyof E>(event: K, value: E[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        (fn as (value: E[K]) => void)(value);
      } catch (err) {
        console.error(`net: a '${String(event)}' listener threw`, err);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

/** Parses a room message from the wire: an object with a string `t`, or null. The room is trusted for shape. */
export function parseServerMessage(text: string): ServerMessage | null {
  try {
    const m = JSON.parse(text) as unknown;
    if (typeof m === 'object' && m !== null && typeof (m as { t?: unknown }).t === 'string') return m as ServerMessage;
  } catch {
    // Not JSON: dropped below.
  }
  return null;
}
