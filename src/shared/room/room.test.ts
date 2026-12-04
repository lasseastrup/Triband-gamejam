import { describe, expect, it } from 'vitest';
import { Rng } from '../../core/rng';
import { anyTangent } from '../frame';
import { arcMetres, moveAlong, normalize, scale, tangentToward, turnTangent, type Vec3 } from '../math';
import {
  PROTOCOL_VERSION,
  REPORT_FLAGS,
  type OfferMsg,
  type Report,
  type ServerMessage,
  type SnapshotMsg,
  type WireTrick,
} from '../protocol';
import { ENEMIES, ENEMY_KINDS, ORBS, ROUND, SPAWNING, SPITTER, computeStats, waveSize } from '../rules';
import { buildGameWorld, type GameWorld } from '../world';
import { Room, type RoomTuning } from './Room';
import { WalkField, WalkGrid } from './walkField';

const worlds = new Map<number, GameWorld>();
const cachedWorld = (seed: number) => {
  let w = worlds.get(seed);
  if (!w) worlds.set(seed, (w = buildGameWorld(seed)));
  return w;
};

const DT = 1 / ROUND.tickRate;
type Msg<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>;

/** A room and scripted bots: each bot is a skater that reports where it is and reads what it is sent. */
class Harness {
  readonly room: Room;
  readonly inbox = new Map<string, ServerMessage[]>();
  readonly dirs = new Map<string, Vec3>();

  constructor(
    seed = 7,
    calm = false,
    terraform?: boolean,
    log?: (event: string, fields: Record<string, unknown>) => void,
    tuning?: RoomTuning,
  ) {
    // A poured room builds its own worlds (the cache holds classic ones).
    const options = { seed, calm, log, tuning };
    this.room = new Room(terraform === undefined ? { ...options, buildWorld: cachedWorld } : { ...options, terraform });
  }

  get world() {
    return this.room.world;
  }

  join(id: string, name = id) {
    this.inbox.set(id, []);
    this.room.join(id);
    this.room.receive(id, { t: 'hello', v: PROTOCOL_VERSION, name });
    this.pump();
  }

  pump() {
    for (const o of this.room.drain()) {
      for (const id of o.to) {
        this.inbox.get(id)?.push(o.msg);
        if (o.msg.t === 'spawn' && o.msg.id === id) this.dirs.set(id, o.msg.dir);
      }
    }
  }

  step(seconds: number, each?: () => void) {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) {
      each?.();
      this.room.tick(DT);
      this.pump();
    }
  }

  all<T extends ServerMessage['t']>(id: string, t: T): Msg<T>[] {
    return (this.inbox.get(id) ?? []).filter((m): m is Msg<T> => m.t === t);
  }

  last<T extends ServerMessage['t']>(id: string, t: T): Msg<T> | undefined {
    const a = this.all(id, t);
    return a[a.length - 1];
  }

  me(id: string) {
    return this.room.privateState(id)!;
  }

  /** The bot reports itself at `dir`, `lift` metres over the ground. */
  report(id: string, dir: Vec3, speed = 3, flags: number = REPORT_FLAGS.grounded, lift = 0.3) {
    const d = normalize(dir);
    this.dirs.set(id, d);
    const p = scale(d, this.world.groundRadius(d) + lift);
    const R = this.world.radius;
    const report: Report = [p[0], p[1], p[2], speed, 0, 0, 0, 1, 0, -R, 0, flags];
    this.room.receive(id, { t: 's', d: report, b: [flags, 1, 2, 3] });
  }

  /**
   * Rides the bot from where the room has it to `dir` as a client gets anywhere: reports along the way, one a room
   * tick, at `speed` m/s (inside the room's travel allowance, so none is refused). A single report far from the
   * spawn is refused (and taken only after a second of them, as a resync): a test that means its player to stand
   * somewhere rides there first. Leaves the bot reported at `dir`.
   */
  rideTo(id: string, dir: Vec3, speed = 25) {
    const R = this.world.radius;
    const from = (this.room as unknown as Internals).players.get(id)!.dir;
    const to = normalize(dir);
    const n = Math.max(1, Math.ceil(arcMetres(from, to, R) / (speed * DT)));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      this.report(id, normalize([from[0] * (1 - t) + to[0] * t, from[1] * (1 - t) + to[1] * t, from[2] * (1 - t) + to[2] * t]), speed);
      this.room.tick(DT);
      this.pump();
    }
    expect(arcMetres((this.room as unknown as Internals).players.get(id)!.dir, to, R), 'the room has the bot where it rode').toBeLessThan(0.01);
  }

  /** Keeps reporting where the bot is (as a client does at 15 Hz). */
  hold(id: string) {
    this.report(id, this.dirs.get(id)!);
  }

  combo(id: string, k: WireTrick[]) {
    this.room.receive(id, { t: 'combo', k });
    this.pump();
  }

  snap(id: string): SnapshotMsg {
    return this.last(id, 'snap')!;
  }
}

/** A combo every starting skater can land, worth (500 + 750 + 650 + 900) × 4 = 11,200. */
const BIG: WireTrick[] = [
  ['kickflip', 360, 0, 0],
  ['50-50', 0, 5, 0],
  ['shoveit', 540, 0, 0],
  ['VertAir', 360, 0, 3],
];
const SMALL: WireTrick[] = [
  ['Ollie', 0, 0, 0],
  ['kickflip', 0, 0, 0],
];

function allFinite(x: unknown): boolean {
  if (typeof x === 'number') return Number.isFinite(x);
  if (Array.isArray(x)) return x.every(allFinite);
  if (x && typeof x === 'object') return Object.values(x).every(allFinite);
  return true;
}

const enemyDir = (row: SnapshotMsg['e'][number]): Vec3 => [row[2], row[3], row[4]];

describe('Room', () => {
  it('welcomes a player, starts a lone player at once and spawns them', () => {
    const h = new Harness();
    expect(h.room.phase).toBe('waiting');
    h.join('a', 'Alice');
    const w = h.last('a', 'welcome')!;
    expect(w.you).toBe('a');
    expect(w.v).toBe(PROTOCOL_VERSION);
    expect(w.round.phase).toBe('playing');
    expect(w.round.seed).toBe(h.world.spec.seed);
    expect(w.players.map((p) => p.name)).toEqual(['Alice']);
    expect(w.me.hp).toBe(100);
    expect(w.me.level).toBe(1);
    const spawn = h.last('a', 'spawn')!;
    expect(h.world.onMainland(spawn.dir)).toBe(true);
    expect(Math.abs(spawn.dir.reduce((s, x, i) => s + x * spawn.heading[i], 0))).toBeLessThan(1e-3);
    // The welcome comes first.
    expect(h.inbox.get('a')![0].t).toBe('welcome');

    h.join('b', 'Bob');
    expect(h.last('a', 'join')!.player.name).toBe('Bob');
    expect(h.all('a', 'spawn').map((s) => s.id)).toEqual(['a', 'b']);
    expect(h.last('b', 'welcome')!.players.map((p) => p.id)).toEqual(['a', 'b']);
    h.room.leave('b');
    h.pump();
    expect(h.last('a', 'leave')!.id).toBe('b');
  });

  it('scores a banked combo, sets off a wave, levels up, offers cards and applies the pick', () => {
    const h = new Harness();
    h.join('a');
    h.step(2, () => h.hold('a'));
    h.combo('a', [['kickflip', 0, 0, 0], ['50-50', 0, 1, 0]]);
    expect(h.last('a', 'banked')).toEqual({ t: 'banked', by: 'a', total: 940 });
    const wave = h.last('a', 'wave')!;
    expect(wave.radius).toBeCloseTo(4 + 940 / 400, 2);
    expect(wave.damage).toBeCloseTo(940 * 0.06, 2);
    expect(h.me('a').score).toBe(940);
    expect(h.me('a').level).toBe(2);
    expect(h.me('a').xp).toBe(940 - 650);
    const offer = h.last('a', 'offer') as OfferMsg;
    expect(offer.cards.length).toBe(3);
    expect(new Set(offer.cards.map((c) => c[0])).size).toBe(3);
    // Shielded while choosing.
    expect(h.me('a').shield).toBeGreaterThan(0);
    h.room.receive('a', { t: 'pick', n: offer.n, card: 1 });
    h.pump();
    const picked = h.last('a', 'picked')!;
    expect(picked.card).toBe(offer.cards[1][0]);
    expect(h.me('a').upgrades).toEqual([[picked.card, 1]]);
    expect(h.me('a').stats).toEqual(computeStats({ [picked.card]: 1 }));
    expect(h.me('a').stats).not.toEqual(computeStats({}));
  });

  it('takes the first card for you when the choice times out', () => {
    const h = new Harness();
    h.join('a');
    h.step(2, () => h.hold('a'));
    h.combo('a', [['kickflip', 0, 0, 0], ['50-50', 0, 1, 0]]);
    const offer = h.last('a', 'offer')!;
    h.step(6.5, () => h.hold('a'));
    expect(h.last('a', 'picked')!.card).toBe(offer.cards[0][0]);
  });

  it('the round names its planet: poured or not, and its fingerprint', () => {
    // A classic room, whatever the TERRAFORM switch says (the poured one is the next test).
    const h = new Harness(7, false, false);
    h.join('a');
    const r = h.last('a', 'welcome')!.round;
    expect(r.terraform).toBe(false);
    expect(r.world).toBe(h.world.fingerprint);
    // A classic world has no headings along concrete: the spawn's heading still comes from the dice.
    expect(h.world.spawnHeading(h.last('a', 'spawn')!.dir)).toBeNull();
  });

  it('a poured room spawns on the Loop, facing along it, on the first spawn and on a respawn', () => {
    const h = new Harness(7, true, true);
    expect(h.world.spec.terraform).toBe(true);
    h.join('a');
    const r = h.last('a', 'welcome')!.round;
    expect(r.terraform).toBe(true);
    expect(r.world).toBe(h.world.fingerprint);
    const check = (s: { dir: Vec3; heading: Vec3 }) => {
      // The spawn point the wire's rounded direction names (spawnHeading wants the very point).
      const pts = h.world.spawnPoints;
      const near = pts.reduce((b, p) => (p.reduce((d, x, i) => d + x * s.dir[i], 0) > b.reduce((d, x, i) => d + x * s.dir[i], 0) ? p : b), pts[0]);
      expect(near.reduce((d, x, i) => d + x * s.dir[i], 0)).toBeGreaterThan(1 - 1e-4);
      const along = h.world.spawnHeading(near);
      expect(along).not.toBeNull();
      // The wire rounds to 4 decimals.
      for (let i = 0; i < 3; i++) expect(s.heading[i]).toBeCloseTo(along![i], 3);
      expect(h.world.nearPoured(s.dir, 0)).toBe(true);
    };
    check(h.last('a', 'spawn')!);
    // A respawn: into the sea (a water death is not a thing; a bail reports where you are), so kill by the rules: the
    // room respawns a dead player after HEALTH.respawnSeconds; here the player is put dead by a big wave of another.
    h.join('b');
    h.step(2.5, () => {
      h.hold('a');
      h.hold('b');
    });
    const a = h.dirs.get('a')!;
    h.report('b', moveAlong(a, anyTangent(a), 2 / h.world.radius));
    h.room.receive('b', { t: 'bail', water: true });
    h.report('b', moveAlong(a, anyTangent(a), 2 / h.world.radius));
    h.step(3, () => {
      h.hold('a');
      h.hold('b');
    });
    h.combo('a', BIG);
    expect(h.me('b').alive).toBe(false);
    const spawns = h.all('b', 'spawn').filter((s) => s.id === 'b').length;
    h.step(8, () => h.hold('a'));
    const again = h.all('b', 'spawn').filter((s) => s.id === 'b');
    expect(again.length).toBe(spawns + 1);
    check(again[again.length - 1]);
  });

  it('a calm room spawns no enemies; the round, combos and waves go on', () => {
    const h = new Harness(7, true);
    h.join('a');
    h.step(20, () => h.hold('a'));
    expect(h.room.counts().enemies).toBe(0);
    expect(h.snap('a').e).toHaveLength(0);
    h.combo('a', BIG);
    h.step(0.5, () => h.hold('a'));
    expect(h.all('a', 'wave').length).toBeGreaterThan(0);
    expect(h.me('a').score).toBeGreaterThan(0);
  });

  it('spawns enemies out of sight, and they chase the nearest skater', () => {
    const h = new Harness();
    h.join('a');
    const seen = new Map<number, number>();
    const firstDist: number[] = [];
    // Two seconds past the first wave.
    h.step(SPAWNING.firstWave + 2, () => {
      h.hold('a');
      const s = h.last('a', 'snap');
      for (const e of s?.e ?? []) {
        if (seen.has(e[0])) continue;
        const d = arcMetres(enemyDir(e), h.dirs.get('a')!, h.world.radius);
        seen.set(e[0], d);
        firstDist.push(d);
      }
    });
    expect(firstDist.length).toBeGreaterThan(3);
    for (const d of firstDist) expect(d).toBeGreaterThan(SPAWNING.outOfSight - 1);
    for (const e of h.snap('a').e) expect(h.world.onMainland(enemyDir(e))).toBe(true);
    const before = h.snap('a').e.map((e) => [e[0], arcMetres(enemyDir(e), h.dirs.get('a')!, h.world.radius)]);
    h.step(4, () => h.hold('a'));
    const after = new Map(h.snap('a').e.map((e) => [e[0], arcMetres(enemyDir(e), h.dirs.get('a')!, h.world.radius)]));
    let closer = 0;
    for (const [id, d] of before) if ((after.get(id) ?? Infinity) < d - 5) closer++;
    expect(closer).toBeGreaterThan(before.length / 2);
    for (const e of h.snap('a').e) expect(h.world.onMainland(enemyDir(e))).toBe(true);
    expect(ENEMY_KINDS[h.snap('a').e[0][1]]).toBe('grub');
  });

  it('on a poured planet enemies walk down into a bowl and never into the sea', () => {
    const h = new Harness(1234, false, true);
    h.join('a');
    // A bowl floor: dry concrete whose mesh vertex is dug below the sea (so not "mainland").
    const w = h.world;
    let floor: Vec3 | null = null;
    for (const lf of w.landforms) {
      if (lf.kind !== 'bowl' || floor) continue;
      const t = anyTangent(lf.centre);
      for (let m = 0; m <= 8 && !floor; m += 1) {
        for (let a = 0; a < 8 && !floor; a++) {
          const d = moveAlong(lf.centre, turnTangent(lf.centre, t, (a / 8) * Math.PI * 2), m / w.radius);
          if (w.nearPoured(d, 0) && w.isLand(d) && !w.onMainland(d)) floor = d;
        }
      }
    }
    expect(floor, 'a bowl floor below the mesh sea on this planet').not.toBeNull();
    h.report('a', floor!, 0);
    let nearest = Infinity;
    let wet = 0;
    h.step(40, () => {
      h.hold('a');
      for (const e of h.last('a', 'snap')?.e ?? []) {
        const d = enemyDir(e);
        // (The wire rounds a direction to 4 decimals: a walker on the waterline may read a few millimetres under.)
        if (w.groundRadius(d) < w.waterRadius - 0.05) wet++;
        nearest = Math.min(nearest, arcMetres(d, floor!, w.radius));
      }
    });
    expect(wet).toBe(0);
    expect(nearest).toBeLessThan(2);
  });

  it('kills enemies with a shockwave; they drop orbs a bot skating over them is paid for', () => {
    const h = new Harness(11);
    h.join('a');
    const R = h.world.radius;
    const near = () => {
      const a = h.dirs.get('a')!;
      return Math.min(...h.snap('a').e.map((e) => arcMetres(enemyDir(e), a, R)));
    };
    // Wait for the swarm to arrive.
    for (let i = 0; i < 400 && !(h.last('a', 'snap') && near() < 6); i++) h.step(DT, () => h.hold('a'));
    expect(near()).toBeLessThan(6);
    const enemiesBefore = h.room.counts().enemies;
    const scoreBefore = h.me('a').score;
    h.combo('a', BIG);
    expect(h.last('a', 'banked')!.total).toBe(11200);
    h.room.tick(DT);
    h.pump();
    const kills = h.last('a', 'hits')!.h.filter((x) => x[0] === 0 && x[3] === 1);
    expect(kills.length).toBeGreaterThan(0);
    expect(h.room.counts().enemies).toBe(enemiesBefore - kills.length);
    const orbs = h.all('a', 'orbs').flatMap((m) => m.o);
    expect(orbs.length).toBeGreaterThanOrEqual(kills.length);
    // Skate to the orbs not already pulled in, at 8 m/s.
    const scoreAfterCombo = h.me('a').score;
    expect(scoreAfterCombo).toBeGreaterThanOrEqual(scoreBefore + 11200);
    const taken = new Set(h.all('a', 'took').filter((t) => t.by === 'a').flatMap((t) => t.ids));
    for (const o of orbs) {
      if (taken.has(o[0])) continue;
      const target: Vec3 = [o[1], o[2], o[3]];
      for (let i = 0; i < 200 && !taken.has(o[0]); i++) {
        const at = h.dirs.get('a')!;
        const t = tangentToward(at, target);
        const left = arcMetres(at, target, R);
        h.report('a', t && left > 0.1 ? moveAlong(at, t, Math.min(left, 8 * DT) / R) : at, 8);
        h.room.tick(DT);
        h.pump();
        for (const m of h.all('a', 'took')) if (m.by === 'a') for (const id of m.ids) taken.add(id);
      }
      expect(taken.has(o[0])).toBe(true);
    }
    const paid = h.all('a', 'took').filter((t) => t.by === 'a').reduce((s, t) => s + t.value, 0);
    expect(paid).toBeGreaterThanOrEqual(orbs.reduce((s, o) => s + o[4], 0));
    expect(h.me('a').score).toBeGreaterThanOrEqual(scoreAfterCombo);
  });

  it('a player killed by another drops orbs, credits the kill and respawns shielded', () => {
    const h = new Harness(5);
    h.join('a');
    h.join('b');
    h.step(2.5, () => {
      h.hold('a');
      h.hold('b');
    });
    h.combo('b', SMALL);
    expect(h.me('b').score).toBe(500);
    // B rides up next to A, past its spawn shield.
    const a = h.dirs.get('a')!;
    const t = anyTangent(a);
    h.report('b', moveAlong(a, t, 2 / h.world.radius));
    h.room.receive('b', { t: 'bail', water: true });
    h.report('b', moveAlong(a, t, 2 / h.world.radius));
    h.step(3, () => {
      h.hold('a');
      h.hold('b');
    });
    h.combo('a', BIG);
    const death = h.last('a', 'death')!;
    expect(death).toMatchObject({ t: 'death', id: 'b', by: 'a' });
    expect(h.me('b').alive).toBe(false);
    expect(h.me('b').score).toBe(500 - 125);
    expect(h.me('a').kills).toBeGreaterThanOrEqual(1);
    const dropped = h.all('a', 'orbs').flatMap((m) => m.o);
    // B's 125 points for anyone, and A's 300-point bonus reserved for A.
    expect(dropped.filter((o) => o[6] === '').reduce((s, o) => s + o[4], 0)).toBeGreaterThanOrEqual(125);
    expect(dropped.filter((o) => o[6] === 'a').reduce((s, o) => s + o[4], 0)).toBe(300);
    h.step(3.2, () => h.hold('a'));
    const respawn = h.all('b', 'spawn').filter((s) => s.id === 'b');
    expect(respawn.length).toBe(2);
    expect(h.me('b').alive).toBe(true);
    expect(h.me('b').hp).toBe(h.me('b').maxHp);
    expect(h.me('b').shield).toBeGreaterThan(1);
    // A report still on its way from where B died, then B's reports from where it respawned: the room keeps B at
    // the new place at once (the old report does not use up a free move), with no resync.
    const respawnedAt = h.dirs.get('b')!;
    h.report('b', moveAlong(a, t, 2 / h.world.radius));
    h.dirs.set('b', respawnedAt);
    h.step(0.3, () => {
      h.hold('a');
      h.hold('b');
    });
    const roomDir = (h.room as unknown as { players: Map<string, { dir: Vec3 }> }).players.get('b')!.dir;
    expect(arcMetres(roomDir, respawnedAt, h.world.radius)).toBeLessThan(1);
    expect(h.room.counts().resyncs).toBe(0);
  });

  it('ends the round, sends results, and starts a new round on a new planet', () => {
    const h = new Harness(3);
    h.join('a');
    h.step(2, () => h.hold('a'));
    h.combo('a', [['kickflip', 0, 0, 0], ['50-50', 0, 1, 0]]);
    const firstSeed = h.room.round.seed;
    h.step(ROUND.playSeconds, () => h.hold('a'));
    const results = h.all('a', 'phase').find((p) => p.round.phase === 'results')!;
    // A bot that stands still all round dies a lot, so only the shape of the results is certain.
    expect(results.results!.map((r) => r[0])).toEqual(['a']);
    expect(results.results![0][6]).toBe(940);
    expect(h.room.counts().enemies).toBe(0);
    h.step(ROUND.resultsSeconds + 0.2, () => h.hold('a'));
    const countdown = h.last('a', 'phase')!;
    expect(countdown.round.phase).toBe('countdown');
    expect(countdown.round.index).toBe(2);
    expect(countdown.round.seed).not.toBe(firstSeed);
    expect(h.room.world.spec.seed).toBe(countdown.round.seed);
    expect(h.me('a').level).toBe(1);
    expect(h.me('a').score).toBe(0);
    expect(h.me('a').upgrades).toEqual([]);
    const spawn = h.last('a', 'spawn')!;
    expect(h.room.world.onMainland(spawn.dir)).toBe(true);
    h.step(ROUND.countdownSeconds + 0.2, () => h.hold('a'));
    expect(h.last('a', 'phase')!.round.phase).toBe('playing');
  });

  it('builds the next planet a second into the results, not when the countdown starts', () => {
    const built: Array<{ seed: number; phase: string; time: number }> = [];
    let room: Room | null = null;
    room = new Room({
      seed: 3,
      buildWorld: (seed) => {
        built.push({ seed, phase: room?.phase ?? 'new', time: room?.time ?? 0 });
        return cachedWorld(seed);
      },
    });
    room.join('a');
    room.receive('a', { t: 'hello', v: PROTOCOL_VERSION, name: 'a' });
    const sent: ServerMessage[] = [];
    const step = (seconds: number) => {
      for (let i = 0; i < Math.round(seconds / DT); i++) {
        room!.tick(DT);
        for (const o of room!.drain()) sent.push(o.msg);
      }
    };
    step(ROUND.playSeconds + 0.5);
    expect(room.phase).toBe('results');
    expect(built.length).toBe(1);
    step(1);
    expect(built.length).toBe(2);
    expect(built[1].phase).toBe('results');
    // The clients are told, so they can build it behind the scoreboard too; a late joiner reads it in the round.
    const next = sent.filter((m): m is Msg<'next'> => m.t === 'next');
    expect(next.length).toBe(1);
    const w = cachedWorld(built[1].seed);
    expect(next[0].next).toEqual({ seed: w.spec.seed, attempt: w.spec.attempt, terraform: w.spec.terraform, world: w.fingerprint });
    expect(room.round.next).toEqual(next[0].next);
    step(ROUND.resultsSeconds);
    expect(room.phase).toBe('countdown');
    expect(built.length).toBe(2);
    expect(room.world.spec.seed).toBe(built[1].seed);
    expect(room.round.seed).toBe(built[1].seed);
    expect(room.round.next).toBeNull();
  });

  it('refuses a report too far from the last place, but after a second of them takes the player where they say', () => {
    const lines: Array<[string, Record<string, unknown>]> = [];
    const h = new Harness(7, true, undefined, (event, fields) => lines.push([event, fields]));
    h.join('a');
    h.step(1, () => h.hold('a'));
    const roomDir = () => (h.room as unknown as { players: Map<string, { dir: Vec3 }> }).players.get('a')!.dir;
    const here = h.dirs.get('a')!;
    const there = h.world.spawnPoints.reduce((x, y) => (arcMetres(x, here, 1) > arcMetres(y, here, 1) ? x : y));
    expect(arcMetres(there, here, h.world.radius)).toBeGreaterThan(30);
    // The board is somewhere else (the room did not put it there): its reports are refused at first.
    h.dirs.set('a', there);
    h.step(0.5, () => h.hold('a'));
    expect(arcMetres(roomDir(), here, h.world.radius)).toBeLessThan(1);
    expect(h.room.counts().resyncs).toBe(0);
    // A second of them in a row: the room takes the board where it says, once, and says so in one log line.
    h.step(0.7, () => h.hold('a'));
    expect(arcMetres(roomDir(), there, h.world.radius)).toBeLessThan(1);
    expect(h.room.counts().resyncs).toBe(1);
    expect(lines.map((l) => l[0])).toEqual(['resync']);
    expect(lines[0][1].player).toBe('a');
    // From there on, ordinary reports go through: no more resyncs.
    h.step(2, () => h.hold('a'));
    expect(h.room.counts().resyncs).toBe(1);
  });

  it('takes the reports after a stall at once: one refused report does not refuse the ones after it', () => {
    // The soak's starved run: the room's clock lost time (its ticks are capped at 0.25 s) while a skater rode on at
    // 7 m/s, so its first report after the stall is too far from its last place for the room's clock. The reports after
    // it must be measured from the last place TAKEN (the allowance grows at the room's 40 m/s), not from the refused
    // report: else every one is refused for a second, then a resync takes it 70 to 150 m at once.
    const lines: Array<[string, Record<string, unknown>]> = [];
    const h = new Harness(7, true, undefined, (event, fields) => lines.push([event, fields]));
    h.join('a');
    h.step(1, () => h.hold('a'));
    const roomDir = () => (h.room as unknown as { players: Map<string, { dir: Vec3 }> }).players.get('a')!.dir;
    let d = h.dirs.get('a')!;
    let t = anyTangent(d);
    const ride = (seconds: number) => {
      d = moveAlong(d, t, (7 * seconds) / h.world.radius);
      const k = t[0] * d[0] + t[1] * d[1] + t[2] * d[2];
      t = normalize([t[0] - d[0] * k, t[1] - d[1] * k, t[2] - d[2] * k]);
      h.dirs.set('a', d);
    };
    // Riding, reports every tick.
    h.step(1, () => {
      ride(1 / ROUND.tickRate);
      h.hold('a');
    });
    // A stall: 3 s of riding (21 m), the room's clock one capped tick on.
    ride(3);
    h.room.tick(3);
    h.hold('a');
    // On, as ever: within a few ticks the room has the skater where it is, and never resyncs.
    h.step(0.25, () => {
      ride(1 / ROUND.tickRate);
      h.hold('a');
    });
    expect(arcMetres(roomDir(), d, h.world.radius)).toBeLessThan(1);
    expect(h.room.counts().resyncs).toBe(0);
    expect(lines.filter((l) => l[0] === 'resync')).toEqual([]);
  });

  it('ignores reports from before a respawn the client has not read yet, for a while only', () => {
    // A tab stalled across its death and respawn: its socket holds the 'spawn', and it reports where it died for a
    // while. The room ignores those (no refusal clock, no resync, the player never back at the old place); the first
    // report from the new place is taken at once. A tab that never catches up is back on the ordinary rule after
    // STALE_AFTER_PLACING (6 s): refused, then resynced once.
    const h = new Harness(7, true);
    h.join('a');
    h.step(1, () => h.hold('a'));
    type P = { dir: Vec3; pos: Vec3 };
    const internals = h.room as unknown as { players: Map<string, P>; spawn(p: P): void };
    const old = h.dirs.get('a')!;
    internals.spawn(internals.players.get('a')!);
    const placed = internals.players.get('a')!.dir;
    expect(arcMetres(placed, old, h.world.radius)).toBeGreaterThan(30);
    // 2 s of reports from where it was: ignored.
    h.step(2, () => h.report('a', old));
    expect(arcMetres(internals.players.get('a')!.dir, placed, h.world.radius)).toBeLessThan(0.5);
    expect(h.room.counts().resyncs).toBe(0);
    expect(h.room.counts().staleReports).toBeGreaterThan(20);
    // It reads its spawn: the new place is taken at once.
    h.dirs.set('a', placed);
    h.step(0.2, () => h.hold('a'));
    expect(arcMetres(internals.players.get('a')!.dir, placed, h.world.radius)).toBeLessThan(0.5);
    expect(h.room.counts().resyncs).toBe(0);
    // A frozen tab: placed again, then it only ever reports from the old place. Those are ignored for 6 s from the first
    // of them, then taken like any other report (here the travel allowance since the placing covers them): one place
    // at a time, never two, and the old place is not kept alive.
    internals.spawn(internals.players.get('a')!);
    const second = internals.players.get('a')!.dir;
    const stale0 = h.room.counts().staleReports;
    h.step(5.5, () => h.report('a', placed));
    expect(arcMetres(internals.players.get('a')!.dir, second, h.world.radius)).toBeLessThan(0.5);
    expect(h.room.counts().staleReports).toBeGreaterThan(stale0);
    h.step(1, () => h.report('a', placed));
    expect(arcMetres(internals.players.get('a')!.dir, placed, h.world.radius)).toBeLessThan(0.5);
    const stale1 = h.room.counts().staleReports;
    h.step(1, () => h.report('a', placed));
    expect(h.room.counts().staleReports).toBe(stale1);
  });

  it('gives a late joiner everything in its welcome', () => {
    const h = new Harness(11);
    h.join('a');
    h.step(12, () => h.hold('a'));
    h.combo('a', BIG);
    h.step(0.5, () => h.hold('a'));
    h.join('late');
    const w = h.last('late', 'welcome')!;
    expect(w.round.phase).toBe('playing');
    expect(w.players.map((p) => p.id)).toEqual(['a', 'late']);
    expect(w.snap.e.length).toBe(h.room.counts().enemies);
    expect(w.snap.e.length).toBeGreaterThan(0);
    expect(w.snap.p.map((p) => p[0])).toEqual(['a']);
    expect(w.orbs.length).toBe(h.room.counts().orbs);
    expect(w.scores[0][0]).toBe('a');
    expect(w.scores[0][2]).toBeGreaterThanOrEqual(11200);
    expect(w.me.score).toBe(0);
    expect(h.last('a', 'join')!.player.id).toBe('late');
  });

  it('shrugs off malformed and implausible messages', () => {
    const h = new Harness();
    h.room.join('x');
    h.room.receive('x', { t: 'combo', k: BIG });
    h.room.receive('x', { t: 'hello', v: PROTOCOL_VERSION + 1, name: 'old' });
    h.pump();
    expect(h.room.drain()).toEqual([]);
    h.join('a');
    expect(h.room.counts().players).toBe(1);
    h.step(1, () => h.hold('a'));
    const before = JSON.stringify(h.me('a'));
    const junk: unknown[] = [null, 'garbage', '{"t":"s"}', { t: 's', d: [NaN], b: [] }, { t: 'combo', k: [['x', -5]] },
      { t: 'pick', n: 99, card: 0 }, { t: 'pick', n: 1, card: 7 }, 12, [], { t: 'hello', v: 1, name: 'again' }];
    for (const m of junk) h.room.receive('a', m);
    h.room.receive('nobody', { t: 'combo', k: BIG });
    expect(h.room.rejectedMessages).toBeGreaterThanOrEqual(6);
    // Locked tricks, too many too fast, a grind that spins.
    h.combo('a', [['treflip', 0, 0, 0]]);
    h.combo('a', [['50-50', 0, 25, 0]]);
    h.combo('a', [['50-50', 360, 1, 0]]);
    expect(h.room.rejectedCombos).toBe(3);
    expect(JSON.stringify(h.me('a'))).toBe(before);
    // A report from the other side of the planet is relayed but not believed: the wave goes off where A was.
    const at = h.dirs.get('a')!;
    h.report('a', scale(at, -1));
    h.step(2 * DT);
    expect(arcMetres(normalize(h.snap('a').p[0][4].slice(0, 3) as Vec3), scale(at, -1), 1)).toBeLessThan(1e-3);
    h.combo('a', SMALL);
    expect(h.me('a').score).toBe(500);
    expect(arcMetres(h.last('a', 'wave')!.at, at, h.world.radius)).toBeLessThan(0.1);
    expect(allFinite(h.room.drain())).toBe(true);
  });

  it('applies card effects: the fire deck burns the ground and the aftershock follows the wave', () => {
    const h = new Harness(13);
    h.join('a');
    const wanted = ['b-fire', 'w-aftershock'];
    const has = () => wanted.every((c) => h.me('a').upgrades.some(([id]) => id === c));
    // Bank big combos and take the wanted cards when they come up (any card otherwise).
    for (let round = 0; round < 40 && !has(); round++) {
      h.step(4.2, () => {
        h.hold('a');
        const offer = h.last('a', 'offer');
        if (offer && h.me('a').shield > 0 && h.room.privateState('a')) {
          const i = offer.cards.findIndex(([c]) => wanted.includes(c) && !h.me('a').upgrades.some(([id]) => id === c));
          h.room.receive('a', { t: 'pick', n: offer.n, card: Math.max(0, i) });
        }
      });
      if (!has()) h.combo('a', BIG);
    }
    expect(has()).toBe(true);
    h.step(4.2, () => h.hold('a'));
    const waves = h.all('a', 'wave').length;
    h.combo('a', SMALL);
    expect(h.last('a', 'fire')!.f[5]).toBeGreaterThan(h.room.time);
    expect(h.room.counts().fires).toBeGreaterThan(0);
    h.step(0.6, () => h.hold('a'));
    const after = h.all('a', 'wave').slice(waves);
    expect(after.map((w) => w.after)).toEqual([false, true]);
    // Half the wave's damage per aftershock card (the cards picked on the way may hold it more than once).
    const stats = (h.room as unknown as { players: Map<string, { stats: { aftershock: number } }> }).players.get('a')!.stats;
    expect(stats.aftershock).toBeGreaterThanOrEqual(0.5);
    expect(after[1].damage).toBeCloseTo(after[0].damage * stats.aftershock, 1);
  });

  it('is deterministic: the same inputs give the same messages', () => {
    const run = () => {
      const h = new Harness(21);
      const log: string[] = [];
      h.join('a');
      h.join('b');
      h.step(20, () => {
        h.hold('a');
        h.hold('b');
        if (Math.round(h.room.time / DT) % 80 === 0) h.combo('a', SMALL);
        for (const o of h.room.drain()) log.push(JSON.stringify(o));
      });
      for (const m of h.inbox.values()) log.push(JSON.stringify(m));
      return log.join('|');
    };
    expect(run()).toBe(run());
  });

  it('survives 16 bots for five minutes, fast, finite and bounded', () => {
    // Fast is this process's CPU time (process.cpuUsage), not the wall clock: a busy machine stretches the wall time
    // of the same work (the run that failed at 20.2 s of wall time), not the CPU time it takes.
    const cpu = (globalThis as unknown as { process: { cpuUsage(prev?: { user: number; system: number }): { user: number; system: number } } }).process;
    const h = new Harness(99);
    const rng = new Rng(1);
    const ids = Array.from({ length: 16 }, (_, i) => `bot${i}`);
    for (const id of ids) h.join(id);
    const R = h.world.radius;
    const heading = new Map<string, Vec3>();
    const nextCombo = new Map<string, number>();
    let maxEnemies = 0;
    let maxOrbs = 0;
    let finite = true;
    let messages = 0;
    let bytes = 0;
    const t0 = performance.now();
    const cpu0 = cpu.cpuUsage();
    const ticks = Math.round(ROUND.playSeconds / DT) - 40;
    for (let tick = 0; tick < ticks; tick++) {
      for (const id of ids) {
        const me = h.room.privateState(id)!;
        const offer = h.last(id, 'offer');
        if (offer && h.last(id, 'picked')?.card !== offer.cards[0][0] && me.shield > 0) {
          h.room.receive(id, { t: 'pick', n: offer.n, card: rng.int(0, offer.cards.length - 1) });
        }
        let at = h.dirs.get(id)!;
        let t = heading.get(id) ?? anyTangent(at);
        t = turnTangent(at, normalize(tangentToward(at, moveAlong(at, t, 0.01)) ?? anyTangent(at)), rng.range(-0.2, 0.2));
        // Half the bots ride slower than ramming speed, so enemies get to hurt them.
        const speed = Number(id.slice(3)) % 2 ? 6.5 : 4;
        const next = moveAlong(at, t, (speed * DT) / R);
        if (h.world.onMainland(next)) at = next;
        else t = turnTangent(at, t, Math.PI * rng.range(0.5, 1.5));
        heading.set(id, t);
        const grinding = rng.chance(0.1) ? REPORT_FLAGS.grinding : REPORT_FLAGS.grounded;
        h.report(id, at, speed, grinding);
        if (me.alive && h.room.time >= (nextCombo.get(id) ?? 3)) {
          nextCombo.set(id, h.room.time + rng.range(3, 8));
          h.room.receive(id, { t: 'combo', k: rng.chance(0.3) ? BIG.slice(0, 2) : SMALL });
        }
      }
      h.room.tick(DT);
      for (const o of h.room.drain()) {
        messages += o.to.length;
        if (tick % 50 === 0) finite &&= allFinite(o.msg);
        if (tick >= ticks - 400) bytes += JSON.stringify(o.msg).length * o.to.length;
        for (const id of o.to) {
          if (o.msg.t === 'spawn' && o.msg.id === id) h.dirs.set(id, o.msg.dir);
          if (o.msg.t === 'offer' || o.msg.t === 'picked') h.inbox.get(id)!.push(o.msg);
        }
      }
      const c = h.room.counts();
      maxEnemies = Math.max(maxEnemies, c.enemies);
      maxOrbs = Math.max(maxOrbs, c.orbs);
    }
    const ms = performance.now() - t0;
    const used = cpu.cpuUsage(cpu0);
    const cpuMs = (used.user + used.system) / 1000;
    const scores = ids.map((id) => h.room.privateState(id)!);
    console.log(`soak: 16 bots, ${(ticks * DT).toFixed(0)} s simulated in ${cpuMs.toFixed(0)} ms of CPU (${ms.toFixed(0)} ms of wall time); `
      + `max ${maxEnemies} enemies, ${maxOrbs} orbs; ${messages} deliveries; last 20 s: ${(bytes / 20 / 16 / 1024).toFixed(1)} KB/s to each player; `
      + `levels ${scores.map((s) => s.level).join(',')}; deaths ${scores.reduce((s, p) => s + p.deaths, 0)}`);
    expect(h.room.phase).toBe('playing');
    expect(finite).toBe(true);
    expect(maxEnemies).toBeLessThanOrEqual(SPAWNING.cap);
    expect(maxEnemies).toBeGreaterThan(20);
    expect(maxOrbs).toBeLessThanOrEqual(ORBS.maxOnGround);
    expect(scores.reduce((s, p) => s + p.deaths, 0)).toBeGreaterThan(0);
    expect(cpuMs).toBeLessThan(20000);
    for (const s of scores) {
      expect(allFinite(s)).toBe(true);
      expect(s.level).toBeGreaterThan(1);
      expect(s.hp).toBeGreaterThanOrEqual(0);
    }
  }, 60000);
});

/** The room's internals the city tests reach into (enemies placed by hand, a ram, a shot). */
interface Internals {
  enemies: Array<{ id: number; kind: string; def: { radius: number }; dir: Vec3; hp: number; [k: string]: unknown }>;
  shots: Array<{ cut: number; to: Vec3; duration: number }>;
  players: Map<string, { dir: Vec3; hp: number }>;
  nextId: number;
  ram(p: unknown, e: unknown): void;
  spit(e: unknown, target: unknown, near: number): void;
}

/** An enemy of `kind` placed by hand at `dir` (hp to spare: nothing kills it here). */
function placeEnemy(room: Room, kind: 'grub' | 'brute' | 'spitter', dir: Vec3) {
  const r = room as unknown as Internals;
  const def = ENEMIES[kind];
  const e = { id: r.nextId++, kind, def, dir, hp: 1e9, maxHp: 1e9, vertex: room.world.nearestVertex(dir), slowUntil: 0, slowFactor: 1, stunUntil: 0, burning: false, nextShot: 1e9, dot: 0, dotBy: '' };
  r.enemies.push(e);
  return e;
}

/** Ground metres along a great circle from `d` toward the tangent `t`. */
const walk = (R: number, d: Vec3, t: Vec3, m: number) => moveAlong(d, t, m / R);

describe('Room in the city', () => {
  /**
   * A player in a street in front of a lot, and the first walkable spot straight through the lot's block beyond it
   * (the street behind the block) that the field reaches: the straight line runs through buildings, the way round is
   * longer. Nothing here knows where the city is or how many lots it has.
   */
  function behindARow(h: Harness, id: string) {
    const w = h.world;
    const R = w.radius;
    const free = (d: Vec3, m: number) => w.isLand(d) && !w.lotAt(d, m);
    for (const lot of w.lots) {
      const front = walk(R, lot.dir, lot.front, lot.depth / 2 + 4);
      if (!free(front, 2)) continue;
      const back = scale(lot.front, -1) as Vec3;
      h.report(id, front, 0);
      h.step(0.3, () => h.report(id, front, 0));
      let crossed = false;
      for (let m = 4; m < 50; m += 1) {
        const e = walk(R, front, back, m);
        if (w.lotAt(e, 0)) crossed = true;
        if (!crossed || !free(e, 1.3)) continue;
        const path = h.room.pathMetres(e);
        const straight = arcMetres(front, e, R);
        if (path !== null && path < 120 && path > straight * 1.4) return { player: front, enemy: e, path, straight, lot: lot.id };
        break;
      }
    }
    return null;
  }

  it('an enemy behind a row of buildings walks round it to the player, never on a lot', () => {
    const h = new Harness(21, true, true);
    h.join('a');
    expect(h.world.lots.length).toBeGreaterThan(0);
    const spot = behindARow(h, 'a');
    expect(spot).not.toBeNull();
    const { player, enemy, path, straight } = spot!;
    const e = placeEnemy(h.room, 'grub', enemy);
    let onLot = 0;
    let reached = -1;
    for (let i = 0; i < 40 / DT && reached < 0; i++) {
      h.report('a', player, 0);
      h.room.tick(DT);
      h.pump();
      if (h.world.lotAt(e.dir, 0)) onLot++;
      if (arcMetres(e.dir, player, h.world.radius) < 1.5) reached = i * DT;
    }
    console.log(`behind a row: ${straight.toFixed(1)} m straight, ${path.toFixed(1)} m round; reached in ${reached.toFixed(1)} s`);
    expect(onLot).toBe(0);
    expect(reached).toBeGreaterThan(0);
    // A grub walks 4.5 m/s: the way round, not a dash through the wall, and not stuck for long.
    expect(reached).toBeLessThan((path / ENEMIES.grub.speed) * 1.5 + 2);
  });

  it('no enemy ever stands on a lot, spawned or walking, through a minute of waves', () => {
    const h = new Harness(22, false, true);
    for (const id of ['a', 'b', 'c']) h.join(id);
    const r = h.room as unknown as Internals;
    let onLot = 0;
    let seen = 0;
    const known = new Set<number>();
    const lost: Array<{ kind: string; path: number | null }> = [];
    h.step(60, () => {
      for (const id of ['a', 'b', 'c']) h.hold(id);
      for (const e of r.enemies) {
        seen++;
        if (h.world.lotAt(e.dir, e.def.radius * 0.99)) onLot++;
        // Where it came in, it could reach someone by the streets (players die and come back elsewhere later).
        if (known.has(e.id)) continue;
        known.add(e.id);
        const path = h.room.pathMetres(e.dir, e.def.radius);
        if (path === null || path === Infinity) lost.push({ kind: e.kind, path });
      }
    });
    expect(seen).toBeGreaterThan(100);
    expect(known.size).toBeGreaterThan(5);
    expect(onLot).toBe(0);
    expect(lost).toEqual([]);
  });

  it('a knock-back never puts an enemy on a lot', () => {
    const h = new Harness(23, true, true);
    h.join('a');
    const w = h.world;
    const R = w.radius;
    const r = h.room as unknown as Internals;
    const p = r.players.get('a')!;
    let tried = 0;
    for (const lot of w.lots.slice(0, 60)) {
      // The enemy just off the lot's front, the player farther out: the ram knocks it toward the wall.
      const at = walk(R, lot.dir, lot.front, lot.depth / 2 + ENEMIES.grub.radius + 0.3);
      if (w.lotAt(at, ENEMIES.grub.radius) || !w.isLand(at)) continue;
      const from = walk(R, lot.dir, lot.front, lot.depth / 2 + 3);
      p.dir = from;
      const e = placeEnemy(h.room, 'grub', at);
      r.ram(p, e);
      tried++;
      expect(w.lotAt(e.dir, 0)).toBeNull();
      r.enemies.length = 0;
    }
    expect(tried).toBeGreaterThan(10);
  });

  it("a spitter's shot stops at a building and hurts nobody", () => {
    const h = new Harness(24, true, true);
    h.join('a');
    const w = h.world;
    const R = w.radius;
    const r = h.room as unknown as Internals;
    // A spitter behind a lot taller than the shot's arc, the player in the street in front.
    const lot = w.lots.find((l) => l.storeys >= 2 && w.isLand(walk(R, l.dir, l.front, l.depth / 2 + 3)) && !w.lotAt(walk(R, l.dir, scale(l.front, -1) as Vec3, l.depth / 2 + 2), 0.6));
    expect(lot).toBeDefined();
    const player = walk(R, lot!.dir, lot!.front, lot!.depth / 2 + 3);
    const from = walk(R, lot!.dir, scale(lot!.front, -1) as Vec3, lot!.depth / 2 + 2);
    // Ridden there from the spawn (one report from the street would be refused: the room would keep the player at
    // its spawn and aim the shot there).
    h.rideTo('a', player);
    h.report('a', player, 0);
    h.step(DT, () => h.hold('a'));
    expect(arcMetres(r.players.get('a')!.dir, player, R)).toBeLessThan(0.01);
    const hp = h.me('a').hp;
    const e = placeEnemy(h.room, 'spitter', from);
    const near = arcMetres(from, player, R);
    expect(near).toBeLessThan(SPITTER.range);
    r.spit(e, r.players.get('a'), near);
    const shot = r.shots[r.shots.length - 1];
    expect(shot.cut).toBeGreaterThan(0);
    expect(shot.cut).toBeLessThan(1);
    expect(w.lotAt(shot.to, 0)).not.toBeNull();
    r.enemies.length = 0;
    h.step(shot.duration + 0.5, () => h.report('a', player, 0));
    expect(r.shots.length).toBe(0);
    expect(h.me('a').hp).toBe(hp);
  });
});

describe('Room with a skater where no enemy can stand', () => {
  /**
   * Seed 1234 poured, the first round's world: two places a bot riding whole rounds found where the skater's own walk
   * cell and the eight round it are all unwalkable for a brute (and at the first for a grub too), so the field held
   * nothing. The rule: waves come at the rule's rate wherever a living skater is, and the enemies walk to them, as near
   * as they can stand.
   */
  const PLACES: Array<[string, Vec3]> = [
    ['a pavement 0.25 m from a lot', [0.6539, -0.2419, -0.7168]],
    ["the landmark's forecourt (on its lot)", [0.72, -0.6624, 0.2071]],
  ];

  for (const [name, place] of PLACES) {
    it(`waves keep coming and enemies keep walking with the skater on ${name}`, () => {
      const h = new Harness(1234, false, true);
      h.join('a');
      const w = h.world;
      const R = w.radius;
      const r = h.room as unknown as Internals;
      const at = normalize(place);
      h.rideTo('a', at);
      const p = r.players.get('a')! as unknown as { hp: number; stats: { maxHp: number } };
      const first = new Map<number, number>();
      const counts: number[] = [];
      // Kept alive (touches would kill a skater standing still), standing where it is.
      h.step(22, () => {
        h.report('a', at, 0);
        p.hp = p.stats.maxHp;
        for (const e of r.enemies) if (!first.has(e.id)) first.set(e.id, arcMetres(e.dir, at, R));
        counts.push(r.enemies.length);
      });
      // Waves at 6, 11, 16 and 21 s of the round, 8 a wave at most, up to the aim (8 + 6 a minute).
      expect(first.size, 'enemies spawned').toBeGreaterThanOrEqual(8);
      expect(r.enemies.length, 'enemies alive').toBeGreaterThanOrEqual(8);
      let closer = 0;
      const lost: string[] = [];
      for (const e of r.enemies) {
        const now = arcMetres(e.dir, at, R);
        if (now < first.get(e.id)! - 5) closer++;
        const path = h.room.pathMetres(e.dir, e.def.radius);
        if (path === null || path === Infinity) lost.push(`${e.kind} at ${now.toFixed(1)} m: path ${path}`);
      }
      expect(lost, 'every enemy has a way to the skater').toEqual([]);
      expect(closer, 'enemies walking toward the skater').toBeGreaterThan(r.enemies.length / 2);
    });
  }

  it('enemies already out keep walking when the skater rides into such a place', () => {
    const h = new Harness(1234, false, true);
    h.join('a');
    const R = h.world.radius;
    const r = h.room as unknown as Internals;
    const p = r.players.get('a')! as unknown as { hp: number; stats: { maxHp: number } };
    // Two waves out while the skater stands at its spawn, then it rides to the pavement by the lot.
    h.step(12, () => {
      h.hold('a');
      p.hp = p.stats.maxHp;
    });
    expect(r.enemies.length).toBeGreaterThanOrEqual(8);
    const at = normalize(PLACES[0][1]);
    h.rideTo('a', at);
    h.step(1, () => h.report('a', at, 0));
    const before = new Map(r.enemies.map((e) => [e.id, e.dir] as const));
    h.step(4, () => {
      h.report('a', at, 0);
      p.hp = p.stats.maxHp;
    });
    let walking = 0;
    let there = 0;
    const lost: string[] = [];
    for (const e of r.enemies) {
      const was = before.get(e.id);
      if (!was) continue;
      if (arcMetres(e.dir, at, R) < 8) there++;
      else if (arcMetres(was, e.dir, R) > 4) walking++;
      const path = h.room.pathMetres(e.dir, e.def.radius);
      if (path === null || path === Infinity) lost.push(`${e.kind}: path ${path}`);
    }
    expect(lost).toEqual([]);
    expect(walking + there).toBeGreaterThan(before.size / 2);
  });

  it('a skater out over the sea, 20 m and more from where any walker stands, still gets waves and is walked to', () => {
    const h = new Harness(1234, false, true);
    h.join('a');
    const R = h.world.radius;
    const r = h.room as unknown as Internals;
    const at = normalize([0.5146, -0.8252, -0.2327]);
    expect(h.world.isLand(at)).toBe(false);
    h.rideTo('a', at);
    const p = r.players.get('a')! as unknown as { hp: number; stats: { maxHp: number } };
    h.step(12, () => {
      h.report('a', at, 0);
      p.hp = p.stats.maxHp;
    });
    expect(r.enemies.length).toBeGreaterThanOrEqual(8);
    for (const e of r.enemies) expect(h.room.pathMetres(e.dir, e.def.radius)).toBeLessThan(Infinity);
    expect(Math.min(...r.enemies.map((e) => arcMetres(e.dir, at, R)))).toBeGreaterThan(15);
  });

  it('the field starts from the walkable cells nearest a player who stands off them, within its search only', () => {
    // A planet of radius 20 whose walkers keep to a cap round +x (about 21 m across): no lots.
    const world = { radius: 20, standable: (d: Vec3) => d[0] > 0.85, lotAt: () => null };
    const grid = new WalkGrid(world);
    grid.build();
    const field = new WalkField(grid);
    const edge = normalize([0.85, 0.53, 0]);
    expect(grid.reaches(normalize([1, 0.1, 0]))).toBe(true);
    // 8 m off the cap's edge: the field starts there, the nearest cells about 8 m from the player.
    const off = moveAlong(edge, tangentToward(edge, [0, 1, 0])!, 8 / 20);
    field.build([{ id: 'a', dir: off }], 0);
    expect(field.seeded).toBeGreaterThan(0);
    expect(field.metres(edge)).toBeGreaterThan(6);
    expect(field.metres(edge)).toBeLessThan(11);
    expect(field.metres([1, 0, 0])).toBeLessThan(Infinity);
    // On the far side of the planet, past the search: nothing to start from, the field is empty.
    field.build([{ id: 'b', dir: [-1, 0, 0] }], 1);
    expect(field.seeded).toBe(0);
    expect(field.metres([1, 0, 0])).toBe(Infinity);
  });
});

describe('Room orb drops', () => {
  type OrbInternals = {
    orbs: Array<{ dir: Vec3; value: number; reservedFor: string }>;
    players: Map<string, { dir: Vec3; score: number; alive: boolean }>;
    die(p: unknown): void;
    dropOrbs(at: Vec3, amount: number, reservedFor: string, reservedUntil: number): void;
  };

  /** Where a board can get an orb: ground a board rides (dry main landmass or poured), a metre clear of every lot. */
  function reachable(w: GameWorld, d: Vec3): string | null {
    if (w.lotAt(d, 0)) return 'on a lot';
    if (!w.walkable(d)) return 'in the sea';
    if (w.lotAt(d, ORBS.lotClear - 0.01)) return 'within ORBS.lotClear of a lot';
    return null;
  }

  /** Kills the bot where the room has it with `score` points on it: a quarter drops as orbs. */
  function killAt(h: Harness, id: string, at: Vec3, score: number) {
    h.rideTo(id, at);
    const r = h.room as unknown as OrbInternals;
    const p = r.players.get(id)!;
    p.score = score;
    r.orbs.length = 0;
    r.die(p);
    h.pump();
    expect(p.alive).toBe(false);
    return r.orbs.slice();
  }

  function expectScattered(orbs: Array<{ dir: Vec3 }>, R: number) {
    // Not a heap on one point: no two orbs within 10 cm of each other is too strict for 24 in 2.5 m, so: most apart.
    let close = 0;
    for (let i = 0; i < orbs.length; i++) for (let j = i + 1; j < orbs.length; j++) if (arcMetres(orbs[i].dir, orbs[j].dir, R) < 0.05) close++;
    expect(close, 'orbs stacked on one another').toBe(0);
  }

  it('a skater killed on a pavement against a wall drops every orb where a board can get it', () => {
    // Seed 1234 poured: a pavement 0.25 m from a lot, where a bot riding whole rounds died against the wall.
    const h = new Harness(1234, false, true);
    h.join('a');
    const w = h.world;
    const at = normalize([0.6539, -0.2419, -0.7168]);
    expect(w.lotAt(at, 1), 'the place is by a lot').not.toBeNull();
    const orbs = killAt(h, 'a', at, 9600);
    expect(orbs.length).toBe(24);
    expect(orbs.reduce((s, o) => s + o.value, 0)).toBe(2400);
    expect(orbs.map((o) => reachable(w, o.dir)).filter((x) => x), 'orbs a board cannot get').toEqual([]);
    expectScattered(orbs, w.radius);
    for (const o of orbs) expect(arcMetres(o.dir, at, w.radius), 'near where it died').toBeLessThan(8);
  });

  it('a skater killed in the water leaves its orbs on the shore it would be put back on', () => {
    const h = new Harness(1234, false, true);
    h.join('a');
    const w = h.world;
    const R = w.radius;
    // From where the bot spawned, straight out to sea until the water is a metre deep.
    const from = h.dirs.get('a')!;
    let sea: Vec3 | null = null;
    for (let k = 0; k < 16 && !sea; k++) {
      const t = turnTangent(from, anyTangent(from), (k * Math.PI) / 8);
      for (let m = 1; m < 300; m += 0.5) {
        const d = moveAlong(from, t, m / R);
        if (w.nearPoured(d)) continue;
        if (!w.isLand(d) && w.groundRadius(d) < w.waterRadius - 1) {
          sea = d;
          break;
        }
      }
    }
    expect(sea, 'a sea a bot can ride to').not.toBeNull();
    const shore = w.nearestShore(sea!).dir;
    const orbs = killAt(h, 'a', sea!, 4000);
    expect(orbs.length).toBe(Math.min(ORBS.maxPerDrop, Math.round(1000 / 80)));
    expect(orbs.reduce((s, o) => s + o.value, 0)).toBe(1000);
    expect(orbs.map((o) => reachable(w, o.dir)).filter((x) => x), 'orbs a board cannot get').toEqual([]);
    expectScattered(orbs, R);
    for (const o of orbs) expect(arcMetres(o.dir, shore, R), 'by the shore the skater is put back on').toBeLessThan(ORBS.scatter + 4);
  });

  it('drops by lots, the killer bonus among them, all land where a board can get them', () => {
    const h = new Harness(1234, false, true);
    const w = h.world;
    const R = w.radius;
    const r = h.room as unknown as OrbInternals;
    const rng = new Rng(99);
    const bad: string[] = [];
    let drops = 0;
    for (let tries = 0; drops < 40 && tries < 4000; tries++) {
      const lot = w.lots[Math.floor(rng.next() * w.lots.length)];
      const t = turnTangent(lot.dir, anyTangent(lot.dir), rng.range(0, Math.PI * 2));
      let m = 0;
      while (m < 80 && w.lotAt(moveAlong(lot.dir, t, m / R), 0)) m += 0.1;
      const at = moveAlong(lot.dir, t, (m + rng.range(0.05, 1)) / R);
      if (!w.walkable(at)) continue;
      drops++;
      r.orbs.length = 0;
      r.dropOrbs(at, 300, 'k', 8);
      const total = r.orbs.reduce((s, o) => s + o.value, 0);
      if (total !== 300 || r.orbs.some((o) => o.reservedFor !== 'k')) bad.push(`drop ${drops}: ${total} points`);
      for (const o of r.orbs) {
        const why = reachable(w, o.dir);
        if (why) bad.push(`drop ${drops}: an orb ${why}`);
      }
    }
    expect(drops).toBe(40);
    expect(bad).toEqual([]);
  });
});

describe("Room with the debug menu's knobs (the page's own room)", () => {
  /** Knobs that can change between ticks, as the debug menu's live values do. */
  type Knobs = { -readonly [K in keyof RoomTuning]: RoomTuning[K] };
  const neutral = (): Knobs => ({ enemies: 1, enemySpeed: 1, enemyDamage: 1, gain: 1, magnet: 1, invulnerable: false });
  const hurt = (h: Harness, id: string) => h.all(id, 'hits').flatMap((m) => m.h).filter((x) => x[0] === 1);

  it('plays the rule book exactly with every knob at its neutral value', () => {
    // Two skaters stand in the street for 70 s: waves come and bite (spitters from 45 s), combos pay and level up,
    // shockwaves kill and orbs fly in. Every message and the end state are the same with the knobs and without.
    const run = (tuning?: RoomTuning) => {
      const h = new Harness(21, false, undefined, undefined, tuning);
      h.join('a');
      h.join('b');
      h.step(70, () => {
        h.hold('a');
        h.hold('b');
        const tick = Math.round(h.room.time / DT);
        if (tick % 80 === 0) h.combo('a', SMALL);
        if (tick % 240 === 0) h.combo('b', BIG);
      });
      const log: string[] = [];
      for (const [id, inbox] of h.inbox) log.push(id, ...inbox.map((m) => JSON.stringify(m)));
      log.push(JSON.stringify([h.me('a'), h.me('b'), h.room.counts()]));
      return { h, log };
    };
    const plain = run();
    const tuned = run(neutral());
    expect(tuned.log.length).toBe(plain.log.length);
    expect(tuned.log.findIndex((line, i) => line !== plain.log[i])).toBe(-1);
    // The run reached everything the knobs act on.
    const h = plain.h;
    expect(hurt(h, 'a').length).toBeGreaterThan(0);
    expect(h.all('a', 'took').some((t) => t.by !== '' && t.value > 0)).toBe(true);
    expect(h.all('a', 'snap').some((s) => s.e.some((e) => ENEMY_KINDS[e[1]] === 'spitter'))).toBe(true);
    expect(h.me('b').level).toBeGreaterThan(1);
  });

  it('reads its knobs live: the aim, the bite, invulnerable, the speed, the pay and the pull', () => {
    const knobs = { ...neutral(), enemies: 0 };
    const h = new Harness(11, false, undefined, undefined, knobs);
    h.join('a');
    const stand = () => h.hold('a');
    // None at 0; at 2, twice the rule's aim, in waves twice the size.
    h.step(SPAWNING.firstWave + 4, stand);
    expect(h.room.counts().enemies).toBe(0);
    knobs.enemies = 2;
    h.step(SPAWNING.interval + DT, stand);
    expect(h.room.counts().enemies).toBeGreaterThan(waveSize(1));
    // Twice the bite: the first touch takes twice a grub's.
    knobs.enemyDamage = 2;
    for (let i = 0; i < 800 && hurt(h, 'a').length === 0; i++) h.step(DT, stand);
    expect(hurt(h, 'a')[0][2]).toBe(ENEMIES.grub.touch * 2);
    knobs.enemyDamage = 1;
    // Invulnerable with the swarm on the skater: nothing lands.
    knobs.invulnerable = true;
    h.room.debugHeal();
    const bites = hurt(h, 'a').length;
    h.step(3, stand);
    expect(hurt(h, 'a').length).toBe(bites);
    expect(h.me('a').hp).toBe(h.me('a').maxHp);
    // Speed 0: they stand where they are (a new wave may come in meanwhile).
    knobs.enemySpeed = 0;
    h.step(2 * DT, stand);
    const where = new Map(h.snap('a').e.map((e) => [e[0], JSON.stringify(enemyDir(e))]));
    h.step(1, stand);
    const now = h.snap('a').e.filter((e) => where.has(e[0]));
    expect(now.length).toBe(where.size);
    for (const e of now) expect(JSON.stringify(enemyDir(e))).toBe(where.get(e[0]));
    knobs.enemySpeed = 1;
    // And off again: they bite.
    knobs.invulnerable = false;
    for (let i = 0; i < 100 && hurt(h, 'a').length === bites; i++) h.step(DT, stand);
    expect(hurt(h, 'a').length).toBeGreaterThan(bites);
    // Twice the pay, and the pull 20 times as far: every orb the big combo's kills drop comes in at once.
    knobs.gain = 2;
    knobs.magnet = 20;
    const score = h.me('a').score;
    h.combo('a', BIG);
    h.step(2 * DT, stand);
    expect(h.all('a', 'took').some((t) => t.by === 'a')).toBe(true);
    expect(h.room.counts().orbs).toBe(0);
    expect(h.me('a').score).toBeGreaterThanOrEqual(score + 2 * 11200);
  });

  it('runs the debug shortcuts: a level, a wave now, a clear street, full health and the end of the round', () => {
    const h = new Harness(11);
    h.join('a');
    const stand = () => h.hold('a');
    h.step(1, stand);
    expect(h.me('a').level).toBe(1);
    h.room.debugLevelUp();
    h.step(DT, stand);
    expect(h.me('a').level).toBe(2);
    const offer = h.last('a', 'offer')!;
    h.room.receive('a', { t: 'pick', n: offer.n, card: 0 });
    h.pump();
    // A wave on the next tick, not the rule's interval after the first one.
    for (let i = 0; i < 400 && h.room.counts().enemies === 0; i++) h.step(DT, stand);
    const first = h.room.counts().enemies;
    expect(first).toBeGreaterThan(0);
    h.room.debugWave();
    h.step(DT, stand);
    expect(h.room.counts().enemies).toBeGreaterThan(first);
    // Bitten, then whole again.
    for (let i = 0; i < 800 && h.me('a').hp === h.me('a').maxHp; i++) h.step(DT, stand);
    expect(h.me('a').hp).toBeLessThan(h.me('a').maxHp);
    h.room.debugHeal();
    expect(h.me('a').hp).toBe(h.me('a').maxHp);
    h.room.debugClearEnemies();
    h.step(ROUND.snapshotEvery * DT, stand);
    expect(h.room.counts().enemies).toBe(0);
    expect(h.snap('a').e).toEqual([]);
    h.room.debugEndRound();
    h.step(DT, stand);
    expect(h.room.phase).toBe('results');
  });
});
