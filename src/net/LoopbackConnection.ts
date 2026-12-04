/**
 * A room in the page: solo play, and the static build with no server. It behaves like the network on purpose, so a
 * game that works here works online:
 *
 * - every message crosses as JSON text and is parsed on the other side, so nobody holds the room's objects;
 * - delivery is asynchronous (a macrotask later) and in order each way, as one socket would give it;
 * - the room is a real `Room`, with the same validation, so a malformed message fails here too.
 *
 * Ticking: by default the OWNER ticks it (`advance(dt)` from the game loop; `Session.update` does it). A solo room
 * should stand still when the game does: a hidden tab stops requestAnimationFrame, and a timer would keep the round
 * running (and browsers throttle background timers to 1 Hz anyway, so it would run badly). It also makes tests
 * fast and exact. `ticking: 'timer'` runs it on its own real-time clock instead, for a page with no game loop.
 */
import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { Room } from '../shared/room';
import type { RoomTuning } from '../shared/room/Room';
import { ROUND } from '../shared/rules';
import { buildGameWorld, type GameWorld } from '../shared/world';
import { CLOSE, Emitter, parseServerMessage, type Connection, type ConnectionEvents, type ConnectionState } from './Connection';

export interface LoopbackOptions {
  /** The room's seed (round n is played on `mixSeed(seed, n)`); random by default. */
  seed?: number;
  /**
   * Builds a round's world. Pass the game's own (memoised) builder so the room and the game share one `GameWorld`
   * instead of building it twice; `memoWorlds()` makes one.
   */
  buildWorld?: (seed: number) => GameWorld;
  /** 'owner' (default): ticked by `advance(dt)`. 'timer': by its own 20 Hz timer on the real clock. */
  ticking?: 'owner' | 'timer';
  /** No enemies (the Room's `calm`): the game's `?calm`. */
  calm?: boolean;
  /** The debug menu's round knobs, read live by the room (the Room's `tuning`; only a room in the page has them). */
  tuning?: RoomTuning;
}

const TICK = 1 / ROUND.tickRate;
/** After a long frame, run at most this many ticks at once and let the rest of the time go (no spiral). */
const MAX_CATCH_UP = 5;

/**
 * The room side: one `Room` that any number of `LoopbackConnection`s can join (two sessions in one page, for tests
 * or split screen). The world is built lazily, on the first delivery after a connection opens, so creating a
 * loopback never blocks the caller.
 */
export class LoopbackRoom {
  readonly seed: number;
  private readonly buildWorld: (seed: number) => GameWorld;
  private readonly calm: boolean;
  private readonly tuning: RoomTuning | undefined;
  private room: Room | null = null;
  private readonly members = new Map<string, LoopbackConnection>();
  /** Things for the room, in arrival order. */
  private inbound: Array<{ kind: 'join' | 'msg' | 'leave'; id: string; text?: string }> = [];
  /** Text for each connection, in send order. */
  private readonly outbound = new Map<string, string[]>();
  private pumpScheduled = false;
  private nextId = 1;
  private acc = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTimer = 0;
  private disposed = false;

  constructor(options: LoopbackOptions = {}) {
    this.seed = (options.seed ?? Math.floor(Math.random() * 2 ** 32)) >>> 0;
    this.buildWorld = options.buildWorld ?? buildGameWorld;
    this.calm = options.calm ?? false;
    this.tuning = options.tuning;
    if (options.ticking === 'timer') {
      this.lastTimer = performance.now();
      this.timer = setInterval(() => {
        const now = performance.now();
        this.advance((now - this.lastTimer) / 1000);
        this.lastTimer = now;
      }, 1000 * TICK);
    }
  }

  /** The room's clock (0 until its world is built). */
  get time(): number {
    return this.room?.time ?? 0;
  }

  /** The `Room` itself, once built (for tests and debugging; the game talks to it only through messages). */
  get authority(): Room | null {
    return this.room;
  }

  /** A new player connection to this room. */
  connect(): LoopbackConnection {
    if (this.disposed) throw new Error('loopback room is closed');
    const id = `p${this.nextId++}`;
    const conn = new LoopbackConnection(this, id);
    this.members.set(id, conn);
    this.outbound.set(id, []);
    this.inbound.push({ kind: 'join', id });
    this.schedule();
    return conn;
  }

  /** Runs whole ticks for `dt` seconds of real time (the remainder carries over). */
  advance(dt: number): void {
    if (!this.room || this.disposed || !(dt > 0)) return;
    this.acc = Math.min(this.acc + dt, MAX_CATCH_UP * TICK);
    let ticked = false;
    while (this.acc >= TICK) {
      this.acc -= TICK;
      this.room.tick(TICK);
      ticked = true;
    }
    if (ticked) {
      this.collect();
      this.schedule();
    }
  }

  /** Stops the timer and closes every connection. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const conn of [...this.members.values()]) conn.closeFromRoom(CLOSE.goingAway, 'room closed');
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** @internal from LoopbackConnection */
  fromClient(id: string, text: string): void {
    this.inbound.push({ kind: 'msg', id, text });
    this.schedule();
  }

  /** @internal from LoopbackConnection */
  left(id: string): void {
    this.members.delete(id);
    this.outbound.delete(id);
    this.inbound.push({ kind: 'leave', id });
    this.schedule();
  }

  private schedule(): void {
    if (this.pumpScheduled || this.disposed) return;
    this.pumpScheduled = true;
    // A macrotask, like a socket's message event: nothing arrives inside the call that sent it.
    setTimeout(() => this.pump(), 0);
  }

  private pump(): void {
    this.pumpScheduled = false;
    if (this.disposed) return;
    if (!this.room) {
      this.room = new Room({ seed: this.seed, buildWorld: this.buildWorld, calm: this.calm, tuning: this.tuning });
      this.lastTimer = performance.now();
    }
    const work = this.inbound;
    this.inbound = [];
    for (const w of work) {
      if (w.kind === 'join') {
        this.room.join(w.id);
        this.members.get(w.id)?.opened();
      } else if (w.kind === 'leave') {
        this.room.leave(w.id);
      } else if (this.members.has(w.id)) {
        // The room parses the text itself, exactly as it does for a socket.
        this.room.receive(w.id, w.text);
      }
    }
    this.collect();
    for (const [id, texts] of this.outbound) {
      if (texts.length === 0) continue;
      this.outbound.set(id, []);
      const conn = this.members.get(id);
      for (const text of texts) {
        if (!conn || conn.state !== 'open') break;
        const msg = parseServerMessage(text);
        if (msg) conn.deliver(msg);
        if (msg?.t === 'refused') conn.closeFromRoom(CLOSE.refused, msg.reason);
      }
    }
  }

  /** Moves the room's outbox into each connection's queue, as text. */
  private collect(): void {
    if (!this.room) return;
    for (const { to, msg } of this.room.drain()) {
      const text = JSON.stringify(msg);
      for (const id of to) this.outbound.get(id)?.push(text);
    }
  }
}

/** One player's end of a `LoopbackRoom`. */
export class LoopbackConnection implements Connection {
  readonly kind = 'loopback';
  readonly backlog = 0;
  /** The player id the room knows this connection by. */
  readonly id: string;
  readonly room: LoopbackRoom;
  /** Whether `advance` ticks the room: true for a connection made by `loopback()`, which owns its room. */
  owner = false;
  private readonly events = new Emitter<ConnectionEvents>();
  private _state: ConnectionState = 'connecting';
  private queue: string[] = [];

  constructor(room: LoopbackRoom, id: string) {
    this.room = room;
    this.id = id;
  }

  get state(): ConnectionState {
    return this._state;
  }

  send(msg: ClientMessage): void {
    if (this._state === 'closed') return;
    // Serialised now, so a caller that changes the object afterwards changes nothing in flight.
    const text = JSON.stringify(msg);
    if (this._state === 'open') this.room.fromClient(this.id, text);
    else this.queue.push(text);
  }

  close(reason = 'closed by client'): void {
    this.finish(CLOSE.normal, reason, true);
  }

  advance(dt: number): void {
    if (this.owner) this.room.advance(dt);
  }

  on<K extends keyof ConnectionEvents>(event: K, fn: (value: ConnectionEvents[K]) => void): () => void {
    return this.events.on(event, fn);
  }

  /** @internal */
  opened(): void {
    if (this._state !== 'connecting') return;
    this._state = 'open';
    this.events.emit('open', undefined);
    for (const text of this.queue) this.room.fromClient(this.id, text);
    this.queue = [];
  }

  /** @internal */
  deliver(msg: ServerMessage): void {
    if (this._state === 'open') this.events.emit('message', msg);
  }

  /** @internal */
  closeFromRoom(code: number, reason: string): void {
    this.finish(code, reason, false);
  }

  private finish(code: number, reason: string, local: boolean): void {
    if (this._state === 'closed') return;
    this._state = 'closed';
    this.queue = [];
    this.room.left(this.id);
    this.events.emit('close', { code, reason, local });
    this.events.clear();
    if (this.owner) this.room.dispose();
  }
}

/** A connection to a fresh room of its own, which it owns and ticks (`advance`). */
export function loopback(options: LoopbackOptions = {}): LoopbackConnection {
  const conn = new LoopbackRoom(options).connect();
  conn.owner = true;
  return conn;
}

/**
 * A world builder that remembers the last few worlds, for handing the same builder to the loopback room and to the
 * game: the room builds round 1's world, and the game's request for the same seed gets that object back.
 */
export function memoWorlds(build: (seed: number) => GameWorld = buildGameWorld, keep = 2): (seed: number) => GameWorld {
  const cache = new Map<number, GameWorld>();
  return (seed: number) => {
    let w = cache.get(seed);
    if (w) {
      // Most recently used goes last.
      cache.delete(seed);
    } else {
      w = build(seed);
    }
    cache.set(seed, w);
    while (cache.size > keep) cache.delete(cache.keys().next().value as number);
    return w;
  };
}
