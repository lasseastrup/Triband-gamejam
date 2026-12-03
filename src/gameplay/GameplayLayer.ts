/**
 * Everything in the world that is not the planet and not the skaters: enemies, orbs, shockwaves and the other effects,
 * stand-ins for players with no board, shields and orbit boards. One object per round, fed from the `Session`.
 *
 * Its space is planet metres: `group`'s origin is the planet's centre, its units metres, its +Y the world data's +Y.
 * The game parents `group` under the planet (and scales it); the layer never sees the camera rig or the renderer.
 * Materials are ordinary three.js ones lit by the scene's lights. See README.md for the API and an example.
 */
import * as THREE from 'three';
import type { SessionEvents } from '../net/Session';
import type { Sample } from '../net/snapshots';
import type {
  ArcsMsg,
  DeathMsg,
  FireRow,
  HitsMsg,
  OrbRow,
  PhaseMsg,
  PlayerInfo,
  SavedMsg,
  SpawnMsg,
  TookMsg,
  WaveMsg,
} from '../shared/protocol';
import { SPITTER } from '../shared/rules';
import { PointBatch, RibbonBatch } from './batches';
import { Effects, type WaveDeck } from './Effects';
import { Enemies } from './Enemies';
import { Ground, type GroundWorld } from './ground';
import { CAPACITY, PLAYER_LOOK } from './looks';
import { skateFxOf, type SkateFx } from './Juice';
import { Orbs } from './Orbs';
import { Players } from './Players';
import { Shadows } from './Shadows';
import { arcMetres, hashString01 } from './util';

/** What the layer reads from the session each frame and listens to: `Session` is one. */
export interface LayerSource {
  readonly you: string | null;
  readonly orbs: ReadonlyMap<number, OrbRow>;
  readonly fires: ReadonlyMap<number, FireRow>;
  readonly players: ReadonlyMap<string, PlayerInfo>;
  on<K extends keyof SessionEvents>(event: K, fn: (value: SessionEvents[K]) => void): () => void;
}

export interface GameplayLayerOptions {
  /** The round's world (a `GameWorld`; anything with `radius` and `groundRadius`). */
  world: GroundWorld;
  /** A player's colour (CSS), asked once per player id; default: a palette by a hash of the id. */
  colourOf?: (id: string) => string;
}

export interface LayerStats {
  enemies: number;
  orbs: number;
  blobs: number;
  waves: number;
  fires: number;
  arcs: number;
  standIns: number;
  shields: number;
  orbitBoards: number;
  bars: number;
  particles: number;
  /** Skate juice: board events shown so far, and skaters showing speed, carve, grind or bail juice this frame. */
  skateEvents: number;
  skateFx: number;
  /** Draws the layer issues this frame (each instanced or batched object drawn counts one). */
  drawCalls: number;
  /** Triangles of the meshes (points and ribbons counted as their triangles/points). */
  triangles: number;
}

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();

/** Which deck made a wave, from the card the waving player rides (`PlayerInfo.board`). */
export function deckOf(board: string | null | undefined): WaveDeck {
  return board === 'b-fire' ? 'fire' : board === 'b-ice' ? 'ice' : 'plain';
}

export class GameplayLayer {
  /** Parent this under the planet: origin at the centre, units metres. */
  readonly group = new THREE.Group();
  readonly enemies: Enemies;
  readonly orbs: Orbs;
  readonly effects: Effects;
  readonly players: Players;
  private ground: Ground;
  private readonly shadows = new Shadows();
  private readonly ribbons = new RibbonBatch(CAPACITY.ribbonVerts, false);
  private readonly brightRibbons = new RibbonBatch(CAPACITY.ribbonVerts / 2, true);
  private readonly glow = new PointBatch(CAPACITY.particles, true);
  private readonly dust = new PointBatch(CAPACITY.particles, false, 128);
  private source: LayerSource | null = null;
  private unsubscribe: Array<() => void> = [];
  /** The layer's own clock (seconds of `update` dt): drives every animation, independent of the room's. */
  private clock = 0;
  private lastStats: LayerStats | null = null;
  /**
   * A spitter's blob just appeared at `from`, aimed at `target` (unit directions), landing in `flight` seconds. One
   * listener (the sounds set it); the objects are the layer's, valid during the call.
   */
  onBlob: ((from: THREE.Vector3, target: THREE.Vector3, flight: number) => void) | null = null;

  constructor(options: GameplayLayerOptions) {
    this.ground = new Ground(options.world);
    const colourOf = options.colourOf ?? ((id: string) => PLAYER_LOOK.palette[Math.floor(hashString01(id) * PLAYER_LOOK.palette.length)]);
    this.effects = new Effects(this.ground, this.ribbons, this.brightRibbons, this.glow, this.dust, this.shadows);
    this.enemies = new Enemies(this.ground, this.glow, this.dust, this.shadows);
    this.orbs = new Orbs(this.ground, this.glow, this.shadows, (id, out) => this.players.position(id, out, 1.0));
    this.players = new Players(this.ground, this.glow, this.dust, this.shadows, this.effects, colourOf);
    this.effects.onShot = (dir, target) => {
      this.enemies.noteShot(dir, this.clock);
      if (target && this.onBlob) this.onBlob(dir, target, (arcMetres(dir, target, this.ground.R) / SPITTER.shotSpeed));
    };
    this.group.name = 'gameplay';
    this.group.add(
      this.shadows.mesh,
      this.enemies.group,
      this.orbs.group,
      this.effects.blobs,
      this.players.group,
      this.ribbons.object,
      this.brightRibbons.object,
      this.dust.object,
      this.glow.object,
    );
  }

  /** The planet's radius in metres (the world's). */
  get radius(): number {
    return this.ground.R;
  }

  /** A new round's world: everything on the old one is cleared. */
  setWorld(world: GroundWorld): void {
    this.ground = new Ground(world);
    this.effects.setGround(this.ground);
    this.enemies.setGround(this.ground);
    this.orbs.setGround(this.ground);
    this.players.setGround(this.ground);
    this.glow.clear();
    this.dust.clear();
  }

  /** Clears the field (enemies, blobs, orbs, fires, effects). */
  clear(): void {
    this.enemies.clear();
    this.orbs.clear();
    this.effects.clear();
    this.players.clear();
    this.glow.clear();
    this.dust.clear();
  }

  /**
   * Listens to a session (or anything shaped like one) and reads its `orbs`, `fires`, `players` and `you` each frame.
   * Returns a function that stops listening. Call once per session; a `welcome` resets the layer by itself.
   */
  attach(source: LayerSource): () => void {
    this.detach();
    this.source = source;
    this.unsubscribe = [
      source.on('welcome', () => this.clear()),
      source.on('wave', (m) => this.onWave(m)),
      source.on('hits', (m) => this.onHits(m)),
      source.on('arcs', (m) => this.onArcs(m)),
      source.on('took', (m) => this.onTook(m)),
      source.on('death', (m) => this.onDeath(m)),
      source.on('saved', (m) => this.onSaved(m)),
      source.on('spawn', (m) => this.onSpawn(m)),
      source.on('phase', (m) => this.onPhase(m)),
    ];
    return () => this.detach();
  }

  detach(): void {
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
    this.source = null;
  }

  /**
   * The local skater, which the game draws from its own physics: effects on it (shield, orbit boards, sparks, orbs
   * flying in) follow `pos` (planet metres, copied) instead of the sample, which lags 0.15 s. Call each frame, or
   * once with null to stop. `grinding` overrides the report's flag when given.
   */
  setLocal(id: string | null, pos: THREE.Vector3 | null, grinding: boolean | null = null): void {
    this.players.setLocal(id, pos, grinding);
  }

  /** A player's colour (CSS), overriding `colourOf`. */
  setPlayerColour(id: string, css: string): void {
    this.players.setColour(id, css);
  }

  /**
   * Once per frame, after `session.update`: `dt` real seconds, `view` the session's `sample()`, `now` its
   * `roomTime()`. Allocates nothing of its own.
   */
  update(dt: number, view: Sample, now: number): void {
    const step = Math.min(Math.max(dt, 0), 0.1);
    this.clock += step;
    const src = this.source;
    this.glow.begin();
    this.dust.begin();
    this.ribbons.begin();
    this.brightRibbons.begin();
    this.shadows.begin();
    this.players.update(view.players, view.time, step, this.clock);
    const dirs = this.players.dirs;
    const n = this.players.aliveCount;
    this.enemies.update(view.enemies, dirs, n, step, this.clock);
    this.effects.update(view.shots, dirs, n, src?.fires ?? EMPTY_FIRES, now, this.clock);
    this.orbs.update(src?.orbs ?? EMPTY_ORBS, now, src?.you ?? null, step, this.clock);
    this.shadows.end();
    this.ribbons.end();
    this.brightRibbons.end();
    this.glow.end(step);
    this.dust.end(step);
    this.lastStats = null;
  }

  // --- Events (wired by `attach`; public so a page or a test can drive the layer directly) --------------------

  onWave(m: WaveMsg): void {
    const board = this.source?.players.get(m.by)?.board;
    _v.set(m.at[0], m.at[1], m.at[2]);
    this.effects.wave(_v, m.radius, m.damage, m.after, deckOf(board), this.clock);
  }

  /** A wave with an explicit deck (the demo's panel; the protocol does not say which deck made a wave). */
  wave(at: THREE.Vector3, radius: number, damage: number, after: boolean, deck: WaveDeck): void {
    this.effects.wave(at, radius, damage, after, deck, this.clock);
  }

  onHits(m: HitsMsg): void {
    for (const h of m.h) {
      if (h[0] === 0) this.enemies.hit(h[1], h[3] === 1, this.clock);
      else this.players.hit(h[1], this.clock);
    }
  }

  onArcs(m: ArcsMsg): void {
    for (const a of m.a) {
      _v.set(a[0], a[1], a[2]);
      _w.set(a[3], a[4], a[5]);
      this.effects.arc(_v, _w, this.clock);
    }
  }

  onTook(m: TookMsg): void {
    this.orbs.took(m.ids, m.by, this.clock);
  }

  onDeath(m: DeathMsg): void {
    _v.set(m.at[0], m.at[1], m.at[2]);
    this.players.death(m.id, _v, this.clock);
  }

  onSaved(m: SavedMsg): void {
    this.players.saved(m.id, this.clock);
  }

  onSpawn(m: SpawnMsg): void {
    _v.set(m.dir[0], m.dir[1], m.dir[2]);
    this.players.spawn(m.id, _v, this.clock);
  }

  onPhase(m: PhaseMsg): void {
    if (m.round.phase === 'playing') return;
    // The round's field ends with it.
    this.clear();
  }

  // --- Skate juice (cosmetic: dust, sparks and stars for every skater) ------------------------------------------

  /**
   * A board event for player `id`: `land` (strength: the fall, 0..1), `push`, `carve`, `ollie`, `grindStart`, `bump`,
   * `bail` or `slam`. `at` is the board in planet metres (the layer's space); null: where the layer has the player.
   * Speed, carving and grinding juice need no call: the layer reads them off each skater's motion.
   */
  skate(id: string, kind: SkateFx, at: THREE.Vector3 | null = null, strength = 1): void {
    this.players.skate(id, kind, at, strength, this.clock);
  }

  /**
   * A board's own event (`SkaterRig.onEvent`, `RemoteSkater.onEvent`): shown as `skateFxOf` maps it (land, push, ollie,
   * grindStart, impact...); events with no look are ignored.
   */
  boardEvent(id: string, e: { type: string; [key: string]: unknown }, at: THREE.Vector3 | null = null): void {
    const fx = skateFxOf(e);
    if (fx) this.players.skate(id, fx.kind, at, fx.strength, this.clock);
  }

  // --- Where things are ------------------------------------------------------------------------------------------

  /** An enemy's head (planet metres, in `group`'s space) into `out`; false when it is not drawn. */
  enemyPosition(id: number, out: THREE.Vector3): boolean {
    return this.enemies.top(id, out);
  }

  /** A player's head (planet metres) into `out`; false when unknown. The local player follows `setLocal`. */
  playerPosition(id: string, out: THREE.Vector3): boolean {
    return this.players.position(id, out);
  }

  /** Counts and cost of the last frame (allocates: for HUDs and tests, not every frame). */
  stats(): LayerStats {
    if (this.lastStats) return this.lastStats;
    const e = this.enemies.stats();
    const o = this.orbs.stats();
    const f = this.effects.stats();
    const p = this.players.stats();
    const ribbonTris = (this.ribbons.count + this.brightRibbons.count) / 3;
    const pointCalls = (this.glow.object.visible ? 1 : 0) + (this.dust.object.visible ? 1 : 0);
    const ribbonCalls = (this.ribbons.object.visible ? 1 : 0) + (this.brightRibbons.object.visible ? 1 : 0);
    this.lastStats = {
      enemies: e.drawn,
      orbs: o.drawn,
      blobs: f.blobs,
      waves: f.waves,
      fires: f.fires,
      arcs: f.arcs,
      standIns: p.standIns,
      shields: p.shields,
      orbitBoards: p.orbitBoards,
      bars: e.bars,
      particles: this.glow.count + this.dust.count,
      skateEvents: this.players.juice.events,
      skateFx: this.players.juice.active + this.players.juice.starBursts,
      drawCalls: e.drawCalls + o.drawCalls + p.drawCalls + (f.blobs ? 1 : 0) + (this.shadows.count ? 1 : 0) + pointCalls + ribbonCalls,
      triangles: e.triangles + o.triangles + p.triangles + f.triangles + this.shadows.count * 2 + ribbonTris,
    };
    return this.lastStats;
  }

  dispose(): void {
    this.detach();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.group.removeFromParent();
  }
}

const EMPTY_ORBS: ReadonlyMap<number, OrbRow> = new Map();
const EMPTY_FIRES: ReadonlyMap<number, FireRow> = new Map();
