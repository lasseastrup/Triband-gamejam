import { LoopbackConnection, Session } from '../net';
import type { Report } from '../shared/protocol';
import type { Match } from './Match';

/** How far beside you each next ghost's board is drawn (metres, along its frame's x). */
const SPACING = 1.6;
/** A jump of your reports this far is a teleport (a respawn, the sea): the ghost tells the room, as you do. */
const TELEPORT_METRES = 8;

/**
 * Test players for a solo match (`?solo&ghosts=2`): more players in the in-page room that ride as you do, a little to
 * the side. Each is a real Session on the same LoopbackRoom that reports your skater's state and board pack (its
 * board shifted aside), so the room counts them as players (more enemies), and this page draws them as remote
 * skaters from the snapshots like any other player: the load of a round with other skaters, without a server.
 */
export class Ghosts {
  private readonly sessions: Session[] = [];
  private last: Report | null = null;

  constructor(
    private readonly match: Match,
    n: number,
  ) {
    const conn = match.session.connection;
    if (!(conn instanceof LoopbackConnection)) return;
    const room = conn.room;
    for (let i = 0; i < n; i++) {
      this.sessions.push(new Session({ name: `Ghost ${i + 1}`, connect: () => room.connect(), reconnect: false }));
    }
  }

  get count(): number {
    return this.sessions.length;
  }

  /** Per frame, after the match: your newest report goes out as each ghost's. */
  update(dt: number): void {
    const d = this.match.lastReport;
    const pack = this.match.lastPack;
    const jumped = !!d && !!this.last && Math.hypot(d[0] - this.last[0], d[1] - this.last[1], d[2] - this.last[2]) > TELEPORT_METRES;
    const fresh = d !== this.last;
    this.last = d;
    this.sessions.forEach((s, i) => {
      s.update(dt);
      if (!d || !pack || !fresh || !s.ready) return;
      if (jumped) s.bail(true);
      const shifted = pack.slice();
      if (typeof shifted[1] === 'number') shifted[1] = (shifted[1] as number) + (i + 1) * SPACING;
      s.report(d, shifted);
    });
  }

  dispose(): void {
    for (const s of this.sessions) s.close('ghost done');
    this.sessions.length = 0;
  }
}
