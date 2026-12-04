import type { App, CameraRig } from '../app/App';
import type { Hud, PlayRequest } from '../hud';
import { chooseTarget, cleanRoomCode, connectorFor, LoopbackConnection, memoWorlds, SOLO_BUILD, type Target } from '../net';
import { startUp } from './startup';
import { PLAYER_STATUS } from '../shared/protocol';
import { ROUND } from '../shared/rules';
import { buildGameWorld, GameWorld, worldSpec } from '../shared/world';
import { TERRAFORM } from '../shared/world/constants';
import { Sfx } from '../gameplay';
import { loadAssets, type GameAssets } from './Assets';
import { Ghosts } from './Ghosts';
import type { Command, GameInput, InputDevice, InputSource, MenuAction } from './input/Input';
import { Match, type MatchHost } from './Match';
import { SteerInput } from './TestDrive';
import type { Buildings } from '../buildings/Buildings';
import { TitleCity } from './TitleCity';
import { TitleOrbit } from './TitleOrbit';
import { DISPLAY, LOOK, setSoloRoom, SOLO } from './tuning';

/**
 * The game's composition root. It owns the App (Tinyplanet's renderer and render loop), the Hud, the input and the
 * sounds, shows the title over a slowly turning planet, and on Play opens a `Match` (one Session's life).
 *
 * A round's life (all from the Session's events, in Match):
 *
 *   welcome        a fresh start (also after a reconnect: a new player): the Hud gets everything, the round's world is
 *                  built (GameWorld from the seed and attempt, the App shows it, a PlanetWorld, the LocalSkater with
 *                  the helmet in your colour; the gameplay layer moves onto it) and the old one is disposed
 *   spawn (you)    the skater is put down there and shown; the input opens once the phase is `playing`
 *   death (you)    the combo is lost, the skater hidden and the input shut until the next `spawn`
 *   phase          results: input shut, the scoreboard, the camera pulls out to an orbit; countdown: the next world is
 *                  built, then the spawns place everyone on it; playing: go
 *   close          the session gave up (or was refused): back to the title
 *
 * The frame, called by the App before it draws: commands (pause, mute), menu routing (with cards open while riding
 * only 1 / 2 / 3, X / Y / B reach the Hud), the match (session, fixed ticks, reports, others, the layer, the labels,
 * the combo) or the title's orbit, the touch controls, and `hud.update` last.
 */

export type GamePhase = 'loading' | 'title' | 'match';

export interface GameOptions {
  /** The title's world, and the in-page room's seed in solo (a random one when not given). */
  seed: number;
  /** `?name=`, `?room=`, `?autoplay`, `?ghosts=`, `?roundSeconds=`, `?calm`. */
  params: URLSearchParams;
}

/** Seconds of the round, the results and the countdown for tests (`?roundSeconds=40`): the in-page room only. */
/**
 * `?terraform=1` pours the planet, `?terraform=0` does not; otherwise the TERRAFORM switch. It is for the title's planet
 * and the in-page room (solo, the artifact): a page joined to a server plays what the server's rounds say.
 */
export function terraformFrom(params: URLSearchParams): boolean {
  const v = params.get('terraform');
  return v === '1' ? true : v === '0' ? false : TERRAFORM;
}

function shortRounds(params: URLSearchParams): void {
  const play = Number(params.get('roundSeconds'));
  if (!(play > 0)) return;
  ROUND.playSeconds = play;
  ROUND.resultsSeconds = Math.min(ROUND.resultsSeconds, Math.max(3, play / 5));
  ROUND.countdownSeconds = Math.min(ROUND.countdownSeconds, 3);
}

export class Game implements CameraRig, MatchHost {
  phase: GamePhase = 'loading';
  /** The game's sounds (one for the page: the mute stays; each match points it at its session and layer). */
  readonly sfx = new Sfx();
  readonly steer: SteerInput;
  /** MatchHost: the board reads the autopilot, which is the player's input unless a test drives. */
  get source(): InputSource {
    return this.steer;
  }
  assets!: GameAssets;
  match: Match | null = null;
  /**
   * Tests only: set from the page (`__game.debug.game.holdBetween`) to make each change of world wait at the moment no
   * round is alive (`MatchHost.holdBetween`). Null for a player.
   */
  holdBetween: (() => Promise<void>) | null = null;
  target: Target | null = null;
  ghosts: Ghosts | null = null;
  titleWorld: GameWorld | null = null;
  /** The title planet's streets, landforms and buildings (null: a world without a city), shown while no match shows its own world. */
  titleCity: TitleCity | null = null;
  /** Why the last match ended (shown on the title, read by tests). */
  lastEnd: string | null = null;
  private assetsReady: Promise<GameAssets> | null = null;
  /** Why the game cannot start on this page (shown in place of Play), or null. */
  startFailed: string | null = null;
  private readonly orbit: TitleOrbit;
  private paused = false;
  private shownDevice: InputDevice | null = null;
  private readonly menuBuf: MenuAction[] = [];
  private readonly commandBuf: Command[] = [];
  private frames = 0;
  /** Game time (seconds): the sum of the frames' dt (each at most 0.1 s), or of a test's fixed ticks (`advance`). */
  clock = 0;
  private frameTime = 0;
  fps = 0;
  /** Seconds of the longest frame in the last half second (hitches). */
  worstFrame = 0;
  private worstAcc = 0;
  private starting = false;
  private titleCityShown = false;
  /** Milliseconds since the page's navigation: boot() began, its title city was built, the phase became 'title'. */
  bootMs: { start: number; city: number; title: number } | null = null;

  constructor(
    readonly app: App,
    readonly hud: Hud,
    readonly input: GameInput,
    private readonly status: HTMLElement,
    readonly options: GameOptions,
  ) {
    this.steer = new SteerInput(input);
    this.orbit = new TitleOrbit(app);
    shortRounds(options.params);
    hud.callbacks = {
      play: (req) => void this.play(req),
      pick: (card) => this.match?.session.pick(card),
      leave: () => this.ended('left'),
      pause: (open) => this.setPaused(open),
      sound: (on) => this.setMuted(!on),
    };
    hud.setSound(!this.sfx.muted);
    app.setCameraRig(this);
    // The debug menu's round shortcuts act on the solo room (online there is none in the page).
    setSoloRoom(() => this.loopbackRoom()?.authority ?? null);
  }

  /** Builds the title's world, loads what Play needs and finds out where to play. */
  async boot(): Promise<void> {
    const bootStart = performance.now();
    this.setStatus('Forming a tiny planet…');
    // Where Play will connect, asked at once (at most 1.5 s for the server's answer): known before the phase says
    // 'title', while the title's planet and city are built.
    const targetAsked = chooseTarget();
    await nextFrame();
    const world = new GameWorld(worldSpec(this.options.seed, 0, terraformFrom(this.options.params)));
    this.titleWorld = world;
    // Its city first, so the streets are never holes in the drawn (open) terrain.
    this.titleCity = await TitleCity.create(world, this.app, this.app.quality.level);
    const cityAt = performance.now();
    this.app.showWorld(world.spec.params, world.terrain, world.props, world.openTerrainIndices());
    this.showTitleCity();
    this.target = await targetAsked.catch(() => null);
    this.setPhase('title');
    this.bootMs = { start: Math.round(bootStart), city: Math.round(cityAt), title: Math.round(performance.now()) };
    document.body.classList.add('ready');
    // A solo-only build (VITE_SOLO: the artifact) has no room to offer: the name and Play only.
    if (SOLO_BUILD) this.hud.setSoloOnly(true);
    this.hud.setConnection('checking', SOLO_BUILD ? 'Getting ready…' : 'Looking for the server…');
    this.setStatus('Loading the skate park…');
    this.assetsReady = loadAssets((done, total) => {
      if (this.phase === 'title' && done < total && !this.startFailed) this.setStatus(`Loading the skate park… ${done}/${total}`);
    });
    const started = await startUp({ assets: () => this.assetsReady!, target: () => targetAsked });
    if (!started.ok) {
      // Nothing to play: say why, in place of Play, and keep saying it.
      this.startFailed = started.message;
      this.hud.setPlayable(false);
      this.hud.setConnection('offline', 'Cannot start here');
      this.setStatus(started.message);
      return;
    }
    const target = started.target;
    this.assets = started.assets;
    this.target = target;
    if (this.phase === 'title') this.setStatus(null);
    await this.showConnection(target);
    const p = this.options.params;
    if (p.has('name') || p.has('room')) this.hud.fillTitle(p.get('name') ?? '', p.get('room') ?? '', target.kind === 'loopback');
    if (p.has('autoplay')) void this.play({ name: p.get('name') ?? 'Skater', room: p.get('room'), solo: target.kind === 'loopback' });
  }

  private async showConnection(target: Target): Promise<void> {
    if (target.kind === 'loopback') {
      this.hud.setConnection('solo', target.why === '?solo' ? 'Solo: the room runs in this page' : 'No server: playing solo');
      return;
    }
    try {
      const url = new URL(target.url);
      url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
      url.pathname = '/health';
      url.search = '';
      const res = await fetch(url.toString());
      const body = (await res.json()) as { players?: number };
      const n = body.players ?? 0;
      this.hud.setConnection('online', `${n} skater${n === 1 ? '' : 's'} online`);
    } catch {
      this.hud.setConnection('online', 'Online');
    }
  }

  /** The title's city stands on the planet until a match shows its own world, and again after it. */
  private showTitleCity(): void {
    const on = !!this.titleCity && !this.match?.shownWorld;
    if (on === this.titleCityShown) return;
    this.titleCityShown = on;
    this.titleCity?.show(this.app, on);
  }

  private setPhase(phase: GamePhase): void {
    this.phase = phase;
    if (phase === 'title') {
      this.orbit.reset();
      this.hud.showTitle();
    }
  }

  /** The line over the planet while something loads. */
  setStatus(text: string | null): void {
    this.status.textContent = text ?? '';
    this.status.hidden = !text;
  }

  // ---- Play and leave ---------------------------------------------------------------------------------------------

  /** Play: this press is the gesture that lets audio start (the board's and the game's start on it). */
  async play(req: PlayRequest): Promise<void> {
    if (this.match || this.starting || this.phase === 'loading' || this.startFailed) return;
    this.starting = true;
    try {
      if (!this.assets) {
        this.setStatus('Loading the skate park…');
        this.assets = await this.assetsReady!;
      }
      const target = this.target ?? (await chooseTarget());
      const solo = req.solo || target.kind === 'loopback';
      const room = cleanRoomCode(req.room) ?? target.room;
      let connect;
      let worlds = null;
      if (solo) {
        const terraform = terraformFrom(this.options.params);
        worlds = memoWorlds((seed) => buildGameWorld(seed, { terraform }));
        connect = connectorFor({ kind: 'loopback', room, why: 'solo' }, {
          seed: this.options.seed,
          buildWorld: worlds,
          // ?calm: no enemies (practising lines, tests).
          calm: this.options.params.has('calm'),
          // The debug menu's round knobs: read live by this room only (a server's room never sees them).
          tuning: SOLO,
        });
      } else {
        const url = new URL((target as Extract<Target, { kind: 'server' }>).url);
        if (room) url.searchParams.set('room', room);
        else url.searchParams.delete('room');
        connect = connectorFor({ kind: 'server', url: url.toString(), room, why: target.why });
      }
      this.hud.hideTitle();
      this.orbit.release();
      this.input.enableTouch();
      this.paused = false;
      this.lastEnd = null;
      this.setStatus('Joining…');
      this.match = new Match(this, { name: req.name, connect, worlds, solo, now: solo ? () => this.clock : undefined });
      this.phase = 'match';
      const ghosts = Number(this.options.params.get('ghosts')) || 0;
      if (solo && ghosts > 0) this.ghosts = new Ghosts(this.match, Math.min(4, ghosts));
    } finally {
      this.starting = false;
    }
  }

  /** The match is over: back to the title, its world and its orbit. */
  ended(why: string, lasting?: string): void {
    if (!this.match) return;
    this.lastEnd = why;
    this.ghosts?.dispose();
    this.ghosts = null;
    this.steer.steer(null, null);
    const m = this.match;
    this.match = null;
    m.dispose();
    this.paused = false;
    this.hud.setPaused(false);
    this.hud.setLink('ok');
    this.hud.setRound({ phase: 'waiting', index: 0, seed: 0, attempt: 0, terraform: false, world: 0, label: '', endsAt: null, next: null });
    this.input.disableTouch();
    const w = this.titleWorld;
    if (w) this.app.showWorld(w.spec.params, w.terrain, w.props, w.openTerrainIndices());
    this.showTitleCity();
    this.setStatus(lasting ?? null);
    this.setPhase('title');
    if (why !== 'left') this.hud.setConnection(this.target?.kind === 'server' ? 'offline' : 'solo', why);
  }

  setPaused(open: boolean): void {
    if (!this.match) return;
    this.paused = open;
    this.hud.setPaused(open);
    this.match.setPaused(open);
  }

  // ---- The frame --------------------------------------------------------------------------------------------------

  /** The App's per-frame call (it is the App's camera rig). */
  update(dt: number): void {
    this.clock += dt;
    this.countFrame(dt);
    const hud = this.hud;
    const input = this.input;
    for (const c of input.takeCommands(this.commandBuf)) {
      if (c === 'mute') this.setMuted(!this.sfx.muted);
      else if (c === 'pause' && this.match && this.match.session.round?.phase !== 'results') this.setPaused(!this.paused);
      else if (c === 'debug') hud.toggleDebug();
    }
    this.debugKnobs();
    // Menus: with the cards open while riding, only the card keys; everything only while a real menu is up.
    const realMenu = this.phase === 'title' || this.paused;
    const actions = input.takeMenu(this.menuBuf);
    if (hud.wantsMenu()) {
      for (const a of actions) if (realMenu || a === 'menu1' || a === 'menu2' || a === 'menu3') hud.menu(a);
    }
    if (input.device !== this.shownDevice) {
      this.shownDevice = input.device;
      hud.setDevice(input.device);
    }
    input.enabled = !hud.wantsKeyboard();
    const m = this.match;
    let now = performance.now() / 1000;
    if (m) {
      m.update(dt);
      now = m.session.ready ? m.session.roomTime() : now;
      this.ghosts?.update(dt);
    } else {
      // The title's orbit frames the planet in the room the title leaves it.
      this.orbit.frame = this.phase === 'title' ? hud.titleFrame() : null;
      this.orbit.update(dt);
    }
    this.showTitleCity();
    if (this.titleCityShown) this.titleCity!.update(this.app, this.clock);
    const phase = m?.session.round?.phase;
    input.render(!!m && phase === 'playing' && !this.paused && m.alive);
    hud.update(now);
  }

  /** The debug menu's look and display knobs (tuning.ts), read every frame: a change shows on this one. */
  private debugKnobs(): void {
    this.app.setLookScale(LOOK);
    this.app.setRenderScale(DISPLAY.renderScale);
    this.hud.setHudHidden(DISPLAY.hideHud);
    const ms = Math.round(this.worstFrame * 1000);
    this.hud.setFrameText(DISPLAY.frameTime ? `${Math.round(this.fps)} fps · slowest frame ${ms} ms` : null);
  }

  setMuted(muted: boolean): void {
    // The board's sounds go with it (Sfx.muteWith), but a board that is not on the planet stays silent.
    this.sfx.setMuted(muted);
    this.hud.setSound(!muted);
    const rig = this.match?.view?.skater.rig;
    if (rig && !(this.match?.alive && this.match.spawned)) rig.audio.muted = true;
    this.hud.notice(muted ? 'SOUND OFF' : 'SOUND ON', 'M toggles', 'info', 1.2);
  }

  private countFrame(dt: number): void {
    this.frames++;
    this.frameTime += dt;
    this.worstAcc = Math.max(this.worstAcc, dt);
    if (this.frameTime >= 0.5) {
      this.fps = this.frames / this.frameTime;
      this.worstFrame = this.worstAcc;
      this.frames = 0;
      this.frameTime = 0;
      this.worstAcc = 0;
    }
  }

  // ---- `window.__game.state()` ------------------------------------------------------------------------------------

  state() {
    const m = this.match;
    const s = m?.session ?? null;
    const view = m?.view ?? null;
    const world = view?.world ?? this.titleWorld;
    const me = s?.me ?? null;
    const tricks = m?.tracker.tricks ?? [];
    const layerStats = m?.layer?.stats() ?? null;
    const info = this.app.renderer.info;
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
    let players = 0;
    if (s) for (const p of s.players.values()) if (p.id) players++;
    const round = s?.round ?? null;
    const now = s?.ready ? s.roomTime() : null;
    const pm = m?.positionPM() ?? null;
    const sk = view?.skater ?? null;
    const sample = s?.ready ? s.sample() : null;
    let standIns = 0;
    let remotesAlive = 0;
    if (sample) {
      for (const p of sample.players) {
        if (p.id === s!.you) continue;
        if ((p.status & PLAYER_STATUS.alive) === 0) continue;
        if (p.packTo.length === 0) standIns++;
        else remotesAlive++;
      }
    }
    return {
      phase: m ? (m.isBuilding ? 'building' : !s?.ready ? 'joining' : (round?.phase ?? 'joining')) : this.phase,
      fps: round1(this.fps),
      worstFrameMs: Math.round(this.worstFrame * 1000),
      quality: this.app.quality.level,
      world: world ? { seed: world.spec.seed, attempt: world.spec.attempt, name: world.spec.params.name, label: world.spec.label, radiusMetres: round2(world.radius), terraform: world.spec.terraform, fingerprint: world.fingerprint, buildMs: Math.round(world.buildMs + world.terraformMs) } : null,
      connection: this.target ? { kind: this.target.kind, why: this.target.why } : null,
      status: s?.status ?? null,
      lastEnd: this.lastEnd,
      solo: m?.solo ?? null,
      you: s?.you ?? null,
      round: round ? { phase: round.phase, index: round.index, seed: round.seed, attempt: round.attempt, terraform: round.terraform, world: round.world, label: round.label, left: round.endsAt != null && now != null ? round2(round.endsAt - now) : null } : null,
      roomTime: now != null ? round2(now) : null,
      spawned: m?.spawned ?? false,
      alive: m?.alive ?? false,
      paused: this.paused,
      muted: this.sfx.muted,
      startFailed: this.startFailed,
      sfx: this.sfx.stats(),
      device: this.input.device,
      pm: pm ? pm.map(round3) : null,
      speed: sk ? round2(sk.speed) : null,
      grounded: sk?.grounded ?? null,
      grinding: sk?.grinding ?? null,
      airborne: sk?.airborne ?? null,
      stunned: m?.tracker.stunned ?? null,
      combo: tricks.length ? { tricks: tricks.map((t) => t.id), linkLeft: m!.tracker.linkLeft } : null,
      score: me?.score ?? null,
      hp: me?.hp ?? null,
      shield: me ? round2(me.shield) : null,
      maxHp: me?.maxHp ?? null,
      level: me?.level ?? null,
      xp: me ? { xp: me.xp, next: me.xpNext } : null,
      upgrades: me?.upgrades ?? null,
      unlocked: m?.stats.tricks.length ?? null,
      offer: s?.offer ? { n: s.offer.n, cards: s.offer.cards } : null,
      players,
      remotes: m?.remotes.describe() ?? [],
      remotesAlive,
      standIns,
      enemies: sample?.enemies.length ?? 0,
      orbs: s?.orbs.size ?? 0,
      layer: layerStats,
      // The last frame's draw calls and triangles (the renderer's count of its last render), the dressing's share.
      render: { calls: info.render.calls, triangles: info.render.triangles },
      dressing: view ? { drawn: view.dressing.stats.drawn, triangles: view.dressing.stats.triangles.total } : null,
      // The city: the world's lots, the buildings standing on them (the round's, or the title's while it shows), their
      // triangles and what they took (ms: designs, meshing, the constructor; prebaked: baked ahead by prewarm).
      // The chase camera among the buildings: metres pulled in on the last frame, frames it was pulled in.
      camera: view
        ? {
            pulled: Math.round(view.street.pulled * 100) / 100,
            pulledFrames: view.street.pulledFrames,
            lifted: Math.round(view.street.lifted * 100) / 100,
            furniturePulled: Math.round(view.street.furniturePulled * 100) / 100,
            furnitureFrames: view.street.furnitureFrames,
            // Degrees swung up over the rider for a wall on the last frame, frames swung, the least distance (m).
            swung: Math.round((view.street.swung * 180) / Math.PI),
            swungFrames: view.street.swungFrames,
            least: Math.round(view.street.least * 100) / 100,
          }
        : null,
      city: world ? cityState(world, view?.buildings ?? (this.titleCityShown ? this.titleCity?.buildings : null) ?? null, view ? 'round' : 'title') : null,
      counts: m ? { ...m.counts } : null,
      bailsBy: m ? { ...m.bailsBy } : null,
      between: m ? m.between.map((x) => ({ ...x })) : [],
      boot: this.bootMs,
      // The title's ground (TitleCity.groundState): drawn whole on the first frame that drew it.
      titleGround: this.titleCity ? this.titleCity.groundState : null,
      firstOfferAt: m?.firstOfferAt ?? null,
      roundStartedAt: m?.roundStartedAt ?? null,
      buildMs: m ? (Object.fromEntries(Object.entries(m.buildMs).map(([k, v]) => [k, Math.round(v)])) as Record<keyof typeof m.buildMs, number>) : null,
      memory: { heapMb: heap != null ? round1(heap / 1048576) : null, geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs?.length ?? 0, sceneObjects: countObjects(this.app) },
      ghosts: this.ghosts?.count ?? 0,
      errors: [] as string[],
    };
  }

  /** The solo room, for tests (null online). */
  loopbackRoom() {
    const c = this.match?.session.connection;
    return c instanceof LoopbackConnection ? c.room : null;
  }
}

function countObjects(app: App): number {
  let n = 0;
  app.scene.traverse(() => n++);
  return n;
}

function nextFrame(): Promise<void> {
  return new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

function cityState(world: GameWorld, b: Buildings | null, on: 'round' | 'title') {
  return {
    on,
    lots: world.lots.length,
    hasCity: !!world.city,
    buildings: b ? b.stats.lots : 0,
    triangles: b ? b.stats.triangles : 0,
    prebaked: b ? b.prebaked : false,
    ms: b ? { design: Math.round(b.stats.ms.design), mesh: Math.round(b.stats.ms.mesh), total: Math.round(b.stats.ms.total) } : null,
  };
}
