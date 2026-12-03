import * as THREE from 'three';
import { box, loadFBX, applyPaletteLook, paletteMaterial } from '@engine/render/look.js';
import type { SkatePark } from '../src/skate/park.js';

/**
 * The practice yard, ported from upstream's `skateshop/src/yard.js` (flamingo-jobs-web at fa6d1a2): a fenced lot of
 * asphalt with five pieces of Featherless's skatepark (Skatepark.fbx) moved into it, with the park's own Transition and
 * Rail marks. The ground, the fence, the pieces and every collider are upstream's, at upstream's places.
 *
 * Differences, all outside the riding area's colliders: the bench and the bin are plain boxes (upstream drew props we
 * do not have, over the same colliders), the lamps and trees beyond the fence are left out, and the gap in the north
 * fence (the skate shop's back door, a wall upstream) is fenced.
 */

export const YARD = { x0: -2.5, x1: 13.5, z0: 7.4, z1: 25 };
/** Where upstream hands you the board: out of the back door, heading east. */
export const YARD_SPAWN = { x: 7.8, y: 0, z: 9.0, yaw: Math.PI / 2 };

// Each piece: where it moves to (an offset from its place in the park model, metres).
const PIECES: Record<string, [number, number, number]> = {
  SPVERT_QuarterPipeSmall_90: [6.5, 0, 12.6],
  SPGRIND_FlatBar: [1.5, 0, 11.2],
  SP_Kicker: [3.6, 0, 19.4],
  SP_ManualPad: [9.0, 0, 15.6],
  SPGRIND_LedgeLong: [10.5, 0, 21.0],
};

export async function buildYard(scene: THREE.Object3D, park: SkatePark): Promise<void> {
  const W = YARD.x1 - YARD.x0;
  const D = YARD.z1 - YARD.z0;
  const ground = box(W, 0.04, D, '8f8a83');
  ground.position.set((YARD.x0 + YARD.x1) / 2, -0.02, (YARD.z0 + YARD.z1) / 2);
  ground.castShadow = false;
  scene.add(ground);
  park.box(new THREE.Vector3(ground.position.x, -0.05, ground.position.z), new THREE.Vector3(W / 2 + 6, 0.05, D / 2 + 6));
  // Cracks and patches in two tones.
  const rnd = mulberry(11);
  for (let i = 0; i < 70; i++) {
    const s = box(0.2 + rnd() * 0.7, 0.004, 0.05 + rnd() * 0.12, rnd() < 0.5 ? '9b968e' : '7f7a73');
    s.position.set(YARD.x0 + rnd() * W, 0.002, YARD.z0 + rnd() * D);
    s.rotation.y = rnd() * Math.PI;
    s.castShadow = false;
    scene.add(s);
  }

  const fenceMat = paletteMaterial('6d747a');
  const post = new THREE.CylinderGeometry(0.035, 0.035, 1.6, 6);
  const mesh = new THREE.MeshBasicMaterial({ color: '#9aa1a6', transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false });
  const fence = (x0: number, z0: number, x1: number, z1: number) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const yaw = -Math.atan2(z1 - z0, x1 - x0);
    const n = Math.ceil(len / 2.4);
    for (let i = 0; i <= n; i++) {
      const p = new THREE.Mesh(post, fenceMat);
      p.position.set(x0 + ((x1 - x0) * i) / n, 0.8, z0 + ((z1 - z0) * i) / n);
      p.castShadow = true;
      scene.add(p);
    }
    for (const y of [0.45, 1.5]) {
      const bar = box(len, 0.04, 0.04, '6d747a');
      bar.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
      bar.rotation.y = yaw;
      scene.add(bar);
    }
    const wire = new THREE.Mesh(new THREE.PlaneGeometry(len, 1.1), mesh);
    wire.position.set((x0 + x1) / 2, 0.98, (z0 + z1) / 2);
    wire.rotation.y = yaw;
    scene.add(wire);
    park.box(new THREE.Vector3((x0 + x1) / 2, 0.8, (z0 + z1) / 2), new THREE.Vector3(len / 2, 0.8, 0.05), { yaw });
  };
  fence(YARD.x0, YARD.z0, YARD.x0, YARD.z1);
  fence(YARD.x0, YARD.z1, YARD.x1, YARD.z1);
  fence(YARD.x1, YARD.z1, YARD.x1, YARD.z0);
  fence(YARD.x1, YARD.z0, 9.2, YARD.z0);
  fence(YARD.x0, YARD.z0, -0.4, YARD.z0);
  fence(-0.4, YARD.z0, 9.2, YARD.z0); // the shop's back wall upstream

  // The park's pieces.
  const src = (await loadFBX('models/Skatepark.fbx')) as THREE.Group;
  const root = src.clone(true);
  root.scale.setScalar(0.01);
  applyPaletteLook(root);
  const keep = new Set(Object.keys(PIECES));
  const remove: THREE.Object3D[] = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    const m = /^SPRAILPT_(.+)_\d+$/.exec(o.name);
    const name = m ? `SPGRIND_${m[1]}` : o.name;
    const off = PIECES[name];
    if (!off) {
      remove.push(o);
      return;
    }
    // The model's children are in centimetres under the root's 0.01: move them in their own units.
    o.position.x += off[0] * 100;
    o.position.y += off[1] * 100;
    o.position.z += off[2] * 100;
  });
  for (const o of remove) o.removeFromParent();
  scene.add(root);
  // (The JS default `keep = () => true` types the option as taking no name.)
  park.add(root, { keep: ((n: string) => keep.has(n)) as () => true });

  // The bench and the bin, as their colliders.
  const bench = box(0.6, 0.5, 1.6, '8a5a3b');
  bench.position.set(12.6, 0.25, 10.5);
  scene.add(bench);
  park.box(new THREE.Vector3(12.6, 0.25, 10.5), new THREE.Vector3(0.3, 0.25, 0.8));
  const bin = box(0.6, 0.9, 0.6, '4f6a52');
  bin.position.set(12.8, 0.45, 12.4);
  scene.add(bin);
  park.box(new THREE.Vector3(12.8, 0.45, 12.4), new THREE.Vector3(0.3, 0.45, 0.3));
}

function mulberry(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
