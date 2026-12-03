/**
 * Two kinds of batch that let a dozen effects share a draw call, rebuilt every frame from preallocated arrays:
 *
 * - `PointBatch`: round sprites. Simulated particles (sparks, embers, puffs) plus "immediate" points written each frame
 *   (an orb's glow, a blob's halo).
 * - `RibbonBatch`: coloured triangles written each frame (shockwave walls and bands, fire discs, chain arcs, splashes).
 *
 * Both live in the layer's space (planet metres) and never allocate after construction.
 */
import * as THREE from 'three';
import { pointsMaterial, ribbonMaterial, updatePointScale } from './materials';

export class PointBatch {
  readonly object: THREE.Points;
  readonly capacity: number;
  private readonly material: THREE.ShaderMaterial;
  private readonly aPos: THREE.BufferAttribute;
  private readonly aColor: THREE.BufferAttribute;
  private readonly aSize: THREE.BufferAttribute;
  // Particles: position, velocity, colour (rgba), sizes at birth and death, age and life, gravity and drag.
  private readonly p: Float32Array;
  private readonly v: Float32Array;
  private readonly c: Float32Array;
  private readonly s: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly phys: Float32Array;
  private cursor = 0;
  private live = 0;
  /** Immediate points written this frame (they come before the particles in the buffers). */
  private immediate = 0;
  private readonly particleCap: number;

  constructor(capacity: number, additive: boolean, immediateCapacity = 512) {
    this.particleCap = capacity;
    this.capacity = capacity + immediateCapacity;
    const n = this.capacity;
    this.p = new Float32Array(capacity * 3);
    this.v = new Float32Array(capacity * 3);
    this.c = new Float32Array(capacity * 4);
    this.s = new Float32Array(capacity * 2);
    this.age = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.phys = new Float32Array(capacity * 2);
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aColor = new THREE.BufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('aColor', this.aColor);
    g.setAttribute('aSize', this.aSize);
    g.setDrawRange(0, 0);
    // Bounds would be stale every frame; the batch is never culled (it is a handful of points near the player).
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.material = pointsMaterial(additive);
    this.object = new THREE.Points(g, this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = additive ? 12 : 11;
    this.object.onBeforeRender = (renderer, _scene, camera) => updatePointScale(this.material, renderer, camera);
  }

  /** Particles alive now. */
  get count(): number {
    return this.live;
  }

  /**
   * One particle at (x, y, z) moving at (vx, vy, vz) m/s for `life` s, its size going from `size0` to `size1` metres
   * and its alpha from `a` to 0. `gravity` pulls it toward the planet's centre (m/s²), `drag` slows it (per second).
   * When the batch is full the oldest slot is reused.
   */
  emit(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size0: number, size1: number,
    r: number, g: number, b: number, a: number,
    gravity = 0, drag = 0,
  ): void {
    let i = -1;
    for (let k = 0; k < this.particleCap; k++) {
      const j = (this.cursor + k) % this.particleCap;
      if (this.age[j] >= this.life[j]) {
        i = j;
        break;
      }
    }
    if (i < 0) i = this.cursor;
    this.cursor = (i + 1) % this.particleCap;
    this.p[i * 3] = x;
    this.p[i * 3 + 1] = y;
    this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx;
    this.v[i * 3 + 1] = vy;
    this.v[i * 3 + 2] = vz;
    this.c[i * 4] = r;
    this.c[i * 4 + 1] = g;
    this.c[i * 4 + 2] = b;
    this.c[i * 4 + 3] = a;
    this.s[i * 2] = size0;
    this.s[i * 2 + 1] = size1;
    this.age[i] = 0;
    this.life[i] = life;
    this.phys[i * 2] = gravity;
    this.phys[i * 2 + 1] = drag;
  }

  /** Starts a frame's immediate points. */
  begin(): void {
    this.immediate = 0;
  }

  /** A point drawn this frame only. */
  point(x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number): void {
    if (this.immediate >= this.capacity - this.particleCap) return;
    const i = this.immediate++;
    const P = this.aPos.array as Float32Array;
    const C = this.aColor.array as Float32Array;
    const S = this.aSize.array as Float32Array;
    P[i * 3] = x;
    P[i * 3 + 1] = y;
    P[i * 3 + 2] = z;
    C[i * 4] = r;
    C[i * 4 + 1] = g;
    C[i * 4 + 2] = b;
    C[i * 4 + 3] = a;
    S[i] = size;
  }

  /** Steps the particles by `dt` and writes everything to the buffers. */
  end(dt: number): void {
    const P = this.aPos.array as Float32Array;
    const C = this.aColor.array as Float32Array;
    const S = this.aSize.array as Float32Array;
    let n = this.immediate;
    let live = 0;
    for (let i = 0; i < this.particleCap; i++) {
      if (this.age[i] >= this.life[i]) continue;
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) continue;
      live++;
      const t = this.age[i] / this.life[i];
      const x = this.p[i * 3];
      const y = this.p[i * 3 + 1];
      const z = this.p[i * 3 + 2];
      const grav = this.phys[i * 2];
      const drag = this.phys[i * 2 + 1];
      if (grav !== 0) {
        const l = Math.hypot(x, y, z) || 1;
        const k = (grav * dt) / l;
        this.v[i * 3] -= x * k;
        this.v[i * 3 + 1] -= y * k;
        this.v[i * 3 + 2] -= z * k;
      }
      if (drag !== 0) {
        const f = Math.max(0, 1 - drag * dt);
        this.v[i * 3] *= f;
        this.v[i * 3 + 1] *= f;
        this.v[i * 3 + 2] *= f;
      }
      this.p[i * 3] = x + this.v[i * 3] * dt;
      this.p[i * 3 + 1] = y + this.v[i * 3 + 1] * dt;
      this.p[i * 3 + 2] = z + this.v[i * 3 + 2] * dt;
      P[n * 3] = this.p[i * 3];
      P[n * 3 + 1] = this.p[i * 3 + 1];
      P[n * 3 + 2] = this.p[i * 3 + 2];
      C[n * 4] = this.c[i * 4];
      C[n * 4 + 1] = this.c[i * 4 + 1];
      C[n * 4 + 2] = this.c[i * 4 + 2];
      // Fade in over the first tenth, out over the rest.
      C[n * 4 + 3] = this.c[i * 4 + 3] * Math.min(1, t * 10) * (1 - t);
      S[n] = this.s[i * 2] + (this.s[i * 2 + 1] - this.s[i * 2]) * t;
      n++;
    }
    this.live = live;
    this.object.geometry.setDrawRange(0, n);
    this.object.visible = n > 0;
    if (n > 0) {
      this.aPos.addUpdateRange(0, n * 3);
      this.aColor.addUpdateRange(0, n * 4);
      this.aSize.addUpdateRange(0, n);
      this.aPos.needsUpdate = true;
      this.aColor.needsUpdate = true;
      this.aSize.needsUpdate = true;
    }
  }

  clear(): void {
    this.age.fill(0);
    this.life.fill(0);
    this.live = 0;
    this.immediate = 0;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}

/** Coloured triangles, rewritten every frame: `begin`, then `vert` three at a time (or `quad`), then `end`. */
export class RibbonBatch {
  readonly object: THREE.Mesh;
  readonly capacity: number;
  private readonly material: THREE.ShaderMaterial;
  private readonly P: Float32Array;
  private readonly C: Float32Array;
  private readonly aPos: THREE.BufferAttribute;
  private readonly aColor: THREE.BufferAttribute;
  private n = 0;

  constructor(capacity: number, additive: boolean) {
    this.capacity = capacity - (capacity % 3);
    this.P = new Float32Array(this.capacity * 3);
    this.C = new Float32Array(this.capacity * 4);
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.P, 3).setUsage(THREE.DynamicDrawUsage);
    this.aColor = new THREE.BufferAttribute(this.C, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('aColor', this.aColor);
    g.setDrawRange(0, 0);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.material = ribbonMaterial(additive);
    this.object = new THREE.Mesh(g, this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = additive ? 10 : 9;
  }

  /** Vertices written this frame. */
  get count(): number {
    return this.n;
  }

  /** Room for `verts` more vertices this frame? */
  room(verts: number): boolean {
    return this.n + verts <= this.capacity;
  }

  begin(): void {
    this.n = 0;
  }

  vert(x: number, y: number, z: number, r: number, g: number, b: number, a: number): void {
    if (this.n >= this.capacity) return;
    const i = this.n++;
    this.P[i * 3] = x;
    this.P[i * 3 + 1] = y;
    this.P[i * 3 + 2] = z;
    this.C[i * 4] = r;
    this.C[i * 4 + 1] = g;
    this.C[i * 4 + 2] = b;
    this.C[i * 4 + 3] = a;
  }

  /**
   * A quad from two edges: (a0, a1) along one side and (b0, b1) along the other, each with its own colour and alpha
   * (`ca` for the a side, `cb` for the b side). Positions are THREE.Vector3s; nothing is kept.
   */
  quad(
    a0: THREE.Vector3, a1: THREE.Vector3, b0: THREE.Vector3, b1: THREE.Vector3,
    ca: THREE.Color, aa0: number, aa1: number,
    cb: THREE.Color, ab0: number, ab1: number,
  ): void {
    if (!this.room(6)) return;
    this.vert(a0.x, a0.y, a0.z, ca.r, ca.g, ca.b, aa0);
    this.vert(a1.x, a1.y, a1.z, ca.r, ca.g, ca.b, aa1);
    this.vert(b0.x, b0.y, b0.z, cb.r, cb.g, cb.b, ab0);
    this.vert(b0.x, b0.y, b0.z, cb.r, cb.g, cb.b, ab0);
    this.vert(a1.x, a1.y, a1.z, ca.r, ca.g, ca.b, aa1);
    this.vert(b1.x, b1.y, b1.z, cb.r, cb.g, cb.b, ab1);
  }

  end(): void {
    const n = this.n - (this.n % 3);
    this.object.geometry.setDrawRange(0, n);
    this.object.visible = n > 0;
    if (n > 0) {
      this.aPos.addUpdateRange(0, n * 3);
      this.aColor.addUpdateRange(0, n * 4);
      this.aPos.needsUpdate = true;
      this.aColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}
