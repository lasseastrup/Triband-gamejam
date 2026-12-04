/**
 * The whole on-screen interface: one object the game creates over its canvas and feeds with plain data and events.
 * The game never touches its DOM. index.ts has an example of a game feeding it.
 *
 * Clocks: `update(now)` takes the room's time (seconds), which the round clock, the offer's timer, the respawn and the
 * shield count against. Animations run on the page's own clock, so a jump of the room's clock (a reconnect, a new
 * round) never fast-forwards or freezes them.
 */
import type { MenuAction } from '../game/input/Input';
import type { BankedMsg, DeathMsg, HitRow, OfferMsg, PickedMsg, PlayerInfo, PrivateState, RoundInfo, ScoreRow } from '../shared/protocol';
import { cardById, HEALTH } from '../shared/rules';
import { gradeOf, type ComboInput } from './comboModel';
import { GESTURES, unlockedBy } from './catalog';
import type { DebugSource } from './debugModel';
import { animate, ClassSlot, EASE_OUT, el, setReducedMotion, show, TextSlot } from './dom';
import { formatPoints, shortName } from './format';
import './hud.css';
import { Board } from './widgets/Board';
import { Cards, type Device } from './widgets/Cards';
import { ComboWidget } from './widgets/ComboWidget';
import { Health } from './widgets/Health';
import { Labels, type DamageKind, type TagOptions } from './widgets/Labels';
import { gestureNode, Pause, Title, type ConnectionKind, type PlayRequest, type TitleFrame } from './widgets/Menus';
import { Feed, Notices, type FeedKind, type FeedPart, type LinkState, type NoticeKind } from './widgets/Messages';
import { DebugMenu } from './widgets/Debug';
import { Countdown, Death, Results } from './widgets/Round';
import { XpBar } from './widgets/XpBar';

export type { ComboInput } from './comboModel';
export type { ConnectionKind, PlayRequest, TitleFrame } from './widgets/Menus';
export type { DamageKind, TagOptions } from './widgets/Labels';
export type { FeedKind, FeedPart, LinkState, NoticeKind } from './widgets/Messages';
export type { Device } from './widgets/Cards';

/** What the interface asks of the game. Every callback is optional; set them at creation or later. */
export interface HudCallbacks {
  /** Play was pressed on the title screen. */
  play?(req: PlayRequest): void;
  /** The player picked a card: send `{ t: 'pick', n, card }`. */
  pick?(card: number, n: number, cardId: string): void;
  /** Leave to the title (from the pause screen). */
  leave?(): void;
  /** The pause screen opened or closed from the interface itself (its button, Resume). */
  pause?(open: boolean): void;
  /** The pause screen's sound button: the sound wanted on or off (show it with `setSound`). */
  sound?(on: boolean): void;
}

export interface HudOptions {
  callbacks?: HudCallbacks;
  /** Where the name is remembered (default: localStorage when it can be reached; null: not remembered). */
  storage?: Storage | null;
  /** Force reduced motion on or off (default: the player's system setting). */
  reducedMotion?: boolean;
  /** Force the touch layout on or off (default: a coarse pointer, or once the game's touch controls were used). */
  touch?: boolean;
}

/** Others' banks worth telling everyone about. */
const FEED_BANK_MIN = 10000;
/** Others' level-ups in the feed: these levels (and every one past the last). */
const FEED_LEVELS = [5, 10, 15, 20];

/** One chip that flies from a banked combo to the score. */
const FLY_MS = 520;

export class Hud {
  readonly root: HTMLDivElement;
  readonly menus: HTMLDivElement;
  callbacks: HudCallbacks;
  private readonly safe: HTMLDivElement;
  private readonly labels: Labels;
  private readonly combo: ComboWidget;
  private readonly xp: XpBar;
  private readonly board: Board;
  private readonly health: Health;
  private readonly cards: Cards;
  private readonly feedW: Feed;
  private readonly notices: Notices;
  private readonly deathW: Death;
  private readonly countdown: Countdown;
  private readonly results: Results;
  private readonly title: Title;
  private readonly pauseW: Pause;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly fly: HTMLDivElement;
  /** The debug menu, once the game gives it its knobs (`setDebug`). */
  private debugMenu: DebugMenu | null = null;
  private frameText: TextSlot | null = null;
  private readonly resizeObserver: ResizeObserver | null = null;
  private you = '';
  private readonly names = new Map<string, string>();
  private readonly levels = new Map<string, number>();
  private round: RoundInfo | null = null;
  private me: PrivateState | null = null;
  private lastScores: ScoreRow[] = [];
  private now = 0;
  private real = 0;
  private lastReal = -1;
  private width = 0;
  private height = 0;
  private touchForced: boolean | undefined;
  private touchCheck = 0;
  private touch: boolean | null = null;
  /** The device named by the game; null follows the touch layout (touch, else keyboard). */
  private device: Device | null = null;
  private disposed = false;
  private readonly rootCls: ClassSlot;

  constructor(parent: HTMLElement = document.body, options: HudOptions = {}) {
    this.callbacks = options.callbacks ?? {};
    if (options.reducedMotion !== undefined) setReducedMotion(options.reducedMotion);
    this.touchForced = options.touch;
    const storage = options.storage !== undefined ? options.storage : safeLocalStorage();

    this.root = el('div', 'sp-hud', parent);
    this.rootCls = new ClassSlot(this.root);
    this.labels = new Labels(this.root);
    const edges = el('div', 'sp-edges', this.root);
    this.safe = el('div', 'sp-safe', this.root);

    this.xp = new XpBar(this.safe);
    this.board = new Board(this.safe);
    const tl = el('div', 'sp-tl', this.safe);
    this.pauseBtn = el('button', 'sp-pausebtn', tl);
    this.pauseBtn.type = 'button';
    this.pauseBtn.dataset.ui = '';
    this.pauseBtn.setAttribute('aria-label', 'Pause and help');
    el('i', '', this.pauseBtn);
    el('i', '', this.pauseBtn);
    this.pauseBtn.addEventListener('click', () => {
      this.setPaused(true);
      this.callbacks.pause?.(true);
    });
    this.feedW = new Feed(tl);
    this.health = new Health(this.safe, edges);
    this.combo = new ComboWidget(this.safe);
    this.notices = new Notices(this.safe);
    this.deathW = new Death(this.safe);
    this.countdown = new Countdown(this.safe);
    this.cards = new Cards(this.safe);
    this.fly = el('div', 'sp-fly sp-txt', this.root);
    this.fly.hidden = true;
    // Menus sit in a layer of their own, above the touch controls (the game HUD sits below them).
    this.menus = el('div', 'sp-menus', parent);
    this.results = new Results(this.menus);
    this.pauseW = new Pause(this.menus);
    this.title = new Title(this.menus, storage);

    this.combo.onBank = (total, from, tier) => this.flyPoints(total, from, tier);
    this.cards.onPick = (p, id) => this.callbacks.pick?.(p.index, p.n, id);
    this.cards.onTaken = (id, level) => this.cardTaken(id, level);
    this.title.onPlay = (req) => this.callbacks.play?.(req);
    this.pauseW.onResume = () => {
      this.setPaused(false);
      this.callbacks.pause?.(false);
    };
    this.pauseW.onSound = (on) => this.callbacks.sound?.(on);
    this.pauseW.onLeave = () => {
      this.setPaused(false);
      this.callbacks.leave?.();
    };
    this.pauseW.onDebug = () => this.toggleDebug(true);

    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => this.layout());
      this.resizeObserver.observe(this.root);
    }
    addEventListener('resize', this.layout);
    this.layout();
    this.updateHudVisibility();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObserver?.disconnect();
    removeEventListener('resize', this.layout);
    this.debugMenu?.dispose();
    this.root.remove();
    this.menus.remove();
  }

  // --- The frame -----------------------------------------------------------------------------------------------------

  /**
   * The device the player last used, so the card caps and hints name what works while riding: 1 2 3 on a keyboard,
   * X Y B on a gamepad, a tap on touch. null goes back to following the touch layout.
   */
  setDevice(kind: Device | null): void {
    this.device = kind;
    this.cards.setDevice(kind ?? (this.touch ? 'touch' : 'keyboard'));
    this.title.setDevice(this.titleDevice());
  }

  /**
   * The input the title's first line speaks of: a gamepad once one is used; else touch on a touch layout (the game
   * names the keyboard before anything is pressed, and a phone has none); else the keyboard.
   */
  private titleDevice(): Device {
    if (this.device === 'gamepad') return 'gamepad';
    return this.touch ? 'touch' : 'keyboard';
  }

  /**
   * Once per rendered frame, after the frame's `tag` / `damageNumber` / `pointer` calls: `now` is the room's time in
   * seconds.
   */
  update(now: number): void {
    if (this.disposed) return;
    this.now = Number.isFinite(now) ? now : this.now;
    const t = performance.now() / 1000;
    const dt = this.lastReal < 0 ? 0 : Math.min(0.1, Math.max(0, t - this.lastReal));
    this.lastReal = t;
    this.real += dt;
    if ((this.touchCheck += dt) > 0.5) {
      this.touchCheck = 0;
      this.applyTouch();
    }
    this.combo.render(dt);
    this.xp.render(dt);
    this.board.render(this.now, dt);
    this.health.render(this.now, dt);
    this.cards.render(this.now);
    this.feedW.render(this.real);
    this.notices.hold(!this.cards.root.hidden);
    this.notices.render(this.real);
    this.deathW.render(this.now);
    this.countdown.render(this.now);
    this.results.render(this.now);
    this.labels.sweep(this.real);
    this.debugMenu?.update(dt);
    this.rootCls.set('sp-offer', !this.cards.root.hidden);
  }

  // --- Input ---------------------------------------------------------------------------------------------------------

  /** A text field has the keyboard (typing a name): the game should not read keys as controls. */
  wantsKeyboard(): boolean {
    return this.title.typing;
  }

  /** The interface takes menu actions now (cards, pause, title): pass them to `menu`. */
  wantsMenu(): boolean {
    return this.cards.open || this.pauseW.shown || (this.title.shown && !this.title.typing);
  }

  /** A menu action from the game's input; true when the interface used it. */
  menu(action: MenuAction): boolean {
    if (this.title.shown) return this.title.menu(action);
    if (this.pauseW.shown) {
      if (action === 'confirm') {
        this.setPaused(false);
        this.callbacks.pause?.(false);
        return true;
      }
      return false;
    }
    return this.cards.menu(action);
  }

  // --- Screens -------------------------------------------------------------------------------------------------------

  showTitle(): void {
    this.setPaused(false);
    this.title.open();
    this.updateHudVisibility();
  }

  hideTitle(): void {
    this.title.close();
    this.updateHudVisibility();
  }

  /** The room the title leaves the planet (px), or null: the title's orbit frames the planet in it. */
  titleFrame(): TitleFrame | null {
    return this.title.frame();
  }

  /** A build that only plays solo: the title offers no room (the name and Play only). */
  setSoloOnly(on: boolean): void {
    this.title.setSoloOnly(on);
  }

  /** False when the game cannot start on this page: the title offers no Play. */
  setPlayable(on: boolean): void {
    this.title.setPlayable(on);
  }

  /** The connection as the title screen tells it: "5 skaters online", "No server: playing solo". */
  setConnection(kind: ConnectionKind, text: string): void {
    this.title.setConnection(kind, text);
  }

  /** In a round: the link to the room ('ok' hides the banner). */
  setLink(state: LinkState, text?: string): void {
    this.notices.setLink(state, text);
  }

  /** Whether the sound is on, for the pause screen's sound button. */
  setSound(on: boolean): void {
    this.pauseW.setSound(on);
  }

  setPaused(open: boolean): void {
    if (open === this.pauseW.shown) return;
    if (open) {
      // The debug menu is a drawer over a running game: the pause screen offers it again, with its count.
      this.debugMenu?.close();
      this.pauseW.setDebug(!!this.debugMenu, this.debugMenu?.changed() ?? 0);
      this.pauseW.open();
    } else {
      this.pauseW.close();
    }
    this.updateHudVisibility();
  }

  // --- The debug menu ------------------------------------------------------------------------------------------------

  /** The game's knobs and shortcuts for the debug menu (null: none, and no Debug button on the pause screen). */
  setDebug(source: DebugSource | null): void {
    this.debugMenu?.dispose();
    this.debugMenu = source ? new DebugMenu(this.menus, source) : null;
    if (this.debugMenu) this.debugMenu.onClose = () => this.toggleDebug(false);
    this.pauseW.setDebug(!!source);
  }

  /**
   * Opens or closes the debug menu (no argument: the other way); false when the game gave it none. Opened from the
   * pause screen, it lets the game run on with the menu at its side.
   */
  toggleDebug(open = !this.debugOpen): boolean {
    const menu = this.debugMenu;
    if (!menu) return false;
    if (open && this.pauseW.shown) {
      this.setPaused(false);
      this.callbacks.pause?.(false);
    }
    if (open) menu.open();
    else menu.close();
    return true;
  }

  get debugOpen(): boolean {
    return this.debugMenu?.shown ?? false;
  }

  /** The debug menu's Hide the HUD (screenshots): the game HUD and world labels go; menus and touch controls stay. */
  setHudHidden(hidden: boolean): void {
    this.rootCls.set('sp-hud-hidden', hidden);
  }

  /** A line at the top, over everything: the debug menu's frame time (null: none). */
  setFrameText(text: string | null): void {
    if (text === null && !this.frameText) return;
    this.frameText ??= new TextSlot(el('div', 'sp-frametime', this.menus));
    this.frameText.set(text ?? '');
    show(this.frameText.node, text !== null);
  }

  // --- State ---------------------------------------------------------------------------------------------------------

  /** Your player id (`welcome.you`). */
  setYou(id: string): void {
    this.you = id;
    this.board.setYou(id);
  }

  setPlayers(players: readonly PlayerInfo[]): void {
    for (const p of players) {
      this.names.set(p.id, p.name);
      this.levels.set(p.id, p.level);
    }
  }

  playerJoined(p: PlayerInfo): void {
    const known = this.names.has(p.id);
    this.names.set(p.id, p.name);
    this.levels.set(p.id, p.level);
    if (!known && p.id !== this.you) this.feed([{ name: shortName(p.name, 14) }, ' dropped in'], 'join');
  }

  playerLeft(id: string): void {
    const name = this.names.get(id);
    if (name && id !== this.you) this.feed([{ name: shortName(name, 14) }, ' left'], 'join');
  }

  /** The round (`welcome.round`, `phase`); `results` with the final scoreboard. */
  setRound(round: RoundInfo, results: readonly ScoreRow[] | null = null): void {
    const prev = this.round;
    this.round = round;
    const fresh = !prev || prev.phase !== round.phase || prev.index !== round.index;
    this.board.setClock(round.endsAt, round.phase === 'playing');
    if (round.phase !== 'results') this.results.hide();
    switch (round.phase) {
      case 'waiting':
        this.countdown.waiting();
        break;
      case 'countdown':
        if (fresh) this.newRound();
        this.countdown.countdown(round, this.now);
        break;
      case 'playing':
        if (prev && prev.phase === 'countdown' && fresh) this.countdown.go(this.now);
        else if (!prev || prev.phase !== 'playing') this.countdown.off();
        break;
      case 'results':
        this.countdown.off();
        this.cards.hide();
        this.deathW.hide();
        this.combo.set(null);
        this.results.show(results ?? this.lastScores, this.you, round.endsAt, this.now);
        break;
    }
    this.updateHudVisibility();
  }

  /** Your private state (`welcome.me`, `me`). */
  setMe(me: PrivateState): void {
    const prev = this.me;
    this.me = me;
    this.health.set(me.hp, me.maxHp, me.shield, me.alive, this.now);
    this.xp.set(me.level, me.xp, me.xpNext);
    this.board.setScore(me.score, !prev);
    this.combo.model.setBest(me.bestCombo);
    this.pauseW.setUnlocked(me.stats?.tricks ?? null);
    if (!me.alive) {
      this.deathW.setRespawn(me.respawnIn, this.now);
      if (!this.deathW.shown && this.round?.phase !== 'results') this.deathW.show(null, prev ? Math.floor(prev.score * HEALTH.deathDrop) : 0);
    } else if (this.deathW.shown) {
      this.deathW.hide();
    }
    this.updateHudVisibility();
  }

  /** The scoreboard (`welcome.scores`, `scores`). */
  setScores(rows: readonly ScoreRow[]): void {
    this.lastScores = [...rows];
    for (const r of rows) {
      this.names.set(r[0], r[1]);
      const before = this.levels.get(r[0]);
      this.levels.set(r[0], r[3]);
      if (before !== undefined && r[3] > before && r[0] !== this.you && this.round?.phase === 'playing') {
        const lv = r[3];
        if (FEED_LEVELS.includes(lv) || lv > FEED_LEVELS[FEED_LEVELS.length - 1]) {
          this.feed([{ name: shortName(r[1], 14) }, ` reached level ${lv}`], 'level');
        }
      }
    }
    this.board.setRows(rows);
  }

  // --- The combo -----------------------------------------------------------------------------------------------------

  /** The running combo, every frame or whenever it changes; null when there is none. */
  setCombo(combo: ComboInput | null): void {
    this.combo.set(combo);
  }

  /** You banked the combo; `total` is what it paid. */
  comboBanked(total?: number): void {
    this.combo.bank(total);
  }

  /** You bailed: the combo is lost. */
  comboBailed(): void {
    this.combo.bail();
  }

  // --- Events --------------------------------------------------------------------------------------------------------

  /** A level-up offer (`offer`, or `welcome.offer`). */
  offer(msg: OfferMsg): void {
    if (this.round && this.round.phase !== 'playing') return;
    this.cards.offer(msg, this.now);
  }

  /** A card was taken (`picked`), by you or anyone. */
  picked(msg: PickedMsg): void {
    if (msg.id === this.you) {
      this.cards.picked(msg.card);
      return;
    }
    const card = cardById(msg.card);
    const who = this.nameOf(msg.id);
    if (card) this.feed([{ name: who }, ` took ${card.name}${card.maxLevel > 1 ? ` ${msg.level}` : ''}`], 'card');
  }

  /** Someone banked (`banked`): others' big ones go in the feed (your own bank comes through `comboBanked`). */
  banked(msg: BankedMsg): void {
    if (msg.by === this.you || msg.total < FEED_BANK_MIN) return;
    const g = gradeOf(msg.total);
    this.feed([{ name: this.nameOf(msg.by) }, ` banked ${formatPoints(msg.total)}${g ? ` · ${g.word}` : ''}`], 'kill');
  }

  /** A death (`death`). */
  death(msg: DeathMsg): void {
    const mine = msg.id === this.you;
    const victim = mine ? { name: 'you', you: true } : { name: this.nameOf(msg.id) };
    if (msg.by) {
      const killer = msg.by === this.you ? { name: 'You', you: true } : { name: this.nameOf(msg.by) };
      this.feed([killer, ' wiped out ', victim], msg.by === this.you ? 'kill' : 'death');
    } else {
      this.feed([mine ? { name: 'You', you: true } : victim, ' wiped out'], 'death');
    }
    if (mine) {
      const dropped = this.me ? Math.floor(this.me.score * HEALTH.deathDrop) : 0;
      this.deathW.show(msg.by ? this.nameOf(msg.by) : null, dropped);
      this.deathW.setRespawn(HEALTH.respawnSeconds, this.now);
      this.combo.set(null);
      this.updateHudVisibility();
    }
  }

  /** Second Wind saved someone (`saved`). */
  saved(id: string): void {
    if (id === this.you) this.notice('SECOND WIND!', 'Saved from a killing blow', 'good', 2.6);
    else this.feed([{ name: this.nameOf(id) }, ' got a second wind'], 'info');
  }

  /** A tick's damage (`hits`): a hit on you flashes at once, before your next state arrives. */
  hits(rows: readonly HitRow[]): void {
    for (const h of rows) if (h[0] === 1 && h[1] === this.you && h[2] > 0) this.health.hit(h[2]);
  }

  /** You picked up orbs worth `value`. */
  orbTaken(value: number): void {
    if (value > 0) this.board.tick(value, this.real);
  }

  /** A feed line: plain text, or parts with names (all as text, never HTML). */
  feed(parts: string | FeedPart[], kind: FeedKind = 'info'): void {
    this.feedW.push(typeof parts === 'string' ? [parts] : parts, kind);
  }

  /** A notice, top centre. */
  notice(title: string, sub: string | null = null, kind: NoticeKind = 'info', seconds = 2.6): void {
    this.notices.push(title, sub, kind, seconds);
  }

  // --- World labels (call before `update` each frame) ----------------------------------------------------------------

  /** A name tag over another skater at screen (x, y); tags not given in a frame hide. */
  tag(id: string, name: string, hpShare: number, x: number, y: number, opts?: TagOptions): void {
    this.labels.tag(id, name, hpShare, x, y, opts);
  }

  /** A damage number at screen (x, y). */
  damageNumber(x: number, y: number, amount: number, kind: DamageKind = 'mine', kill = false): void {
    this.labels.damage(x, y, amount, kind, kill);
  }

  /** An edge arrow toward a screen point when it is off screen (null: none). */
  pointer(x: number | null, y = 0, behind = false): void {
    this.labels.pointer(x, y, behind);
  }

  // --- Read back (tests, the demo) -----------------------------------------------------------------------------------

  snapshot() {
    return {
      now: this.now,
      phase: this.round?.phase ?? null,
      title: this.title.snapshot(),
      paused: this.pauseW.snapshot(),
      combo: this.combo.snapshot(),
      xp: this.xp.snapshot(),
      board: this.board.snapshot(),
      health: this.health.snapshot(),
      cards: this.cards.snapshot(),
      feed: this.feedW.snapshot(),
      notices: this.notices.snapshot(),
      death: this.deathW.snapshot(),
      countdown: this.countdown.snapshot(),
      results: this.results.snapshot(),
      labels: this.labels.snapshot(),
      debug: this.debugMenu?.snapshot() ?? null,
      wantsMenu: this.wantsMenu(),
      wantsKeyboard: this.wantsKeyboard(),
    };
  }

  /** The title screen's form, for tests and the demo. */
  fillTitle(name: string, room = '', solo = false): void {
    this.title.fill(name, room, solo);
  }

  // --- Inside --------------------------------------------------------------------------------------------------------

  private newRound(): void {
    this.cards.hide();
    this.deathW.hide();
    this.combo.set(null);
    this.feedW.clear();
    this.labels.clear();
  }

  private nameOf(id: string): string {
    return shortName(this.names.get(id) ?? 'Someone', 14);
  }

  private cardTaken(id: string, level: number): void {
    const card = cardById(id);
    if (!card) return;
    if (card.family === 'trick') {
      const names = unlockedBy(id);
      const gestures = (card.tricks ?? []).map((t) => GESTURES[t]).filter(Boolean);
      const extra = document.createElement('span');
      extra.className = 'sp-note-gestures';
      for (const g of gestures) extra.append(gestureNode(g));
      this.notices.push('NEW TRICK!', names.join(' · '), 'trick', 3.2, extra);
    } else {
      this.notices.push(card.name.toUpperCase(), card.describe(level), 'good', 2.2);
    }
  }

  /** The banked total flies from the combo to the score, and the XP bar takes it in. */
  private flyPoints(total: number, from: DOMRect, tier: number): void {
    if (total <= 0) return;
    const to = this.board.scoreRect();
    const root = this.root.getBoundingClientRect();
    const x0 = from.left + from.width / 2 - root.left;
    const y0 = from.top + from.height / 2 - root.top;
    const x1 = to.left + to.width / 2 - root.left;
    const y1 = to.top + to.height / 2 - root.top;
    this.fly.textContent = `+${formatPoints(total)}`;
    this.fly.hidden = false;
    const a = animate(this.fly, [
      { transform: `translate3d(${x0}px, ${y0}px, 0) translate(-50%, -50%) scale(1)`, opacity: 0 },
      { transform: `translate3d(${x0}px, ${y0 - 30}px, 0) translate(-50%, -50%) scale(1.2)`, opacity: 1, offset: 0.25 },
      { transform: `translate3d(${x1}px, ${y1}px, 0) translate(-50%, -50%) scale(.6)`, opacity: 0.9 },
    ], { duration: FLY_MS, delay: 450 + Math.max(0, tier) * 40, easing: EASE_OUT, fill: 'both' });
    const done = () => {
      this.fly.hidden = true;
      this.board.bump();
    };
    if (a) a.onfinish = done;
    else done();
    this.xp.pulse();
  }

  private readonly layout = (): void => {
    const w = this.root.clientWidth || innerWidth;
    const h = this.root.clientHeight || innerHeight;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.setLayoutClass('sp-portrait', h > w);
    this.setLayoutClass('sp-short', h < 540);
    this.setLayoutClass('sp-narrow', w < 720);
    this.labels.resize(w, h);
    this.touch = null;
    this.applyTouch();
  };

  /** Layout classes go on both layers, so the menus lay out like the HUD. */
  private setLayoutClass(cls: string, on: boolean): void {
    this.root.classList.toggle(cls, on);
    this.menus.classList.toggle(cls, on);
  }

  /** The touch layout, and the combo's room, which depends on it (it keeps clear of the stick and the button). */
  private applyTouch(): void {
    const touch = this.touchForced ?? (document.body.classList.contains('touch') || matchMedia('(pointer: coarse)').matches);
    if (touch === this.touch) return;
    this.touch = touch;
    this.setLayoutClass('sp-touch', touch);
    if (!this.device) this.cards.setDevice(touch ? 'touch' : 'keyboard');
    this.title.setDevice(this.titleDevice());
    const w = this.width;
    const h = this.height;
    const font = Math.max(22, Math.min(60, Math.min(w * 0.034, h * 0.062)));
    // On a touch screen in landscape the combo keeps to the middle: the thumbs are at the sides.
    const room = touch && w > h ? w * 0.56 : Math.min(w * 0.9, 1200);
    this.combo.layout(room, font);
  }

  /** Which layers show: the title and the pause cover the game HUD; dead hides the combo. */
  private updateHudVisibility(): void {
    const title = this.title.shown;
    show(this.safe, !title && !this.pauseW.shown);
    this.labels.root.hidden = title;
    this.root.classList.toggle('sp-dead', !!this.me && !this.me.alive);
    this.root.classList.toggle('sp-in-results', this.results.shown);
    this.root.classList.toggle('sp-paused', this.pauseW.shown);
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
