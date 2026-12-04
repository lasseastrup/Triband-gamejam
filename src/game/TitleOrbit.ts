import * as THREE from 'three';
import type { App } from '../app/App';
import type { TitleFrame } from '../hud/Hud';

/** Seconds per turn of the orbit. */
const ORBIT_PERIOD = 90;
/** The orbit looks down on the planet from this far above its equator. */
const ORBIT_ELEVATION = THREE.MathUtils.degToRad(14);
const SUN_COLOR = new THREE.Color(1, 0.95, 0.88);
/** The orbit starts this far round from the sun (radians), so the view is the lit side with a little terminator. */
const SUN_AHEAD = THREE.MathUtils.degToRad(35);
/** The planet with its atmosphere (world units), as the fit counts it. */
const FIT_RADIUS = 1.25;
/** In a frame the title leaves it, the planet's disc spans this much of the frame's shorter side (the rest is margin). */
const FRAME_FILL = 0.8;
/** How fast the framing eases to a new frame (1/s): no jump when the title comes back or the screen turns. */
const FRAME_EASE = 5;

const _q = new THREE.Quaternion();
const _y = new THREE.Vector3(0, 1, 0);

/**
 * A slow orbit round the planet: the title's view, and the results' (the camera pulls out from the skater). The sun
 * turns with the camera (as Tinyplanet's flight game carries it with the ship), so the side in view stays lit while
 * the planet, the clouds and the stars turn past. Each start puts the camera on the sun's side (the results' sun is
 * the one that stood over the skater, wherever the orbit had got to).
 */
export class TitleOrbit {
  private angle = 0;
  /** The angle the orbit started at: the sun turns by how far the camera has gone since. */
  private startAngle = 0;
  private readonly sun = new THREE.Vector3();
  private readonly sunAtStart = new THREE.Vector3();
  private sunTaken = false;
  private readonly fov: number;
  private readonly near: number;
  /**
   * The room the title leaves the planet (px), or null (centred on the screen, as large as the screen allows). The
   * title's orbit frames the planet in it; set each frame by the game from the title.
   */
  frame: TitleFrame | null = null;
  /** The framing now (eased): the planet's centre moved by (x, y) px from the screen's, and its distance. */
  private shiftX = 0;
  private shiftY = 0;
  private distance = 0;
  /** This orbit set the camera's view offset (and takes it off again). */
  private offsetOn = false;

  constructor(private readonly app: App) {
    this.fov = app.camera.fov;
    this.near = app.camera.near;
  }

  /** Starts again from the sun as it is now (after the skater's camera had the scene). */
  reset(): void {
    this.sunTaken = false;
    this.distance = 0;
    const p = this.app.planet;
    p.shadowReach = 0;
    p.setCloudNearFade(0);
  }

  update(dt: number): void {
    const app = this.app;
    if (!this.sunTaken) {
      const sun = this.sunAtStart.copy(app.planet.uniforms.uSunDir.value);
      this.sunTaken = true;
      // The camera at angle a is at (sin a, ·, cos a) round the y axis: start a little before the sun's meridian.
      this.startAngle = this.angle = Math.atan2(sun.x, sun.z) - SUN_AHEAD;
    }
    this.angle += (dt * Math.PI * 2) / ORBIT_PERIOD;
    _q.setFromAxisAngle(_y, this.angle);
    const cam = app.camera;
    if (cam.fov !== this.fov || cam.near !== this.near) {
      cam.fov = this.fov;
      cam.near = this.near;
      cam.updateProjectionMatrix();
    }
    const distance = this.framePlanet(cam, dt);
    cam.up.set(0, 1, 0);
    cam.position.set(0, Math.sin(ORBIT_ELEVATION), Math.cos(ORBIT_ELEVATION)).multiplyScalar(distance).applyQuaternion(_q);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    this.sun.copy(this.sunAtStart).applyQuaternion(_q.setFromAxisAngle(_y, this.angle - this.startAngle));
    app.planet.uniforms.uSunDir.value.copy(this.sun);
    app.space.setSun(this.sun, SUN_COLOR, app.params.sunIntensity);
  }

  /** The camera's view offset off again (the title has gone: the skater's camera has the screen). */
  release(): void {
    this.frame = null;
    this.shiftX = this.shiftY = 0;
    if (!this.offsetOn) return;
    this.offsetOn = false;
    this.app.camera.clearViewOffset();
    this.app.camera.updateProjectionMatrix();
  }

  /**
   * Frames the planet: centred in `frame` and as large as fits there with a margin, or centred on the screen without
   * one. Eases to it; returns the camera's distance.
   */
  private framePlanet(cam: THREE.PerspectiveCamera, dt: number): number {
    const canvas = this.app.renderer.domElement;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const f = this.frame;
    let tx = 0;
    let ty = 0;
    let td = this.fitDistance(cam);
    if (f && W > 0 && H > 0 && f.right > f.left && f.bottom > f.top) {
      tx = (f.left + f.right) / 2 - W / 2;
      ty = (f.top + f.bottom) / 2 - H / 2;
      const side = Math.min(f.right - f.left, f.bottom - f.top);
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
      td = (FIT_RADIUS * H) / (tanHalf * FRAME_FILL * side);
    }
    if (this.distance <= 0) {
      // A fresh start: the planet stands centred at the screen's fit and eases over to the frame from there.
      this.distance = this.fitDistance(cam);
      this.shiftX = this.shiftY = 0;
    }
    const k = 1 - Math.exp(-Math.max(0, dt) * FRAME_EASE);
    this.shiftX += (tx - this.shiftX) * k;
    this.shiftY += (ty - this.shiftY) * k;
    this.distance += (td - this.distance) * k;
    if (Math.abs(tx - this.shiftX) < 0.5) this.shiftX = tx;
    if (Math.abs(ty - this.shiftY) < 0.5) this.shiftY = ty;
    if (Math.abs(this.shiftX) >= 0.5 || Math.abs(this.shiftY) >= 0.5) {
      // The visible window slides over a frustum centred on the planet: the planet lands at the screen's centre + shift.
      cam.setViewOffset(W, H, -this.shiftX, -this.shiftY, W, H);
      cam.updateProjectionMatrix();
      this.offsetOn = true;
    } else if (this.offsetOn) {
      this.offsetOn = false;
      cam.clearViewOffset();
      cam.updateProjectionMatrix();
    }
    return this.distance;
  }

  /** Far enough that the planet and its atmosphere fill most of the shorter side of the screen. */
  private fitDistance(cam: THREE.PerspectiveCamera): number {
    const radius = 1.25;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    return Math.max(radius / (tanHalf * 0.62), radius / (tanHalf * cam.aspect * 0.8));
  }
}
