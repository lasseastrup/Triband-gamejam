import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GROUND_GROUPS } from '../skate/chassis.js';
import { PROP_KINDS, PROP_VARIANTS, type PropKind, type PropSet } from '../planet/props';
import { propGeometry } from '../render/propGeometry';

/**
 * Trees, rocks, cacti, houses and towers as colliders on the planet body, in planet metres, sized from the very
 * geometry `propGeometry` draws: a cylinder at the foot of a tree's trunk (and the core of a conifer), a convex hull
 * for the rest. Leaves and bushes are not solid. Each instance is posed as `propMatrix` poses it (position, up,
 * forward, uniform scale).
 */

/** Colour parts of propGeometry (its `aPart` attribute): 5 is a tree's trunk with its branches and roots, 1 its leaves. */
const PART_TRUNK = 5;
const PART_LEAVES = 1;

interface PropShape {
  /** A trunk: radius and height in model units, standing on the origin. */
  trunk: { radius: number; height: number } | null;
  /** Points whose hull is solid, in model units (a rock, a cactus, a whole house, a conifer's core). */
  hull: Float32Array | null;
}

interface SolidParts {
  /** How much of the trunk's height its cylinder stands for (0: no trunk). A palm's trunk bends away from its foot. */
  trunk: number;
  /** The convex hull of the whole model is solid. */
  hull: boolean;
  /** The hull of the leaves, narrowed to this share of their width, is solid (0: leaves are air). */
  core: number;
}

/**
 * What of each kind is solid. A skater rides through leaves, so a forest is a slalom and not a wall: crowns hang
 * lower than the rider's head, and with their whole hulls solid a tree held the board off a full crown's width from
 * its foot, which closed the gaps between trees. A broadleaf, jungle tree or palm is solid at its trunk only. A
 * conifer is leaves down to the ground: its middle is solid (or the bear would ride through what looks like a wall)
 * and its branch tips are not. Bushes are not solid at all.
 */
const SHAPE_PARTS: Partial<Record<PropKind, SolidParts>> = {
  conifer: { trunk: 1, hull: false, core: 0.45 },
  broadleaf: { trunk: 1, hull: false, core: 0 },
  jungle: { trunk: 1, hull: false, core: 0 },
  palm: { trunk: 0.45, hull: false, core: 0 },
  cactus: { trunk: 0, hull: true, core: 0 },
  rock: { trunk: 0, hull: true, core: 0 },
  house: { trunk: 0, hull: true, core: 0 },
  tower: { trunk: 0, hull: true, core: 0 },
};

let shapes: Map<string, PropShape> | null = null;

function shapeOf(kind: PropKind, variant: number): PropShape | null {
  if (!shapes) {
    shapes = new Map();
    for (const k of PROP_KINDS) {
      const want = SHAPE_PARTS[k];
      if (!want) continue;
      for (let v = 0; v < PROP_VARIANTS[k]; v++) shapes.set(`${k}:${v}`, measure(propGeometry(k, v), want));
    }
  }
  return shapes.get(`${kind}:${Math.min(PROP_VARIANTS[kind] - 1, variant)}`) ?? null;
}

function measure(g: THREE.BufferGeometry, want: SolidParts): PropShape {
  const pos = g.getAttribute('position');
  const part = g.getAttribute('aPart');
  let footR = Infinity;
  let trunkH = 0;
  // Deduplicated on a 1 cm grid in model units (about 5 cm on the planet): a hull needs no more.
  const seen = new Set<string>();
  const hull: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const p = part ? Math.round(part.getX(i)) : -1;
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    if (want.trunk > 0 && p === PART_TRUNK) {
      trunkH = Math.max(trunkH, y);
      // The trunk's own ring on the ground is the one nearest the axis: branches start higher up, buttress roots
      // further out. That ring is what a board runs into.
      if (y < 0.01) footR = Math.min(footR, Math.hypot(x, z));
    }
    if (!want.hull) {
      if (want.core <= 0 || p !== PART_LEAVES) continue;
      x *= want.core;
      z *= want.core;
    }
    const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hull.push(x, y, z);
  }
  g.dispose();
  return {
    trunk: want.trunk > 0 && trunkH > 0 && footR < Infinity ? { radius: footR, height: trunkH * want.trunk } : null,
    hull: hull.length >= 12 ? Float32Array.from(hull) : null,
  };
}

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Adds every solid prop of the placement to `body`, in PM (`R` metres per planet radius). Returns the colliders.
 * Positions of a hull are written out per instance: Rapier's hull wants its points in the body's frame.
 */
export function addPropColliders(
  RAPIER: typeof import('@dimforge/rapier3d-compat').default,
  world: RAPIER.World,
  body: RAPIER.RigidBody,
  sets: readonly PropSet[],
  R: number,
): RAPIER.Collider[] {
  const out: RAPIER.Collider[] = [];
  for (const set of sets) {
    if (!SHAPE_PARTS[set.kind]) continue;
    for (let i = 0; i < set.count; i++) {
      const shape = shapeOf(set.kind, set.variants[i]);
      if (!shape) continue;
      const s = set.scales[i] * R;
      _y.set(set.ups[i * 3], set.ups[i * 3 + 1], set.ups[i * 3 + 2]);
      _z.set(set.forwards[i * 3], set.forwards[i * 3 + 1], set.forwards[i * 3 + 2]);
      _x.crossVectors(_y, _z);
      const base = new THREE.Vector3(set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]).multiplyScalar(R);
      if (shape.trunk) {
        const half = (shape.trunk.height * s) / 2;
        const c = base.clone().addScaledVector(_y, half);
        _q.setFromUnitVectors(UP, _y);
        const desc = RAPIER.ColliderDesc.cylinder(half, shape.trunk.radius * s)
          .setTranslation(c.x, c.y, c.z)
          .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w })
          .setCollisionGroups(GROUND_GROUPS);
        out.push(world.createCollider(desc, body));
      }
      if (shape.hull) {
        _m.makeBasis(_x, _y, _z).scale(_v.setScalar(s)).setPosition(base);
        const src = shape.hull;
        const pts = new Float32Array(src.length);
        for (let k = 0; k < src.length; k += 3) {
          _v.set(src[k], src[k + 1], src[k + 2]).applyMatrix4(_m);
          pts[k] = _v.x;
          pts[k + 1] = _v.y;
          pts[k + 2] = _v.z;
        }
        const desc = RAPIER.ColliderDesc.convexHull(pts);
        if (desc) out.push(world.createCollider(desc.setCollisionGroups(GROUND_GROUPS), body));
      }
    }
  }
  return out;
}
