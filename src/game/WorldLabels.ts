import * as THREE from 'three';
import type { App } from '../app/App';
import type { GameplayLayer } from '../gameplay';
import type { Hud, TagOptions } from '../hud';
import type { Sample } from '../net';
import { PLAYER_STATUS, type HitRow, type PlayerInfo } from '../shared/protocol';
import { colourOf } from './looks';
import type { Remotes } from './Remotes';

/** Others' damage numbers show only this close to you (metres). */
const OTHERS_NUMBERS_METRES = 22;
/** Name tags shrink from full size here to their smallest there (metres). */
const TAG_NEAR = 12;
const TAG_FAR = 70;
const TAG_MIN_SCALE = 0.55;
/** The sphere that hides labels over the horizon, as a share of the planet's radius (under the lowland). */
const HORIZON_SPHERE = 0.99;

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _f = new THREE.Vector3();
const _screen = { x: 0, y: 0, metres: 0 };

/**
 * The labels that follow things in the world: other skaters' name tags and the damage numbers of a tick's hits,
 * projected from the world to the screen for the Hud. Nothing over the horizon or behind the camera gets one.
 */
export class WorldLabels {
  private readonly tagOptions: TagOptions = { level: 1, colour: '#fff', scale: 1 };
  /** Hits waiting for this frame's positions (the rows of `hits` messages). */
  private readonly hits: HitRow[] = [];

  constructor(
    private readonly app: App,
    private readonly hud: Hud,
  ) {}

  /** A `hits` message: its rows are drawn in the next frame. */
  queueHits(rows: readonly HitRow[]): void {
    for (const h of rows) if (this.hits.length < 64) this.hits.push(h);
  }

  clear(): void {
    this.hits.length = 0;
  }

  /**
   * Per frame, before `hud.update`: tags for every other living skater, numbers for the queued hits. `me` is your
   * head in world space (null: not drawn), `R` the planet's radius in metres.
   */
  frame(view: Sample, you: string | null, players: ReadonlyMap<string, PlayerInfo>, layer: GameplayLayer, remotes: Remotes, me: THREE.Vector3 | null, R: number): void {
    for (const p of view.players) {
      if (p.id === you || !(p.status & PLAYER_STATUS.alive)) continue;
      if (!this.headOf(p.id, layer, remotes, _v)) continue;
      if (!this.project(_v, R)) continue;
      const o = this.tagOptions;
      o.level = p.level;
      o.colour = colourOf(p.id);
      o.scale = tagScale(_screen.metres);
      this.hud.tag(p.id, players.get(p.id)?.name ?? 'Skater', p.hp, _screen.x, _screen.y, o);
    }
    for (const h of this.hits) {
      const amount = h[2];
      if (!(amount > 0)) continue;
      const toMe = h[0] === 1 && h[1] === you;
      const byMe = h[4] === you && !toMe;
      if (toMe) {
        if (!me) continue;
        _v.copy(me);
      } else if (h[0] === 0) {
        if (!layer.enemyPosition(h[1], _v)) continue;
        _v.applyMatrix4(layer.group.matrixWorld);
      } else if (!this.headOf(h[1], layer, remotes, _v)) continue;
      if (!byMe && !toMe && (!me || (_n.copy(_v).sub(me).length() * R > OTHERS_NUMBERS_METRES))) continue;
      if (!this.project(_v, R)) continue;
      this.hud.damageNumber(_screen.x, _screen.y, amount, toMe ? 'me' : byMe ? 'mine' : 'other', h[3] === 1);
    }
    this.hits.length = 0;
  }

  /** A skater's head in world space: the remote skater as drawn, else the layer's stand-in or snapshot. */
  private headOf(id: string, layer: GameplayLayer, remotes: Remotes, out: THREE.Vector3): boolean {
    if (remotes.headOf(id, out)) return true;
    if (!layer.playerPosition(id, out)) return false;
    out.applyMatrix4(layer.group.matrixWorld);
    return true;
  }

  /** World point to screen pixels in `_screen`; false behind the camera or over the planet's horizon. */
  private project(world: THREE.Vector3, R: number): boolean {
    const cam = this.app.camera;
    const u = this.app.planet.uniforms;
    // Over the horizon: the line of sight dips into the planet (a sphere a little under its radius, so the hills
    // themselves do not hide a skater on a slope above you).
    if (segmentHitsSphere(cam.position, world, u.uPlanetCenter.value, u.uPlanetRadius.value * HORIZON_SPHERE)) return false;
    _f.copy(cam.position).sub(world);
    cam.getWorldDirection(_n);
    if (_f.dot(_n) >= 0) return false; // behind the camera
    _screen.metres = _f.length() * R;
    _n.copy(world).project(cam);
    if (_n.z > 1 || Math.abs(_n.x) > 1.2 || Math.abs(_n.y) > 1.2) return false;
    const el = this.app.renderer.domElement;
    _screen.x = ((_n.x + 1) / 2) * el.clientWidth;
    _screen.y = ((1 - _n.y) / 2) * el.clientHeight;
    return true;
  }
}

/** Whether the segment from `eye` to `point` passes through the sphere (centre, r). */
function segmentHitsSphere(eye: THREE.Vector3, point: THREE.Vector3, centre: THREE.Vector3, r: number): boolean {
  _n.copy(point).sub(eye);
  _f.copy(eye).sub(centre);
  const a = _n.dot(_n);
  const b = _f.dot(_n);
  const c = _f.dot(_f) - r * r;
  const disc = b * b - a * c;
  if (disc <= 0) return false;
  const t = (-b - Math.sqrt(disc)) / a;
  return t > 0 && t < 1;
}

function tagScale(metres: number): number {
  const k = (metres - TAG_NEAR) / (TAG_FAR - TAG_NEAR);
  return Math.max(TAG_MIN_SCALE, Math.min(1, 1 - k * (1 - TAG_MIN_SCALE)));
}
