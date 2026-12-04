/**
 * Every message between a client and its room. JSON on the wire; the frequent ones are compact arrays. Positions
 * follow "Frames": players as planet metres (PM), things on the ground as unit directions from the planet's centre.
 * Times are the room's clock in seconds (`time` in snapshots).
 *
 * `parseClientMessage` is the only way a client's message reaches the room: it turns untrusted input into a typed
 * message or null.
 */
import type { Vec3 } from './math';
import type { RoundPhase, Stats } from './rules';

/**
 * A mismatch is refused at `hello`. 2: `RoundInfo` says whether the world is poured and its fingerprint, and names
 * the next round's world once the room has built it (`next`, and the `next` message during the results). 3: a grind
 * lasts 12 s at most (GRIND_MAX_SECONDS) and the room refuses a combo holding a longer one, so a page with the older
 * rule is turned away at `hello` instead of losing its combos. 4: the poured ground at the mouths of lanes and links
 * changed (their levels there, which a world's fingerprint does not hash), so a page with the older ground is turned
 * away at `hello` instead of riding ground the room does not have.
 */
export const PROTOCOL_VERSION = 4;

/** What a game server answers as `game` on `/health`, so a client can tell it from anything else on the origin. */
export const GAME_ID = 'shred-planet';

export const NAME_MAX = 20;

// --- Client to room ----------------------------------------------------------------------------------------------

/** Bits of a report's flags. */
export const REPORT_FLAGS = { grounded: 1, airborne: 2, grinding: 4, bailed: 8 } as const;

/**
 * A skater's state, 15 times a second: position in PM, speed (m/s), the flat frame (q, c) and flags.
 * [px, py, pz, speed, qx, qy, qz, qw, cx, cy, cz, flags]
 */
export type Report = [number, number, number, number, number, number, number, number, number, number, number, number];
export const REPORT_LENGTH = 12;

/** A trick in a banked combo: [id, spin degrees, grind seconds, air metres]. */
export type WireTrick = [string, number, number, number];

export interface HelloMsg {
  t: 'hello';
  v: number;
  name: string;
}

/** The skater's report and its board pack (`packBoard` from mirror.js), relayed to the others as it is. */
export interface StateMsg {
  t: 's';
  d: Report;
  b: unknown[];
}

/** A combo the client banked: the room rescores it with `scoreCombo` and sets off the wave. */
export interface ComboMsg {
  t: 'combo';
  k: WireTrick[];
}

export interface BailMsg {
  t: 'bail';
  /** Rode into the sea (the client puts itself back on `nearestShore`). */
  water: boolean;
}

/** A level-up choice: which offer (its `n`) and which card (0..2). */
export interface PickMsg {
  t: 'pick';
  n: number;
  card: number;
}

export interface PingMsg {
  t: 'ping';
  n: number;
}

export type ClientMessage = HelloMsg | StateMsg | ComboMsg | BailMsg | PickMsg | PingMsg;

// --- Room to client ----------------------------------------------------------------------------------------------

export interface RoundInfo {
  phase: RoundPhase;
  /** Rounds played in this room so far, counting this one. */
  index: number;
  /** The world: `buildGameWorld(seed)` (the attempt says which re-roll it landed on, so a client may skip ahead). */
  seed: number;
  attempt: number;
  /** The world is poured (`worldSpec(seed, attempt, terraform)`): the room says, whatever the page's own switch. */
  terraform: boolean;
  /** The room's world's `fingerprint`: a client that built a different planet from the same spec can tell. */
  world: number;
  label: string;
  /** Room time the phase ends (Infinity is sent as null while waiting). */
  endsAt: number | null;
  /** The next round's world, once the room has built it (a second into the results), else null. */
  next: NextWorld | null;
}

/** A world a round will be played on: what a client needs to build it ahead, and to check it built the same. */
export interface NextWorld {
  seed: number;
  attempt: number;
  terraform: boolean;
  /** Its `fingerprint`. */
  world: number;
}

export interface PlayerInfo {
  id: string;
  name: string;
  level: number;
  score: number;
  alive: boolean;
  /** The board card the player rides (for drawing), or null. */
  board: string | null;
}

/** Bits of a snapshot's player status. */
export const PLAYER_STATUS = { alive: 1, shielded: 2, choosing: 4, mercy: 8 } as const;
/**
 * The status also carries the two cards that are drawn on a player all the time, as state: a late joiner never saw
 * their `picked`. Orbit boards (0..7; the card goes to 4) sit in bits 4-6, the Sparkler Rails level (0..3) in bits
 * 7-8.
 */
export const statusCards = (orbitBoards: number, sparkler: number): number =>
  (Math.max(0, Math.min(7, Math.floor(orbitBoards))) << 4) | (Math.max(0, Math.min(3, Math.floor(sparkler))) << 7);
export const statusOrbitBoards = (status: number): number => (status >> 4) & 7;
export const statusSparkler = (status: number): number => (status >> 7) & 3;
/** [id, status, hp share 0..1, level, report, board pack] */
export type PlayerRow = [string, number, number, number, Report, unknown[]];

/** Bits of a snapshot's enemy status. */
export const ENEMY_STATUS = { slowed: 1, stunned: 2, burning: 4 } as const;
/** [id, kind index (ENEMY_KINDS), dx, dy, dz, hp share 0..1, status] */
export type EnemyRow = [number, number, number, number, number, number, number];

/** A spitter's blob: [id, dx, dy, dz, height above the ground in metres]. */
export type ShotRow = [number, number, number, number, number];

/** [id, dx, dy, dz, value, expires at, reserved for ('' for anyone), reserved until] */
export type OrbRow = [number, number, number, number, number, number, string, number];

/** Burning ground from a fire deck: [id, dx, dy, dz, radius m, until, by] */
export type FireRow = [number, number, number, number, number, number, string];

/** [id, name, score, level, kills, deaths, best combo] */
export type ScoreRow = [string, string, number, number, number, number, number];

/** What only its player sees. */
export interface PrivateState {
  alive: boolean;
  hp: number;
  maxHp: number;
  score: number;
  level: number;
  /** XP into the current level, and what the level costs. */
  xp: number;
  xpNext: number;
  /** Seconds of shield left (respawn, choosing a card, second wind). */
  shield: number;
  /** Seconds to respawn while dead. */
  respawnIn: number;
  upgrades: Array<[string, number]>;
  stats: Stats;
  secondWindUsed: boolean;
  kills: number;
  deaths: number;
  bestCombo: number;
}

export interface WelcomeMsg {
  t: 'welcome';
  v: number;
  you: string;
  time: number;
  round: RoundInfo;
  players: PlayerInfo[];
  snap: SnapshotMsg;
  orbs: OrbRow[];
  fires: FireRow[];
  me: PrivateState;
  scores: ScoreRow[];
  /** An open level-up offer (after a reconnect mid-choice), or null. */
  offer: OfferMsg | null;
}

export interface JoinMsg {
  t: 'join';
  player: PlayerInfo;
}

export interface LeaveMsg {
  t: 'leave';
  id: string;
}

export interface SnapshotMsg {
  t: 'snap';
  time: number;
  p: PlayerRow[];
  e: EnemyRow[];
  s: ShotRow[];
}

export interface MeMsg {
  t: 'me';
  me: PrivateState;
}

/** A combo the room accepted, with what it paid. */
export interface BankedMsg {
  t: 'banked';
  by: string;
  total: number;
}

/** A shockwave going off (`after`: an aftershock). */
export interface WaveMsg {
  t: 'wave';
  by: string;
  at: Vec3;
  radius: number;
  damage: number;
  after: boolean;
}

/** One tick's damage, for damage numbers: [0, enemy id, amount, killed, by] or [1, player id, amount, killed, by]. */
export type HitRow = [0, number, number, 0 | 1, string] | [1, string, number, 0 | 1, string];

export interface HitsMsg {
  t: 'hits';
  h: HitRow[];
}

/** Chain lightning between enemies: each [from dx, dy, dz, to dx, dy, dz]. */
export interface ArcsMsg {
  t: 'arcs';
  a: Array<[number, number, number, number, number, number]>;
}

export interface OrbsMsg {
  t: 'orbs';
  o: OrbRow[];
}

/** Orbs gone: taken by `by`, or expired when `by` is ''. */
export interface TookMsg {
  t: 'took';
  ids: number[];
  by: string;
  /** Points paid to `by`. */
  value: number;
}

export interface FireMsg {
  t: 'fire';
  f: FireRow;
}

export interface DeathMsg {
  t: 'death';
  id: string;
  /** The player who landed the last hit within the kill credit window, or null. */
  by: string | null;
  /** Where the skater fell, PM. */
  at: Vec3;
}

/** Second Wind saved a player from a killing blow. */
export interface SavedMsg {
  t: 'saved';
  id: string;
}

/** Place the skater here: `spawnFrame(dir, heading, R)`. */
export interface SpawnMsg {
  t: 'spawn';
  id: string;
  dir: Vec3;
  heading: Vec3;
  shield: number;
}

/** Three cards to choose from (private): [card id, the level it would be]. */
export interface OfferMsg {
  t: 'offer';
  n: number;
  cards: Array<[string, number]>;
  until: number;
}

export interface PickedMsg {
  t: 'picked';
  id: string;
  card: string;
  level: number;
}

export interface PhaseMsg {
  t: 'phase';
  round: RoundInfo;
  /** The final scoreboard, when the phase is `results`. */
  results: ScoreRow[] | null;
}

/** The next round's world is built (during the results): a client can build its own behind the scoreboard. */
export interface NextMsg {
  t: 'next';
  next: NextWorld;
}

export interface ScoresMsg {
  t: 'scores';
  rows: ScoreRow[];
}

export interface PongMsg {
  t: 'pong';
  n: number;
  time: number;
}

/** The room will not have this client (a protocol mismatch); the transport should close it. */
export interface RefusedMsg {
  t: 'refused';
  reason: string;
}

export type ServerMessage =
  | WelcomeMsg
  | JoinMsg
  | LeaveMsg
  | SnapshotMsg
  | MeMsg
  | BankedMsg
  | WaveMsg
  | HitsMsg
  | ArcsMsg
  | OrbsMsg
  | TookMsg
  | FireMsg
  | DeathMsg
  | SavedMsg
  | SpawnMsg
  | OfferMsg
  | PickedMsg
  | PhaseMsg
  | NextMsg
  | ScoresMsg
  | PongMsg
  | RefusedMsg;

// --- Helpers -----------------------------------------------------------------------------------------------------

/** Rounds for the wire: unit directions to 4 decimals is about a centimetre on these planets. */
export const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
export const r2 = (x: number): number => Math.round(x * 100) / 100;

export const toWireTricks = (tricks: ReadonlyArray<{ id: string; spin: number; seconds: number; metres: number }>) =>
  tricks.map((t): WireTrick => [t.id, t.spin, t.seconds, t.metres]);

export const fromWireTricks = (k: readonly WireTrick[]) =>
  k.map(([id, spin, seconds, metres]) => ({ id, spin, seconds, metres }));

// --- Validation --------------------------------------------------------------------------------------------------

const LIMITS = {
  maxPosition: 1e4,
  maxSpeed: 200,
  maxFrameOffset: 1e7,
  maxTricks: 40,
  maxTrickId: 24,
  maxTrickAmount: 1e4,
  packItems: 64,
  packJson: 2048,
  packDepth: 3,
  packString: 64,
  packObjectKeys: 16,
};

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const int = (x: unknown, lo: number, hi: number): x is number => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;

/** Printable, trimmed, at most NAME_MAX characters; an empty name becomes "Skater". */
export function cleanName(raw: string): string {
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim();
  return Array.from(s).slice(0, NAME_MAX).join('').trim() || 'Skater';
}

function validPack(b: unknown): b is unknown[] {
  if (!Array.isArray(b) || b.length > LIMITS.packItems) return false;
  const ok = (x: unknown, depth: number): boolean => {
    if (x === null || typeof x === 'boolean') return true;
    if (typeof x === 'number') return Number.isFinite(x);
    if (typeof x === 'string') return x.length <= LIMITS.packString;
    if (depth >= LIMITS.packDepth) return false;
    if (Array.isArray(x)) return x.length <= LIMITS.packItems && x.every((y) => ok(y, depth + 1));
    if (isObj(x)) {
      const keys = Object.keys(x);
      return keys.length <= LIMITS.packObjectKeys && keys.every((k) => k.length <= LIMITS.packString && ok(x[k], depth + 1));
    }
    return false;
  };
  if (!b.every((x) => ok(x, 1))) return false;
  return JSON.stringify(b).length <= LIMITS.packJson;
}

function validReport(d: unknown): d is Report {
  if (!Array.isArray(d) || d.length !== REPORT_LENGTH || !d.every(num)) return false;
  const [px, py, pz, speed, qx, qy, qz, qw, cx, cy, cz, flags] = d as number[];
  if (Math.hypot(px, py, pz) > LIMITS.maxPosition) return false;
  if (speed < 0 || speed > LIMITS.maxSpeed) return false;
  const ql = Math.hypot(qx, qy, qz, qw);
  if (ql < 0.9 || ql > 1.1) return false;
  if (Math.abs(cx) > LIMITS.maxFrameOffset || Math.abs(cy) > LIMITS.maxFrameOffset || Math.abs(cz) > LIMITS.maxFrameOffset) {
    return false;
  }
  return int(flags, 0, 255);
}

function validTrick(x: unknown): x is WireTrick {
  if (!Array.isArray(x) || x.length !== 4) return false;
  const [id, a, b, c] = x;
  if (typeof id !== 'string' || id.length === 0 || id.length > LIMITS.maxTrickId) return false;
  return [a, b, c].every((v) => num(v) && v >= 0 && v <= LIMITS.maxTrickAmount);
}

/**
 * A typed client message from untrusted input (a parsed JSON value, or the raw text), or null when it is not one.
 * Ranges here are about shape and sanity; the room checks what is plausible in its world.
 */
export function parseClientMessage(raw: unknown): ClientMessage | null {
  let m = raw;
  if (typeof m === 'string') {
    if (m.length > 8192) return null;
    try {
      m = JSON.parse(m);
    } catch {
      return null;
    }
  }
  if (!isObj(m)) return null;
  switch (m.t) {
    case 'hello':
      if (!int(m.v, 0, 1e6) || typeof m.name !== 'string' || m.name.length > 200) return null;
      return { t: 'hello', v: m.v, name: cleanName(m.name) };
    case 's':
      if (!validReport(m.d) || !validPack(m.b)) return null;
      return { t: 's', d: [...m.d] as Report, b: m.b };
    case 'combo':
      if (!Array.isArray(m.k) || m.k.length === 0 || m.k.length > LIMITS.maxTricks || !m.k.every(validTrick)) return null;
      return { t: 'combo', k: m.k.map((x) => [...x] as WireTrick) };
    case 'bail':
      if (m.water !== undefined && typeof m.water !== 'boolean') return null;
      return { t: 'bail', water: m.water === true };
    case 'pick':
      if (!int(m.n, 0, 1e9) || !int(m.card, 0, 2)) return null;
      return { t: 'pick', n: m.n, card: m.card };
    case 'ping':
      if (!num(m.n)) return null;
      return { t: 'ping', n: m.n };
    default:
      return null;
  }
}
