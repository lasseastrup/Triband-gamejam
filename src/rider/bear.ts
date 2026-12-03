import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { assetUrl, toonGradient } from '@engine/render/look.js';
import { SKATE_CLIPS } from '../skate/rider.js';
import type { RiderAvatar } from './headlessAvatar';
import { PLAYER_COLORS } from './playerColors';

/**
 * The bear (`public/models/bear.glb`, see art/bear/README.md) as a rider for the vendored `Rider` (skate/rider.js).
 *
 * The file is loaded once; every bear is a copy with its own skeleton, mixer and material, so any number of players
 * ride side by side. The clips are shared (the mixers only read them).
 *
 * What `Rider` needs and the file does not have:
 * - Clip names: `Rider` keys its clips by `name.slice('Sasquatch_Skating@'.length)`; the file's clips are bare
 *   (`Idle`, `Push_Slow`, ...), so each is handed over under the prefixed name, sharing its tracks.
 * - An `idle` action and `moveActions` (upstream's walking layer, which `Rider` fades out under the skate layer). There
 *   is no walking here, so `idle` is the skate Idle take, which is also the right pose for the moment before the skate
 *   layer has faded in, and `moveActions` is empty.
 * - A clean pose for every frame: three's mixer only writes a bone when the clips' value for it changed since the last
 *   write, while `Rider` turns the spine, chest and head on top of the clips (the lean, the look) relative to the
 *   current pose. Where a clip holds still (Land Ready plays at speed 0, a clip's last frame) those turns would pile up
 *   frame after frame. So the mixer's update puts every bone back to the clips' last pose first and remembers the
 *   new one after, as upstream's own Avatar does.
 */

/** `Rider`'s clip name prefix (skate/rider.js `P`). */
const CLIP_PREFIX = 'Sasquatch_Skating@';
/** The bones `Rider` looks up by name. */
export const RIDER_BONES = ['Root', 'Skateboard', 'Spine_02', 'Spine_03', 'Head'] as const;

/** The loaded file, shared by every bear. */
export interface BearSource {
  /** gltf.scene: Bear_Rig > Bear (the skinned mesh) and Root > ... */
  readonly scene: THREE.Object3D;
  /** The skate clips under the names `Rider` expects. */
  readonly clips: THREE.AnimationClip[];
  /** Brightness of the helmet's main shell colour (linear luminance), so a tint keeps the shell's two tones. */
  readonly helmetLuma: number;
}

let pending: Promise<BearSource> | null = null;

/** Loads `models/bear.glb` once per page. */
export function loadBear(): Promise<BearSource> {
  pending ??= new GLTFLoader().loadAsync(assetUrl('models/bear.glb')).then((gltf) => prepareBear(gltf.scene, gltf.animations));
  return pending;
}

/** Checks a parsed bear.glb and readies its clips for `Rider` (exported for tests, which parse the file themselves). */
export function prepareBear(scene: THREE.Object3D, animations: THREE.AnimationClip[]): BearSource {
  const mesh = findSkinnedMesh(scene);
  const missingBones = RIDER_BONES.filter((n) => !scene.getObjectByName(n));
  if (!mesh || missingBones.length) throw new Error(`bear.glb: ${mesh ? '' : 'no skinned mesh; '}missing bones ${missingBones.join(', ')}`);
  const clips = animations.map((c) => new THREE.AnimationClip(CLIP_PREFIX + c.name, c.duration, c.tracks));
  const have = new Set(clips.map((c) => c.name));
  const missing = (SKATE_CLIPS as string[]).filter((n) => !have.has(n));
  if (missing.length) throw new Error(`bear.glb lacks the skate clips ${missing.join(', ')}`);
  return { scene, clips, helmetLuma: helmetLuma(mesh.geometry) };
}

/** The brightest colour among the helmet's vertices (alpha 0): the shell's main colour. */
function helmetLuma(geometry: THREE.BufferGeometry): number {
  const c = geometry.getAttribute('color');
  let best = 0;
  if (c && c.itemSize === 4) {
    for (let i = 0; i < c.count; i++) {
      if (c.getW(i) > 0.5) continue;
      best = Math.max(best, luma(c.getX(i), c.getY(i), c.getZ(i)));
    }
  }
  return best > 0 ? best : 1;
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function findSkinnedMesh(root: THREE.Object3D): THREE.SkinnedMesh | null {
  let found: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if (!found && (o as THREE.SkinnedMesh).isSkinnedMesh) found = o as THREE.SkinnedMesh;
  });
  return found;
}

/**
 * The bear's look: the engine's toon look (`toonMaterial`'s two bands of light, as the board and the park) over the vertex
 * colours, lit by whatever lights the scene has. Where the vertex alpha is 0 (the helmet's shell) the colour is the
 * player's instead, scaled by the shell's own shade so its two tones stay.
 */
function bearMaterial(helmet: THREE.Color, shellLuma: number): THREE.MeshToonMaterial {
  const material = new THREE.MeshToonMaterial({ gradientMap: toonGradient(), vertexColors: true, side: THREE.DoubleSide });
  material.name = 'Bear';
  const uniforms = { helmetColor: { value: helmet }, helmetShade: { value: 1 / shellLuma } };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 helmetColor;\nuniform float helmetShade;')
      .replace(
        '#include <color_fragment>',
        // The vertex alpha is a mask, not opacity: the model is opaque everywhere.
        `#if defined( USE_COLOR_ALPHA )
          float shade = clamp( dot( vColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) * helmetShade, 0.0, 1.5 );
          diffuseColor.rgb *= mix( helmetColor * shade, vColor.rgb, step( 0.5, vColor.a ) );
        #endif`,
      );
  };
  // One program for every bear: the colour is a uniform.
  material.customProgramCacheKey = () => 'flamingo-bear';
  return material;
}

/** One bear: a `RiderAvatar` for the vendored `Rider`, with a helmet colour of its own. */
export class BearAvatar implements RiderAvatar {
  /** Placed on the board by `Rider` every frame; the model sits in it with no turn or scale. */
  readonly root = new THREE.Group();
  readonly model: THREE.Object3D;
  readonly mesh: THREE.SkinnedMesh;
  readonly mixer: THREE.AnimationMixer;
  readonly idle: THREE.AnimationAction;
  readonly moveActions = new Map<string, THREE.AnimationAction>();
  readonly material: THREE.MeshToonMaterial;
  private readonly helmet = new THREE.Color();
  /** Each bone and its pose as the clips last left it. */
  private readonly clipPose: { bone: THREE.Bone; q: THREE.Quaternion; p: THREE.Vector3; s: THREE.Vector3 }[] = [];

  constructor(src: BearSource, helmet: THREE.ColorRepresentation = PLAYER_COLORS[0]) {
    this.root.name = 'Bear';
    this.model = SkeletonUtils.clone(src.scene);
    this.root.add(this.model);
    this.mesh = findSkinnedMesh(this.model)!;
    this.helmet.set(helmet);
    this.material = bearMaterial(this.helmet, src.helmetLuma);
    this.mesh.material = this.material;
    this.mesh.castShadow = true;
    // As upstream's rider: a character's toon bands read cleaner without shadow acne from its own limbs.
    this.mesh.receiveShadow = false;
    // The skinned bounds are taken at rest; the clips move the body about the root (a pop, a grind's slide), so the
    // sphere is widened rather than recomputed every frame.
    this.mesh.computeBoundingSphere();
    this.mesh.boundingSphere!.radius += 1;

    this.model.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.clipPose.push({ bone: o as THREE.Bone, q: o.quaternion.clone(), p: o.position.clone(), s: o.scale.clone() });
    });
    this.mixer = new THREE.AnimationMixer(this.model);
    const update = this.mixer.update.bind(this.mixer);
    this.mixer.update = (dt: number) => {
      for (const k of this.clipPose) {
        k.bone.quaternion.copy(k.q);
        k.bone.position.copy(k.p);
        k.bone.scale.copy(k.s);
      }
      update(dt);
      for (const k of this.clipPose) {
        k.q.copy(k.bone.quaternion);
        k.p.copy(k.bone.position);
        k.s.copy(k.bone.scale);
      }
      return this.mixer;
    };
    const idle = src.clips.find((c) => c.name === `${CLIP_PREFIX}Idle`)!;
    this.idle = this.mixer.clipAction(idle);
    this.idle.play();
  }

  /** Standing on its own (no `Rider` attached): the idle take. `Rider.attach` replaces this while riding. */
  update(dt: number): void {
    this.mixer.update(dt);
  }

  /** The helmet's colour, any time. */
  setHelmetColor(color: THREE.ColorRepresentation): void {
    this.helmet.set(color);
  }

  get helmetColor(): THREE.Color {
    return this.helmet;
  }

  /** The bones `Rider` needs, by name (null where missing). */
  riderBones(): Record<(typeof RIDER_BONES)[number], THREE.Object3D | null> {
    return Object.fromEntries(RIDER_BONES.map((n) => [n, this.model.getObjectByName(n) ?? null])) as Record<(typeof RIDER_BONES)[number], THREE.Object3D | null>;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    // The geometry is shared with the source and every other bear; the material is this bear's own, and so is its
    // skeleton (cloned): its bone texture, uploaded on the first draw, would otherwise stay on the GPU, one per bear.
    this.material.dispose();
    this.model.traverse((o) => (o as THREE.SkinnedMesh).isSkinnedMesh && (o as THREE.SkinnedMesh).skeleton.dispose());
  }
}

/** A new bear (loads the file the first time), with the skate clips for its `Rider`. */
export async function createBear(helmet?: THREE.ColorRepresentation): Promise<{ avatar: BearAvatar; clips: THREE.AnimationClip[] }> {
  const src = await loadBear();
  return { avatar: new BearAvatar(src, helmet), clips: src.clips };
}
