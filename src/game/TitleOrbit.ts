import * as THREE from 'three';
import type { App } from '../app/App';

/** Seconds per turn of the orbit. */
const ORBIT_PERIOD = 90;
/** The orbit looks down on the planet from this far above its equator. */
const ORBIT_ELEVATION = THREE.MathUtils.degToRad(14);
const SUN_COLOR = new THREE.Color(1, 0.95, 0.88);
/** The orbit starts this far round from the sun (radians), so the view is the lit side with a little terminator. */
const SUN_AHEAD = THREE.MathUtils.degToRad(35);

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

  constructor(private readonly app: App) {
    this.fov = app.camera.fov;
    this.near = app.camera.near;
  }

  /** Starts again from the sun as it is now (after the skater's camera had the scene). */
  reset(): void {
    this.sunTaken = false;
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
    const distance = this.fitDistance(cam);
    cam.up.set(0, 1, 0);
    cam.position.set(0, Math.sin(ORBIT_ELEVATION), Math.cos(ORBIT_ELEVATION)).multiplyScalar(distance).applyQuaternion(_q);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    this.sun.copy(this.sunAtStart).applyQuaternion(_q.setFromAxisAngle(_y, this.angle - this.startAngle));
    app.planet.uniforms.uSunDir.value.copy(this.sun);
    app.space.setSun(this.sun, SUN_COLOR, app.params.sunIntensity);
  }

  /** Far enough that the planet and its atmosphere fill most of the shorter side of the screen. */
  private fitDistance(cam: THREE.PerspectiveCamera): number {
    const radius = 1.25;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    return Math.max(radius / (tanHalf * 0.62), radius / (tanHalf * cam.aspect * 0.8));
  }
}
