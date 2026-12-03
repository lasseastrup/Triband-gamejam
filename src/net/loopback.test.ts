import { describe, expect, it } from 'vitest';
import { spawnFrame } from '../shared/frame';
import { scale, type Vec3 } from '../shared/math';
import { PROTOCOL_VERSION, REPORT_FLAGS, type Report, type ServerMessage, type WireTrick } from '../shared/protocol';
import { buildGameWorld, type GameWorld } from '../shared/world';
import { LoopbackRoom, loopback, memoWorlds } from './LoopbackConnection';
import { Session } from './Session';

const worlds = memoWorlds(buildGameWorld, 4);

/** Lets every queued delivery happen (loopback delivers on macrotasks). */
const settle = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A fake clock for the session, moved by the test. */
class FakeClock {
  t = 100;
  now = () => this.t;
}

/** Runs `seconds` of game time in frames of `dt`: the clock, the session(s) and the deliveries. */
async function play(clock: FakeClock, sessions: Session[], seconds: number, each?: () => void, dt = 1 / 30) {
  const frames = Math.round(seconds / dt);
  for (let i = 0; i < frames; i++) {
    clock.t += dt;
    each?.();
    for (const s of sessions) s.update(dt);
    await settle(1);
  }
  await settle();
}

/** The angle between two unit directions. */
const arc = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));

/** A report for a skater standing at `dir`. */
function reportAt(world: GameWorld, dir: Vec3, speed = 3): Report {
  const p = scale(dir, world.groundRadius(dir) + 0.3);
  const f = spawnFrame(dir, null, world.radius);
  return [p[0], p[1], p[2], speed, ...f.q, ...f.c, REPORT_FLAGS.grounded] as Report;
}

describe('LoopbackConnection', () => {
  it('delivers copies, asynchronously and in order', async () => {
    const conn = loopback({ seed: 7, buildWorld: worlds });
    const got: ServerMessage[] = [];
    conn.on('message', (m) => got.push(m));
    let opened = false;
    conn.on('open', () => (opened = true));
    conn.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Solo' });
    // Nothing happens inside the call.
    expect(opened).toBe(false);
    expect(got).toEqual([]);
    await settle();
    expect(opened).toBe(true);
    expect(got[0].t).toBe('welcome');
    expect(got.map((m) => m.t)).toContain('spawn');
    // A copy: changing what we got changes nothing in the room.
    const welcome = got[0] as Extract<ServerMessage, { t: 'welcome' }>;
    welcome.me.hp = -1;
    expect(conn.room.authority!.privateState(conn.id)!.hp).toBe(100);
    // Pings come back in order.
    for (let n = 1; n <= 5; n++) conn.send({ t: 'ping', n });
    await settle();
    expect(got.filter((m) => m.t === 'pong').map((m) => (m as { n: number }).n)).toEqual([1, 2, 3, 4, 5]);
    // Owner ticking: the room stands still until advanced.
    const t0 = conn.room.time;
    await settle();
    expect(conn.room.time).toBe(t0);
    conn.advance(0.2);
    expect(conn.room.time).toBeCloseTo(t0 + 0.2, 5);
    // A long frame runs a few ticks at most; the rest of the time is let go.
    conn.advance(3);
    expect(conn.room.time).toBeCloseTo(t0 + 0.45, 5);
    conn.close();
    expect(conn.state).toBe('closed');
  });

  it('refuses a wrong protocol version and closes', async () => {
    const conn = loopback({ seed: 7, buildWorld: worlds });
    const closes: number[] = [];
    conn.on('close', (c) => closes.push(c.code));
    conn.send({ t: 'hello', v: 999, name: 'Old' });
    await settle();
    expect(closes).toEqual([4001]);
  });
});

describe('Session over loopback', () => {
  it('joins, reports, banks combos, scores, gets an offer and picks a card', async () => {
    const clock = new FakeClock();
    const s = new Session({ name: 'Solo', connect: () => loopback({ seed: 7, buildWorld: worlds }), now: clock.now });
    const statuses: string[] = [];
    s.on('status', (x) => statuses.push(x));
    const offers: number[] = [];
    s.on('offer', (o) => offers.push(o.n));
    const banked: number[] = [];
    s.on('banked', (b) => banked.push(b.total));
    await settle();
    expect(s.status).toBe('ready');
    expect(statuses).toEqual(['joining', 'ready']);
    expect(s.you).toBe('p1');
    expect(s.round!.phase).toBe('playing');
    expect(s.players.get('p1')!.name).toBe('Solo');
    expect(s.spawn?.id).toBe('p1');
    const world = worlds(s.round!.seed);
    // The room was handed the same builder, so it is the very same world object.
    expect(world).toBe(worlds(s.round!.seed));
    const dir = s.spawn!.dir;

    await play(clock, [s], 2.5, () => s.report(reportAt(world, dir), []));
    // The clock follows the room: two and a half seconds in.
    expect(s.roomTime()).toBeGreaterThan(2.2);
    expect(s.roomTime()).toBeLessThan(2.8);
    expect(s.clock.count).toBeGreaterThan(2);
    // Our own report comes back in the snapshots.
    const me = s.sample().players.find((p) => p.id === 'p1')!;
    expect(me.pos[0]).toBeCloseTo(reportAt(world, dir)[0], 3);

    const k: WireTrick[] = [['kickflip', 0, 0, 0], ['50-50', 0, 1, 0]];
    expect(s.combo(k)).toBe(true);
    await play(clock, [s], 0.3, () => s.report(reportAt(world, dir), []));
    expect(banked).toEqual([940]);
    expect(s.me!.score).toBe(940);
    expect(s.me!.level).toBe(2);
    expect(s.players.get('p1')!.score).toBe(940);
    expect(offers.length).toBe(1);
    expect(s.offer!.cards.length).toBe(3);

    const card = s.offer!.cards[2][0];
    expect(s.pick(2)).toBe(true);
    await play(clock, [s], 0.3, () => s.report(reportAt(world, dir), []));
    expect(s.offer).toBe(null);
    expect(s.me!.upgrades).toEqual([[card, 1]]);
    s.close();
    expect(s.status).toBe('closed');
  });

  it('a water bail drops the report taken before the board was put back: the room moves you to the new place', async () => {
    const clock = new FakeClock();
    let conn: ReturnType<typeof loopback> | null = null;
    const s = new Session({ name: 'Swim', connect: () => (conn = loopback({ seed: 7, buildWorld: worlds })), now: clock.now });
    await settle();
    const world = worlds(s.round!.seed);
    const here = s.spawn!.dir;
    await play(clock, [s], 1, () => s.report(reportAt(world, here), []));
    // Far beyond a frame's travel: another spawn point.
    const there = world.spawnPoints.reduce((a, b) => (arc(a, here) > arc(b, here) ? a : b));
    expect(arc(there, here) * world.radius).toBeGreaterThan(30);
    // A frame takes the pose (it waits for the report clock); the board is put back elsewhere between frames; the next
    // frame's session update comes before its new pose (as in the game's frame).
    s.report(reportAt(world, here), []);
    s.bail(true);
    clock.t += 0.2;
    s.update(0.2);
    await settle();
    await play(clock, [s], 1, () => s.report(reportAt(world, there), []));
    // Where the room's rules think you are (the snapshots echo the last report, taken or not).
    const room = conn!.room.authority as unknown as { players: Map<string, { dir: Vec3 }> };
    expect(arc(room.players.get(s.you!)!.dir, there) * world.radius).toBeLessThan(0.5);
    s.close();
  });

  it('two sessions on one room see each other in the snapshots', async () => {
    const clock = new FakeClock();
    const room = new LoopbackRoom({ seed: 9, buildWorld: worlds });
    const a = new Session({ name: 'A', connect: () => room.connect(), now: clock.now });
    const b = new Session({ name: 'B', connect: () => room.connect(), now: clock.now });
    const joins: string[] = [];
    a.on('join', (p) => joins.push(p.name));
    await settle();
    expect(a.ready && b.ready).toBe(true);
    const world = worlds(a.round!.seed);
    const da = a.spawn!.dir;
    const db = b.spawn!.dir;
    await play(clock, [a, b], 1, () => {
      // The room's owner ticks it; these sessions do not own it.
      room.advance(1 / 30);
      a.report(reportAt(world, da), [1, 2]);
      b.report(reportAt(world, db), [3, 4]);
    });
    expect(joins).toEqual(['B']);
    expect(a.players.size).toBe(2);
    const seenByA = a.sample().players.find((p) => p.id === b.you)!;
    expect(seenByA).toBeTruthy();
    expect(seenByA.packTo).toEqual([3, 4]);
    expect(seenByA.pos[1]).toBeCloseTo(reportAt(world, db)[1], 2);
    const seenByB = b.sample().players.find((p) => p.id === a.you)!;
    expect(seenByB.packTo).toEqual([1, 2]);
    b.close();
    await play(clock, [a], 0.2, () => room.advance(1 / 30));
    expect(a.players.has(b.you!)).toBe(false);
    a.close();
    room.dispose();
  });
});
