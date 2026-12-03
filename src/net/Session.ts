/**
 * The one object the game holds for multiplayer. It speaks the protocol (`src/shared/README.md`) over any
 * `Connection` and keeps what the room has said as plain state:
 *
 * - `hello` on open, then `welcome` (or `refused`); `status` says where it is;
 * - the room's clock (`roomTime()`), from pings and from every stamped message;
 * - the latest state: `round`, `players`, `me`, `scores`, `orbs`, `fires`, `offer`, and the snapshots, sampled
 *   with interpolation by `sample()`;
 * - the one-off events as typed callbacks (`on('wave', ...)`);
 * - sending: `report()` (sent at REPORT_HZ from `update()`), `combo()`, `bail()`, `pick()`.
 *
 * Reconnecting: when a connection drops (not refused, not closed by us), it opens a new one after a short backoff.
 * The room cannot tell a reconnect from a new player, so it IS a new player: a new id, level 1, no score. The game
 * sees `status` go 'reconnecting' and then a fresh 'welcome', and must start over from it (spawn included).
 */
import {
  PROTOCOL_VERSION,
  toWireTricks,
  type ArcsMsg,
  type BankedMsg,
  type DeathMsg,
  type FireMsg,
  type FireRow,
  type HitsMsg,
  type OfferMsg,
  type OrbRow,
  type OrbsMsg,
  type NextMsg,
  type PhaseMsg,
  type PickedMsg,
  type PlayerInfo,
  type PrivateState,
  type RefusedMsg,
  type Report,
  type RoundInfo,
  type SavedMsg,
  type ScoreRow,
  type ServerMessage,
  type SnapshotMsg,
  type SpawnMsg,
  type TookMsg,
  type WaveMsg,
  type WelcomeMsg,
  type WireTrick,
} from '../shared/protocol';
import { CARDS, REPORT_HZ, type ComboTrick } from '../shared/rules';
import { ClockSync } from './clock';
import { CLOSE, Emitter, type CloseInfo, type Connection } from './Connection';
import { SnapshotBuffer, type Sample } from './snapshots';

export type SessionStatus = 'connecting' | 'joining' | 'ready' | 'reconnecting' | 'refused' | 'closed';

export interface SessionEvents {
  status: SessionStatus;
  /** Admitted (also after every reconnect, with a new `you`): reset everything to this. */
  welcome: WelcomeMsg;
  refused: RefusedMsg;
  join: PlayerInfo;
  /** A player left; `player` is what was known of them. */
  leave: { id: string; player: PlayerInfo | null };
  me: PrivateState;
  snap: SnapshotMsg;
  banked: BankedMsg;
  wave: WaveMsg;
  hits: HitsMsg;
  arcs: ArcsMsg;
  orbs: OrbsMsg;
  took: TookMsg;
  fire: FireMsg;
  death: DeathMsg;
  saved: SavedMsg;
  spawn: SpawnMsg;
  offer: OfferMsg;
  picked: PickedMsg;
  phase: PhaseMsg;
  /** The next round's world is built in the room (during the results). */
  next: NextMsg;
  scores: ScoreRow[];
  /** The connection closed; `retryIn` is the seconds until the next attempt, or null when it will not retry. */
  close: CloseInfo & { retryIn: number | null };
}

export interface SessionOptions {
  /** The player's name (the room cleans it). */
  name: string;
  /** Opens a connection; called again for each reconnect. */
  connect: () => Connection;
  /** Reopen a dropped connection (default true). */
  reconnect?: boolean;
  /** Seconds behind the room's clock that `sample()` draws others at (default 0.15: snapshots are 0.1 s apart). */
  interpDelay?: number;
  /** Local clock in seconds (default `performance.now() / 1000`); tests pass their own. */
  now?: () => number;
}

/** Pings: quick ones until the clock has a few samples, then a slow trickle that follows drift. */
const PING_FAST = 0.25;
const PING_SLOW = 2;
const PING_FAST_COUNT = 4;
/** A ping with no answer after this is forgotten. */
const PING_FORGET = 10;
/** Reconnect backoff, seconds: doubles from the first to the last. */
const RETRY_FIRST = 0.5;
const RETRY_MAX = 8;
/** Stop sending reports while this much is still queued on the socket: the newest report is all that matters. */
const BACKLOG_LIMIT = 64 * 1024;

export class Session {
  // What the room has said. Plain data the game reads; replaced (not patched) on each welcome.
  you: string | null = null;
  round: RoundInfo | null = null;
  readonly players = new Map<string, PlayerInfo>();
  me: PrivateState | null = null;
  scores: ScoreRow[] = [];
  readonly orbs = new Map<number, OrbRow>();
  readonly fires = new Map<number, FireRow>();
  offer: OfferMsg | null = null;
  readonly snapshots = new SnapshotBuffer(2);
  /** Where the room last placed you (`spawn` for your id), or null. */
  spawn: SpawnMsg | null = null;
  readonly clock = new ClockSync();

  interpDelay: number;
  readonly name: string;
  private readonly connect: () => Connection;
  private readonly reconnect: boolean;
  private readonly now: () => number;
  private readonly events = new Emitter<SessionEvents>();
  private conn: Connection | null = null;
  private unsubscribe: Array<() => void> = [];
  private _status: SessionStatus = 'connecting';
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pings = new Map<number, number>();
  private pingN = 0;
  private nextPing = 0;
  private pendingReport: { d: Report; b: unknown[] } | null = null;
  private nextReport = 0;
  private lastUpdate: number | null = null;

  constructor(options: SessionOptions) {
    this.name = options.name;
    this.connect = options.connect;
    this.reconnect = options.reconnect ?? true;
    this.interpDelay = options.interpDelay ?? 0.15;
    this.now = options.now ?? (() => performance.now() / 1000);
    this.open();
  }

  get status(): SessionStatus {
    return this._status;
  }

  /** The connection in use (null while waiting to reconnect). */
  get connection(): Connection | null {
    return this.conn;
  }

  /** True when admitted to a room. */
  get ready(): boolean {
    return this._status === 'ready';
  }

  on<K extends keyof SessionEvents>(event: K, fn: (value: SessionEvents[K]) => void): () => void {
    return this.events.on(event, fn);
  }

  /** The room's clock now, seconds. */
  roomTime(): number {
    return this.clock.roomTime(this.now());
  }

  /**
   * Others, enemies and blobs at `time` (default: `interpDelay` behind the room's clock). Allocates nothing once warm:
   * the same Sample, arrays and rows come back rewritten, so the result is valid until the next `sample()` (one frame).
   */
  sample(time = this.roomTime() - this.interpDelay): Sample {
    return this.snapshots.sample(time);
  }

  /** Another player's info, or yours. */
  player(id: string): PlayerInfo | null {
    return this.players.get(id) ?? null;
  }

  /**
   * Call once per frame. Ticks a loopback room it owns, sends the state report when one is due, keeps the clock in
   * sync and lets expired fires and orbs go. `dt` is real seconds since the last frame (measured when omitted).
   */
  update(dt?: number): void {
    const now = this.now();
    const step = dt ?? (this.lastUpdate === null ? 0 : now - this.lastUpdate);
    this.lastUpdate = now;
    if (this.conn?.advance && step > 0) this.conn.advance(step);
    if (this._status !== 'ready' || !this.conn) return;
    if (this.pendingReport && now >= this.nextReport && this.conn.backlog < BACKLOG_LIMIT) {
      this.conn.send({ t: 's', d: this.pendingReport.d, b: this.pendingReport.b });
      this.pendingReport = null;
      // Keep to the rate on average, without bursting after a stall.
      const period = 1 / REPORT_HZ;
      this.nextReport = Math.max(this.nextReport + period, now + period * 0.5);
    }
    if (now >= this.nextPing) {
      const n = ++this.pingN;
      this.pings.set(n, now);
      for (const [k, at] of this.pings) if (now - at > PING_FORGET) this.pings.delete(k);
      this.conn.send({ t: 'ping', n });
      this.nextPing = now + (this.clock.count < PING_FAST_COUNT ? PING_FAST : PING_SLOW);
    }
    const t = this.roomTime();
    for (const [id, f] of this.fires) if (t >= f[5]) this.fires.delete(id);
    for (const [id, o] of this.orbs) if (t >= o[5] + 1) this.orbs.delete(id);
  }

  /**
   * The skater's state: PM position, speed, frame and flags (`Report`), and its `packBoard` array. Call it whenever
   * the skater moves (every fixed tick is fine); `update` sends the newest one at REPORT_HZ. Nothing is sent again
   * until a new report is given.
   */
  report(d: Report, pack: unknown[]): void {
    this.pendingReport = { d, b: pack };
  }

  /**
   * Banks a combo. Returns false (and sends nothing) when the room would refuse it anyway: not admitted, not
   * playing, or dead.
   */
  combo(tricks: readonly ComboTrick[] | readonly WireTrick[]): boolean {
    if (!this.canAct() || tricks.length === 0) return false;
    const k = Array.isArray(tricks[0]) ? (tricks as WireTrick[]) : toWireTricks(tricks as ComboTrick[]);
    this.conn!.send({ t: 'combo', k });
    return true;
  }

  /** A bail; `water` when the skater rode into the sea (put it back on `world.nearestShore` first). */
  bail(water = false): void {
    if (this._status !== 'ready') return;
    this.conn!.send({ t: 'bail', water });
    // A report still waiting was taken before the board was put back: sent after the bail, it would use up the room's
    // one free move (`teleportOk`) on the old place, and the room would then refuse the new one as too far.
    if (water) this.pendingReport = null;
  }

  /** Takes card 0..2 of the open offer. False when there is none. */
  pick(card: number): boolean {
    if (this._status !== 'ready' || !this.offer || card < 0 || card >= this.offer.cards.length) return false;
    this.conn!.send({ t: 'pick', n: this.offer.n, card });
    return true;
  }

  /** Leaves the room for good. */
  close(reason = 'left'): void {
    if (this._status === 'closed') return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.setStatus('closed');
    this.conn?.close(reason);
    this.detach();
  }

  private canAct(): boolean {
    return this._status === 'ready' && this.round?.phase === 'playing' && this.me?.alive === true;
  }

  private open(): void {
    const conn = this.connect();
    this.conn = conn;
    this.setStatus(this.retries > 0 ? 'reconnecting' : 'connecting');
    this.unsubscribe = [
      conn.on('open', () => {
        this.setStatus('joining');
        conn.send({ t: 'hello', v: PROTOCOL_VERSION, name: this.name });
      }),
      conn.on('message', (msg) => this.onMessage(msg)),
      conn.on('close', (info) => this.onClose(info)),
    ];
    // A loopback opens on its first delivery; a socket that is somehow open already gets its hello now.
    if (conn.state === 'open') {
      this.setStatus('joining');
      conn.send({ t: 'hello', v: PROTOCOL_VERSION, name: this.name });
    }
  }

  private detach(): void {
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
    this.conn = null;
  }

  private onClose(info: CloseInfo): void {
    this.detach();
    if (this._status === 'closed' || this._status === 'refused') {
      this.events.emit('close', { ...info, retryIn: null });
      return;
    }
    if (info.code === CLOSE.refused || !this.reconnect) {
      this.setStatus(info.code === CLOSE.refused ? 'refused' : 'closed');
      this.events.emit('close', { ...info, retryIn: null });
      return;
    }
    const delay = Math.min(RETRY_MAX, RETRY_FIRST * 2 ** this.retries) * (0.75 + Math.random() * 0.5);
    this.retries++;
    this.setStatus('reconnecting');
    this.events.emit('close', { ...info, retryIn: delay });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this._status === 'reconnecting') this.open();
    }, delay * 1000);
  }

  private setStatus(s: SessionStatus): void {
    if (this._status === s) return;
    this._status = s;
    this.events.emit('status', s);
  }

  private onMessage(msg: ServerMessage): void {
    const now = this.now();
    switch (msg.t) {
      case 'welcome':
        this.onWelcome(msg, now);
        return;
      case 'refused':
        this.setStatus('refused');
        this.events.emit('refused', msg);
        // The server closes the socket; a loopback has closed already. Either way this one is finished.
        this.conn?.close(msg.reason);
        return;
      case 'pong': {
        const sent = this.pings.get(msg.n);
        if (sent !== undefined) {
          this.pings.delete(msg.n);
          this.clock.pong(sent, msg.time, now);
        }
        return;
      }
    }
    if (this._status !== 'ready') return;
    switch (msg.t) {
      case 'join':
        this.players.set(msg.player.id, msg.player);
        this.events.emit('join', msg.player);
        break;
      case 'leave': {
        const player = this.players.get(msg.id) ?? null;
        this.players.delete(msg.id);
        this.events.emit('leave', { id: msg.id, player });
        break;
      }
      case 'snap':
        this.clock.observe(msg.time, now);
        this.snapshots.push(msg);
        this.events.emit('snap', msg);
        break;
      case 'me':
        this.me = msg.me;
        this.patchPlayer(this.you, { level: msg.me.level, score: msg.me.score, alive: msg.me.alive });
        this.events.emit('me', msg.me);
        break;
      case 'offer':
        this.offer = msg;
        this.events.emit('offer', msg);
        break;
      case 'picked':
        if (msg.id === this.you) this.offer = null;
        this.notePick(msg);
        this.events.emit('picked', msg);
        break;
      case 'orbs':
        for (const o of msg.o) this.orbs.set(o[0], o);
        this.events.emit('orbs', msg);
        break;
      case 'took':
        for (const id of msg.ids) this.orbs.delete(id);
        this.events.emit('took', msg);
        break;
      case 'fire':
        this.fires.set(msg.f[0], msg.f);
        this.events.emit('fire', msg);
        break;
      case 'death':
        this.patchPlayer(msg.id, { alive: false });
        this.events.emit('death', msg);
        break;
      case 'spawn':
        this.patchPlayer(msg.id, { alive: true });
        if (msg.id === this.you) this.spawn = msg;
        this.events.emit('spawn', msg);
        break;
      case 'phase':
        this.round = msg.round;
        if (msg.round.phase !== 'playing') {
          // A round's field ends with it (the client's obligations: clear enemies, blobs, orbs and fires).
          this.orbs.clear();
          this.fires.clear();
          this.snapshots.clear();
          this.offer = null;
        }
        if (msg.results) this.scores = msg.results;
        this.events.emit('phase', msg);
        break;
      case 'next':
        if (this.round) this.round = { ...this.round, next: msg.next };
        this.events.emit('next', msg);
        break;
      case 'scores':
        this.scores = msg.rows;
        for (const [id, , score, level] of msg.rows) this.patchPlayer(id, { score, level });
        this.events.emit('scores', msg.rows);
        break;
      case 'banked':
        this.events.emit('banked', msg);
        break;
      case 'wave':
        this.events.emit('wave', msg);
        break;
      case 'hits':
        this.events.emit('hits', msg);
        break;
      case 'arcs':
        this.events.emit('arcs', msg);
        break;
      case 'saved':
        this.events.emit('saved', msg);
        break;
    }
  }

  private onWelcome(msg: WelcomeMsg, now: number): void {
    this.retries = 0;
    this.you = msg.you;
    this.round = msg.round;
    this.players.clear();
    for (const p of msg.players) this.players.set(p.id, p);
    this.me = msg.me;
    this.scores = msg.scores;
    this.orbs.clear();
    for (const o of msg.orbs) this.orbs.set(o[0], o);
    this.fires.clear();
    for (const f of msg.fires) this.fires.set(f[0], f);
    this.offer = msg.offer;
    this.spawn = null;
    this.snapshots.clear();
    this.snapshots.push(msg.snap);
    this.clock.reset();
    this.clock.observe(msg.time, now);
    this.pings.clear();
    this.nextPing = now;
    this.nextReport = now;
    this.pendingReport = null;
    this.setStatus('ready');
    this.events.emit('welcome', msg);
  }

  private patchPlayer(id: string | null, patch: Partial<PlayerInfo>): void {
    if (!id) return;
    const p = this.players.get(id);
    if (p) this.players.set(id, { ...p, ...patch });
  }

  /** A board card replaces the board the player rides; other cards leave it as it is. */
  private notePick(msg: PickedMsg): void {
    const card = CARDS.find((c) => c.id === msg.card);
    if (card?.family === 'board') this.patchPlayer(msg.id, { board: msg.card });
  }
}

