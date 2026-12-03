import * as THREE from 'three';
import type { App, CameraRig } from '../app/App';
import type { GameInput } from './input/Input';
import type { GameTestApi } from './testing';
import type { TemporaryWorld } from './worldParams';

/**
 * The game's composition root: it owns the App (Tinyplanet's renderer and render loop), the world on screen and the
 * phase the game is in. Each phase is one small object with enter / update / exit; adding a phase (lobby, round,
 * results) is adding an object to `phases`, not rewriting this class.
 *
 * The App calls `update()` every frame, after the planet moved and before the frame is drawn (it is the App's camera
 * rig), and the current phase drives the camera from there.
 */

export type Phase = 'loading' | 'title';

interface PhaseHandler {
  enter?(): void;
  update(dt: number): void;
  exit?(): void;
}

/** One line under the title. */
export interface StatusView {
  setStatus(text: string): void;
  /** The world is ready: the planet fades in. */
  setReady(): void;
}

/** Seconds per turn of the title's orbit. */
const ORBIT_PERIOD = 90;
/** The orbit looks down on the planet from this far above its equator. */
const ORBIT_ELEVATION = THREE.MathUtils.degToRad(14);

export class Game implements CameraRig {
  phase: Phase = 'loading';
  private readonly phases: Record<Phase, PhaseHandler>;
  private phaseTime = 0;
  private readonly orbit: TitleOrbit;
  private frames = 0;
  private frameTime = 0;
  private fps = 0;

  constructor(
    private readonly app: App,
    readonly world: TemporaryWorld,
    /** The player's controls; the title reads none, the phases after it will. */
    readonly input: GameInput,
    private readonly status: StatusView,
    private readonly errors: string[],
  ) {
    this.orbit = new TitleOrbit(app);
    this.phases = {
      loading: {
        enter: () => this.status.setStatus('Forming a tiny planet…'),
        update: (dt) => {
          this.orbit.update(dt);
          // The full-quality terrain is in (the preview pass alone leaves `generating` set).
          if (this.app.ready && !this.app.generating) this.setPhase('title');
        },
      },
      title: {
        enter: () => {
          const p = this.world.params;
          this.status.setStatus(`${p.name} · pocket world · radius ${Math.round(this.world.radiusMetres)} m · seed ${this.world.seed}`);
          this.status.setReady();
        },
        update: (dt) => this.orbit.update(dt),
      },
    };
    this.phases[this.phase].enter?.();
    app.setCameraRig(this);
  }

  /** The App's per-frame call. */
  update(dt: number): void {
    this.phaseTime += dt;
    this.countFrame(dt);
    this.phases[this.phase].update(dt);
  }

  setPhase(next: Phase): void {
    if (next === this.phase) return;
    this.phases[this.phase].exit?.();
    this.phase = next;
    this.phaseTime = 0;
    this.phases[next].enter?.();
  }

  /** `window.__game.state()`. */
  state(): ReturnType<GameTestApi['state']> {
    return {
      phase: this.phase,
      phaseTime: Math.round(this.phaseTime * 100) / 100,
      fps: Math.round(this.fps * 10) / 10,
      quality: this.app.quality.level,
      world: {
        seed: this.world.seed,
        name: this.world.params.name,
        size: this.world.params.size,
        radiusMetres: Math.round(this.world.radiusMetres * 100) / 100,
      },
      errors: this.errors.slice(-10),
    };
  }

  private countFrame(dt: number): void {
    this.frames++;
    this.frameTime += dt;
    if (this.frameTime >= 0.5) {
      this.fps = this.frames / this.frameTime;
      this.frames = 0;
      this.frameTime = 0;
    }
  }
}

const _q = new THREE.Quaternion();
const _y = new THREE.Vector3(0, 1, 0);

/**
 * A slow orbit round the planet. The sun turns with the camera (as Tinyplanet's flight game carries it with the ship),
 * so the side in view stays lit while the planet, the clouds and the stars turn past.
 */
class TitleOrbit {
  private angle = 0;
  private readonly sun = new THREE.Vector3();
  private readonly sunAtStart = new THREE.Vector3();
  private sunTaken = false;

  constructor(private readonly app: App) {}

  update(dt: number): void {
    const app = this.app;
    if (!this.sunTaken) {
      this.sunAtStart.copy(app.planet.uniforms.uSunDir.value);
      this.sunTaken = true;
    }
    this.angle += (dt * Math.PI * 2) / ORBIT_PERIOD;
    _q.setFromAxisAngle(_y, this.angle);
    const cam = app.camera;
    const distance = this.fitDistance(cam);
    cam.up.set(0, 1, 0);
    cam.position.set(0, Math.sin(ORBIT_ELEVATION), Math.cos(ORBIT_ELEVATION)).multiplyScalar(distance).applyQuaternion(_q);
    cam.lookAt(0, 0, 0);
    this.sun.copy(this.sunAtStart).applyQuaternion(_q);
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

const SUN_COLOR = new THREE.Color(1, 0.95, 0.88);
