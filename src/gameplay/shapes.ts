/**
 * The low-poly creatures and props of the layer, built in code from a few primitives each and painted with vertex
 * colours (no model files). Every shape stands on its origin with +Y up and faces +Z.
 *
 * Each creature is built at the body radius the rules give it today (`NOMINAL_RADIUS`); the layer scales instances by
 * `ENEMIES[kind].radius / NOMINAL_RADIUS[kind]`, so a change to a rule radius changes the drawn size with it.
 *
 * Colours brighter than 1 (eyes, a spitter's sac) glow a little: the creature material adds what is over 1 as light.
 */
import * as THREE from 'three';
import type { EnemyKind } from '../shared/rules';
import { ENEMY_LOOK, PLAYER_LOOK } from './looks';

/** The body radius each creature is modelled at (the rules' radius when it was made). */
export const NOMINAL_RADIUS: Readonly<Record<EnemyKind, number>> = { grub: 0.5, brute: 1.2, spitter: 0.6 };

/** Where a creature's head ends (top of the drawn body), at its nominal size: health bars and stun stars go above. */
export const CREATURE_TOP: Readonly<Record<EnemyKind, number>> = { grub: 1.0, brute: 2.55, spitter: 2.45 };

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

/** Collects painted, transformed primitives and merges them into one non-indexed geometry. */
class Painter {
  private readonly parts: Array<{ pos: Float32Array; nor: Float32Array; col: Float32Array }> = [];

  /**
   * Adds `g` painted `colour` (times `bright`), moved to `at`, turned by Euler angles `rot` (radians, XYZ) and scaled
   * by `scale` (a number or per axis).
   */
  add(
    g: THREE.BufferGeometry,
    colour: string,
    at: [number, number, number],
    scale: number | [number, number, number] = 1,
    rot: [number, number, number] = [0, 0, 0],
    bright = 1,
  ): this {
    const geo = g.index ? g.toNonIndexed() : g;
    _s.set(...(typeof scale === 'number' ? ([scale, scale, scale] as [number, number, number]) : scale));
    _q.setFromEuler(_e.set(rot[0], rot[1], rot[2]));
    _m.compose(_p.set(at[0], at[1], at[2]), _q, _s);
    geo.applyMatrix4(_m);
    // Flat normals: each face its own, so the low-poly facets read under any light.
    geo.deleteAttribute('normal');
    geo.computeVertexNormals();
    const pos = geo.getAttribute('position').array as Float32Array;
    const nor = geo.getAttribute('normal').array as Float32Array;
    const col = new Float32Array(pos.length);
    _c.set(colour).multiplyScalar(bright);
    for (let i = 0; i < col.length; i += 3) {
      col[i] = _c.r;
      col[i + 1] = _c.g;
      col[i + 2] = _c.b;
    }
    this.parts.push({ pos: Float32Array.from(pos), nor: Float32Array.from(nor), col });
    if (geo !== g) geo.dispose();
    g.dispose();
    return this;
  }

  /** The merged geometry, with `withColour` false dropping the colours (for meshes tinted only per instance). */
  build(withColour = true): THREE.BufferGeometry {
    const n = this.parts.reduce((s, p) => s + p.pos.length, 0);
    const pos = new Float32Array(n);
    const nor = new Float32Array(n);
    const col = new Float32Array(n);
    let o = 0;
    for (const p of this.parts) {
      pos.set(p.pos, o);
      nor.set(p.nor, o);
      col.set(p.col, o);
      o += p.pos.length;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    if (withColour) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

const ico = (detail = 1) => new THREE.IcosahedronGeometry(1, detail);
const dodeca = () => new THREE.DodecahedronGeometry(1, 0);
const cone = (r: number, h: number, seg = 5) => new THREE.ConeGeometry(r, h, seg);
const cyl = (rt: number, rb: number, h: number, seg = 6) => new THREE.CylinderGeometry(rt, rb, h, seg);
const box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);

/**
 * The grub: a small round hot-pink beetle-slug with big eyes and two antennae. Low and wide, so a swarm of them
 * reads as a carpet of bright blobs bouncing along.
 */
export function grubGeometry(): THREE.BufferGeometry {
  const L = ENEMY_LOOK.grub;
  const p = new Painter();
  p.add(ico(1), L.body, [0, 0.4, 0], [0.5, 0.4, 0.6]);
  p.add(ico(0), L.belly, [0, 0.17, 0.04], [0.44, 0.17, 0.52]);
  // Three spots along the back and a tail bump.
  p.add(ico(0), L.spots, [0, 0.77, -0.05], 0.12);
  p.add(ico(0), L.spots, [0.22, 0.68, -0.22], 0.09);
  p.add(ico(0), L.spots, [-0.22, 0.68, -0.22], 0.09);
  p.add(ico(0), L.body, [0, 0.3, -0.58], [0.22, 0.18, 0.2]);
  // Big eyes on the front, pupils looking ahead.
  for (const x of [-0.19, 0.19]) {
    p.add(ico(1), L.eye, [x, 0.58, 0.44], 0.17);
    p.add(ico(0), L.pupil, [x * 1.05, 0.6, 0.59], 0.085);
    // Antennae: thin stalks leaning forward and out, with a glowing yellow tip.
    p.add(cone(0.035, 0.4, 4), L.body, [x * 0.7, 0.92, 0.28], 1, [0.5, 0, -Math.sign(x) * 0.35]);
    p.add(ico(0), L.antennaTip, [x * 1.25, 1.08, 0.42], 0.08, [0, 0, 0], 1.6);
  }
  // Stubby feet so it does not float.
  for (const x of [-0.3, 0.3]) for (const z of [-0.25, 0.22]) p.add(ico(0), L.belly, [x, 0.06, z], [0.12, 0.07, 0.14]);
  return p.build();
}

/**
 * The brute: a hulking indigo ape-bull, wider than tall, with bone horns, a pale chest plate, glowing orange eyes
 * and knuckles on the ground. Dark against every biome, big against everything else.
 */
export function bruteGeometry(): THREE.BufferGeometry {
  const L = ENEMY_LOOK.brute;
  const p = new Painter();
  p.add(ico(1), L.body, [0, 1.28, -0.05], [1.05, 0.88, 0.82]);
  p.add(ico(0), L.plate, [0, 1.12, 0.52], [0.72, 0.6, 0.34]);
  // Hunched shoulders and a small head set low and forward.
  p.add(ico(0), L.body, [0.72, 1.8, 0.05], [0.5, 0.42, 0.48]);
  p.add(ico(0), L.body, [-0.72, 1.8, 0.05], [0.5, 0.42, 0.48]);
  p.add(dodeca(), L.body, [0, 1.95, 0.55], [0.42, 0.38, 0.4]);
  p.add(ico(0), L.plate, [0, 1.82, 0.88], [0.24, 0.16, 0.14]);
  for (const x of [-0.17, 0.17]) p.add(ico(0), L.eye, [x, 2.03, 0.86], 0.085, [0, 0, 0], 2.4);
  // Horns curling up and out.
  for (const x of [-1, 1]) {
    p.add(cone(0.14, 0.62, 5), L.horn, [x * 0.42, 2.32, 0.42], 1, [0.25, 0, -x * 0.7]);
    p.add(cone(0.08, 0.3, 5), L.horn, [x * 0.68, 2.62, 0.48], 1, [0.1, 0, -x * 0.2]);
    // Long arms down to big fists on the ground.
    p.add(ico(0), L.body, [x * 1.08, 1.12, 0.22], [0.32, 0.62, 0.34], [0.2, 0, x * 0.2]);
    p.add(dodeca(), L.fist, [x * 1.16, 0.38, 0.42], 0.42);
    // Short thick legs.
    p.add(cyl(0.28, 0.34, 0.62, 6), L.fist, [x * 0.45, 0.31, -0.2]);
  }
  // A ridge of spikes down the back.
  for (let i = 0; i < 3; i++) p.add(cone(0.16, 0.42, 4), L.plate, [0, 2.0 - i * 0.38, -0.58 - i * 0.12], 1, [-0.9, 0, 0]);
  return p.build();
}

/**
 * The spitter: a tall thin turquoise stalk on splayed feet, an orange frill behind its head like a lizard's, a dark
 * open mouth and a glowing lime sac on its back that swells before it spits. Tall where the others are low.
 */
export function spitterGeometry(): THREE.BufferGeometry {
  const L = ENEMY_LOOK.spitter;
  const p = new Painter();
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    p.add(ico(0), L.feet, [Math.sin(a) * 0.42, 0.08, Math.cos(a) * 0.42], [0.16, 0.09, 0.3], [0, a, 0]);
  }
  p.add(ico(1), L.body, [0, 0.45, 0], [0.48, 0.46, 0.48]);
  p.add(cyl(0.15, 0.25, 1.05, 6), L.neck, [0, 1.2, -0.04], 1, [-0.1, 0, 0]);
  p.add(ico(0), L.sac, [0, 1.3, -0.3], [0.26, 0.34, 0.24], [0, 0, 0], 1.7);
  // The head, the frill behind it, the mouth.
  p.add(ico(1), L.body, [0, 1.9, 0.1], [0.4, 0.36, 0.48]);
  p.add(cyl(0.62, 0.62, 0.06, 8), L.frill, [0, 1.98, -0.16], 1, [Math.PI / 2 - 0.25, 0, 0]);
  p.add(cyl(0.2, 0.26, 0.34, 7), L.body, [0, 1.84, 0.55], 1, [Math.PI / 2, 0, 0]);
  p.add(cyl(0.17, 0.17, 0.02, 7), L.mouth, [0, 1.84, 0.73], 1, [Math.PI / 2, 0, 0]);
  p.add(ico(0), L.sac, [0, 1.84, 0.68], 0.1, [0, 0, 0], 1.4);
  for (const x of [-0.2, 0.2]) p.add(ico(0), '#fff7c2', [x, 2.07, 0.4], 0.075, [0, 0, 0], 1.3);
  return p.build();
}

export function creatureGeometry(kind: EnemyKind): THREE.BufferGeometry {
  return kind === 'grub' ? grubGeometry() : kind === 'brute' ? bruteGeometry() : spitterGeometry();
}

/** An orb's gem: a tall octahedron (radius 1; scaled per orb). */
export function gemGeometry(): THREE.BufferGeometry {
  return new Painter().add(new THREE.OctahedronGeometry(1, 0), '#ffffff', [0, 0, 0], [0.85, 1.25, 0.85]).build(false);
}

/** The ring that circles a big orb (radius 1.7, flat; scaled with the gem). */
export function orbRingGeometry(): THREE.BufferGeometry {
  return new Painter().add(new THREE.TorusGeometry(1.55, 0.07, 3, 20), '#ffffff', [0, 0, 0], 1, [Math.PI / 2, 0, 0]).build(false);
}

/** A spitter's blob: a lumpy ball (radius 1). */
export function blobGeometry(): THREE.BufferGeometry {
  return new Painter().add(ico(1), '#ffffff', [0, 0, 0], 1).build(false);
}

/** A little skateboard, for orbit boards: deck plus four wheels (about 0.6 m long; white, tinted per instance). */
export function miniBoardGeometry(): THREE.BufferGeometry {
  const p = new Painter();
  p.add(box(0.2, 0.035, 0.62), '#ffffff', [0, 0.06, 0]);
  p.add(box(0.2, 0.035, 0.1), '#ffffff', [0, 0.08, 0.34], 1, [-0.35, 0, 0]);
  p.add(box(0.2, 0.035, 0.1), '#ffffff', [0, 0.08, -0.34], 1, [0.35, 0, 0]);
  for (const x of [-0.09, 0.09]) for (const z of [-0.2, 0.2]) p.add(cyl(0.035, 0.035, 0.04, 6), '#ffffff', [x, 0.03, z], 1, [0, 0, Math.PI / 2]);
  return p.build(false);
}

/**
 * The stand-in skater: a rounded little figure (a body, a head with a helmet, two arms out for balance) on a
 * board. Painted white where the player's colour goes (the instance colour multiplies it) and grey elsewhere.
 */
export function standInGeometry(): THREE.BufferGeometry {
  const L = PLAYER_LOOK;
  const h = L.figureHeight;
  const p = new Painter();
  // Board: dark deck, light wheels.
  p.add(box(0.24, 0.04, L.boardLength), '#3a3440', [0, 0.11, 0]);
  for (const x of [-0.1, 0.1]) for (const z of [-0.28, 0.28]) p.add(cyl(0.045, 0.045, 0.05, 6), '#e8e4d8', [x, 0.05, z], 1, [0, 0, Math.PI / 2]);
  // Feet and legs, sideways on the board.
  p.add(ico(0), '#4a4452', [0, 0.18, 0.18], [0.1, 0.06, 0.14]);
  p.add(ico(0), '#4a4452', [0, 0.18, -0.18], [0.1, 0.06, 0.14]);
  p.add(cyl(0.07, 0.08, h * 0.32, 5), '#ffffff', [0, 0.36, 0.12], 1, [0.25, 0, 0]);
  p.add(cyl(0.07, 0.08, h * 0.32, 5), '#ffffff', [0, 0.36, -0.12], 1, [-0.25, 0, 0]);
  // Body (the player's colour), arms out along the board, a head with a helmet.
  p.add(ico(1), '#ffffff', [0, h * 0.62, 0], [0.24, 0.32, 0.2]);
  p.add(cone(0.06, 0.55, 4), '#ffffff', [0, h * 0.68, 0.3], 1, [Math.PI / 2 + 0.3, 0, 0]);
  p.add(cone(0.06, 0.55, 4), '#ffffff', [0, h * 0.68, -0.3], 1, [-Math.PI / 2 - 0.3, 0, 0]);
  p.add(ico(1), '#f1d6b8', [0, h * 0.93, 0], 0.17);
  p.add(ico(1), '#ffffff', [0, h * 0.98, 0], [0.19, 0.13, 0.19]);
  return p.build();
}

/** The beacon over a stand-in: a diamond (radius 1). */
export function beaconGeometry(): THREE.BufferGeometry {
  return new Painter().add(new THREE.OctahedronGeometry(1, 0), '#ffffff', [0, 0, 0], [0.6, 1, 0.6]).build(false);
}

/** A contact shadow: a unit quad lying in XZ. */
export function shadowGeometry(): THREE.BufferGeometry {
  return new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
}

/** The shield's bubble (radius 1). */
export function bubbleGeometry(): THREE.BufferGeometry {
  return new THREE.IcosahedronGeometry(1, 2);
}

/** Triangles in a geometry (non-indexed or indexed). */
export function triangles(g: THREE.BufferGeometry): number {
  return (g.index ? g.index.count : g.getAttribute('position').count) / 3;
}
