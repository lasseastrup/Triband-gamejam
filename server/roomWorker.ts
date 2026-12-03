/**
 * A room in its own thread. Building a world blocks for 0.3 to 0.4 s; in a thread of its own it stalls only this
 * room, never the sockets or the other rooms. An exception in a tick ends this thread (the host gets it as the
 * worker's error event), which ends this room only.
 *
 * Messages from the host: ['j', id] join, ['r', id, text] receive, ['l', id] leave, ['stop'].
 * Messages to the host: { t: 'ready', buildMs }, { t: 'out', lines }, { t: 'status', status }, { t: 'log', ... }.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { RoomRunner, type OutLine, type RoomStatus } from './roomRunner';

export type ToWorker = ['j', string] | ['r', string, string] | ['l', string] | ['stop'];
export type FromWorker =
  | { t: 'ready'; buildMs: number; seed: number }
  | { t: 'out'; lines: OutLine[] }
  | { t: 'status'; status: RoomStatus }
  | { t: 'log'; level: 'info' | 'warn' | 'error'; event: string; fields?: Record<string, unknown> };

export interface WorkerData {
  seed: number;
  timeScale: number;
}

const port = parentPort;
if (!port) throw new Error('roomWorker.ts runs as a worker thread');
const data = workerData as WorkerData;
const post = (m: FromWorker) => port.postMessage(m);

const runner = new RoomRunner({
  seed: data.seed,
  timeScale: data.timeScale,
  send: (lines) => post({ t: 'out', lines }),
  status: (status) => post({ t: 'status', status }),
  log: (level, event, fields) => post({ t: 'log', level, event, fields }),
});
post({ t: 'ready', buildMs: runner.buildMs, seed: data.seed });
runner.start();

port.on('message', (m: ToWorker) => {
  switch (m[0]) {
    case 'j':
      runner.join(m[1]);
      break;
    case 'r':
      runner.receive(m[1], m[2]);
      break;
    case 'l':
      runner.leave(m[1]);
      break;
    case 'stop':
      runner.stop();
      port.close();
      break;
  }
});

