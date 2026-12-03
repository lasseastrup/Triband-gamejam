/**
 * `npm run server`: the multiplayer server on PORT (default 8787). With a build in `dist/` it also serves the game,
 * so `npm run build && npm run server` is the whole thing on one port, reachable from phones on the LAN.
 *
 * Environment: PORT, HOST, MAX_PLAYERS (per room), ROOM_THREADS=0 (rooms on the main thread), DEFLATE=0.
 */
import { networkInterfaces } from 'node:os';
import { consoleLogger } from './log';
import { startServer } from './server';

const env = process.env;
const num = (v: string | undefined, fallback: number) => (v && Number.isFinite(Number(v)) ? Number(v) : fallback);

const server = await startServer({
  port: num(env.PORT, 8787),
  host: env.HOST || undefined,
  maxPlayers: num(env.MAX_PLAYERS, 16),
  roomThreads: env.ROOM_THREADS !== '0',
  deflate: env.DEFLATE !== '0',
});

const lan = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => `http://${a!.address}:${server.port}`);
consoleLogger('info', 'ready', { local: `http://localhost:${server.port}`, lan: lan.join(' ') || undefined });

let stopping = false;
const stop = (signal: string) => {
  if (stopping) {
    // A second Ctrl-C: do not wait.
    process.exit(1);
  }
  stopping = true;
  consoleLogger('info', 'stopping', { signal });
  server.close('server shutting down').then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('uncaughtException', (err) => {
  // Every client-facing path has its own try/catch; reaching here is a bug in the server, logged and survived.
  consoleLogger('error', 'uncaught', { error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
});
