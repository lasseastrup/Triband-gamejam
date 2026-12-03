import * as THREE from 'three';
import { SKATE_CLIPS } from '../skate/rider.js';

/**
 * A stand-in rider for the vendored `Rider` (rider.js) where no character is drawn (`SkaterRig` with
 * `rider: 'headless'`; the bear, src/rider/bear.ts, is the default).
 *
 * Upstream, the rider is not only looks: its animator state machine decides when the skater pushes (the push clips'
 * foot-down frame calls `board.pump.handlePump()`), poses the board model on the chassis (the deck roll in a carve, a
 * flip's turn) and plays the push sound. Without it the board only gets the kick-start push and rides very
 * differently. So the same `Rider` runs here on an avatar with no mesh: a bare skeleton with the bones it looks for
 * and empty clips that only carry their lengths, which are what the state machine's timing reads.
 */

/**
 * Seconds per skate clip, from the upstream rider's baked clips (flamingo-jobs-web `skateshop/public/models/clips/
 * Sasquatch_Skating-*.json` at fa6d1a2). Only the lengths are kept: the cadence of pushes and the exit times of the
 * landing states depend on them. A real rider brings its own clips and replaces these.
 */
const CLIP_SECONDS: Record<string, number> = {
  Idle: 1.3,
  Push_Slow: 1.13333,
  Push_Fast: 0.93333,
  Charge: 1.63333,
  Ollie: 0.86667,
  Airborne: 0.6,
  Landing_Low: 0.6,
  Landing_High: 0.8,
  Kickflip: 0.86667,
  Grind_5050: 0.46667,
  Grind_50: 0.46667,
  Grind_Boardslide: 0.46667,
  Grind_Crooked: 0.46667,
  Grind_Nosegrind: 0.46667,
  Grind_NoseSlide: 0.46667,
  Grind_Smith: 0.46667,
  Grind_TailSlide: 0.46667,
};

/** What `Rider` reads off an avatar (the engine's `render/avatar.js` Avatar). */
export interface RiderAvatar {
  root: THREE.Object3D;
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  idle: THREE.AnimationAction;
  moveActions: Map<string, THREE.AnimationAction>;
  update(dt: number): void;
  /** Puts the bones back at rest. A clip-driven rig gets this from its mixer every frame; this one has no tracks, and
   * Rider's lean and look turn the bones relative to their current pose, so without it they would wind up. */
  resetPose?(): void;
}

export function headlessAvatar(): RiderAvatar {
  const root = new THREE.Group();
  root.name = 'HeadlessRider';
  const model = new THREE.Group();
  root.add(model);
  // The bones Rider looks for, chained the way a humanoid rig chains them (rotateBoneWorld needs each one's parent).
  const bone = (name: string, parent: THREE.Object3D, y: number) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.y = y;
    parent.add(b);
    return b;
  };
  const hips = bone('Root', model, 0);
  bone('Skateboard', hips, 0);
  const spine = bone('Spine_02', hips, 1.0);
  const chest = bone('Spine_03', spine, 0.25);
  const head = bone('Head', chest, 0.35);
  root.updateMatrixWorld(true);
  const mixer = new THREE.AnimationMixer(model);
  const idle = mixer.clipAction(new THREE.AnimationClip('Idle', 1, []));
  idle.play();
  const resetPose = () => {
    for (const b of [spine, chest, head]) b.quaternion.identity();
  };
  return { root, model, mixer, idle, moveActions: new Map(), update: () => {}, resetPose };
}

/** Empty clips with the upstream lengths, named as `Rider` expects (mirrored ones last as long as their originals). */
export function headlessClips(): THREE.AnimationClip[] {
  return (SKATE_CLIPS as string[]).map((name) => {
    const base = name.slice(name.indexOf('@') + 1).replace(/_Mirror$/, '');
    return new THREE.AnimationClip(name, CLIP_SECONDS[base] ?? 1, []);
  });
}
