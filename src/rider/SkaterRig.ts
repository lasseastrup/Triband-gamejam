import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { SkateAudio } from '../skate/audio.js';
import { Skateboard } from '../skate/board.js';
import { SkateCamera } from '../skate/camera.js';
import { loadBoardModel, makeBoard, spinBoardWheels } from '../skate/look.js';
import { Rider } from '../skate/rider.js';
import { TrickScorer } from '../skate/tricks.js';
import { toBoardInput, type GroundBasis, type InputSource } from '../game/input/Input';
import { BearAvatar, createBear } from './bear';
import { headlessAvatar, headlessClips, type RiderAvatar } from './headlessAvatar';

/**
 * One skater's kit: the vendored skateboard, its model and look, the skate camera, the skate sounds and the trick
 * scorer, wired the way upstream's `setupRiding` wires them (skate/riding.js), minus everything about getting on and
 * off: the skater is mounted when the rig is made and stays mounted.
 *
 * Everything here works in the rig's own space, Y up, metres (the yard's world, or a skater's flat frame on the
 * planet). The owner runs the fixed step, so it can step the physics world between the board's two halves:
 *
 *   rig.step(dt); world.step(); const events = rig.afterWorldStep();   per fixed tick
 *   rig.render(alpha, frameDt); camera <- rig.cameraPose               per frame
 *
 * The rig never touches the owner's camera: the skate camera drives a private one, and its pose is handed out as a
 * plain position, quaternion and field of view, so the planet can carry it through the frame before using it.
 */

/** Answers the board's questions about what it touched (upstream `SkatePark`). */
export interface ColliderOracle {
  surfaceOf(collider: RAPIER.Collider): unknown;
  railOf(collider: RAPIER.Collider): unknown;
  /** Gives the board its own rail lookup (the planet's park: city kerbs only after a pop). */
  gateBoard?(board: Skateboard): void;
}

/** A board event (upstream: ollie, flipLanded, grindStart, grindEnd, land, ollieLanded, vertPop, vertLanded, push, resolve). */
export interface BoardEvent {
  type: string;
  [key: string]: unknown;
}

export interface CameraPose {
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  /** Vertical field of view, degrees. */
  fov: number;
}

export interface SkaterRigOptions {
  RAPIER: typeof RAPIER;
  world: RAPIER.World;
  park: ColliderOracle;
  /** The visuals (the board, a rider) go under this object; its local space is the rig's space. */
  parent: THREE.Object3D;
  input: InputSource;
  at: { x: number; y?: number; z: number };
  /** Heading in radians, 0 = +Z. */
  yaw?: number;
  /**
   * Who rides: the bear (the default), `'headless'` (no character drawn: a stand-in keeps upstream's push timing), or
   * any avatar with its skate clips.
   */
  rider?: 'bear' | 'headless' | RiderInput;
  /** The bear's helmet colour (default: the first player colour). */
  helmet?: THREE.ColorRepresentation;
}

export interface RiderInput {
  avatar: RiderAvatar;
  clips: THREE.AnimationClip[];
}

type Listener = (e: BoardEvent) => void;

export class SkaterRig {
  /** The board (a new one after `fresh`: read it through the rig, never keep it). */
  get board(): Skateboard {
    return this._board;
  }
  private _board: Skateboard;
  private readonly makeSkateboard: (at: { x: number; y?: number; z: number }, yaw: number) => Skateboard;
  /** The rider's animator (a new one after `fresh`: its push clips time the board's pushes). */
  get rider(): Rider {
    return this._rider;
  }
  private _rider: Rider;
  private readonly clips: THREE.AnimationClip[];
  readonly avatar: RiderAvatar;
  /** The bear, when the bear rides (null for the headless stand-in or another avatar). */
  readonly bear: BearAvatar | null;
  /** The board's model (upstream look.js), posed by the rider every frame. */
  readonly model: THREE.Group;
  readonly skateCamera: SkateCamera;
  readonly audio: SkateAudio;
  readonly scorer: TrickScorer;
  /** The skate camera's pose in the rig's space, updated by render(). */
  readonly cameraPose: CameraPose;
  /** This tick's board events (after afterWorldStep). */
  events: readonly BoardEvent[] = [];
  /** The camera the skate camera drives; nobody draws with it. */
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
  /** Upstream's DioramaCamera stand-in: the skate camera reads `.camera` and wraps `groundBasis()`. */
  private readonly cam: { camera: THREE.PerspectiveCamera; groundBasis: () => GroundBasis };
  private readonly listeners = new Set<Listener>();
  private readonly input: InputSource;
  private dt = 0;

  /** Loads the board model and the bear (each once per page) and builds the rig. */
  static async create(options: SkaterRigOptions): Promise<SkaterRig> {
    const want = options.rider ?? 'bear';
    const [src, rider] = await Promise.all([
      loadBoardModel(),
      want === 'bear' ? createBear(options.helmet) : Promise.resolve(want === 'headless' ? null : want),
    ]);
    return new SkaterRig(options, makeBoard(src), rider);
  }

  private constructor(options: SkaterRigOptions, model: THREE.Group, rider: RiderInput | null) {
    const { RAPIER, world, park, parent, input, at, yaw = 0 } = options;
    this.input = input;
    this.model = model;
    parent.add(model);
    this.makeSkateboard = (at, yaw) => {
      const board = new Skateboard({ RAPIER, world, park, at, yaw });
      park.gateBoard?.(board);
      // Mounted for good: what upstream's mount() ends in, without the hop or a walking player to hide.
      board.riding = true;
      board.input.hasDriver = true;
      board.chassis.setRiderCollider(true);
      return board;
    };
    this._board = this.makeSkateboard(at, yaw);

    this.avatar = rider?.avatar ?? headlessAvatar();
    this.bear = this.avatar instanceof BearAvatar ? this.avatar : null;
    this.clips = rider?.clips ?? headlessClips();
    this._rider = new Rider({ avatar: this.avatar, board: this.board, boardModel: model, clips: this.clips });
    this._rider.attach();
    // A real rider is drawn with the board; the headless one only feeds the state machine and stays out of the scene.
    if (rider) parent.add(this.avatar.root);

    this.cam = {
      camera: this.camera,
      // Before the skate camera takes over (it does at once, below), the stick follows the board.
      groundBasis: () => {
        const f = new THREE.Vector3(0, 0, 1).applyQuaternion(this.board.chassis.rotation).setY(0).normalize();
        return { f, r: new THREE.Vector3(-f.z, 0, f.x) };
      },
    };
    this.skateCamera = new SkateCamera(this.cam, this.board);
    this.skateCamera.set(true);
    // Fully blended in from the start: there is no diorama view to blend from.
    this.skateCamera.w = 1;
    // (The JS default `listener = null` types the option as null; any function of the ears' position is meant.)
    this.audio = new SkateAudio(this.board, { listener: (() => this.camera.position) as unknown as null });
    this.scorer = new TrickScorer(this.board);
    this.cameraPose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: this.camera.fov };
    this.render(1, 0);
  }

  /** The rider's animator state (`Cruise`, `Push`, `Ollie Jump`, `Grind 50-50`, ...). */
  get riderState(): string {
    return riderStateOf(this.rider);
  }

  /** The bear's helmet colour (does nothing without a bear). */
  setHelmetColor(color: THREE.ColorRepresentation): void {
    this.bear?.setHelmetColor(color);
  }

  /** Every board event of every tick, after the sounds and the scorer have had it. */
  onEvent(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The first half of a fixed tick: read the input, then the board's own step (it queues its forces). */
  step(dt: number): void {
    this.dt = dt;
    const frame = this.input.sample(dt);
    toBoardInput(frame, this.cam.groundBasis(), this.board.input);
    this.board.step(dt);
  }

  /** The second half, after the owner stepped the physics world: read the body back, hand out the tick's events. */
  afterWorldStep(): readonly BoardEvent[] {
    this.board.afterWorldStep();
    const events = this.board.takeEvents() as BoardEvent[];
    for (const e of events) {
      this.audio.event(e);
      this.scorer.event(e);
      for (const f of this.listeners) f(e);
    }
    this.scorer.step(this.dt);
    this.events = events;
    return events;
  }

  /** Per frame: the rider and the board model between the last two ticks, the skate camera, the sounds. */
  render(alpha: number, frameDt: number): void {
    this.avatar.resetPose?.();
    this.rider.render(alpha, frameDt);
    // The wheels roll with the board (look.js spinBoardWheels; a board drawn from network packs calls it the same way).
    const st = this.board.state;
    spinBoardWheels(this.model, st.forwardSpeed, frameDt, st.anyProbeGrounded && !st.isGrinding);
    this.skateCamera.render(alpha, frameDt);
    this.audio.update(frameDt);
    this.cameraPose.position.copy(this.camera.position);
    this.cameraPose.quaternion.copy(this.camera.quaternion);
    this.cameraPose.fov = this.camera.fov;
  }

  /** Puts the board somewhere still, facing `yaw` (a respawn). */
  place(at: { x: number; y?: number; z: number }, yaw = 0): void {
    this.board.place(at, yaw);
    this.skateCamera.started = false;
  }

  /**
   * A new board in place of this one, still at `at` facing `yaw`: nothing of the last ride comes along (drive and
   * push cadence (the rider's animator is new too), pump, ollie and vert timers, grind cooldowns, the dead stop's window, the board's clock, the
   * chassis's body and its contacts). `place` only moves the board. The rider, camera, sounds and scorer stay, and
   * ride the new board, and the camera frames it at once; the tricks it may land (`unlocked`) and its buttons come
   * along. A test calls this before
   * each scripted ride, so a ride is the same whatever was ridden before it on the page.
   */
  fresh(at: { x: number; y?: number; z: number }, yaw = 0): void {
    const old = this._board;
    // The old body goes first: the new one then takes its place in the physics world's sets (handles are reused).
    old.chassis.dispose();
    const board = this.makeSkateboard(at, yaw);
    board.unlocked = old.unlocked;
    board.buttons = old.buttons;
    this._board = board;
    type Holder = { board: Skateboard };
    for (const h of [this.skateCamera, this.audio, this.scorer] as unknown as Holder[]) h.board = board;
    // A new animator too: the push clips' foot-down frame is what pushes (rider.js), so the old one's clip times would
    // carry the last ride's push cadence over. The old one's actions leave the avatar's mixer.
    const before = this._rider as unknown as { detach(): void; actions: Map<string, THREE.AnimationAction> };
    before.detach();
    for (const a of before.actions.values()) {
      a.stop();
      this.avatar.mixer.uncacheAction(a.getClip());
      this.avatar.mixer.uncacheClip(a.getClip());
    }
    this._rider = new Rider({ avatar: this.avatar, board, boardModel: this.model, clips: this.clips });
    this._rider.attach();
    // The stick is read against the skate camera, which is posed when the rig is drawn: framed now, so the first tick
    // steers by the new board's camera and not by where the last ride left it.
    this.skateCamera.started = false;
    this.render(1, 0);
  }

  dispose(): void {
    this.audio.dispose();
    this.board.chassis.dispose();
    // Each board has materials and deck pictures of its own (look.js makeBoard); its geometry is shared.
    this.model.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
        (mat as THREE.MeshToonMaterial).map?.dispose();
        mat.dispose();
      }
    });
    this.model.removeFromParent();
    this.avatar.root.removeFromParent();
    this.bear?.dispose();
    this.listeners.clear();
  }
}

/** The state `Rider` is in (its `current`, which the vendored class keeps untyped). */
export function riderStateOf(rider: Rider): string {
  return (rider as unknown as { current?: { name: string } }).current?.name ?? '';
}
