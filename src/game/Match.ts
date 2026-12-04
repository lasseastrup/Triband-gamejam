import RAPIER from '@dimforge/rapier3d-compat';
import { liveLandformResources } from '../world/PlanetWorld';
import * as THREE from 'three';
import { packBoard } from '../skate/mirror.js';
import type { App } from '../app/App';
import { Buildings } from '../buildings/Buildings';
import { Dressing } from '../dressing';
import { FurnitureSight } from '../dressing/sight';
import { GameplayLayer, type Sfx } from '../gameplay';
import type { Hud } from '../hud';
import { Session, type Sample, type SessionEvents } from '../net';
import type { BoardEvent } from '../rider/SkaterRig';
import type { BearAvatar } from '../rider/bear';
import type { NextWorld, PhaseMsg, PrivateState, Report, RoundInfo, SpawnMsg, WelcomeMsg } from '../shared/protocol';
import { computeStats, REPORT_HZ, scoreCombo, type ComboScore, type ComboTrick, type Stats } from '../shared/rules';
import { normalize, scale, type Vec3 } from '../shared/math';
import { GameWorld, worldSpec } from '../shared/world';
import { LocalSkater, type BailEvent } from '../world/LocalSkater';
import { PHYSICS_DT, PlanetWorld } from '../world/PlanetWorld';
import type { GameAssets } from './Assets';
import type { GameInput, InputSource } from './input/Input';
import { applyBoardLook, colourOf } from './looks';
import { OVER_HEAD_BONE, Remotes } from './Remotes';
import { applyBoardStats, RocketTail, type RocketBoard } from './skater/boardStats';
import { ComboTracker, type TrackerBoard, type TrackerEvent } from './skater/ComboTracker';
import { cancelOllieCharge, GatedInput, type ChargingBoard } from './skater/GatedInput';
import { StreetCamera } from './StreetCamera';
import { TitleOrbit } from './TitleOrbit';
import { STREET } from './tuning';
import { WorldLabels } from './WorldLabels';

/** The board's fixed tick (the physics step), and the most ticks one frame may run. */
const TICK = PHYSICS_DT;
const MAX_TICKS = 5;
/** Board events carried in one report, at most. */
const EVENTS_PER_REPORT = 12;
/** A head over the board, metres. */
const HEAD_METRES = 1.9;
/** Waves within this of you are counted as near (metres along the ground; for the tests). */
const WAVE_NEAR = 35;

/** What a match needs from the game around it. */
export interface MatchHost {
  readonly app: App;
  readonly hud: Hud;
  readonly input: GameInput;
  /** What the board reads: the player's input (or a test's autopilot over it). */
  readonly source: InputSource;
  /** The sounds (Game's, kept across matches for the mute): the match points them at its session and layer. */
  readonly sfx: Sfx;
  readonly assets: GameAssets;
  /** The line over the planet while something loads ("Forming a tiny planet…"); null hides it. */
  setStatus(text: string | null): void;
  /**
   * The match is over (left, refused, the connection gave up): back to the title. `lasting`: a line that stays over
   * the title until Play (why the match could not go on).
   */
  ended(why: string, lasting?: string): void;
  /**
   * Tests only (null for a player): awaited at each change of world at the moment `Match.between` is recorded, the old
   * round's view dropped and the new one not built, so a check can collect garbage and read a heap no round is alive in.
   */
  readonly holdBetween?: (() => Promise<void>) | null;
}

export interface MatchOptions {
  name: string;
  connect: ConstructorParameters<typeof Session>[0]['connect'];
  /** A world builder shared with an in-page room (solo), or null online. */
  worlds: ((seed: number) => GameWorld) | null;
  solo: boolean;
  /** The session's clock (seconds); default: the real clock. Solo passes the game's, so the in-page room and what you see of it run on the same time (and a test's `advance` moves both). */
  now?: () => number;
}

/**
 * One world's objects: the physics, the set dressing (masts, flags, shops, the monument...: drawn and solid), the
 * city's buildings on the world's lots (drawn and solid) and the local skater on it. A new round is a new one; the old is disposed.
 */
class RoundView {
  /** Milliseconds its parts took: the planet's physics and spots (PlanetWorld), the dressing, the buildings, the skater. */
  readonly ms = { planet: 0, dressing: 0, buildings: 0, skater: 0 };

  private constructor(
    readonly world: GameWorld,
    readonly pw: PlanetWorld,
    readonly dressing: Dressing,
    readonly buildings: Buildings,
    readonly skater: LocalSkater,
  ) {
    this.street = new StreetCamera(world, buildings, new FurnitureSight(dressing.drawn));
  }

  /** The chase camera among the buildings and the street furniture (it pulls in before a wall, over or before furniture). */
  readonly street: StreetCamera;

  static async create(app: App, world: GameWorld, assets: GameAssets, input: GatedInput, helmet: string): Promise<RoundView> {
    let t0 = performance.now();
    const pw = new PlanetWorld(RAPIER, world, assets.templates);
    const planet = performance.now() - t0;
    let dressing: Dressing | null = null;
    let buildings: Buildings | null = null;
    try {
      t0 = performance.now();
      // In planet metres under the world's visuals, like the spots' pieces; its masts, shops, monument and bleachers
      // are colliders on the planet's body.
      dressing = new Dressing({ world, quality: app.quality.level, light: app.planet.uniforms });
      pw.visuals.add(dressing.group);
      dressing.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
      const dressingMs = performance.now() - t0;
      t0 = performance.now();
      // The city's buildings, one per lot (none on a classic world): one mesh in the planet's light, a trimesh each on
      // the planet's body, so a wall is as solid as the ground. Baked ahead by Buildings.prewarm in enterWorld.
      buildings = new Buildings({ world, quality: app.quality.level, light: app.planet.uniforms });
      pw.visuals.add(buildings.group);
      buildings.addColliders(RAPIER, pw.physics, pw.planetBody, pw.park);
      const buildingsMs = performance.now() - t0;
      t0 = performance.now();
      const skater = await LocalSkater.create({ app, world: pw, input, helmet });
      const view = new RoundView(world, pw, dressing, buildings, skater);
      Object.assign(view.ms, { planet, dressing: dressingMs, buildings: buildingsMs, skater: performance.now() - t0 });
      return view;
    } catch (err) {
      buildings?.dispose();
      dressing?.dispose();
      pw.dispose();
      throw err;
    }
  }

  /** Per frame: the dressing's flags and lamps follow the clock and the sun; its point lights go to the lamps nearest `near` (PM). */
  render(app: App, time: number, near: Vec3): void {
    this.dressing.update(time, app.planet.uniforms.uSunDir.value, near);
    this.buildings.update(time, app.planet.uniforms.uSunDir.value, near);
  }

  dispose(): void {
    this.skater.dispose();
    this.buildings.dispose();
    this.dressing.dispose();
    this.pw.dispose();
  }
}

const _qi = new THREE.Quaternion();
const _pm = new THREE.Vector3();
const _head = new THREE.Vector3();
const _up = new THREE.Vector3();
const _inverse = new THREE.Matrix4();
const _right = new THREE.Vector3();
const _near: Vec3 = [0, 0, 0];
const _q = new THREE.Quaternion();

/**
 * One session's life: from Play to leaving. It turns the room's messages into rounds (a world built per round, the
 * local skater placed, killed and respawned as the room says), runs the frame (the board's fixed ticks, the reports,
 * the other skaters, the gameplay layer, the labels) and feeds the Hud. See "A round's life" in Game.ts.
 */
export class Match {
  readonly session: Session;
  readonly solo: boolean;
  view: RoundView | null = null;
  layer: GameplayLayer | null = null;
  readonly remotes: Remotes;
  readonly tracker = new ComboTracker();
  readonly rocket = new RocketTail();
  readonly gated: GatedInput;
  /** The pause screen is open (solo: the room and the board stand still). */
  paused = false;
  /** Your skater is on the planet (spawned on this world) and alive. */
  spawned = false;
  alive = false;
  stats: Stats = computeStats({});
  /** The last world change: the world (built here or taken from the solo room's), then the view (`RoundView.ms`). */
  /** The world the App shows for this match (from its first showWorld on): the title's city is hidden from then. */
  shownWorld: GameWorld | null = null;
  readonly buildMs = { world: 0, physics: 0, planet: 0, bake: 0, bakeLongest: 0, city: 0, cityLongest: 0, firstStep: 0, programs: 0, dressing: 0, buildings: 0, skater: 0, ahead: 0 };
  /** Online: the next round's world, built during the results (`buildAhead`), and which one it is. */
  private ahead: GameWorld | null = null;
  private aheadKey = '';
  /** Counters for tests and the report. */
  /** The bails by reason ('slam': a wall met too fast, 'catch', 'water', 'fell', 'flew'). */
  readonly bailsBy: Record<string, number> = {};
  /**
   * For tests: what the renderer and the scene hold at each change of world with no round's view alive (the old one
   * dropped, the new one not yet built, the old world's terrain still shown). What a disposed round leaves behind
   * shows here as growth from one change to the next; counts taken inside a round do not compare (planets differ, the
   * city's tiles stream in).
   */
  readonly between: Array<{ geometries: number; textures: number; programs: number; sceneObjects: number; landforms: number }> = [];
  readonly counts = { worlds: 0, banks: 0, bankedPoints: 0, bails: 0, waterBails: 0, deaths: 0, spawns: 0, wavesNear: 0, hurtByPlayers: 0, roomPaid: 0, wavesMine: 0, hitsDealt: 0, kills: 0, orbs: 0, orbPoints: 0, offers: 0, picks: 0, welcomes: 0, mismatches: 0 };
  /** Room time of the first offer of the round (null before), and the round's start. */
  firstOfferAt: number | null = null;
  /** The last report and board pack sent (test players replay them). */
  lastReport: Report | null = null;
  lastPack: unknown[] | null = null;
  roundStartedAt: number | null = null;
  private readonly worlds: ((seed: number) => GameWorld) | null;
  private readonly labels: WorldLabels;
  private readonly orbit: TitleOrbit;
  private worldKey = '';
  private buildToken = 0;
  private building = false;
  private pendingSpawn: SpawnMsg | null = null;
  /** Tests only: false makes a spawn move the board it has (the old way), to show what a fresh one changes. */
  freshSpawns = true;
  /** Milliseconds the last spawn took (the place, the fresh board and rider, the camera framed). */
  spawnMs = 0;
  private acc = 0;
  private sendClock = 0;
  /** The sender's clock stamped on every pack: game ticks since this match began (never resets with a round). */
  private simClock = 0;
  private readonly unsent: string[] = [];
  private statsKey = '';
  private comboKey = '';
  private comboScore: ComboScore | null = null;
  private readonly comboInput: { tricks: readonly ComboTrick[]; score: ComboScore; linkLeft: number | null; linkFull: number; grindLeft: number | null } = { tricks: [], score: scoreCombo([], 1), linkLeft: null, linkFull: 0, grindLeft: null };
  /** Lets the board's SkateAudio go from the Sfx mute. */
  private releaseAudio: (() => void) | null = null;
  /** The bear whose Head bone `head` is (your rider changes with the round view). */
  private headOf: BearAvatar | null = null;
  private head: THREE.Object3D | null = null;
  private disposed = false;
  private readonly offs: Array<() => void> = [];

  constructor(
    private readonly host: MatchHost,
    options: MatchOptions,
  ) {
    this.solo = options.solo;
    this.worlds = options.worlds;
    this.remotes = new Remotes(host.app.planet.spin);
    // Skate juice for the others' boards (dust, sparks): their events, as the playback reaches them.
    this.remotes.onBoardEvent = (id, e) => this.layer?.boardEvent(id, e);
    this.labels = new WorldLabels(host.app, host.hud);
    this.orbit = new TitleOrbit(host.app);
    this.gated = new GatedInput(host.source, () => !this.canRide());
    this.tracker.onBank = (tricks) => this.banked(tricks);
    this.tracker.onBail = (reason) => this.bailed(reason);
    this.session = new Session({ name: options.name, connect: options.connect, now: options.now });
    this.listen();
    // The sounds listen to the session themselves (waves, hits, orbs, deaths, the round's ticks, level-ups...).
    this.offs.push(host.sfx.attach(this.session));
  }

  // ---- The room's messages ----------------------------------------------------------------------------------------

  private listen(): void {
    const s = this.session;
    const hud = this.host.hud;
    const on = <K extends keyof SessionEvents>(event: K, fn: (value: SessionEvents[K]) => void) => this.offs.push(s.on(event, fn));
    on('welcome', (w: WelcomeMsg) => this.welcome(w));
    on('phase', (p: PhaseMsg) => this.phase(p));
    on('next', (m) => void this.buildAhead(m.next));
    on('spawn', (m: SpawnMsg) => {
      if (m.id === s.you) {
        this.pendingSpawn = m;
        this.applySpawn();
      }
    });
    on('death', (m: Parameters<Hud['death']>[0]) => {
      hud.death(m);
      if (m.id !== s.you) return;
      this.counts.deaths++;
      this.died();
    });
    on('me', (me: PrivateState) => {
      hud.setMe(me);
      this.takeStats(me);
      if (!me.alive && this.alive) this.died();
    });
    on('scores', (rows: Parameters<Hud['setScores']>[0]) => hud.setScores(rows));
    on('offer', (m: Parameters<Hud['offer']>[0]) => {
      hud.offer(m);
      this.counts.offers++;
      this.firstOfferAt ??= s.roomTime();
    });
    on('picked', (m: Parameters<Hud['picked']>[0]) => {
      hud.picked(m);
      if (m.id === s.you) this.counts.picks++;
    });
    on('saved', (m: { id: string }) => hud.saved(m.id));
    on('banked', (m: Parameters<Hud['banked']>[0]) => {
      hud.banked(m);
      // What the room paid for your combos (it scores them itself).
      if (m.by === s.you) this.counts.roomPaid += m.total;
    });
    on('hits', (m: { h: Parameters<Hud['hits']>[0] }) => {
      hud.hits(m.h);
      this.labels.queueHits(m.h);
      for (const h of m.h) {
        // Hurt by another player's wave (a player id, not an enemy's): counted for the tests.
        if (h[0] === 1 && h[1] === s.you && h[4] && h[4] !== s.you && s.players.has(h[4])) this.counts.hurtByPlayers += h[2];
        if (h[4] === s.you && h[0] === 0) {
          this.counts.hitsDealt++;
          if (h[3] === 1) this.counts.kills++;
        }
      }
    });
    on('join', (p: Parameters<Hud['playerJoined']>[0]) => hud.playerJoined(p));
    on('leave', (m: { id: string }) => {
      hud.playerLeft(m.id);
      this.remotes.remove(m.id);
    });
    on('took', (m: { by: string; value: number; ids: number[] }) => {
      if (m.by !== s.you || !m.by) return;
      this.counts.orbs += m.ids.length;
      this.counts.orbPoints += m.value;
      hud.orbTaken(m.value);
    });
    on('wave', (m: { by: string; at: [number, number, number]; damage: number }) => {
      const mine = m.by === s.you;
      if (mine) this.counts.wavesMine++;
      if (mine || this.near(m.at, WAVE_NEAR)) this.counts.wavesNear++;
    });
    on('snap', (m: Parameters<Remotes['onSnap']>[0]) => this.remotes.onSnap(m, s.you, performance.now() / 1000, s.players));
    on('status', (st: string) => {
      if (st === 'ready') hud.setLink('ok');
      else if (st === 'reconnecting') hud.setLink('reconnecting');
    });
    on('close', (c: { retryIn: number | null; reason: string }) => {
      if (c.retryIn === null) this.host.ended(s.status === 'refused' ? `The room refused: ${c.reason}` : 'Connection lost');
      else hud.setLink('reconnecting', `Reconnecting in ${Math.ceil(c.retryIn)} s…`);
    });
    on('refused', (m: { reason: string }) => this.host.ended(`The room refused: ${m.reason}`));
  }

  /** Every welcome is a fresh start (also after a reconnect: a new player with a new id). */
  private welcome(w: WelcomeMsg): void {
    const hud = this.host.hud;
    this.counts.welcomes++;
    hud.setYou(w.you);
    hud.setPlayers(w.players);
    hud.setRound(w.round);
    hud.setMe(w.me);
    hud.setScores(w.scores);
    if (w.offer) hud.offer(w.offer);
    hud.setLink('ok');
    this.remotes.clear();
    this.labels.clear();
    this.pendingSpawn = null;
    this.spawned = false;
    this.alive = w.me.alive;
    this.statsKey = '';
    this.takeStats(w.me);
    this.firstOfferAt = null;
    this.roundStartedAt = w.round.phase === 'playing' ? w.time : null;
    this.view?.skater.rig.setHelmetColor(colourOf(w.you));
    this.layer?.setPlayerColour(w.you, colourOf(w.you));
    void this.enterWorld(w.round);
    if (w.round.next) void this.buildAhead(w.round.next);
  }

  private phase(p: PhaseMsg): void {
    this.host.hud.setRound(p.round, p.results);
    const ph = p.round.phase;
    if (ph === 'results') {
      this.tracker.reset();
      this.rocket.cancel();
      this.orbit.reset();
    } else if (ph === 'countdown') {
      this.firstOfferAt = null;
      this.statsKey = '';
      this.takeStats(null);
      void this.enterWorld(p.round);
    } else if (ph === 'playing') {
      this.roundStartedAt = this.session.roomTime();
      void this.enterWorld(p.round);
    }
  }

  // ---- Worlds -----------------------------------------------------------------------------------------------------

  /**
   * The round's world: the in-page room's (solo, built once for both), or built here from the seed, the attempt and
   * whether the room pours it (the round says; this page's own switch does not count).
   */
  private worldFor(round: RoundInfo): GameWorld {
    const ahead = this.ahead;
    if (ahead && ahead.spec.seed === round.seed && ahead.spec.attempt === round.attempt && ahead.spec.terraform === round.terraform) {
      this.ahead = null;
      return ahead;
    }
    if (this.worlds) {
      const w = this.worlds(round.seed);
      if (w.spec.attempt === round.attempt && w.spec.terraform === round.terraform) return w;
    }
    return new GameWorld(worldSpec(round.seed, round.attempt, round.terraform));
  }

  /**
   * Online, the next round's world as soon as the room names it (a second into the results): built here behind the
   * scoreboard, so the countdown only builds the view. Solo has nothing to do: the in-page room built it for both.
   */
  private async buildAhead(next: NextWorld): Promise<void> {
    if (this.worlds) return;
    const key = `${next.seed}/${next.attempt}/${next.terraform ? 1 : 0}`;
    if (key === this.aheadKey || key === this.worldKey) return;
    this.aheadKey = key;
    // Let the scoreboard paint first.
    await nextFrame();
    await nextFrame();
    if (this.disposed || this.aheadKey !== key) return;
    const t0 = performance.now();
    this.ahead = new GameWorld(worldSpec(next.seed, next.attempt, next.terraform));
    this.buildMs.ahead = performance.now() - t0;
  }

  /** Builds the round's world if it is not the one on screen, and swaps the old one out. */
  private async enterWorld(round: RoundInfo): Promise<void> {
    const key = `${round.seed}/${round.attempt}/${round.terraform ? 1 : 0}`;
    if (key === this.worldKey) {
      this.applySpawn();
      return;
    }
    this.worldKey = key;
    // No more reports from the old world: the room has already placed this player on the new one, and a report from the
    // old board (sent while this builds, frames of it now the buildings bake in slices) would be refused at best and,
    // after a while, taken for a ride there. The new board reports once it is placed (applySpawn).
    this.spawned = false;
    const token = ++this.buildToken;
    this.building = true;
    this.host.setStatus('Forming a tiny planet…');
    // Let the line paint before the build takes the main thread.
    await nextFrame();
    await nextFrame();
    if (token !== this.buildToken || this.disposed) return;
    try {
      let t0 = performance.now();
      const world = this.worldFor(round);
      // The same spec must give the same planet: if this page planned other concrete than the room, riding it would
      // put you where the room thinks there is grass (or sea). Say so and stop, rather than play a wrong round.
      if (world.fingerprint !== round.world) {
        const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
        console.error(`world fingerprint ${hex(world.fingerprint)} here, ${hex(round.world)} in the room (seed ${round.seed}, attempt ${round.attempt}, terraform ${round.terraform})`);
        this.counts.mismatches++;
        this.host.ended(
          'This device built a different planet',
          `This device built a different planet from the room's (planet ${hex(world.fingerprint)} here, ${hex(round.world)} in the room), so the round cannot be played here. Reload the page; if it happens again, tell us which browser and device you are on.`,
        );
        return;
      }
      // The dressing's models and this world's layout, while the round loads (the Dressing in RoundView is then quick).
      Dressing.prewarm(world, undefined, this.host.app.quality.level);
      this.buildMs.world = performance.now() - t0;
      // The buildings' designs, mesh and colliders, baked now (in slices of about 12 ms, the loading line drawn between)
      // so RoundView only makes the GPU objects.
      const bake = await Buildings.prewarmAsync(world, this.host.app.quality.level, { sliceMs: 12 });
      if (token !== this.buildToken || this.disposed) return;
      this.buildMs.bake = bake.ms;
      this.buildMs.bakeLongest = bake.longest;
      this.dropView();
      const app = this.host.app;
      {
        const info = app.renderer.info;
        let sceneObjects = 0;
        app.scene.traverse(() => sceneObjects++);
        // Landform geometries and materials still alive (the title city's, which stays for the title, and nothing of a round).
        this.between.push({ geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs?.length ?? 0, sceneObjects, landforms: liveLandformResources() });
      }
      // A test's hold here (see MatchHost.holdBetween). The room does not wait: it is a slow load, as on a slow phone.
      const hold = this.host.holdBetween;
      if (hold) {
        await hold();
        if (token !== this.buildToken || this.disposed) return;
      }
      // Only the open terrain: under the city's streets and lots the poured ground and the buildings stand instead.
      app.showWorld(world.spec.params, world.terrain, world.props, world.openTerrainIndices());
      this.shownWorld = world;
      t0 = performance.now();
      const view = await RoundView.create(app, world, this.host.assets, this.gated, colourOf(this.session.you ?? ''));
      this.buildMs.physics = performance.now() - t0;
      Object.assign(this.buildMs, view.ms);
      if (token !== this.buildToken || this.disposed) {
        view.dispose();
        return;
      }
      // The city's ground, every tile, behind the loading line in slices of about 12 ms. Built in play (a tile a tick
      // round the board), a tile costs a frame 40 ms or more, and a long frame runs more ticks and so more tiles: the
      // first seconds of a round stuttered at 150 to 270 ms. Built here, every client has the whole city solid before
      // its first tick, the same everywhere.
      const city = view.pw.landforms.city;
      if (city) {
        const c0 = performance.now();
        let longest = 0;
        const near = world.spawnPoints[0] ?? [0, 1, 0];
        while (!city.complete) {
          const s0 = performance.now();
          city.ensure(near, 0, 12);
          longest = Math.max(longest, performance.now() - s0);
          await nextFrame();
          if (token !== this.buildToken || this.disposed) {
            view.dispose();
            return;
          }
        }
        this.buildMs.city = performance.now() - c0;
        this.buildMs.cityLongest = longest;
      }
      // One physics step here, behind the loading line: Rapier sorts every new collider into its broad phase on the
      // first step after it was added, and with the whole city's colliders in that is 40 to 60 ms (a Chrome profile of
      // the round's start: the first frame in control was the first `world.step`). The board this step moves is
      // replaced by the spawn's fresh one, so nothing of it is ridden.
      const s0 = performance.now();
      view.pw.step();
      this.buildMs.firstStep = performance.now() - s0;
      // A frame of its own (the loading line drawn between), so the frame that ends the load is short too.
      await nextFrame();
      if (token !== this.buildToken || this.disposed) {
        view.dispose();
        return;
      }
      const R = world.radius;
      if (!this.layer) {
        this.layer = new GameplayLayer({ world, colourOf });
        this.layer.attach(this.session);
        app.planet.spin.add(this.layer.group);
        this.host.sfx.setPlaces(this.layer, R);
      } else {
        this.layer.setWorld(world);
        this.host.sfx.setRadius(R);
      }
      // The shader programs of what the round will show (enemies, orbs, shots, effects: hidden until the first wave)
      // are started here, with the scene's lights, so the first wave does not stall a frame on compiling them (a 40 to
      // 50 ms frame in a profile of the round's start, in getProgramInfoLog). Only the layer: the whole scene at once
      // was a 4 s frame. The loading line is drawn between, so the driver finishes them before play.
      const p0 = performance.now();
      app.renderer.compile(this.layer.group, app.camera, app.scene);
      this.buildMs.programs = performance.now() - p0;
      await nextFrame();
      if (token !== this.buildToken || this.disposed) {
        view.dispose();
        return;
      }
      this.view = view;
      view.skater.onBail(this.onSkaterBail);
      this.counts.worlds++;
      this.releaseAudio = this.host.sfx.muteWith(view.skater.rig.audio);
      this.layer.group.scale.setScalar(1 / R);
      this.remotes.setRadius(R);
      // Hidden and still until the room places you.
      view.skater.group.visible = false;
      view.skater.rig.audio.muted = true;
      this.spawned = false;
      this.acc = 0;
      this.tracker.reset();
      this.rocket.cancel();
      this.applyStats();
      this.building = false;
      this.applySpawn();
    } finally {
      if (token === this.buildToken) {
        this.building = false;
        this.host.setStatus(null);
      }
    }
  }

  private dropView(): void {
    this.releaseAudio?.();
    this.releaseAudio = null;
    this.view?.dispose();
    this.view = null;
    this.spawned = false;
  }

  private applySpawn(): void {
    const s = this.pendingSpawn;
    const view = this.view;
    if (!s || !view || this.building) return;
    this.pendingSpawn = null;
    // A fresh board and rider (SkaterRig.fresh, through placeAt): nothing of the last ride comes along (the board's
    // timers and cadence, the rider's clip times, the camera the stick is read against), so the first second after a
    // spawn is the same ride whatever was ridden before. The rig hands the new board to its camera, audio and scorer;
    // everything here reads `rig.board` afresh each tick. Costs 2 to 4 ms (`spawnMs`).
    const t0 = performance.now();
    const d = normalize(s.dir);
    view.skater.placeAt(scale(d, view.world.groundRadius(d)), s.heading, 0, this.freshSpawns);
    this.spawnMs = performance.now() - t0;
    // The last board's events not yet sent are of a ride that is over; the street camera starts from no pull.
    this.unsent.length = 0;
    view.street.reset();
    view.skater.group.visible = true;
    view.skater.rig.audio.muted = this.host.sfx.muted;
    this.spawned = true;
    this.alive = true;
    this.counts.spawns++;
    this.tracker.reset();
    this.rocket.cancel();
    this.acc = 0;
    // Report the new place at once: the room takes this one as a teleport.
    this.sendClock = 1 / REPORT_HZ;
  }

  /**
   * Tests: a spawn here as the room's `spawn` message makes one (the same code path), at `dir` facing `heading`; the
   * room is told the jump is a teleport. False when there is no round view to spawn in.
   */
  respawnAt(dir: Vec3, heading: Vec3): boolean {
    const you = this.session.you;
    if (!this.view || !you || this.building) return false;
    this.pendingSpawn = { t: 'spawn', id: you, dir, heading, shield: 0 };
    this.applySpawn();
    this.session.bail(true);
    return true;
  }

  private died(): void {
    this.alive = false;
    this.tracker.bail('death');
    this.rocket.cancel();
    const view = this.view;
    if (view) {
      view.skater.group.visible = false;
      view.skater.rig.audio.muted = true;
      cancelOllieCharge(view.skater.rig.board as unknown as ChargingBoard);
    }
  }

  // ---- The rules on the board ---------------------------------------------------------------------------------------

  /** From `me`: the upgrades changed (or a fresh start: null is neutral) → the board, the tracker, the tricks. */
  private takeStats(me: PrivateState | null): void {
    const key = me ? me.upgrades.map(([c, l]) => `${c}${l}`).join(',') : '';
    if (key === this.statsKey && this.statsKey !== '') return;
    this.statsKey = key || '-';
    this.stats = me?.stats ?? computeStats({});
    this.applyStats();
  }

  private applyStats(): void {
    const st = this.stats;
    this.tracker.linkWindow = st.linkWindow;
    applyBoardStats(st);
    const view = this.view;
    if (!view) return;
    (view.skater.rig.board as unknown as { unlocked: Set<string> | null }).unlocked = new Set(st.tricks);
    applyBoardLook(view.skater.rig.model, st.board);
  }

  private canRide(): boolean {
    return this.session.round?.phase === 'playing' && this.alive && this.spawned && !this.paused && !this.tracker.stunned;
  }

  private banked(tricks: ComboTrick[]): void {
    if (!this.alive || this.session.round?.phase !== 'playing') return;
    if (!this.session.combo(tricks)) return;
    const total = scoreCombo(tricks, this.stats.multGrowth).total;
    this.counts.banks++;
    this.counts.bankedPoints += total;
    this.host.hud.comboBanked(total);
    if (this.stats.rocketBurst > 0) this.rocket.start(this.stats.rocketBurst, this.stats.rocketSeconds);
  }

  private bailed(reason: string): void {
    const view = this.view;
    if (view) {
      cancelOllieCharge(view.skater.rig.board as unknown as ChargingBoard);
      // Put back from the sea, a stunned rider cannot steer: the board stands where it was put until the stun ends,
      // rather than rolling off with them (downhill, back into the sea). Other bails coast on, the input neutral.
      if (reason === 'water') view.skater.hold(() => this.tracker.stunned);
    }
    this.rocket.cancel();
    if (reason === 'death') return;
    this.counts.bails++;
    this.bailsBy[reason] = (this.bailsBy[reason] ?? 0) + 1;
    // A water bail (and flying off the planet) puts the board somewhere else: the room lets that position through.
    this.session.bail(reason === 'water' || reason === 'flew');
    this.host.hud.comboBailed();
    const slam = reason === 'slam';
    const you = this.session.you;
    if (you) this.layer?.skate(you, slam ? 'slam' : 'bail');
    if (reason === 'water') {
      this.counts.waterBails++;
      this.host.sfx.play('splash');
    } else this.host.sfx.bail(slam);
  }

  /** LocalSkater's bails (water, fell, flew) go through the tracker, which stuns and calls `bailed`. */
  private onSkaterBail = (e: BailEvent): void => {
    // A dead rider's board, left to roll, is put back out of the sea but is no bail of theirs (no splash, no count).
    if (!this.alive) return;
    this.tracker.bail(e.reason);
  };

  // ---- The frame ------------------------------------------------------------------------------------------------

  /** The App's frame, through the Game: everything of a round, Hud feeding included except `hud.update`. */
  update(dt: number): void {
    const s = this.session;
    const frozen = this.solo && this.paused;
    s.update(frozen ? 0 : dt);
    const now = s.roomTime();
    const phase = s.round?.phase ?? null;
    const view = this.view;
    const step = frozen ? 0 : dt;
    if (view) {
      this.acc = Math.min(this.acc + step, TICK * MAX_TICKS);
      while (this.acc >= TICK) {
        this.tick(view);
        this.acc -= TICK;
      }
      view.skater.render(this.acc / TICK, step);
      this.localPM(view, _pm);
      // Never inside a wall, never a wall between it and you (unless the debug menu turned that off).
      view.buildings.group.updateWorldMatrix(true, false);
      if (STREET.on) view.street.apply(this.host.app.camera, view.buildings.group.matrixWorld, _pm, step);
      else view.street.reset();
      _near[0] = _pm.x;
      _near[1] = _pm.y;
      _near[2] = _pm.z;
      view.render(this.host.app, performance.now() / 1000, _near);
      if (phase === 'results') this.orbit.update(dt);
    }
    this.remotes.render(performance.now() / 1000, step, s.players);

    const layer = this.layer;
    let me: THREE.Vector3 | null = null;
    let sample: Sample | null = null;
    if (layer && view) {
      this.localPM(view, _pm);
      layer.setLocal(s.you, _pm, view.skater.grinding);
      sample = s.sample();
      layer.update(step, sample, now);
      layer.group.updateMatrixWorld();
      if (this.spawned && this.alive) {
        // Just over your helmet (the bear's Head bone, as posed), else a head's height over the board.
        const bone = this.headBone(view);
        if (bone) {
          bone.getWorldPosition(_head).applyMatrix4(_inverse.copy(layer.group.matrixWorld).invert());
          _head.addScaledVector(_up.copy(_head).normalize(), OVER_HEAD_BONE);
        } else _head.copy(_pm).normalize().multiplyScalar(HEAD_METRES).add(_pm);
        me = _head.applyMatrix4(layer.group.matrixWorld);
      }
      this.labels.frame(sample, s.you, s.players, layer, this.remotes, me, view.world.radius);
      // The sounds hear from the board, in the layer's space (planet metres); the camera's right turned into it.
      const cam = this.host.app.camera;
      _right.setFromMatrixColumn(cam.matrixWorld, 0);
      layer.group.getWorldQuaternion(_q);
      this.host.sfx.frame(_pm, _right.applyQuaternion(_q.invert()).normalize());
    }
    this.feedCombo(phase);
  }

  private tick(view: RoundView): void {
    const board = view.skater.rig.board;
    this.rocket.step(TICK, board as unknown as RocketBoard);
    const events = view.skater.tick();
    const before = this.tracker.tricks.length;
    this.tracker.step(TICK, board as unknown as TrackerBoard, events as readonly TrackerEvent[]);
    // A grind lasts GRIND_MAX_SECONDS at most: then the line lets go of the board (it pops off on the next tick).
    if (this.tracker.grindOver) view.skater.leaveGrind();
    const n = this.tracker.tricks.length;
    // A trick landed in the running combo: a tick that climbs with the multiplier (1, then + multGrowth each).
    if (n > before) this.host.sfx.trick(1 + (n - 1) * this.stats.multGrowth);
    const you = this.session.you;
    for (const e of events as readonly BoardEvent[]) {
      if (this.unsent.length < EVENTS_PER_REPORT) this.unsent.push(e.type);
      if (you) this.layer?.boardEvent(you, e as unknown as { type: string });
    }
    this.simClock += TICK;
    this.sendClock += TICK;
    if (this.sendClock >= 1 / REPORT_HZ) {
      this.sendClock -= 1 / REPORT_HZ;
      if (this.sendClock > 1 / REPORT_HZ) this.sendClock = 0;
      if (this.spawned) {
        // The pack's `extra` is this sender's clock: the others' playback stamps it, and a repeat is seen as one.
        const pack = packBoard(board, { events: this.unsent.slice() as never[], extra: Math.round(this.simClock * 1000) / 1000 as unknown as null });
        this.lastReport = view.skater.report();
        this.lastPack = pack as unknown[];
        this.session.report(this.lastReport, this.lastPack);
      }
      this.unsent.length = 0;
    }
  }

  /** Your bear's Head bone (looked up once per bear; null for a rider without one). */
  private headBone(view: RoundView): THREE.Object3D | null {
    const bear = view.skater.rig.bear;
    if (bear !== this.headOf) {
      this.headOf = bear;
      this.head = bear?.model.getObjectByName('Head') ?? null;
    }
    return this.head;
  }

  /** The board's planet-metre position after the last tick, into `out` (no allocation). */
  private localPM(view: RoundView, out: THREE.Vector3): THREE.Vector3 {
    const f = view.skater.frame;
    const p = view.skater.rig.board.chassis.position;
    _qi.set(-f.q[0], -f.q[1], -f.q[2], f.q[3]);
    return out.set(p.x - f.c[0], p.y - f.c[1], p.z - f.c[2]).applyQuaternion(_qi);
  }

  private feedCombo(phase: string | null): void {
    const hud = this.host.hud;
    const t = this.tracker.tricks;
    if (!t.length || !this.alive || phase !== 'playing') {
      hud.setCombo(null);
      this.comboKey = '';
      return;
    }
    const last = t[t.length - 1];
    // A grind's seconds tick every frame; a tenth of a second is plenty for the points on screen.
    const key = `${t.length}:${last.id}:${Math.floor(last.seconds * 10)}:${Math.floor(last.metres * 10)}:${Math.round(last.spin)}`;
    if (key !== this.comboKey || !this.comboScore) {
      this.comboKey = key;
      this.comboScore = scoreCombo(t, this.stats.multGrowth);
    }
    // One object, refilled each frame (the Hud reads it there and then).
    const c = this.comboInput;
    c.tricks = t;
    c.score = this.comboScore;
    c.linkLeft = this.tracker.linkLeft;
    c.linkFull = this.tracker.linkWindow;
    c.grindLeft = this.tracker.grindLeft;
    hud.setCombo(c);
  }

  /** Whether a ground direction is within `metres` of you. */
  private near(dir: readonly number[], metres: number): boolean {
    const view = this.view;
    if (!view || !this.spawned) return false;
    this.localPM(view, _pm).normalize();
    const d = Math.min(1, Math.max(-1, _pm.x * dir[0] + _pm.y * dir[1] + _pm.z * dir[2]));
    return Math.acos(d) * view.world.radius <= metres;
  }

  // ---- For the game and the tests ---------------------------------------------------------------------------------

  get isBuilding(): boolean {
    return this.building;
  }

  /** The board's PM position (allocates: tests). */
  positionPM(): [number, number, number] | null {
    const view = this.view;
    if (!view) return null;
    const v = this.localPM(view, new THREE.Vector3());
    return [v.x, v.y, v.z];
  }

  setPaused(on: boolean): void {
    this.paused = on;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ahead = null;
    for (const off of this.offs) off();
    this.host.sfx.setPlaces(null);
    this.session.close('left');
    this.dropView();
    this.layer?.dispose();
    this.layer = null;
    this.remotes.dispose();
    this.labels.clear();
    this.host.hud.setCombo(null);
  }
}

function nextFrame(): Promise<void> {
  return new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
}
