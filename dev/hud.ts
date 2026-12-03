/**
 * The HUD's demo and review page: the interface over a bright stand-in for the planet, fed by a small fake room.
 *
 *   dev/hud.html                  free play: the panel triggers every state and event; keys below
 *   dev/hud.html?scene=<name>     jumps straight to a state, frozen, for screenshots (no panel)
 *   dev/hud.html?autoplay=1       the demo round: a believable minute (add &speed=4 to run it faster)
 *   dev/hud.html?touch=1          the touch layout (and the touch controls) with a mouse
 *
 * Keys in free play: T trick · G grind · B bank · X bail · O orb · H hit · L level-up · K death · V device (card caps) · Esc pause.
 * `window.__hud` drives it from tests: scene(name), scenes, state(), autoplay(speed), done().
 */
import './hud.css';
import { GameInput } from '../src/game/input/Input';
import { Hud } from '../src/hud';
import type { ComboInput } from '../src/hud';
import type { OfferMsg, PlayerInfo, PrivateState, RoundInfo, ScoreRow } from '../src/shared/protocol';
import {
  applyPick,
  availableCards,

  computeStats,
  HEALTH,
  levelOf,
  OFFER,
  ROUND,
  scoreCombo,
  type ComboTrick,
} from '../src/shared/rules';

const params = new URLSearchParams(location.search);
const YOU = 'you';
const COLOURS = ['#ffd21f', '#34e2ff', '#ff8cc6', '#9dff7a', '#ffb067', '#c8a6ff', '#7af0d6', '#ff7a7a'];

interface Bot {
  id: string;
  name: string;
  score: number;
  level: number;
  kills: number;
  deaths: number;
  best: number;
  hp: number;
  angle: number;
  speed: number;
  radius: number;
  colour: string;
}

const BOT_NAMES = ['Ada', 'Bo', 'Cy', 'Dee 🛹', 'Ezra', 'Fumiko', '超级滑板手', 'Gus', 'Hana', 'Ivo', 'Jules', 'Kai', 'Lumi', 'Mo', 'Nia'];

// ---- The fake room ---------------------------------------------------------------------------------------------------

class Demo {
  readonly hud: Hud;
  readonly input: GameInput;
  clock = 1000;
  speed = 1;
  /** The room's clock runs (free play, autoplay); scenes freeze it. */
  running = true;
  round: RoundInfo = { phase: 'playing', index: 1, seed: 1, attempt: 0, terraform: false, world: 0, label: 'Mossy Knoll', endsAt: 1000 + 163, next: null };
  me: PrivateState = makeMe();
  totalXp = 0;
  upgrades: Record<string, number> = {};
  bots: Bot[] = [];
  combo: ComboTrick[] = [];
  linkLeft: number | null = null;
  grinding = false;
  offerN = 0;
  pendingLevels = 0;
  offerOpen = false;
  autoplay: Timeline | null = null;
  tagsOn = true;
  enemyNumbers = false;
  private last = performance.now();

  constructor() {
    this.input = new GameInput(window, {});
    this.hud = new Hud(document.body, {
      touch: params.has('touch') ? true : undefined,
      reducedMotion: params.get('motion') === 'reduced' ? true : undefined,
      callbacks: {
        play: (req) => {
          this.me = { ...this.me };
          this.name = req.name;
          this.hud.hideTitle();
          this.hud.feed(`Joining as ${req.name}${req.room ? ` in room ${req.room}` : ''}${req.solo ? ' (solo)' : ''}`);
          this.running = true;
        },
        pick: (card, n, cardId) => {
          if (n !== this.offerN) return;
          this.picks++;
          window.setTimeout(() => this.applyPick(cardId), 120);
          void card;
        },
        leave: () => this.hud.showTitle(),
        pause: () => {},
      },
    });
    addEventListener('keydown', (e) => this.key(e));
    requestAnimationFrame(this.frame);
  }

  name = 'Rider';
  /** Cards the player picked (the smoke check looks for one; the celebration is too short to sample). */
  picks = 0;
  device: 'keyboard' | 'gamepad' | 'touch' = 'keyboard';

  reset(phase: RoundInfo['phase'] = 'playing', left = 163): void {
    this.clock = 1000;
    this.round = { phase, index: 3, seed: 7, attempt: 0, terraform: false, world: 0, label: 'Mossy Knoll', endsAt: phase === 'waiting' ? null : this.clock + left, next: null };
    this.upgrades = { 's-hp': 1, 'a-magnet': 2 };
    this.totalXp = 4200;
    const lv = levelOf(this.totalXp);
    this.me = makeMe({ score: 4200, level: lv.level, xp: lv.into, xpNext: lv.next, upgrades: Object.entries(this.upgrades), stats: computeStats(this.upgrades), maxHp: 125, hp: 125, bestCombo: 2350, kills: 3, deaths: 1 });
    this.bots = BOT_NAMES.slice(0, 11).map((name, i) => ({
      id: `b${i}`,
      name,
      score: 9800 - i * 760 + (i % 3) * 130,
      level: Math.max(1, 6 - Math.floor(i / 2)),
      kills: (11 - i) % 5,
      deaths: i % 4,
      best: 1500 + ((i * 977) % 6000),
      hp: 0.35 + ((i * 37) % 60) / 100,
      angle: (i / 11) * Math.PI * 2,
      speed: 0.12 + (i % 4) * 0.04,
      radius: 0.3 + (i % 3) * 0.08,
      colour: COLOURS[i % COLOURS.length],
    }));
    this.combo = [];
    this.linkLeft = null;
    this.grinding = false;
    this.offerOpen = false;
    this.pendingLevels = 0;
    this.autoplay = null;
    this.tagsOn = true;
    this.hud.hideTitle();
    this.hud.setDevice(null);
    this.hud.setPaused(false);
    this.hud.setLink('ok');
    this.hud.setYou(YOU);
    this.hud.setPlayers(this.players());
    this.hud.setRound(this.round);
    this.hud.setMe(this.me);
    this.hud.setScores(this.rows());
    this.hud.setCombo(null);
    this.hud.update(this.clock);
  }

  players(): PlayerInfo[] {
    return [
      { id: YOU, name: this.name, level: this.me.level, score: this.me.score, alive: this.me.alive, board: null },
      ...this.bots.map((b) => ({ id: b.id, name: b.name, level: b.level, score: b.score, alive: true, board: null })),
    ];
  }

  rows(): ScoreRow[] {
    return [
      [YOU, this.name, this.me.score, this.me.level, this.me.kills, this.me.deaths, this.me.bestCombo],
      ...this.bots.map((b): ScoreRow => [b.id, b.name, b.score, b.level, b.kills, b.deaths, b.best]),
    ];
  }

  // ---- Combos ----

  comboInput(): ComboInput | null {
    if (this.combo.length === 0) return null;
    return { tricks: this.combo, score: scoreCombo(this.combo, this.me.stats.multGrowth), linkLeft: this.linkLeft, linkFull: this.me.stats.linkWindow };
  }

  land(t: ComboTrick): void {
    this.grinding = false;
    this.combo = [...this.combo, t];
    this.linkLeft = this.me.stats.linkWindow;
  }

  /** In the air (the link is paused until the landing). */
  air(): void {
    if (this.combo.length) this.linkLeft = null;
  }

  grind(id: string): void {
    this.combo = [...this.combo, { id, spin: 0, seconds: 0, metres: 0 }];
    this.linkLeft = null;
    this.grinding = true;
  }

  endGrind(): void {
    this.grinding = false;
    this.linkLeft = this.me.stats.linkWindow;
  }

  bank(): number {
    if (!this.combo.length) return 0;
    const total = scoreCombo(this.combo, this.me.stats.multGrowth).total;
    this.combo = [];
    this.linkLeft = null;
    this.grinding = false;
    this.hud.setCombo(null);
    this.hud.comboBanked(total);
    // The room's word comes a moment later, as it does over the wire.
    window.setTimeout(() => {
      this.me = { ...this.me, bestCombo: Math.max(this.me.bestCombo, total) };
      this.gain(total);
    }, 500);
    return total;
  }

  bail(): void {
    this.combo = [];
    this.linkLeft = null;
    this.grinding = false;
    this.hud.comboBailed();
    this.hud.setCombo(null);
  }

  // ---- Points, levels, health ----

  gain(points: number): void {
    this.totalXp += points;
    const before = this.me.level;
    const lv = levelOf(this.totalXp);
    this.me = { ...this.me, score: this.me.score + points, level: lv.level, xp: lv.into, xpNext: lv.next };
    this.hud.setMe(this.me);
    this.hud.setScores(this.rows());
    if (lv.level > before) {
      this.pendingLevels += lv.level - before;
      if (!this.offerOpen) this.nextOffer();
    }
  }

  orb(value: number): void {
    this.hud.orbTaken(value);
    this.gain(value);
  }

  nextOffer(): void {
    if (this.pendingLevels <= 0) return;
    this.pendingLevels--;
    this.offerN++;
    const pool = availableCards(this.upgrades);
    const cards: Array<[string, number]> = [];
    // A varied hand for the demo: one of each kind when it can.
    for (const fam of ['trick', 'board', 'stat', 'wild', 'accessory']) {
      const c = pool.find((p) => p.family === fam && !cards.some((x) => x[0] === p.id) && (this.offerN + fam.length) % 2 === 0);
      if (c && cards.length < 3) cards.push([c.id, (this.upgrades[c.id] ?? 0) + 1]);
    }
    for (const c of pool) if (cards.length < 3 && !cards.some((x) => x[0] === c.id)) cards.push([c.id, (this.upgrades[c.id] ?? 0) + 1]);
    const msg: OfferMsg = { t: 'offer', n: this.offerN, cards, until: this.clock + OFFER.timeout };
    this.offerOpen = true;
    this.me = { ...this.me, shield: OFFER.timeout };
    this.hud.setMe(this.me);
    this.hud.offer(msg);
    this.currentOffer = msg;
  }

  currentOffer: OfferMsg | null = null;

  applyPick(cardId: string): void {
    if (!this.offerOpen) return;
    this.offerOpen = false;
    this.upgrades = applyPick(this.upgrades, cardId);
    const stats = computeStats(this.upgrades);
    this.me = { ...this.me, upgrades: Object.entries(this.upgrades), stats, maxHp: stats.maxHp, shield: 0 };
    this.hud.setMe(this.me);
    this.hud.picked({ t: 'picked', id: YOU, card: cardId, level: this.upgrades[cardId] });
    window.setTimeout(() => this.nextOffer(), 1100);
  }

  hit(amount: number, by = 'b0'): void {
    if (!this.me.alive) return;
    const hp = Math.max(0, this.me.hp - amount);
    this.hud.hits([[1, YOU, amount, hp <= 0 ? 1 : 0, by]]);
    this.hud.damageNumber(innerWidth / 2, innerHeight * 0.56, amount, 'me');
    if (hp <= 0) return this.die(by);
    this.me = { ...this.me, hp };
    this.hud.setMe(this.me);
  }

  die(by: string | null): void {
    this.bail();
    this.hud.death({ t: 'death', id: YOU, by, at: [0, 0, 0] });
    const drop = Math.floor(this.me.score * HEALTH.deathDrop);
    this.me = { ...this.me, alive: false, hp: 0, score: this.me.score - drop, deaths: this.me.deaths + 1, respawnIn: HEALTH.respawnSeconds };
    this.hud.setMe(this.me);
    const bot = this.bots.find((b) => b.id === by);
    if (bot) {
      bot.kills++;
      bot.score += drop / 2 + 300;
    }
    this.hud.setScores(this.rows());
    this.respawnAt = this.clock + HEALTH.respawnSeconds;
  }

  respawnAt = Infinity;

  respawn(): void {
    this.respawnAt = Infinity;
    this.me = { ...this.me, alive: true, hp: this.me.maxHp, shield: HEALTH.respawnShield, respawnIn: 0 };
    this.hud.setMe(this.me);
  }

  // ---- The frame ----

  frame = (t: number) => {
    const real = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    const dt = this.running ? real * this.speed : 0;
    this.clock += dt;
    if (dt > 0) this.simulate(dt);
    for (const a of this.input.takeMenu()) if (this.hud.wantsMenu()) this.hud.menu(a);
    // The Action button shows while riding (cards included: the player keeps skating), not over menus.
    const st = this.hud.snapshot();
    this.input.render(this.round.phase === 'playing' && !st.title.shown && !st.paused.shown && !st.results.shown);
    this.input.enabled = !this.hud.wantsKeyboard();
    this.drawWorld();
    this.hud.setCombo(this.comboInput());
    this.hud.update(this.clock);
    requestAnimationFrame(this.frame);
  };

  simulate(dt: number): void {
    this.autoplay?.step(this.clock);
    if (this.grinding) {
      const last = this.combo[this.combo.length - 1];
      this.combo = [...this.combo.slice(0, -1), { ...last, seconds: last.seconds + dt }];
    } else if (this.linkLeft !== null) {
      this.linkLeft -= dt;
      if (this.linkLeft <= 0) this.bank();
    }
    if (this.clock >= this.respawnAt) this.respawn();
    if (this.me.shield > 0) this.me.shield = Math.max(0, this.me.shield - dt);
    // Bots skate around and score.
    for (const b of this.bots) {
      b.angle += b.speed * dt;
      if (Math.random() < dt * 0.15) b.score += 40 + Math.floor(Math.random() * 400);
    }
    if (this.round.phase === 'playing' && this.round.endsAt !== null && this.clock >= this.round.endsAt && !this.autoplay) {
      this.round = { ...this.round, endsAt: this.clock + 163 };
      this.hud.setRound(this.round);
    }
  }

  drawWorld(): void {
    if (!this.tagsOn || this.round.phase !== 'playing') return;
    const w = innerWidth;
    const h = innerHeight;
    for (const b of this.bots) {
      // Ellipses around the rider; the far half of each is "behind the planet" and gets no tag.
      const s = Math.sin(b.angle);
      if (s < -0.35) continue;
      const x = w / 2 + Math.cos(b.angle) * w * b.radius * 1.3;
      const y = h * 0.5 - s * h * 0.16 + b.radius * h * 0.1;
      this.hud.tag(b.id, b.name, b.hp, x, y, { colour: b.colour, level: b.level, scale: 0.75 + 0.35 * (s + 0.35) });
    }
    const target = this.bots[0];
    const s = Math.sin(target.angle);
    this.hud.pointer(s < -0.35 ? w / 2 + Math.cos(target.angle) * w : null, h * 0.2, s < -0.35);
  }

  key(e: KeyboardEvent): void {
    if (this.hud.wantsKeyboard()) return;
    switch (e.code) {
      case 'Escape':
        this.hud.setPaused(!this.hud.snapshot().paused.shown);
        break;
      case 'KeyT':
        this.land(pickTrick(this.combo.length));
        break;
      case 'KeyG':
        if (this.grinding) this.endGrind();
        else this.grind('Smith');
        break;
      case 'KeyB':
        this.bank();
        break;
      case 'KeyX':
        this.bail();
        break;
      case 'KeyO':
        this.orb(60);
        break;
      case 'KeyH':
        this.hit(18);
        break;
      case 'KeyL':
        this.gain(this.me.xpNext - this.me.xp + 10);
        break;
      case 'KeyK':
        this.die('b1');
        break;
      case 'KeyV': {
        // What the card caps and hints name: keyboard, gamepad, touch.
        const order = ['keyboard', 'gamepad', 'touch'] as const;
        this.device = order[(order.indexOf(this.device) + 1) % order.length];
        this.hud.setDevice(this.device);
        this.hud.feed(`Device: ${this.device}`);
        break;
      }
    }
  }
}

const TRICK_CYCLE: ComboTrick[] = [
  { id: 'Ollie', spin: 0, seconds: 0, metres: 0 },
  { id: 'kickflip', spin: 360, seconds: 0, metres: 0 },
  { id: 'shoveit', spin: 0, seconds: 0, metres: 0 },
  { id: 'kickflip', spin: 0, seconds: 0, metres: 0 },
  { id: 'VertAir', spin: 540, seconds: 0, metres: 1.8 },
  { id: 'heelflip', spin: 180, seconds: 0, metres: 0 },
  { id: 'kickflip', spin: 0, seconds: 0, metres: 0 },
];
const pickTrick = (i: number) => TRICK_CYCLE[i % TRICK_CYCLE.length];

function makeMe(over: Partial<PrivateState> = {}): PrivateState {
  const stats = computeStats({});
  return {
    alive: true,
    hp: 100,
    maxHp: 100,
    score: 0,
    level: 1,
    xp: 0,
    xpNext: 650,
    shield: 0,
    respawnIn: 0,
    upgrades: [],
    stats,
    secondWindUsed: false,
    kills: 0,
    deaths: 0,
    bestCombo: 0,
    ...over,
  };
}

// ---- The demo round ---------------------------------------------------------------------------------------------------

type Step = [number, (d: Demo) => void];

/** Steps at room-clock offsets from the start. */
class Timeline {
  private i = 0;
  readonly start: number;
  done = false;
  constructor(private readonly demo: Demo, private readonly steps: Step[]) {
    this.start = demo.clock;
  }
  step(now: number): void {
    while (this.i < this.steps.length && now - this.start >= this.steps[this.i][0]) this.steps[this.i++][1](this.demo);
    if (this.i >= this.steps.length) this.done = true;
  }
}

const T = (id: string, spin = 0, metres = 0): ComboTrick => ({ id, spin, seconds: 0, metres });
/** A combo from `at`: tricks landing every `gap` seconds, grinds lasting their seconds; banks itself when the link runs out. */
function comboSteps(at: number, parts: Array<ComboTrick | [string, number]>, gap = 0.9): Step[] {
  const out: Step[] = [];
  let t = at;
  for (const p of parts) {
    if (Array.isArray(p)) {
      const [id, secs] = p;
      out.push([t, (d) => d.grind(id)]);
      t += secs;
      out.push([t, (d) => d.endGrind()]);
      t += gap * 0.6;
    } else {
      out.push([t, (d) => d.air()]);
      t += gap * 0.5;
      out.push([t, (d) => d.land(p)]);
      t += gap * 0.5;
    }
  }
  return out;
}

function demoRound(): Step[] {
  const P = 5; // play starts after the countdown
  const PLAY = 55;
  const steps: Step[] = [
    [0, (d) => {
      // reset() drops any timeline (scenes start clean); this one keeps running.
      const timeline = d.autoplay;
      d.reset('countdown');
      d.autoplay = timeline;
      d.round = { ...d.round, phase: 'countdown', label: 'Mossy Knoll', endsAt: d.clock + ROUND.countdownSeconds };
      d.me = makeMe({ upgrades: [], stats: computeStats({}) });
      d.upgrades = {};
      d.totalXp = 0;
      d.bots.forEach((b) => ((b.score = 0), (b.level = 1), (b.kills = 0), (b.deaths = 0)));
      d.hud.setRound(d.round);
      d.hud.setMe(d.me);
      d.hud.setScores(d.rows());
    }],
    [P, (d) => {
      d.round = { ...d.round, phase: 'playing', endsAt: d.clock + PLAY };
      d.hud.setRound(d.round);
    }],
    [P + 1, (d) => d.orb(40)],
    ...comboSteps(P + 2, [T('Ollie'), T('kickflip'), ['50-50', 1.2], T('kickflip', 360)]),
    [P + 8, (d) => {
      const w = innerWidth;
      const h = innerHeight;
      d.hud.damageNumber(w * 0.42, h * 0.5, 36, 'mine');
      d.hud.damageNumber(w * 0.58, h * 0.48, 36, 'mine');
      d.hud.damageNumber(w * 0.5, h * 0.44, 52, 'mine', true);
      d.hud.damageNumber(w * 0.7, h * 0.42, 14, 'other');
    }],
    [P + 9, (d) => d.orb(60)],
    [P + 9.4, (d) => d.orb(120)],
    [P + 10, (d) => {
      d.hud.playerJoined({ id: 'b11', name: 'Kai', level: 1, score: 0, alive: true, board: null });
      d.hud.death({ t: 'death', id: 'b4', by: 'b0', at: [0, 0, 0] });
    }],
    ...comboSteps(P + 12, [T('kickflip'), T('kickflip'), ['Boardslide', 1.6], T('kickflip')]),
    [P + 16.6, (d) => d.bail()],
    [P + 17, (d) => d.hit(18)],
    [P + 18, (d) => d.hit(25)],
    [P + 19, (d) => d.orb(300)],
    [P + 19.3, (d) => d.gain(Math.max(0, d.me.xpNext - d.me.xp + 30))],
    // While riding the game passes only menu1..3 (the steering keys and the ollie stay skating).
    [P + 22.2, (d) => d.hud.menu('menu2')],
    ...comboSteps(P + 24, [T('Ollie'), T('heelflip', 180), ['Smith', 1.4], T('kickflip', 360), T('VertAir', 540, 2), ['50-50', 1], T('shoveit'), T('kickflip')], 0.7),
    [P + 33, (d) => d.hit(30, 'b0')],
    [P + 33.6, (d) => d.hit(30, 'b0')],
    [P + 34.2, (d) => d.hit(40, 'b0')],
    [P + 37.5, (d) => {
      d.hud.setScores(d.rows().map((r) => (r[0] === 'b1' ? [r[0], r[1], r[2], 5, r[4], r[5], r[6]] : r)));
      d.hud.picked({ t: 'picked', id: 'b2', card: 'b-fire', level: 1 });
    }],
    [P + 39.5, (d) => d.hud.setLink('reconnecting')],
    ...comboSteps(P + 41, [T('Ollie'), ['Boardslide', 0.8]]),
    [P + 42, (d) => d.hud.setLink('ok')],
    ...comboSteps(P + 46, [T('kickflip'), T('shoveit'), T('Ollie', 180)], 0.6),
    [P + PLAY, (d) => {
      d.round = { ...d.round, phase: 'results', endsAt: d.clock + ROUND.resultsSeconds };
      d.hud.setRound(d.round, d.rows());
    }],
    [P + PLAY + ROUND.resultsSeconds, (d) => {
      d.round = { ...d.round, phase: 'countdown', index: d.round.index + 1, label: 'Amber Hollow', endsAt: d.clock + ROUND.countdownSeconds };
      d.hud.setRound(d.round);
    }],
    [P + PLAY + ROUND.resultsSeconds + ROUND.countdownSeconds, (d) => {
      d.round = { ...d.round, phase: 'playing', endsAt: d.clock + ROUND.playSeconds };
      d.hud.setRound(d.round);
    }],
    [P + PLAY + ROUND.resultsSeconds + ROUND.countdownSeconds + 1.2, () => {}],
  ];
  return steps.sort((a, b) => a[0] - b[0]);
}

// ---- Scenes ------------------------------------------------------------------------------------------------------------

const LONG: ComboTrick[] = [
  T('Ollie'), T('kickflip', 360), { id: 'Boardslide', spin: 0, seconds: 1.1, metres: 0 }, T('heelflip'), T('kickflip'),
  T('VertAir', 540, 2.2), { id: 'Smith', spin: 0, seconds: 0.8, metres: 0 }, T('treflip', 180), T('kickflip'),
  T('shoveit'), { id: '50-50', spin: 0, seconds: 0.6, metres: 0 }, T('inwardHeel'), T('kickflip'), T('laser', 360),
  T('Ollie', 180), T('kickflip'),
];

/** Each scene sets the state and returns how long (ms) to let it settle before a screenshot. */
const SCENES: Record<string, (d: Demo) => number> = {
  title: (d) => {
    d.reset();
    d.hud.showTitle();
    d.hud.fillTitle('Rider');
    d.hud.setConnection('online', '5 skaters online');
    return 700;
  },
  'title-solo': (d) => {
    d.reset();
    d.hud.showTitle();
    d.hud.fillTitle('超级滑板手🛹', 'MOSS-42', true);
    d.hud.setConnection('solo', 'No server: playing solo');
    return 700;
  },
  waiting: (d) => {
    d.reset('waiting');
    d.tagsOn = false;
    return 400;
  },
  countdown: (d) => {
    d.reset('countdown');
    d.round = { ...d.round, phase: 'countdown', endsAt: d.clock + 2.4 };
    d.hud.setRound(d.round);
    d.tagsOn = false;
    return 600;
  },
  go: (d) => {
    d.reset('countdown');
    d.round = { ...d.round, phase: 'countdown', endsAt: d.clock + 0.01 };
    d.hud.setRound(d.round);
    d.round = { ...d.round, phase: 'playing', endsAt: d.clock + 300 };
    d.hud.setRound(d.round);
    return 380;
  },
  play: (d) => {
    d.reset();
    d.hud.feed([{ name: 'Ada' }, ' wiped out ', { name: 'Bo' }], 'kill');
    d.hud.feed([{ name: 'Cy' }, ' took Fire Deck'], 'card');
    return 500;
  },
  combo: (d) => {
    d.reset();
    d.combo = [T('Ollie'), T('kickflip', 360), { id: '50-50', spin: 0, seconds: 1.2, metres: 0 }, T('kickflip'), T('kickflip')];
    d.linkLeft = 1.2;
    return 600;
  },
  grind: (d) => {
    d.reset();
    d.combo = [T('Ollie'), T('heelflip', 180), { id: 'Smith', spin: 0, seconds: 1.7, metres: 0 }];
    d.linkLeft = null;
    return 600;
  },
  long: (d) => {
    d.reset();
    d.combo = LONG;
    d.linkLeft = 1.0;
    return 600;
  },
  urgent: (d) => {
    d.reset();
    d.combo = [T('kickflip'), T('shoveit'), T('Ollie', 360)];
    d.linkLeft = 0.35;
    return 500;
  },
  bank: (d) => {
    d.reset();
    d.combo = [T('Ollie'), T('kickflip', 360), { id: 'Boardslide', spin: 0, seconds: 1.4, metres: 0 }, T('heelflip')];
    d.linkLeft = 1;
    d.hud.setCombo(d.comboInput());
    d.hud.update(d.clock);
    d.combo = [];
    d.linkLeft = null;
    d.hud.setCombo(null);
    d.hud.comboBanked(6240);
    return 700;
  },
  'bank-huge': (d) => {
    d.reset();
    d.combo = LONG.slice(0, 9);
    d.linkLeft = 1;
    d.hud.setCombo(d.comboInput());
    d.hud.update(d.clock);
    d.combo = [];
    d.linkLeft = null;
    d.hud.setCombo(null);
    d.hud.comboBanked(72400);
    return 750;
  },
  bail: (d) => {
    d.reset();
    d.combo = [T('kickflip'), T('kickflip'), { id: 'Boardslide', spin: 0, seconds: 0.9, metres: 0 }, T('heelflip', 180)];
    d.linkLeft = 0.8;
    d.hud.setCombo(d.comboInput());
    d.hud.update(d.clock);
    d.combo = [];
    d.linkLeft = null;
    d.hud.comboBailed();
    d.hud.setCombo(null);
    return 330;
  },
  levelup: (d) => {
    d.reset();
    d.upgrades = { ...d.upgrades, 's-radius': 2 };
    d.hud.offer({ t: 'offer', n: 1, cards: [['s-radius', 3], ['t-varials', 1], ['b-fire', 1]], until: d.clock + 4.2 });
    d.offerOpen = true;
    d.offerN = 1;
    d.me = { ...d.me, shield: 4.2 };
    d.hud.setMe(d.me);
    return 700;
  },
  'levelup-pad': (d) => {
    const settle = SCENES.levelup(d);
    d.hud.setDevice('gamepad');
    return settle;
  },
  'levelup-picked': (d) => {
    d.reset();
    d.offerOpen = true;
    d.offerN = 1;
    d.hud.offer({ t: 'offer', n: 1, cards: [['a-rocket', 2], ['t-heelflip', 1], ['w-secondwind', 1]], until: d.clock + 5 });
    d.hud.update(d.clock);
    d.hud.menu('menu2');
    return 420;
  },
  'levelup-dead': (d) => {
    d.reset();
    d.die('b0');
    d.offerOpen = true;
    d.hud.offer({ t: 'offer', n: 2, cards: [['w-orbit', 2], ['s-link', 1], ['a-spikes', 1]], until: d.clock + 5.5 });
    return 700;
  },
  hit: (d) => {
    d.reset();
    d.me = { ...d.me, hp: 52 };
    d.hud.setMe(d.me);
    d.hud.update(d.clock);
    d.hit(24);
    return 160;
  },
  lowhp: (d) => {
    d.reset();
    d.me = { ...d.me, hp: 21 };
    d.hud.setMe(d.me);
    d.combo = [T('kickflip'), T('Ollie')];
    d.linkLeft = 1.3;
    return 600;
  },
  shield: (d) => {
    d.reset();
    d.me = { ...d.me, shield: 1.6 };
    d.hud.setMe(d.me);
    return 500;
  },
  death: (d) => {
    d.reset();
    d.die('b0');
    d.clock += 0.8;
    return 700;
  },
  last10: (d) => {
    d.reset('playing', 7.35);
    d.combo = [T('kickflip'), { id: 'Crooked', spin: 0, seconds: 0.7, metres: 0 }];
    d.linkLeft = 1.1;
    return 600;
  },
  results: (d) => {
    d.reset();
    d.bots[3].score = 13200;
    d.me = { ...d.me, score: 11850 };
    d.round = { ...d.round, phase: 'results', endsAt: d.clock + 8.2 };
    d.hud.setRound(d.round, d.rows());
    return 1100;
  },
  pause: (d) => {
    d.reset();
    d.upgrades = { ...d.upgrades, 't-heelflip': 1, 't-smith': 1, 't-treflip': 1 };
    d.me = { ...d.me, stats: computeStats(d.upgrades) };
    d.hud.setMe(d.me);
    d.hud.setPaused(true);
    return 500;
  },
  labels: (d) => {
    d.reset();
    for (let i = 11; i < 15; i++) d.bots.push({ ...d.bots[i - 11], id: `x${i}`, name: BOT_NAMES[i], angle: i * 0.9, radius: 0.2 + (i % 4) * 0.05 });
    const w = innerWidth;
    const h = innerHeight;
    d.drawWorld();
    d.hud.damageNumber(w * 0.44, h * 0.55, 38, 'mine');
    d.hud.damageNumber(w * 0.52, h * 0.5, 61, 'mine', true);
    d.hud.damageNumber(w * 0.6, h * 0.56, 22, 'mine');
    d.hud.damageNumber(w * 0.3, h * 0.4, 9, 'other');
    d.hud.damageNumber(w * 0.5, h * 0.62, 12, 'me');
    d.hud.pointer(-200, h * 0.3);
    return 160;
  },
  feed: (d) => {
    d.reset();
    d.hud.feed([{ name: 'Ada' }, ' wiped out ', { name: 'Bo' }], 'kill');
    d.hud.feed([{ name: 'You', you: true }, ' wiped out ', { name: '超级滑板手' }], 'kill');
    d.hud.feed([{ name: 'Bo' }, ' reached level 5'], 'level');
    d.hud.feed([{ name: 'Cy' }, ' took Fire Deck'], 'card');
    d.hud.feed([{ name: 'Dee 🛹' }, ' banked 24,800 · INSANE!'], 'kill');
    d.applyPick('t-varials');
    d.offerOpen = false;
    d.hud.picked({ t: 'picked', id: YOU, card: 't-varials', level: 1 });
    d.hud.offer({ t: 'offer', n: 9, cards: [['t-varials', 1], ['s-hp', 2], ['a-bell', 1]], until: d.clock + 0.001 });
    return 650;
  },
  offline: (d) => {
    d.reset();
    d.hud.setLink('reconnecting', 'Connection lost · reconnecting…');
    return 400;
  },
  stress: (d) => {
    d.reset();
    d.name = 'ＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷ';
    d.bots[0].name = '👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦';
    d.bots[0].score = 98_765_432;
    d.bots[1].name = '<img src=x onerror=alert(1)>';
    d.bots[1].score = 12_345_678;
    d.me = { ...d.me, score: 1_234_567, level: 42, xp: 9000, xpNext: 10900, hp: 1234, maxHp: 1250 };
    d.hud.setPlayers(d.players());
    d.hud.setMe(d.me);
    d.hud.setScores(d.rows());
    d.hud.feed([{ name: d.bots[1].name }, ' wiped out ', { name: d.bots[0].name }], 'kill');
    d.combo = LONG.concat(LONG).slice(0, 30);
    d.linkLeft = 1.4;
    d.drawWorld();
    return 600;
  },
  'stress-results': (d) => {
    d.reset();
    d.name = 'ＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷＷ';
    for (let i = 11; i < 15; i++) d.bots.push({ ...d.bots[0], id: `x${i}`, name: BOT_NAMES[i], score: 100 * i });
    d.bots[0].score = 98_765_432;
    d.me = { ...d.me, score: 50 };
    d.round = { ...d.round, phase: 'results', endsAt: d.clock + 11 };
    d.hud.setRound(d.round, d.rows());
    return 1100;
  },
  empty: (d) => {
    d.reset();
    d.bots = [];
    d.hud.setScores([]);
    d.round = { ...d.round, phase: 'results', endsAt: d.clock + 5 };
    d.hud.setRound(d.round, []);
    return 900;
  },
};

// ---- Boot ---------------------------------------------------------------------------------------------------------------

const demo = new Demo();
demo.reset();
const scene = params.get('scene');

function runScene(name: string): number {
  const fn = SCENES[name];
  if (!fn) throw new Error(`no scene ${name}`);
  demo.running = false;
  const settle = fn(demo);
  demo.hud.setPlayers(demo.players());
  return settle;
}

function startAutoplay(speed = 1): void {
  demo.reset();
  demo.speed = speed;
  demo.running = true;
  demo.autoplay = new Timeline(demo, demoRound());
}

declare global {
  interface Window {
    __hud: unknown;
  }
}
window.__hud = {
  hud: demo.hud,
  demo,
  scenes: Object.keys(SCENES),
  scene: runScene,
  state: () => demo.hud.snapshot(),
  autoplay: startAutoplay,
  done: () => !!demo.autoplay?.done,
};

if (scene) {
  document.documentElement.dataset.scene = scene;
  runScene(scene);
} else if (params.has('autoplay')) {
  startAutoplay(Number(params.get('speed')) || 1);
} else {
  buildPanel();
  if (!params.has('play')) {
    demo.hud.showTitle();
    demo.hud.setConnection('checking', 'Looking for the server…');
    window.setTimeout(() => demo.hud.setConnection('online', '5 skaters online'), 900);
  }
}

function buildPanel(): void {
  const panel = document.createElement('div');
  panel.id = 'demo';
  panel.dataset.ui = '';
  panel.className = 'closed';
  const toggle = document.createElement('button');
  toggle.className = 'demo-toggle';
  toggle.textContent = 'Demo panel';
  toggle.addEventListener('click', () => panel.classList.toggle('closed'));
  const body = document.createElement('div');
  body.className = 'demo-body';
  panel.append(toggle, body);
  const row = (label: string, buttons: Array<[string, () => void]>) => {
    const r = document.createElement('div');
    r.className = 'demo-row';
    const b = document.createElement('b');
    b.textContent = label;
    r.append(b);
    for (const [text, fn] of buttons) {
      const btn = document.createElement('button');
      btn.textContent = text;
      btn.addEventListener('click', () => {
        fn();
        (document.activeElement as HTMLElement | null)?.blur();
      });
      r.append(btn);
    }
    body.append(r);
  };
  const live = () => {
    demo.running = true;
    demo.speed = 1;
  };
  row('Round', [
    ['Demo round', () => startAutoplay(1)],
    ['Free play', () => (demo.reset(), live())],
    ['Title', () => demo.hud.showTitle()],
    ['Pause', () => demo.hud.setPaused(true)],
    ['Last 10 s', () => ((demo.round = { ...demo.round, endsAt: demo.clock + 10.5 }), demo.hud.setRound(demo.round))],
    ['Results', () => runScene('results')],
    ['Countdown', () => (runScene('countdown'), live())],
  ]);
  row('Combo', [
    ['Trick (T)', () => demo.land(pickTrick(demo.combo.length))],
    ['Grind (G)', () => (demo.grinding ? demo.endGrind() : demo.grind('Smith'))],
    ['Bank (B)', () => demo.bank()],
    ['Bail (X)', () => demo.bail()],
    ['Long', () => ((demo.combo = LONG), (demo.linkLeft = 1.6))],
  ]);
  row('Me', [
    ['Orb (O)', () => demo.orb(60)],
    ['Hit (H)', () => demo.hit(18)],
    ['Level up (L)', () => demo.gain(demo.me.xpNext - demo.me.xp + 10)],
    ['3 levels', () => demo.gain(demo.me.xpNext + 2600)],
    ['Die (K)', () => demo.die('b1')],
    ['Second wind', () => demo.hud.saved(YOU)],
  ]);
  row('World', [
    ['Feed', () => demo.hud.feed([{ name: 'Ada' }, ' wiped out ', { name: 'Bo' }], 'kill')],
    ['Numbers', () => runScene('labels')],
    ['Tags on/off', () => (demo.tagsOn = !demo.tagsOn)],
    ['Link lost', () => demo.hud.setLink('reconnecting')],
    ['Link ok', () => demo.hud.setLink('ok')],
  ]);
  row('Scene', Object.keys(SCENES).map((n): [string, () => void] => [n, () => runScene(n)]));
  document.body.append(panel);
}
