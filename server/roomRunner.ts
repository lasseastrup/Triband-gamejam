/**
 * One room and its clock. The `Room` has no I/O and no timers; this gives it both: a 20 Hz tick on a real clock,
 * and its outgoing messages as JSON text, each serialised once however many players get it.
 *
 * The clock is an accumulator. After a stall (a world build blocks a tick for 0.3 to 0.4 s, or the machine hiccups)
 * it runs at most `MAX_CATCH_UP` ticks back to back and lets the rest of the time go, logged, so it never spirals:
 * the room's clock then runs a little behind the wall clock, which clients follow through the time in each message.
 *
 * Runs inside a worker thread (`roomWorker.ts`) or on the main thread (`RoomHost` in inline mode).
 */
import { getHeapStatistics } from 'node:v8';
import type { ServerMessage } from '../src/shared/protocol';
import { Room } from '../src/shared/room';
import { ROUND } from '../src/shared/rules';

/** What a batch line carries besides the text. */
export const OUT = {
  /** A snapshot: superseded by the next one, so it may be dropped for a client that cannot keep up. */
  snap: 1,
  /** A `welcome`: the recipient is admitted. */
  welcome: 2,
  /** A `refused`: send it, then close the connection. */
  refused: 4,
} as const;

/** One message for some players: [ids, JSON text, OUT bits]. */
export type OutLine = [string[], string, number];

export interface RoomStatus {
  phase: string;
  round: number;
  label: string;
  time: number;
  players: number;
  enemies: number;
  orbs: number;
  /** The slowest tick since the last status, ms (a world build shows here). */
  slowestTickMs: number;
  /** Seconds of clock dropped after stalls since the room started. */
  droppedSeconds: number;
  /** This thread's V8 heap in use, MB. */
  heapMB: number;
  receiveErrors: number;
  /** Players the room took back where their reports said after a second of refused reports. */
  resyncs: number;
}

export interface RunnerOptions {
  seed: number;
  /** Room seconds per real second (1 in play; tests speed rounds up). */
  timeScale?: number;
  /** Where outgoing lines go. */
  send: (lines: OutLine[]) => void;
  /** About once a second. */
  status?: (s: RoomStatus) => void;
  log: (level: 'info' | 'warn' | 'error', event: string, fields?: Record<string, unknown>) => void;
}

const TICK = 1 / ROUND.tickRate;
const MAX_CATCH_UP = 4;
/** A tick slower than this is logged. */
const SLOW_TICK_MS = 100;

export class RoomRunner {
  readonly room: Room;
  readonly buildMs: number;
  private readonly timeScale: number;
  private readonly send: RunnerOptions['send'];
  private readonly status?: RunnerOptions['status'];
  private readonly log: RunnerOptions['log'];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = 0;
  private acc = 0;
  private dropped = 0;
  private slowest = 0;
  private nextStatus = 0;
  private receiveErrors = 0;
  private flushQueued = false;
  private stopped = false;

  constructor(options: RunnerOptions) {
    this.timeScale = options.timeScale ?? 1;
    this.send = options.send;
    this.status = options.status;
    this.log = options.log;
    const t0 = performance.now();
    // CALM=1 (tests): this server's rooms spawn no enemies. TERRAFORM=1|0: they pour their planets or not (unset: the
    // switch in src/shared/world/constants.ts). Read here, so they hold in room threads and on the main one.
    const terraform = process.env.TERRAFORM === '1' ? true : process.env.TERRAFORM === '0' ? false : undefined;
    this.room = new Room({ seed: options.seed, calm: process.env.CALM === '1', terraform, log: (event, fields) => this.log('warn', event, fields) });
    this.buildMs = performance.now() - t0;
  }

  start(): void {
    this.last = this.clock();
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  join(id: string): void {
    this.room.join(id);
    this.queueFlush();
  }

  leave(id: string): void {
    this.room.leave(id);
    this.queueFlush();
  }

  /** A client's text. An exception here is that connection's problem: logged and dropped, the room goes on. */
  receive(id: string, text: string): void {
    try {
      this.room.receive(id, text);
    } catch (err) {
      this.receiveErrors++;
      this.log('error', 'receive-failed', { conn: id, error: errText(err) });
    }
    this.queueFlush();
  }

  /** Room seconds, from the real clock. */
  private clock(): number {
    return (performance.now() / 1000) * this.timeScale;
  }

  private schedule(): void {
    if (this.stopped) return;
    const wait = Math.max(0, ((TICK - this.acc) / this.timeScale) * 1000);
    this.timer = setTimeout(() => this.loop(), wait);
  }

  private loop(): void {
    this.timer = null;
    if (this.stopped) return;
    const now = this.clock();
    this.acc += now - this.last;
    this.last = now;
    const cap = MAX_CATCH_UP * TICK;
    if (this.acc > cap + TICK) {
      const lost = this.acc - cap;
      this.dropped += lost;
      this.acc = cap;
      this.log('warn', 'clock-stall', { lost: lost.toFixed(2) });
    }
    while (this.acc >= TICK) {
      this.acc -= TICK;
      const t0 = performance.now();
      // A throw here leaves the room in an unknown state: let it end the room (the host closes its players).
      this.room.tick(TICK);
      const ms = performance.now() - t0;
      this.slowest = Math.max(this.slowest, ms);
      if (ms > SLOW_TICK_MS) this.log('info', 'slow-tick', { ms: ms.toFixed(0), phase: this.room.phase });
    }
    this.flush();
    if (this.status && now >= this.nextStatus) {
      this.nextStatus = now + this.timeScale;
      this.status(this.statusNow());
      this.slowest = 0;
    }
    this.schedule();
  }

  statusNow(): RoomStatus {
    const c = this.room.counts();
    const r = this.room.round;
    return {
      phase: r.phase,
      round: r.index,
      label: r.label,
      time: Math.round(this.room.time * 10) / 10,
      players: c.players,
      enemies: c.enemies,
      orbs: c.orbs,
      slowestTickMs: Math.round(this.slowest),
      droppedSeconds: Math.round(this.dropped * 10) / 10,
      heapMB: Math.round(getHeapStatistics().used_heap_size / 1e5) / 10,
      receiveErrors: this.receiveErrors,
      resyncs: c.resyncs,
    };
  }

  /** Replies (welcome, pong, banked ...) go out in the same turn as the message that caused them, batched. */
  private queueFlush(): void {
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      this.flush();
    });
  }

  private flush(): void {
    const out = this.room.drain();
    if (out.length === 0) return;
    this.send(out.map(({ to, msg }): OutLine => [to, JSON.stringify(msg), bitsOf(msg)]));
  }
}

function bitsOf(msg: ServerMessage): number {
  if (msg.t === 'snap') return OUT.snap;
  if (msg.t === 'welcome') return OUT.welcome;
  if (msg.t === 'refused') return OUT.refused;
  return 0;
}

export function errText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
