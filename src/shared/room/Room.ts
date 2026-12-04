/**
 * The room: the authority over everything players share ("Multiplayer" in docs/ARCHITECTURE.md). Plain logic with
 * no I/O, no timers and no global randomness, so the same inputs give the same outputs everywhere:
 *
 *   join(id)            a connection arrived; it is admitted by its `hello`
 *   receive(id, raw)    any message from it (untrusted: it is validated here)
 *   leave(id)           it went away
 *   tick(dt)            advance the world (20 Hz)
 *   drain()             the messages to deliver, each with its recipients
 *
 * A client reports only what it did itself (where it is, a banked combo, a bail, a card pick); the room decides
 * what that did to everyone else.
 */
import { Rng, mixSeed } from '../../core/rng';
import {
  add,
  arcMetres,
  distance,
  moveAlong,
  normalize,
  quatNormalize,
  scale,
  tangentToward,
  turnTangent,
  type Quat,
  type Vec3,
} from '../math';
import { anyTangent } from '../frame';
import {
  ENEMY_STATUS,
  PLAYER_STATUS,
  PROTOCOL_VERSION,
  REPORT_FLAGS,
  fromWireTricks,
  parseClientMessage,
  r2,
  r4,
  statusCards,
  type ArcsMsg,
  type EnemyRow,
  type FireRow,
  type HitRow,
  type NextWorld,
  type OfferMsg,
  type OrbRow,
  type PlayerInfo,
  type PlayerRow,
  type PrivateState,
  type Report,
  type RoundInfo,
  type ScoreRow,
  type ServerMessage,
  type ShotRow,
  type SnapshotMsg,
  type WelcomeMsg,
} from '../protocol';
import {
  CONTACT,
  ENEMIES,
  ENEMY_KINDS,
  HEALTH,
  OFFER,
  ORBS,
  RAM,
  ROUND,
  SPAWNING,
  SPITTER,
  UP,
  WAVE,
  afterArmour,
  applyPick,
  comboProblem,
  computeStats,
  drawOffer,
  enemyMix,
  enemyTarget,
  hpScale,
  orbitBoardDirs,
  scoreCombo,
  shockwave,
  sparks,
  splitOrbs,
  waveDamageAt,
  waveSize,
  xpToNext,
  type EnemyDef,
  type EnemyKind,
  type RoundPhase,
  type Stats,
  type Wave,
} from '../rules';
import { buildGameWorld, type GameWorld } from '../world';
import { TERRAFORM } from '../world/constants';
import { WALK, WalkField, WalkGrid, type WalkWorld } from './walkField';

export interface RoomOptions {
  /** The room's seed: round n is played on the world of `mixSeed(seed, n)`, and all its dice come from it. */
  seed: number;
  /**
   * Builds a round's world; the default is `buildGameWorld` with `terraform`. Inject one to reuse worlds already
   * built (it then decides whether they are poured: the rounds say what it built).
   */
  buildWorld?: (seed: number) => GameWorld;
  /** Pour the rounds' worlds (default: the TERRAFORM switch). Not read when `buildWorld` is given. */
  terraform?: boolean;
  /** No enemies ever spawn (for tests and for practising lines): the rest of the round is as ever. */
  calm?: boolean;
  /** One line for the server's log (a resync); default: none. */
  log?: (event: string, fields: Record<string, unknown>) => void;
  /**
   * The debug menu's round knobs, for the page's own (solo) room only: read live where each acts, so a change acts on
   * the next tick. A server room never has one, and nothing of it goes on the wire; without it the room plays the rule
   * book exactly.
   */
  tuning?: RoomTuning;
}

/** The solo round's debug knobs (see `RoomOptions.tuning`): multipliers on the rule book's numbers, 1 = as written. */
export interface RoomTuning {
  /** × how many enemies the room keeps alive (`enemyTarget`); above 1 the waves grow with it. */
  readonly enemies: number;
  readonly enemySpeed: number;
  /** × an enemy's touch and a spitter's blob. */
  readonly enemyDamage: number;
  /** × the points a combo or an orb pays: the score, and the XP that comes with it. */
  readonly gain: number;
  /** × how far orbs fly to a skater. */
  readonly magnet: number;
  /** Nothing hurts a skater. */
  readonly invulnerable: boolean;
}

/** A message and who gets it. */
export interface Outgoing {
  to: string[];
  msg: ServerMessage;
}

interface Offer {
  n: number;
  cards: string[];
  until: number;
}

interface Player {
  id: string;
  name: string;
  admitted: boolean;
  // Where the client says it is.
  report: Report | null;
  pack: unknown[];
  /** PM position the rules use; null until spawned. */
  pos: Vec3 | null;
  dir: Vec3;
  /** Metres above the ground. */
  height: number;
  speed: number;
  q: Quat;
  flags: number;
  /**
   * Room time of `pos`: the last report taken (or the room's own placing). A report may be as far from `pos` as the
   * fastest skater goes in the time since: counted from the last place TAKEN, not the last report, or one refused
   * report (a lag spike, a starved room clock) would refuse every report after it until the resync.
   */
  reportAt: number;
  /** The next report may jump (a spawn or a water bail put the skater somewhere new). */
  teleportOk: boolean;
  /** Room time of the first of the reports refused in a row (too far from the last place), or null. */
  refusedSince: number | null;
  /**
   * Where the room moved this player FROM at its last placing (a respawn), and until when (room time) a report from
   * there is taken for one the client sent before it read its 'spawn' (a stalled tab, a backed-up socket): ignored
   * whole, not refused, so it neither starts the resync clock nor sets the player's speed or pose. Cleared by the
   * first report the room takes; null when there is none.
   */
  movedFrom: Vec3 | null;
  movedUntil: number;
  vertex: number;
  // Health.
  alive: boolean;
  hp: number;
  respawnAt: number;
  shieldUntil: number;
  mercyUntil: number;
  lastHurt: number;
  lastHitBy: { id: string; at: number } | null;
  secondWindUsed: boolean;
  // Progress.
  score: number;
  xp: number;
  level: number;
  pendingLevels: number;
  offer: Offer | null;
  offers: number;
  upgrades: Record<string, number>;
  stats: Stats;
  kills: number;
  deaths: number;
  bestCombo: number;
  lastBankAt: number;
  bails: number;
  // Per-enemy cooldowns: enemy id to the time it may be hit again.
  ramReady: Map<number, number>;
  orbitReady: Map<number, number>;
  dirty: boolean;
  urgent: boolean;
}

interface Enemy {
  id: number;
  kind: EnemyKind;
  def: EnemyDef;
  dir: Vec3;
  hp: number;
  maxHp: number;
  vertex: number;
  slowUntil: number;
  slowFactor: number;
  stunUntil: number;
  burning: boolean;
  nextShot: number;
  /** Damage over time not yet shown as a number, and whose it is. */
  dot: number;
  dotBy: string;
}

interface Shot {
  id: number;
  from: Vec3;
  /** Where it comes down, or where it hits a building (`cut` < 1). */
  to: Vec3;
  tangent: Vec3;
  /** The whole flight's angle and seconds, from the spitter to its target. */
  angle: number;
  t0: number;
  duration: number;
  /** The share of the flight it flies: 1, or less where a building stands in its way (it splats there, hurting nobody). */
  cut: number;
}

/** Metres a lot's storey stands, about (a shot lower than a lot's roof over it hits its wall). */
const STOREY_METRES = 3;
/** Metres: closer than this an enemy goes straight at its target instead of down the field. */
const FINAL_APPROACH = 4;
/** Radians an enemy tries turning by when its way is blocked, in order. */
const TURNS = [0, 0.6, -0.6, 1.3, -1.3];
/** The walk grids' margins: a small walker's (grubs, spitters) and a large one's (brutes), a little over their radii. */
const WALK_MARGINS = [WALK.margin, 1.35];
/** Cells of walk grid work per tick: a few milliseconds (the largest planet's two grids take about 3.5 s of ticks). */
const WALK_SLICE_CELLS = 10000;

/** Which walk grid a walker of `radius` uses. */
function sizeOf(radius: number): number {
  return radius <= WALK_MARGINS[0] - 0.1 ? 0 : 1;
}
/** Metres: the largest walker's radius (where one spawns, any kind may stand). */
const LARGEST_WALKER = Math.max(...Object.values(ENEMIES).map((d) => d.radius));

interface Orb {
  id: number;
  dir: Vec3;
  value: number;
  expires: number;
  reservedFor: string;
  reservedUntil: number;
}

interface Fire {
  id: number;
  dir: Vec3;
  radius: number;
  until: number;
  dps: number;
  by: string;
}

interface Aftershock {
  at: number;
  by: string;
  dir: Vec3;
  wave: Wave;
}

/** Shown damage numbers gather damage over time until it is at least this much. */
const DOT_SHOW = 5;
/** Random tries to scatter one orb onto ground a board can get it from, before the nearest free spot is looked for. */
const ORB_TRIES = 8;
/** How far (metres) a drop's centre is looked for round a death on a lot or by a wall. */
const ORB_SEARCH = 24;
/** Reported speeds above this are clamped (no board goes this fast). */
const MAX_SPEED = 30;
/** A report may move the skater this fast (m/s) plus `TELEPORT_SLACK` metres; further is ignored for the rules. */
const MAX_TRAVEL = 40;
const TELEPORT_SLACK = 8;
/**
 * Reports refused this long in a row and the room takes the next one as where the skater is, as after a spawn. The
 * board is simulated on the client and the room cannot move it: a player the room has lost (hurt by enemies at a
 * place they left, unable to take orbs where they are) is worse than a rare unchecked jump among friends.
 */
const RESYNC_AFTER = 1;
/**
 * Room seconds, from the first report after a placing, that reports nearer the old place than the new are ignored as
 * not yet knowing of it. Bounded: a client that keeps reporting from the old place (a frozen tab) is back on the
 * ordinary rule after this (refused, then taken by the travel allowance or a resync), so the old place cannot be kept
 * alive; and never two places at once: an ignored report changes nothing, not even the speed or the pose.
 */
const STALE_AFTER_PLACING = 6;

export class Room {
  /** Seconds since the room was made: the clock every message uses. */
  time = 0;
  /** Combos refused as implausible, and messages that failed validation (for logs and tests). */
  rejectedCombos = 0;
  rejectedMessages = 0;
  /** Players taken back where their reports say after a second of refused reports (`RESYNC_AFTER`). */
  resyncs = 0;
  /** Reports ignored as sent before the client read its placing (see `Player.movedFrom`). */
  staleReports = 0;

  private readonly seed: number;
  private readonly build: (seed: number) => GameWorld;
  private readonly rng: Rng;
  private _world: GameWorld;
  /** The next round's world, built a second into the results (see `stepPhase`), or null. */
  private upcoming: GameWorld | null = null;
  private phaseName: RoundPhase = 'waiting';
  private roundIndex = 1;
  private roundSeed: number;
  private phaseEnds = Infinity;
  private roundStart = 0;
  private nextWave = 0;
  private ticks = 0;
  private nextId = 1;
  private spawnAnchor = 0;
  private readonly calm: boolean;
  private readonly log: NonNullable<RoomOptions['log']>;
  /** The debug menu's knobs (the page's own room only), or null: the rule book. */
  private readonly tuning: RoomTuning | null;
  /** The debug menu asked for a wave: it comes in whole on the next tick the walk grid allows. */
  private waveNow = false;
  private lastScores = '';
  private nextScoresAt = 0;

  private readonly players = new Map<string, Player>();
  private readonly enemies: Enemy[] = [];
  private readonly shots: Shot[] = [];
  private readonly orbs: Orb[] = [];
  private readonly fires: Fire[] = [];
  private readonly aftershocks: Aftershock[] = [];
  private outbox: Outgoing[] = [];
  private hits: HitRow[] = [];
  private arcs: ArcsMsg['a'] = [];

  constructor(options: RoomOptions) {
    this.seed = options.seed >>> 0;
    const terraform = options.terraform ?? TERRAFORM;
    this.build = options.buildWorld ?? ((seed) => buildGameWorld(seed, { terraform }));
    this.calm = options.calm ?? false;
    this.log = options.log ?? (() => {});
    this.tuning = options.tuning ?? null;
    this.rng = new Rng(mixSeed(this.seed, 0x400d));
    this.roundSeed = mixSeed(this.seed, this.roundIndex);
    this._world = this.build(this.roundSeed);
  }

  get world(): GameWorld {
    return this._world;
  }

  /**
   * The walk grids of this round's world (small walkers, large ones) and the fields to the players over them (built on
   * first need, dropped with the world).
   */
  private walkGrids: readonly WalkGrid[] = [];
  private walkFields: WalkField[] = [];
  private walkFor: GameWorld | null = null;
  /** This room's walk grids by world: the current round's and, in the results, the next one's. */
  private readonly gridCache = new Map<GameWorld, readonly WalkGrid[]>();
  /** The tick a field was last rebuilt on. */
  private walkBuiltOn = -1;

  private standable(d: Vec3, radius: number): boolean {
    return standable(this._world, d, radius);
  }

  /** A world's walk grids, this room's own (the ones of worlds no longer current or next are let go). */
  private walkGridsOf(w: GameWorld): readonly WalkGrid[] {
    let g = this.gridCache.get(w);
    if (!g) {
      for (const k of [...this.gridCache.keys()]) if (k !== this._world && k !== this.upcoming) this.gridCache.delete(k);
      this.gridCache.set(w, (g = makeWalkGrids(w)));
    }
    return g;
  }

  /**
   * Builds this world's walk grids on, a slice a tick (`WALK_SLICE_CELLS`), and in the results the next world's: no tick
   * carries the whole of a grid (a tenth of a second or more on the largest planet, a stall for everyone in the room).
   * Until they are ready the enemies keep the rule without a field: straight at you, turning when blocked, off the lots.
   */
  private prepareWalk(): void {
    // A calm room has no enemies (unless a test or tool puts some in, or the debug menu asks for a wave).
    if (this.calm && this.enemies.length === 0 && !this.waveNow) return;
    const grids = this.walkGridsOf(this._world);
    if (!grids[1].ready) grids[1].build(WALK_SLICE_CELLS);
    else if (this.upcoming && this.phaseName === 'results') {
      const next = this.walkGridsOf(this.upcoming);
      if (!next[1].ready) next[1].build(WALK_SLICE_CELLS);
    }
  }

  /**
   * The field for walkers of `size` (0 small, 1 large) to the players, up to date (null with nobody on the planet, or
   * while the grids are still being built; `now`: build them to the end first, for tests and tools).
   */
  private field(skaters: readonly Player[], size: number, now = false): WalkField | null {
    if (this.walkFor !== this._world) {
      const grids = this.walkGridsOf(this._world);
      if (now) grids[1].build();
      if (!grids[1].ready) return null;
      this.walkGrids = grids;
      this.walkFields = grids.map((g) => new WalkField(g));
      this.walkFor = this._world;
    }
    const f = this.walkFields[size];
    if (skaters.length === 0) return null;
    // One field rebuilt a tick at most (the other waits a tick): a tick never carries both.
    if ((this.walkBuiltOn !== this.ticks || f.builds === 0) && f.stale(skaters, this.time)) {
      f.build(skaters, this.time);
      this.walkBuiltOn = this.ticks;
    }
    return f;
  }

  /** Walk-grid numbers for tests and the soak: cells, the grids' build ms, the fields' builds and their last ms. */
  walkStats(): { cells: number; gridMs: number; builds: number; lastMs: number } | null {
    if (this.walkFor !== this._world || !this.walkFields.length) return null;
    return {
      cells: this.walkGrids[0].count,
      gridMs: this.walkGrids[0].ms + this.walkGrids[1].ms,
      builds: this.walkFields[0].builds + this.walkFields[1].builds,
      lastMs: this.walkFields[0].lastMs + this.walkFields[1].lastMs,
    };
  }

  /**
   * Path metres from `dir` to the nearest player as an enemy of `radius` walks, round the buildings (Infinity: no way;
   * null: nobody on the planet).
   */
  pathMetres(dir: Vec3, radius = 0.5): number | null {
    const f = this.field(this.admitted().filter((p) => p.alive && p.pos), sizeOf(radius), true);
    return f ? f.metres(dir) : null;
  }

  get phase(): RoundPhase {
    return this.phaseName;
  }

  get round(): RoundInfo {
    return {
      phase: this.phaseName,
      index: this.roundIndex,
      seed: this.roundSeed,
      attempt: this._world.spec.attempt,
      terraform: this._world.spec.terraform,
      world: this._world.fingerprint,
      label: this._world.spec.label,
      endsAt: Number.isFinite(this.phaseEnds) ? this.phaseEnds : null,
      next: this.upcoming ? nextOf(this.upcoming) : null,
    };
  }

  /** How many of each thing the room holds now. */
  counts() {
    let admitted = 0;
    for (const p of this.players.values()) if (p.admitted) admitted++;
    return {
      players: admitted,
      enemies: this.enemies.length,
      shots: this.shots.length,
      orbs: this.orbs.length,
      fires: this.fires.length,
      resyncs: this.resyncs,
      staleReports: this.staleReports,
    };
  }

  /** What a player would be sent as its private state (null for an unknown or unadmitted id). */
  privateState(id: string): PrivateState | null {
    const p = this.players.get(id);
    return p && p.admitted ? this.privateOf(p) : null;
  }

  // --- Connections ---------------------------------------------------------------------------------------------

  join(id: string): void {
    if (this.players.has(id)) return;
    this.players.set(id, this.newPlayer(id));
  }

  leave(id: string): void {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    if (!p.admitted) return;
    this.toAll({ t: 'leave', id });
    if (this.admitted().length === 0) this.emptyRoom();
  }

  receive(id: string, raw: unknown): void {
    const p = this.players.get(id);
    if (!p) return;
    const m = parseClientMessage(raw);
    if (!m) {
      this.rejectedMessages++;
      return;
    }
    if (m.t === 'hello') {
      if (p.admitted) return;
      if (m.v !== PROTOCOL_VERSION) {
        this.toOne(id, { t: 'refused', reason: `protocol ${m.v}, room speaks ${PROTOCOL_VERSION}` });
        return;
      }
      p.name = m.name;
      this.admit(p);
      return;
    }
    if (!p.admitted) return;
    switch (m.t) {
      case 's':
        this.onReport(p, m.d, m.b);
        break;
      case 'combo':
        this.onCombo(p, fromWireTricks(m.k));
        break;
      case 'bail':
        p.bails++;
        if (m.water) p.teleportOk = true;
        break;
      case 'pick':
        if (p.offer && p.offer.n === m.n && m.card < p.offer.cards.length) this.pick(p, p.offer.cards[m.card]);
        break;
      case 'ping':
        this.toOne(id, { t: 'pong', n: m.n, time: this.time });
        break;
    }
  }

  /** Everything queued since the last drain. */
  drain(): Outgoing[] {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  // --- The debug menu ------------------------------------------------------------------------------------------
  // The page calls these on its own (solo) room, between ticks. No message reaches them: a server room never runs one.

  /** Every living skater goes up a level now, cards and all, as if they had just earned it. */
  debugLevelUp(): void {
    if (this.phaseName !== 'playing') return;
    for (const p of this.admitted()) {
      if (!p.alive) continue;
      p.xp = Math.max(p.xp, xpToNext(p.level));
      this.pay(p, 0);
    }
  }

  /** A whole wave on the next tick the walk grid allows, past the aim; the next comes the usual interval after it. */
  debugWave(): void {
    if (this.phaseName !== 'playing') return;
    this.waveNow = true;
    this.nextWave = this.time;
  }

  /** Every enemy and every blob in flight gone, dropping nothing: a quiet street to try a line on. */
  debugClearEnemies(): void {
    this.enemies.length = 0;
    this.shots.length = 0;
  }

  /** Every living skater back to full health. */
  debugHeal(): void {
    for (const p of this.admitted()) {
      if (!p.alive || p.hp >= p.stats.maxHp) continue;
      p.hp = p.stats.maxHp;
      p.urgent = p.dirty = true;
    }
  }

  /** The round ends on the next tick: the results, then the next planet. */
  debugEndRound(): void {
    if (this.phaseName === 'playing') this.phaseEnds = this.time;
  }

  // --- The clock -----------------------------------------------------------------------------------------------

  tick(dt = 1 / ROUND.tickRate): void {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.25);
    this.time += dt;
    this.ticks++;
    this.stepPhase();
    this.prepareWalk();
    if (this.phaseName === 'playing') {
      this.stepPlayers(dt);
      this.stepSpawning();
      this.stepEnemies(dt);
      this.stepShots();
      this.stepFires(dt);
      this.stepAftershocks();
    } else {
      this.stepTimersOnly();
    }
    this.stepOrbs();
    this.flush();
  }

  // --- Round ---------------------------------------------------------------------------------------------------

  private stepPhase(): void {
    // A poured world takes about a second to build. Build the next one a second into the results, while everyone
    // looks at the scores (and, in the page's own room, after the results have painted), not as the countdown starts.
    if (this.phaseName === 'results' && !this.upcoming && this.time >= this.phaseEnds - ROUND.resultsSeconds + 1) {
      this.upcoming = this.build(mixSeed(this.seed, this.roundIndex + 1));
      // So the clients build theirs now too, behind the scoreboard (a late joiner reads it in `round.next`).
      this.toAll({ t: 'next', next: nextOf(this.upcoming) });
    }
    if (this.time < this.phaseEnds) return;
    if (this.phaseName === 'playing') {
      this.setPhase('results', ROUND.resultsSeconds);
      this.clearField();
      this.toAll({ t: 'phase', round: this.round, results: this.scoreRows() });
    } else if (this.phaseName === 'results') {
      this.newRound();
    } else if (this.phaseName === 'countdown') {
      this.startPlaying(true);
    }
  }

  private setPhase(phase: RoundPhase, seconds: number): void {
    this.phaseName = phase;
    this.phaseEnds = this.time + seconds;
  }

  private startPlaying(announce: boolean): void {
    this.setPhase('playing', ROUND.playSeconds);
    this.roundStart = this.time;
    this.nextWave = this.time + SPAWNING.firstWave;
    this.waveNow = false;
    for (const p of this.players.values()) p.lastBankAt = this.time;
    if (announce) this.toAll({ t: 'phase', round: this.round, results: null });
  }

  /** Results are over: a new planet, everyone back to level 1 and placed on it, a short countdown. */
  private newRound(): void {
    this.roundIndex++;
    this.roundSeed = mixSeed(this.seed, this.roundIndex);
    this._world = this.upcoming ?? this.build(this.roundSeed);
    this.upcoming = null;
    this.clearField();
    this.setPhase('countdown', ROUND.countdownSeconds);
    this.toAll({ t: 'phase', round: this.round, results: null });
    for (const p of this.admitted()) {
      this.resetProgress(p);
      this.spawn(p);
    }
  }

  private emptyRoom(): void {
    this.clearField();
    this.phaseName = 'waiting';
    this.phaseEnds = Infinity;
  }

  private clearField(): void {
    this.enemies.length = 0;
    this.shots.length = 0;
    this.orbs.length = 0;
    this.fires.length = 0;
    this.aftershocks.length = 0;
  }

  // --- Players -------------------------------------------------------------------------------------------------

  private newPlayer(id: string): Player {
    const stats = computeStats({});
    return {
      id,
      name: 'Skater',
      admitted: false,
      report: null,
      pack: [],
      pos: null,
      dir: [0, 1, 0],
      height: 0,
      speed: 0,
      q: [0, 0, 0, 1],
      flags: 0,
      reportAt: 0,
      teleportOk: true,
      refusedSince: null,
      movedFrom: null,
      movedUntil: 0,
      vertex: -1,
      alive: false,
      hp: stats.maxHp,
      respawnAt: Infinity,
      shieldUntil: 0,
      mercyUntil: 0,
      lastHurt: -Infinity,
      lastHitBy: null,
      secondWindUsed: false,
      score: 0,
      xp: 0,
      level: 1,
      pendingLevels: 0,
      offer: null,
      offers: 0,
      upgrades: {},
      stats,
      kills: 0,
      deaths: 0,
      bestCombo: 0,
      lastBankAt: this.time,
      bails: 0,
      ramReady: new Map(),
      orbitReady: new Map(),
      dirty: true,
      urgent: true,
    };
  }

  private resetProgress(p: Player): void {
    p.upgrades = {};
    p.stats = computeStats({});
    p.hp = p.stats.maxHp;
    p.score = 0;
    p.xp = 0;
    p.level = 1;
    p.pendingLevels = 0;
    p.offer = null;
    p.kills = 0;
    p.deaths = 0;
    p.bestCombo = 0;
    p.secondWindUsed = false;
    p.lastHitBy = null;
    p.lastBankAt = this.time;
    p.ramReady.clear();
    p.orbitReady.clear();
  }

  private admit(p: Player): void {
    p.admitted = true;
    if (this.phaseName === 'waiting') {
      // A lone player starts at once (the welcome carries the phase); the round runs from the first arrival.
      this.startPlaying(false);
    }
    this.spawnPlace(p);
    this.toOne(p.id, this.welcome(p));
    this.toAllBut(p.id, { t: 'join', player: this.infoOf(p) });
    this.announceSpawn(p);
  }

  private spawn(p: Player): void {
    this.spawnPlace(p);
    this.announceSpawn(p);
  }

  /** Puts a skater on a spawn point away from the fight, alive and shielded. */
  private spawnPlace(p: Player): void {
    p.movedFrom = p.pos ? [p.pos[0], p.pos[1], p.pos[2]] : null;
    p.movedUntil = Infinity;
    const avoid: Vec3[] = this.enemies.map((e) => e.dir);
    for (const o of this.players.values()) if (o !== p && o.admitted && o.alive && o.pos) avoid.push(o.dir);
    const dir = this._world.farthestSpawn(this.rng, avoid, HEALTH.respawnClear);
    p.dir = dir;
    p.pos = scale(dir, this._world.groundRadius(dir) + 0.3);
    p.height = 0.3;
    p.speed = 0;
    p.vertex = -1;
    p.alive = true;
    p.hp = p.stats.maxHp;
    p.respawnAt = Infinity;
    p.shieldUntil = this.time + HEALTH.respawnShield;
    p.mercyUntil = 0;
    p.lastHitBy = null;
    // The room put the skater here: this is its last place, as if reported now. Not a free move: a report still on
    // its way from before (where it died) would use that up, and the reports from here would then all be refused.
    p.teleportOk = false;
    p.reportAt = this.time;
    p.refusedSince = null;
    p.dirty = p.urgent = true;
  }

  private announceSpawn(p: Player): void {
    // On a poured world, along the Loop the spawn point stands on; otherwise any way (from the dice, as ever).
    const heading = this._world.spawnHeading(p.dir) ?? turnTangent(p.dir, anyTangent(p.dir), this.rng.range(0, Math.PI * 2));
    this.toAll({
      t: 'spawn',
      id: p.id,
      dir: p.dir.map(r4) as Vec3,
      heading: heading.map(r4) as Vec3,
      shield: HEALTH.respawnShield,
    });
  }

  private onReport(p: Player, d: Report, pack: unknown[]): void {
    // Sent before the client read its last placing: nearer where the room moved it from than where it put it. Ignored
    // whole. The window opens at the first report after the placing (a tab silent for 30 s and then catching up has its
    // 'spawn' a moment behind its first reports) and lasts STALE_AFTER_PLACING; a client that reads its placing reports
    // from the new place, which is taken and closes it at once.
    if (p.movedFrom && p.pos) {
      if (p.movedUntil === Infinity) p.movedUntil = this.time + STALE_AFTER_PLACING;
      const at: Vec3 = [d[0], d[1], d[2]];
      if (this.time < p.movedUntil && distance(at, p.movedFrom) < distance(at, p.pos)) {
        this.staleReports++;
        return;
      }
    }
    p.report = d;
    p.pack = pack;
    p.q = quatNormalize([d[4], d[5], d[6], d[7]]);
    p.speed = Math.min(MAX_SPEED, d[3]);
    p.flags = d[11];
    const pos: Vec3 = [d[0], d[1], d[2]];
    const R = this._world.radius;
    const r = Math.hypot(pos[0], pos[1], pos[2]);
    const since = this.time - p.reportAt;
    // Positions the rules use must be on this planet and reachable from the last one.
    if (r < 0.7 * R || r > 1.6 * R) return;
    if (p.pos && !p.teleportOk && distance(pos, p.pos) > MAX_TRAVEL * since + TELEPORT_SLACK) {
      if (p.refusedSince === null) p.refusedSince = this.time;
      if (this.time - p.refusedSince < RESYNC_AFTER) return;
      this.resyncs++;
      this.log('resync', { player: p.id, metres: Math.round(distance(pos, p.pos)), refusedFor: Math.round((this.time - p.refusedSince) * 100) / 100 });
    }
    p.refusedSince = null;
    p.teleportOk = false;
    p.movedFrom = null;
    p.reportAt = this.time;
    p.pos = pos;
    p.dir = normalize(pos);
    p.vertex = this._world.nearestVertex(p.dir, p.vertex);
    p.height = r - this._world.groundRadius(p.dir);
  }

  private onCombo(p: Player, tricks: ReturnType<typeof fromWireTricks>): void {
    if (this.phaseName !== 'playing' || !p.alive) {
      this.rejectedCombos++;
      return;
    }
    const problem = comboProblem(tricks, new Set(p.stats.tricks), this.time - p.lastBankAt);
    if (problem) {
      this.rejectedCombos++;
      return;
    }
    p.lastBankAt = this.time;
    const { total } = scoreCombo(tricks, p.stats.multGrowth);
    p.bestCombo = Math.max(p.bestCombo, total);
    this.toAll({ t: 'banked', by: p.id, total });
    this.pay(p, total);
    const wave = shockwave(total, p.stats);
    if (wave) this.fireWave(p, p.dir, wave, false);
  }

  /** Points earned: the score, and the same points (times XP gain) toward the next level. */
  private pay(p: Player, points: number): void {
    const gain = this.tuning?.gain ?? 1;
    if (gain !== 1) points = Math.round(points * gain);
    p.score += points;
    p.xp += points * p.stats.xpGain;
    while (p.xp >= xpToNext(p.level)) {
      p.xp -= xpToNext(p.level);
      p.level++;
      p.pendingLevels++;
      p.urgent = true;
    }
    p.dirty = true;
    if (!p.offer && p.pendingLevels > 0) this.offer(p);
  }

  private offer(p: Player): void {
    const cards = drawOffer(p.upgrades, this.rng, OFFER.cards);
    p.pendingLevels--;
    if (cards.length === 0) {
      // Nothing left to take: the level is still yours.
      p.pendingLevels = 0;
      return;
    }
    p.offers++;
    p.offer = { n: p.offers, cards, until: this.time + OFFER.timeout };
    p.urgent = p.dirty = true;
    this.toOne(p.id, this.offerMsg(p.offer, p));
  }

  private offerMsg(o: Offer, p: Player): OfferMsg {
    return { t: 'offer', n: o.n, cards: o.cards.map((c) => [c, (p.upgrades[c] ?? 0) + 1]), until: o.until };
  }

  private pick(p: Player, card: string): void {
    const before = p.stats.maxHp;
    p.upgrades = applyPick(p.upgrades, card);
    p.stats = computeStats(p.upgrades);
    if (p.alive && p.stats.maxHp > before) p.hp += p.stats.maxHp - before;
    p.hp = Math.min(p.hp, p.stats.maxHp);
    p.offer = null;
    p.urgent = p.dirty = true;
    this.toAll({ t: 'picked', id: p.id, card, level: p.upgrades[card] });
    if (p.pendingLevels > 0) this.offer(p);
  }

  private stepTimersOnly(): void {
    for (const p of this.admitted()) {
      if (p.offer && this.time >= p.offer.until) this.pick(p, p.offer.cards[0]);
      if (!p.alive && this.time >= p.respawnAt) this.spawn(p);
    }
  }

  private stepPlayers(dt: number): void {
    for (const p of this.admitted()) {
      if (p.offer && this.time >= p.offer.until) this.pick(p, p.offer.cards[0]);
      if (!p.alive) {
        if (this.time >= p.respawnAt) this.spawn(p);
        continue;
      }
      if (p.hp < p.stats.maxHp && this.time - p.lastHurt >= p.stats.regenDelay) {
        p.hp = Math.min(p.stats.maxHp, p.hp + p.stats.regen * dt);
        p.dirty = true;
      }
      if (!p.pos) continue;
      if (p.flags & REPORT_FLAGS.grinding) {
        const s = sparks(p.stats);
        for (const e of this.enemies) {
          if (this.near(p.dir, e.dir, s.radius + e.def.radius)) this.dotEnemy(e, s.dps * dt, p);
        }
      }
      if (p.stats.orbitBoards > 0) this.stepOrbit(p);
    }
  }

  private stepOrbit(p: Player): void {
    const boards = orbitBoardDirs(p.dir, p.q, this.time, p.stats.orbitBoards, this._world.radius);
    for (const e of this.enemies) {
      if ((p.orbitReady.get(e.id) ?? 0) > this.time) continue;
      for (const b of boards) {
        if (this.near(b, e.dir, UP.orbitHitRadius + e.def.radius)) {
          p.orbitReady.set(e.id, this.time + UP.orbitCooldown);
          this.hurtEnemy(e, p.stats.orbitDamage, p);
          break;
        }
      }
    }
  }

  /** Damage to a player. `touch`: an enemy's body, which thorns reflect. Returns what it took. */
  private hurtPlayer(p: Player, amount: number, from: { player?: Player; enemy?: Enemy; touch?: boolean }): number {
    if (!p.alive || this.time < p.shieldUntil || this.time < p.mercyUntil || p.offer || amount <= 0) return 0;
    if (this.tuning?.invulnerable) return 0;
    const dealt = afterArmour(amount, p.stats.armour);
    p.hp -= dealt;
    p.mercyUntil = this.time + HEALTH.mercy;
    p.lastHurt = this.time;
    if (from.player) p.lastHitBy = { id: from.player.id, at: this.time };
    p.dirty = true;
    let killed = false;
    if (p.hp <= 0) {
      if (p.stats.secondWind && !p.secondWindUsed) {
        p.secondWindUsed = true;
        p.hp = Math.max(1, p.stats.maxHp * UP.secondWindHp);
        p.shieldUntil = this.time + HEALTH.secondWindShield;
        p.urgent = true;
        this.toAll({ t: 'saved', id: p.id });
      } else {
        killed = true;
      }
    }
    this.hits.push([1, p.id, r2(dealt), killed ? 1 : 0, from.player?.id ?? '']);
    if (from.enemy && from.touch && p.stats.thorns > 0) this.hurtEnemy(from.enemy, amount * p.stats.thorns, p);
    if (killed) this.die(p);
    return dealt;
  }

  private die(p: Player): void {
    p.alive = false;
    p.hp = 0;
    p.deaths++;
    p.respawnAt = this.time + HEALTH.respawnSeconds;
    p.urgent = p.dirty = true;
    const at = p.pos ?? scale(p.dir, this._world.radius);
    const drop = Math.floor(p.score * HEALTH.deathDrop);
    p.score -= drop;
    this.dropOrbs(p.dir, drop, '', 0);
    let killer: Player | null = null;
    if (p.lastHitBy && this.time - p.lastHitBy.at <= HEALTH.killCredit) {
      const k = this.players.get(p.lastHitBy.id);
      if (k && k.admitted && k !== p) killer = k;
    }
    if (killer) {
      killer.kills++;
      killer.dirty = true;
      this.dropOrbs(p.dir, HEALTH.killBonus, killer.id, this.time + ORBS.reserved);
    }
    this.toAll({ t: 'death', id: p.id, by: killer?.id ?? null, at: at.map(r2) as Vec3 });
  }

  // --- Shockwaves ----------------------------------------------------------------------------------------------

  private fireWave(by: Player, at: Vec3, wave: Wave, after: boolean): void {
    this.toAll({
      t: 'wave',
      by: by.id,
      at: at.map(r4) as Vec3,
      radius: r2(wave.radius),
      damage: r2(wave.damage),
      after,
    });
    const s = by.stats;
    const killed: Enemy[] = [];
    for (const e of [...this.enemies]) {
      const d = this.dist(at, e.dir);
      if (d > wave.radius + e.def.radius) continue;
      if (s.iceSlow < 1) {
        e.slowUntil = this.time + s.iceSeconds;
        e.slowFactor = s.iceSlow;
      }
      if (this.hurtEnemy(e, waveDamageAt(wave, Math.max(0, d - e.def.radius)), by)) killed.push(e);
    }
    for (const o of this.admitted()) {
      if (o === by || !o.alive || !o.pos) continue;
      const d = this.dist(at, o.dir);
      if (d <= wave.radius) this.hurtPlayer(o, waveDamageAt(wave, d) * WAVE.playerShare, { player: by });
    }
    if (s.chainDepth > 0) for (const e of killed) this.chain(by, e.dir, wave.damage * s.chainDamage, s.chainDepth);
    if (after) return;
    if (s.fireDps > 0) {
      const f: Fire = {
        id: this.nextId++,
        dir: at,
        radius: wave.radius * UP.fireRadius,
        until: this.time + s.fireSeconds,
        dps: s.fireDps,
        by: by.id,
      };
      this.fires.push(f);
      this.toAll({ t: 'fire', f: this.fireRow(f) });
    }
    if (s.bellPull > 0) {
      const reach = wave.radius * s.bellPull;
      const taken = this.orbs.filter((o) => this.mayTake(o, by) && this.near(at, o.dir, reach));
      this.take(by, taken);
    }
    if (s.aftershock > 0) {
      this.aftershocks.push({
        at: this.time + UP.aftershockDelay,
        by: by.id,
        dir: at,
        wave: { radius: wave.radius * UP.aftershockRadius, damage: wave.damage * s.aftershock },
      });
    }
  }

  /** A wave's kill arcs to the nearest living enemy in range; each kill it makes arcs on, `depth` deep. */
  private chain(by: Player, from: Vec3, damage: number, depth: number): void {
    let at = from;
    for (let i = 0; i < depth; i++) {
      let next: Enemy | null = null;
      let best = by.stats.chainRange;
      for (const e of this.enemies) {
        const d = this.dist(at, e.dir);
        if (d <= best && d > 0.01) {
          best = d;
          next = e;
        }
      }
      if (!next) return;
      this.arcs.push([...at.map(r4), ...next.dir.map(r4)] as ArcsMsg['a'][number]);
      at = next.dir;
      if (!this.hurtEnemy(next, damage, by)) return;
    }
  }

  private stepAftershocks(): void {
    for (let i = this.aftershocks.length - 1; i >= 0; i--) {
      const a = this.aftershocks[i];
      if (this.time < a.at) continue;
      this.aftershocks.splice(i, 1);
      const by = this.players.get(a.by);
      if (by && by.admitted) this.fireWave(by, a.dir, a.wave, true);
    }
  }

  private stepFires(dt: number): void {
    for (const e of this.enemies) e.burning = false;
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      if (this.time >= f.until) {
        this.fires.splice(i, 1);
        continue;
      }
      const by = this.players.get(f.by) ?? null;
      for (const e of [...this.enemies]) {
        if (!this.near(f.dir, e.dir, f.radius + e.def.radius)) continue;
        e.burning = true;
        this.dotEnemy(e, f.dps * dt, by);
      }
    }
  }

  // --- Enemies -------------------------------------------------------------------------------------------------

  /** Damage to an enemy; true when it killed it. A hit under the kind's shrug-off does nothing. */
  private hurtEnemy(e: Enemy, amount: number, by: Player | null): boolean {
    if (amount < e.def.shrugOff || amount <= 0 || e.hp <= 0) return false;
    e.hp -= amount;
    const killed = e.hp <= 0;
    this.hits.push([0, e.id, r2(amount), killed ? 1 : 0, by?.id ?? '']);
    if (killed) this.killEnemy(e, by);
    return killed;
  }

  /** Damage over time (sparks, spikes, fire): applied now, shown once it adds up. */
  private dotEnemy(e: Enemy, amount: number, by: Player | null): void {
    if (e.hp <= 0 || amount <= 0) return;
    e.hp -= amount;
    e.dot += amount;
    if (by) e.dotBy = by.id;
    const killed = e.hp <= 0;
    if (killed || e.dot >= DOT_SHOW) {
      this.hits.push([0, e.id, r2(e.dot), killed ? 1 : 0, e.dotBy]);
      e.dot = 0;
    }
    if (killed) this.killEnemy(e, by ?? this.players.get(e.dotBy) ?? null);
  }

  private killEnemy(e: Enemy, by: Player | null): void {
    const i = this.enemies.indexOf(e);
    if (i >= 0) this.enemies.splice(i, 1);
    if (by) {
      by.kills++;
      by.dirty = true;
    }
    this.dropOrbs(e.dir, e.def.drop, '', 0);
  }

  private stepSpawning(): void {
    if ((this.calm && !this.waveNow) || this.time < this.nextWave) return;
    // The first wave waits for the walk grids (a few seconds of slices at a round's start): every enemy comes in where
    // it can reach someone.
    const grid = this.walkGridsOf(this._world)[1];
    if (!grid.ready) return;
    this.nextWave = this.time + SPAWNING.interval;
    // A wave the debug menu asked for comes in whole, past the aim.
    const forced = this.waveNow;
    this.waveNow = false;
    const skaters = this.admitted().filter((p) => p.alive && p.pos);
    if (skaters.length === 0) return;
    const minute = (this.time - this.roundStart) / 60;
    const players = this.admitted().length;
    // The debug menu's enemies × scales the aim, and above 1 the waves too, so the room gets there.
    const k = this.tuning?.enemies ?? 1;
    const size = k > 1 ? Math.ceil(waveSize(players) * k) : waveSize(players);
    const want = forced ? size : Math.min(Math.round(enemyTarget(minute, players) * k) - this.enemies.length, size);
    const mix = enemyMix(minute);
    const kinds = ENEMY_KINDS.filter((k) => mix[k] > 0);
    const total = kinds.reduce((s, k) => s + mix[k], 0);
    const R = this._world.radius;
    const dirs = skaters.map((p) => p.dir);
    const field = this.field(skaters, 1);
    // Where any walker can stand (off the lots by the largest one's radius) and walk the town: on the walk grid's largest
    // part, or wherever the field reaches someone. Not in a closed yard, and never hanging on where a skater stands (a
    // skater no walker can get near still gets their waves).
    const ok = (d: Vec3) =>
      this.standable(d, LARGEST_WALKER) &&
      (grid.reaches(d) || (field !== null && field.metres(d) < Infinity)) &&
      this.minDist(d, dirs) >= SPAWNING.outOfSight;
    for (let i = 0; i < want; i++) {
      const anchor = skaters[this.spawnAnchor++ % skaters.length];
      let at: Vec3 | null = null;
      for (let tries = 0; tries < 12 && !at; tries++) {
        const t = turnTangent(anchor.dir, anyTangent(anchor.dir), this.rng.range(0, Math.PI * 2));
        const d = moveAlong(anchor.dir, t, this.rng.range(SPAWNING.ringMin, SPAWNING.ringMax) / R);
        if (ok(d)) at = d;
      }
      if (!at) {
        const d = this._world.randomDrySpot(this.rng, dirs, SPAWNING.outOfSight);
        if (ok(d)) at = d;
      }
      // Never spawn in view: a planet too crowded to hide one simply gets fewer.
      if (!at) continue;
      let r = this.rng.next() * total;
      let kind = kinds[0];
      for (const k of kinds) {
        kind = k;
        r -= mix[k];
        if (r < 0) break;
      }
      const def = ENEMIES[kind];
      const hp = def.hp * hpScale(minute, players);
      this.enemies.push({
        id: this.nextId++,
        kind,
        def,
        dir: at,
        hp,
        maxHp: hp,
        vertex: this._world.nearestVertex(at),
        slowUntil: 0,
        slowFactor: 1,
        stunUntil: 0,
        burning: false,
        nextShot: this.time + SPITTER.shotEvery,
        dot: 0,
        dotBy: '',
      });
    }
  }

  private stepEnemies(dt: number): void {
    const R = this._world.radius;
    const skaters = this.admitted().filter((p) => p.alive && p.pos);
    const small = this.enemies.length ? this.field(skaters, 0) : null;
    const large = this.enemies.length ? this.field(skaters, 1) : null;
    for (const e of [...this.enemies]) {
      if (e.hp <= 0) continue;
      let target: Player | null = null;
      let best = Infinity;
      for (const p of skaters) {
        const c = chord2(e.dir, p.dir);
        if (c < best) {
          best = c;
          target = p;
        }
      }
      const near = 2 * R * Math.asin(Math.min(1, Math.sqrt(best) / 2));
      const stunned = this.time < e.stunUntil;
      if (target && !stunned) this.moveEnemy(e, target, near, dt, R, sizeOf(e.def.radius) === 0 ? small : large);
      if (target && e.kind === 'spitter' && !stunned && this.time >= e.nextShot && near <= SPITTER.range) {
        e.nextShot = this.time + SPITTER.shotEvery;
        this.spit(e, target, near);
      }
      // Touching skaters: a fast one rams it, a slow one gets hurt; spiked wheels cut either way.
      for (const p of skaters) {
        if (p.height > CONTACT.reach) continue;
        if (!this.near(e.dir, p.dir, e.def.radius + CONTACT.skaterRadius)) continue;
        if (p.stats.spikesDps > 0) this.dotEnemy(e, p.stats.spikesDps * dt, p);
        if (e.hp <= 0) break;
        if (p.speed > RAM.minSpeed) {
          this.ram(p, e);
          if (e.hp <= 0) break;
        } else if (!stunned) {
          this.hurtPlayer(p, e.def.touch * (this.tuning?.enemyDamage ?? 1), { enemy: e, touch: true });
          if (e.hp <= 0) break;
        }
      }
    }
  }

  private moveEnemy(e: Enemy, target: Player, near: number, dt: number, R: number, field: WalkField | null): void {
    const straight = tangentToward(e.dir, target.dir);
    if (!straight) return;
    // The way round the buildings: down the field to the nearest player; the last few metres straight at them.
    const path = field ? field.metres(e.dir) : Infinity;
    let toward: Vec3 | null = straight;
    if (field && near > FINAL_APPROACH && path < Infinity) toward = field.downhill(e.dir) ?? straight;
    if (e.kind === 'spitter') {
      // It keeps its distance by the streets: it comes on while the way to you is long, and backs off only when close.
      const way = path < Infinity ? path : near;
      if (near < SPITTER.keepAway - SPITTER.band) toward = scale(straight, -1) as Vec3;
      else if (way <= SPITTER.keepAway + SPITTER.band) toward = null;
    }
    // Give way to neighbours so a swarm spreads out instead of stacking.
    let push: Vec3 = [0, 0, 0];
    const space = SPAWNING.personalSpace / R;
    for (const o of this.enemies) {
      if (o === e) continue;
      const room = (e.def.radius + o.def.radius) * space;
      const c = chord2(e.dir, o.dir);
      if (c >= room * room) continue;
      const d = Math.sqrt(c);
      const away = tangentToward(o.dir, e.dir) ?? anyTangent(e.dir);
      push = add(push, scale(away, (room - d) / room));
    }
    let want: Vec3 = toward ? add(toward, scale(push, 1.5)) : scale(push, 1.5);
    const l = Math.hypot(want[0], want[1], want[2]);
    if (l < 1e-6) return;
    want = scale(want, 1 / l) as Vec3;
    // Project onto the tangent plane (the push was summed from tangents at nearby points).
    const along = tangentToward(e.dir, add(e.dir, want));
    if (!along) return;
    const slow = this.time < e.slowUntil ? e.slowFactor : 1;
    const step = (e.def.speed * slow * (this.tuning?.enemySpeed ?? 1) * dt) / R;
    for (const turn of TURNS) {
      const t = turn === 0 ? along : turnTangent(e.dir, along, turn);
      if (this.stepEnemy(e, t, step)) return;
    }
    // Pressed against a wall with every turn blocked: back to the middle of its cell, which the field keeps clear.
    const back = field?.toCentre(e.dir);
    if (back) this.stepEnemy(e, back, step);
  }

  /** One step along `t` if it lands where the enemy may stand: dry ground or poured concrete, its own radius off every lot. */
  private stepEnemy(e: Enemy, t: Vec3, step: number): boolean {
    const next = moveAlong(e.dir, t, step);
    if (!this.standable(next, e.def.radius)) return false;
    e.dir = next;
    e.vertex = this._world.nearestVertex(next, e.vertex);
    return true;
  }

  private ram(p: Player, e: Enemy): void {
    if ((p.ramReady.get(e.id) ?? 0) > this.time) return;
    p.ramReady.set(e.id, this.time + RAM.cooldown);
    if (p.stats.ramStun > 0) e.stunUntil = this.time + p.stats.ramStun;
    const away = tangentToward(p.dir, e.dir) ?? anyTangent(p.dir);
    const knocked = moveAlong(e.dir, away, RAM.knockback / this._world.radius);
    // Knocked back only onto ground it may stand on: never onto a lot (into a wall) or into the sea.
    if (this.standable(knocked, e.def.radius)) {
      e.dir = knocked;
      e.vertex = this._world.nearestVertex(knocked, e.vertex);
    }
    this.hurtEnemy(e, RAM.damage * p.stats.ramFactor, p);
  }

  private spit(e: Enemy, target: Player, near: number): void {
    const t = tangentToward(e.dir, target.dir);
    if (!t) return;
    const R = this._world.radius;
    // Along its arc every half metre: the first lot it passes lower than the roof of stops it there.
    let cut = 1;
    let to = target.dir;
    for (let m = 0.5; m < near; m += 0.5) {
      const k = m / near;
      const d = moveAlong(e.dir, t, m / R);
      const lot = this._world.lotAt(d, 0);
      if (lot && 4 * SPITTER.shotArc * k * (1 - k) < lot.storeys * STOREY_METRES) {
        cut = k;
        to = d;
        break;
      }
    }
    this.shots.push({
      id: this.nextId++,
      from: e.dir,
      to,
      tangent: t,
      angle: near / R,
      t0: this.time,
      duration: Math.max(0.3, near / SPITTER.shotSpeed),
      cut,
    });
  }

  private stepShots(): void {
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i];
      if (this.time - s.t0 < s.duration * s.cut) continue;
      this.shots.splice(i, 1);
      if (s.cut < 1) continue; // it splats on a wall
      const damage = SPITTER.shotDamage * (this.tuning?.enemyDamage ?? 1);
      for (const p of this.admitted()) {
        if (!p.alive || !p.pos || p.height > CONTACT.reach + 1) continue;
        if (this.near(s.to, p.dir, SPITTER.shotRadius)) this.hurtPlayer(p, damage, {});
      }
    }
  }

  // --- Orbs ----------------------------------------------------------------------------------------------------

  private dropOrbs(at: Vec3, amount: number, reservedFor: string, reservedUntil: number): void {
    const values = splitOrbs(amount);
    if (values.length === 0) return;
    const rows: OrbRow[] = [];
    const R = this._world.radius;
    const from = this.orbAnchor(at);
    const t0 = anyTangent(from);
    const placed: Vec3[] = [];
    for (const value of values) {
      let dir: Vec3 | null = values.length > 1 ? null : from;
      // Scattered (a heap on one point reads as one orb), each on ground a board can get it from, apart from the
      // others.
      for (let k = 0; !dir && k < ORB_TRIES; k++) {
        const t = turnTangent(from, t0, this.rng.range(0, Math.PI * 2));
        const d = moveAlong(from, t, this.rng.range(0.3, ORBS.scatter) / R);
        if (this.orbGround(d) && this.apart(d, placed)) dir = d;
      }
      // Where that ground is narrow (an alley between lots, a pavement by the quay): the nearest free spot of it, out
      // to twice the scatter, so the orbs still lie apart.
      const turn = this.rng.range(0, Math.PI * 2);
      for (let m = 0.3; !dir && m <= 2 * ORBS.scatter; m += 0.3) {
        for (let k = 0; !dir && k < 12; k++) {
          const d = moveAlong(from, turnTangent(from, t0, turn + (k * Math.PI) / 6), m / R);
          if (this.orbGround(d) && this.apart(d, placed)) dir = d;
        }
      }
      dir ??= from;
      placed.push(dir);
      const o: Orb = { id: this.nextId++, dir, value, expires: this.time + ORBS.lifetime, reservedFor, reservedUntil };
      this.orbs.push(o);
      rows.push(this.orbRow(o));
    }
    this.toAll({ t: 'orbs', o: rows });
    if (this.orbs.length > ORBS.maxOnGround) {
      const gone = this.orbs.splice(0, this.orbs.length - ORBS.maxOnGround);
      this.toAll({ t: 'took', ids: gone.map((o) => o.id), by: '', value: 0 });
    }
  }

  /** Is `d` at least ORBS.apart metres from each of `placed`? */
  private apart(d: Vec3, placed: readonly Vec3[]): boolean {
    const R = this._world.radius;
    for (const p of placed) if (chord2(p, d) * R * R < ORBS.apart * ORBS.apart) return false;
    return true;
  }

  /**
   * Where a board can get an orb: ground a board rides (the world's `walkable`: dry main landmass or poured, never a
   * lot) and ORBS.lotClear metres clear of every lot, so an orb never lies in a wall or a building's doorway.
   */
  private orbGround(d: Vec3): boolean {
    return this._world.walkable(d) && !this._world.lotAt(d, ORBS.lotClear);
  }

  /**
   * Ground an orb may lie on with room round it for a drop to scatter: at least half of six points half the scatter
   * out are such ground too (the first such point by a wall can be a sliver between two lots' margins).
   */
  private roomy(d: Vec3): boolean {
    if (!this.orbGround(d)) return false;
    const R = this._world.radius;
    const t0 = anyTangent(d);
    let ok = 0;
    for (let k = 0; k < 6 && ok < 3; k++) if (this.orbGround(moveAlong(d, turnTangent(d, t0, (k * Math.PI) / 3), ORBS.scatter / 2 / R))) ok++;
    return ok >= 3;
  }

  /**
   * Where a drop at `at` is scattered round: `at` itself when it is `roomy`; for a death in or over the sea (or
   * on an island) the shore a rider who rides in there is put back on; else (by a wall, on a lot) the nearest roomy
   * ground, in rings out to ORB_SEARCH metres; failing all of that the nearest spawn point (always sound).
   */
  private orbAnchor(at: Vec3): Vec3 {
    const w = this._world;
    if (this.roomy(at)) return at;
    let from = at;
    if (!w.lotAt(at, ORBS.lotClear) && !w.walkable(at)) {
      from = w.nearestShore(at).dir;
      if (this.roomy(from)) return from;
    }
    const R = w.radius;
    const t0 = anyTangent(from);
    for (let m = 0.5; m <= ORB_SEARCH; m += m < 4 ? 0.5 : 1) {
      const n = Math.max(8, Math.ceil((2 * Math.PI * m) / 0.75));
      for (let k = 0; k < n; k++) {
        const d = moveAlong(from, turnTangent(from, t0, (2 * Math.PI * k) / n), m / R);
        if (this.roomy(d)) return d;
      }
    }
    let best = w.spawnPoints[0];
    for (const s of w.spawnPoints) if (chord2(s, at) < chord2(best, at)) best = s;
    return best;
  }

  private mayTake(o: Orb, p: Player): boolean {
    return !o.reservedFor || o.reservedFor === p.id || this.time >= o.reservedUntil;
  }

  private take(p: Player, taken: Orb[]): void {
    if (taken.length === 0) return;
    let value = 0;
    for (const o of taken) {
      value += o.value;
      this.orbs.splice(this.orbs.indexOf(o), 1);
    }
    this.toAll({ t: 'took', ids: taken.map((o) => o.id), by: p.id, value });
    this.pay(p, value);
  }

  private stepOrbs(): void {
    const expired = this.orbs.filter((o) => this.time >= o.expires);
    if (expired.length) {
      for (const o of expired) this.orbs.splice(this.orbs.indexOf(o), 1);
      this.toAll({ t: 'took', ids: expired.map((o) => o.id), by: '', value: 0 });
    }
    if (this.phaseName !== 'playing') return;
    for (const p of this.admitted()) {
      if (!p.alive || !p.pos) continue;
      const reach = p.stats.magnetRadius * (this.tuning?.magnet ?? 1);
      this.take(p, this.orbs.filter((o) => this.mayTake(o, p) && this.near(p.dir, o.dir, reach)));
    }
  }

  // --- Messages ------------------------------------------------------------------------------------------------

  private flush(): void {
    if (this.hits.length) {
      this.toAll({ t: 'hits', h: this.hits });
      this.hits = [];
    }
    if (this.arcs.length) {
      this.toAll({ t: 'arcs', a: this.arcs });
      this.arcs = [];
    }
    if (this.ticks % ROUND.snapshotEvery === 0) this.toAll(this.snapshot());
    const regular = this.ticks % ROUND.privateEvery === 0;
    for (const p of this.admitted()) {
      if (p.urgent || (p.dirty && regular)) {
        this.toOne(p.id, { t: 'me', me: this.privateOf(p) });
        p.urgent = p.dirty = false;
      }
    }
    if (this.time >= this.nextScoresAt) {
      this.nextScoresAt = this.time + ROUND.scoreboardEvery;
      const rows = this.scoreRows();
      const key = JSON.stringify(rows);
      if (key !== this.lastScores) {
        this.lastScores = key;
        this.toAll({ t: 'scores', rows });
      }
    }
  }

  private snapshot(): SnapshotMsg {
    const p: PlayerRow[] = [];
    for (const o of this.admitted()) {
      if (!o.report) continue;
      let status = 0;
      if (o.alive) status |= PLAYER_STATUS.alive;
      if (this.time < o.shieldUntil) status |= PLAYER_STATUS.shielded;
      if (o.offer) status |= PLAYER_STATUS.choosing;
      if (this.time < o.mercyUntil) status |= PLAYER_STATUS.mercy;
      status |= statusCards(o.stats.orbitBoards, o.upgrades['a-sparkler'] ?? 0);
      p.push([o.id, status, r2(o.hp / o.stats.maxHp), o.level, o.report, o.pack]);
    }
    const e: EnemyRow[] = this.enemies.map((x) => {
      let status = 0;
      if (this.time < x.slowUntil) status |= ENEMY_STATUS.slowed;
      if (this.time < x.stunUntil) status |= ENEMY_STATUS.stunned;
      if (x.burning) status |= ENEMY_STATUS.burning;
      return [x.id, ENEMY_KINDS.indexOf(x.kind), r4(x.dir[0]), r4(x.dir[1]), r4(x.dir[2]), r2(Math.max(0, x.hp) / x.maxHp), status];
    });
    const s: ShotRow[] = this.shots.map((x) => {
      const k = Math.min(x.cut, (this.time - x.t0) / x.duration);
      const d = moveAlong(x.from, x.tangent, x.angle * k);
      return [x.id, r4(d[0]), r4(d[1]), r4(d[2]), r2(4 * SPITTER.shotArc * k * (1 - k))];
    });
    return { t: 'snap', time: this.time, p, e, s };
  }

  private welcome(p: Player): WelcomeMsg {
    return {
      t: 'welcome',
      v: PROTOCOL_VERSION,
      you: p.id,
      time: this.time,
      round: this.round,
      players: this.admitted().map((o) => this.infoOf(o)),
      snap: this.snapshot(),
      orbs: this.orbs.map((o) => this.orbRow(o)),
      fires: this.fires.map((f) => this.fireRow(f)),
      me: this.privateOf(p),
      scores: this.scoreRows(),
      offer: p.offer ? this.offerMsg(p.offer, p) : null,
    };
  }

  private infoOf(p: Player): PlayerInfo {
    return { id: p.id, name: p.name, level: p.level, score: Math.round(p.score), alive: p.alive, board: p.stats.board };
  }

  private privateOf(p: Player): PrivateState {
    return {
      alive: p.alive,
      hp: r2(Math.max(0, p.hp)),
      maxHp: p.stats.maxHp,
      score: Math.round(p.score),
      level: p.level,
      xp: Math.floor(p.xp),
      xpNext: xpToNext(p.level),
      shield: r2(Math.max(0, p.shieldUntil - this.time, p.offer ? p.offer.until - this.time : 0)),
      respawnIn: p.alive ? 0 : r2(Math.max(0, p.respawnAt - this.time)),
      upgrades: Object.entries(p.upgrades),
      stats: p.stats,
      secondWindUsed: p.secondWindUsed,
      kills: p.kills,
      deaths: p.deaths,
      bestCombo: p.bestCombo,
    };
  }

  private orbRow(o: Orb): OrbRow {
    return [o.id, r4(o.dir[0]), r4(o.dir[1]), r4(o.dir[2]), o.value, o.expires, o.reservedFor, o.reservedUntil];
  }

  private fireRow(f: Fire): FireRow {
    return [f.id, r4(f.dir[0]), r4(f.dir[1]), r4(f.dir[2]), r2(f.radius), f.until, f.by];
  }

  private scoreRows(): ScoreRow[] {
    return this.admitted()
      .map((p): ScoreRow => [p.id, p.name, Math.round(p.score), p.level, p.kills, p.deaths, p.bestCombo])
      .sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0]));
  }

  private admitted(): Player[] {
    const out: Player[] = [];
    for (const p of this.players.values()) if (p.admitted) out.push(p);
    return out;
  }

  private toAll(msg: ServerMessage): void {
    const to = this.admitted().map((p) => p.id);
    if (to.length) this.outbox.push({ to, msg });
  }

  private toAllBut(id: string, msg: ServerMessage): void {
    const to = this.admitted()
      .map((p) => p.id)
      .filter((x) => x !== id);
    if (to.length) this.outbox.push({ to, msg });
  }

  private toOne(id: string, msg: ServerMessage): void {
    this.outbox.push({ to: [id], msg });
  }

  /** Metres along the ground between two unit directions. */
  private dist(a: Vec3, b: Vec3): number {
    return arcMetres(a, b, this._world.radius);
  }

  /**
   * Are two unit directions within `metres` along the ground? Compared as a chord, which is within 0.2 % of the arc
   * at these ranges and keeps trigonometry out of the per-tick loops.
   */
  private near(a: Vec3, b: Vec3, metres: number): boolean {
    const k = metres / this._world.radius;
    return chord2(a, b) <= k * k;
  }

  private minDist(d: Vec3, dirs: readonly Vec3[]): number {
    let m = Infinity;
    for (const x of dirs) m = Math.min(m, this.dist(d, x));
    return m;
  }
}

/** Squared straight-line distance between two unit directions. */
/**
 * Where an enemy of `radius` may stand: the world's one rule for walkers (`walkable`: dry, reachable, never on a lot),
 * and no lot within its radius either.
 */
function standable(w: GameWorld, d: Vec3, radius: number): boolean {
  return w.walkable(d) && (radius <= 0 || !w.lotAt(d, radius));
}

/**
 * A world's two walk grids, made empty (`build` fills them, in slices). Each room makes its own, even for a world it
 * shares (the tests' cache): how far a grid is built is part of the room's state, so the same inputs play the same.
 */
function makeWalkGrids(w: GameWorld): readonly WalkGrid[] {
  {
    const world: WalkWorld = { radius: w.radius, standable: (d) => standable(w, d, 0), lotAt: (d, m) => w.lotAt(d, m) };
    // The large one builds the small one, its base, first.
    const small = new WalkGrid(world, WALK_MARGINS[0]);
    return [small, new WalkGrid(world, WALK_MARGINS[1], small)];
  }
}

function chord2(a: Vec3, b: Vec3): number {
  const x = a[0] - b[0];
  const y = a[1] - b[1];
  const z = a[2] - b[2];
  return x * x + y * y + z * z;
}

/** What the wire says of a world a round will be played on. */
function nextOf(w: GameWorld): NextWorld {
  return { seed: w.spec.seed, attempt: w.spec.attempt, terraform: w.spec.terraform, world: w.fingerprint };
}
