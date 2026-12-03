/**
 * The server's handle on one room, wherever it runs: in a worker thread (the default; see `roomWorker.ts` for why)
 * or inline on the main thread (`threaded: false`, simpler to debug, but a world build then stalls every socket
 * and every other room for its 0.3 to 0.4 s). A thread that has not built its world within `START_TIMEOUT_MS` is
 * ended like a crashed room.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Logger } from './log';
import { RoomRunner, errText, type OutLine, type RoomStatus } from './roomRunner';
import type { FromWorker, ToWorker, WorkerData } from './roomWorker';

export interface RoomHostOptions {
  seed: number;
  timeScale: number;
  threaded: boolean;
  log: Logger;
  /** Outgoing lines to deliver. */
  onLines: (lines: OutLine[]) => void;
  /** The room ended on its own (a crash, a thread that never started): close its players. */
  onDied: (reason: string) => void;
}

/** A room's heap may not grow past this; a runaway room dies alone instead of taking the server's memory. */
const ROOM_HEAP_MB = 384;
const START_TIMEOUT_MS = 30_000;

export class RoomHost {
  status: RoomStatus | null = null;
  private readonly worker: Worker | null = null;
  private readonly runner: RoomRunner | null = null;
  private stopped = false;
  private readonly onDied: (reason: string) => void;

  constructor(options: RoomHostOptions) {
    this.onDied = options.onDied;
    const { seed, timeScale, log, onLines } = options;
    if (!options.threaded) {
      this.runner = new RoomRunner({ seed, timeScale, send: onLines, status: (s) => (this.status = s), log });
      log('info', 'room-built', { seed, ms: this.runner.buildMs.toFixed(0), thread: 'main' });
      this.runner.start();
      return;
    }
    const data: WorkerData = { seed, timeScale };
    // Messages posted before the thread runs are queued for it, so joins and hellos can be sent at once.
    const worker = new Worker(new URL('./roomWorker.ts', import.meta.url), {
      workerData: data,
      // The worker's entry is TypeScript: it needs tsx's loader whether the server runs under tsx or under vitest.
      execArgv: ['--import', tsxLoader()],
      resourceLimits: { maxOldGenerationSizeMb: ROOM_HEAP_MB },
    });
    this.worker = worker;
    const watchdog = setTimeout(() => {
      log('error', 'room-start-timeout', { seed });
      this.died('room did not start');
      void worker.terminate();
    }, START_TIMEOUT_MS);
    worker.on('message', (m: FromWorker) => {
      switch (m.t) {
        case 'out':
          onLines(m.lines);
          break;
        case 'status':
          this.status = m.status;
          break;
        case 'ready':
          clearTimeout(watchdog);
          log('info', 'room-built', { seed: m.seed, ms: m.buildMs.toFixed(0), thread: 'worker' });
          break;
        case 'log':
          log(m.level, m.event, { seed, ...m.fields });
          break;
      }
    });
    worker.on('error', (err) => {
      log('error', 'room-crashed', { seed, error: errText(err) });
      this.died(`room crashed: ${errText(err)}`);
    });
    worker.on('exit', (code) => {
      clearTimeout(watchdog);
      if (!this.stopped) this.died(`room thread exited (${code})`);
    });
  }

  join(id: string): void {
    this.post(['j', id]);
    this.runner?.join(id);
  }

  receive(id: string, text: string): void {
    this.post(['r', id, text]);
    this.runner?.receive(id, text);
  }

  leave(id: string): void {
    this.post(['l', id]);
    this.runner?.leave(id);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.runner?.stop();
    if (this.worker) await this.worker.terminate();
  }

  private post(m: ToWorker): void {
    if (this.worker && !this.stopped) this.worker.postMessage(m);
  }

  private died(reason: string): void {
    if (this.stopped) return;
    this.stopped = true;
    this.onDied(reason);
  }
}

let loaderUrl: string | null = null;

function tsxLoader(): string {
  loaderUrl ??= pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  return loaderUrl;
}
