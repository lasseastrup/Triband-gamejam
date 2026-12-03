/**
 * Soft round contact shadows under everything the layer stands on the ground (enemies, orbs, blobs, stand-ins): one
 * instanced draw for all of them. They are not real shadows (the layer casts none of its own); they seat things on
 * the terrain and, under a falling blob, show where it will land.
 */
import * as THREE from 'three';
import { CAPACITY } from './looks';
import { shadowMaterial } from './materials';
import { shadowGeometry } from './shapes';
import { standMatrix } from './util';

const _p = new THREE.Vector3();
const _f = new THREE.Vector3(0.3, 0.7, 0.2);
const _m = new THREE.Matrix4();

export class Shadows {
  readonly mesh: THREE.InstancedMesh;
  private readonly alpha: THREE.InstancedBufferAttribute;
  private n = 0;

  constructor() {
    const g = shadowGeometry();
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY.shadows), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aAlpha', this.alpha);
    this.mesh = new THREE.InstancedMesh(g, shadowMaterial(), CAPACITY.shadows);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 8;
    this.mesh.name = 'contact-shadows';
  }

  get count(): number {
    return this.n;
  }

  begin(): void {
    this.n = 0;
  }

  /** A shadow `diameter` metres across on the ground at `groundPos` (seated, planet metres), facing `up`. */
  push(groundPos: THREE.Vector3, up: THREE.Vector3, diameter: number, alpha: number): void {
    if (this.n >= CAPACITY.shadows || diameter <= 0 || alpha <= 0) return;
    const i = this.n++;
    _p.copy(groundPos).addScaledVector(up, 0.04);
    standMatrix(_p, up, _f, diameter, 1, diameter, _m);
    this.mesh.setMatrixAt(i, _m);
    (this.alpha.array as Float32Array)[i] = alpha;
  }

  end(): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges();
      this.mesh.instanceMatrix.addUpdateRange(0, this.n * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
      this.alpha.clearUpdateRanges();
      this.alpha.addUpdateRange(0, this.n);
      this.alpha.needsUpdate = true;
    }
  }
}
