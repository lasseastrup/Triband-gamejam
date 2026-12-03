import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { SKATE_CLIPS } from '../skate/rider.js';
import { BearAvatar, prepareBear, RIDER_BONES, type BearSource } from './bear';

let src: BearSource;

beforeAll(async () => {
  const file = readFileSync(fileURLToPath(new URL('../../public/models/bear.glb', import.meta.url)));
  const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  const gltf = await new GLTFLoader().parseAsync(buffer, '');
  src = prepareBear(gltf.scene, gltf.animations);
});

describe('the bear', () => {
  it('hands Rider every skate clip under the name it expects', () => {
    const names = new Set(src.clips.map((c) => c.name));
    for (const n of SKATE_CLIPS as string[]) expect(names.has(n)).toBe(true);
    // Rider keys clips by the name after its prefix; the push rhythm rests on the upstream durations.
    const idle = src.clips.find((c) => c.name.endsWith('@Push_Slow'))!;
    expect(idle.duration).toBeCloseTo(1.13333, 3);
  });

  it('makes independent bears: own skeleton, own mixer, own helmet colour', () => {
    const a = new BearAvatar(src, '#ff0000');
    const b = new BearAvatar(src, '#0000ff');
    for (const n of RIDER_BONES) {
      const ba = a.model.getObjectByName(n)!;
      const bb = b.model.getObjectByName(n)!;
      expect(ba).toBeTruthy();
      expect(ba).not.toBe(bb);
    }
    expect(a.mesh.skeleton).not.toBe(b.mesh.skeleton);
    expect(a.mesh.skeleton.bones.every((bone) => a.model.getObjectById(bone.id))).toBe(true);
    a.model.getObjectByName('Head')!.rotation.x = 1;
    expect(b.model.getObjectByName('Head')!.rotation.x).not.toBe(1);
    expect(a.material).not.toBe(b.material);
    b.setHelmetColor('#00ff00');
    expect(a.helmetColor.getHexString()).toBe('ff0000');
    expect(b.helmetColor.getHexString()).toBe('00ff00');
  });

  it('does not let a turn made over the clips pile up while the clip holds still', () => {
    const bear = new BearAvatar(src);
    const head = bear.model.getObjectByName('Head')!;
    const clip = src.clips.find((c) => c.name.endsWith('@Landing_Low'))!;
    const action = bear.mixer.clipAction(clip);
    action.play();
    bear.idle.setEffectiveWeight(0);
    action.setEffectiveTimeScale(0); // as Rider's Land Ready: the clip stands still
    bear.mixer.update(0);
    const clipPose = head.quaternion.clone();
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.2);
    for (let i = 0; i < 50; i++) {
      bear.mixer.update(1 / 60);
      head.quaternion.multiply(turn); // Rider's look, on top of the clip
    }
    // One turn on top of the clip, not fifty.
    expect(head.quaternion.angleTo(clipPose)).toBeCloseTo(0.2, 3);
  });
});
