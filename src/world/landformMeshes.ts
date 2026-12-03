import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { toonGradient } from '@engine/render/look.js';
import { GROUND_GROUPS, RAIL_GROUPS } from '../skate/chassis.js';
import { Rail } from '../skate/rail.js';
import { SHADOW_LAYER } from '../render/SunShadow';
import { DISTRICT_COLOURS, PAINT, type Landform, type RailSpec } from '../shared/world/landforms';
import type { PlanetPark, PlanetRail } from './PlanetPark';

/**
 * The landforms on the client: each one's mesh (from `Landform.mesh()`, the same height functions the shared world
 * answers `groundRadius` with) drawn as one merged mesh with a colour per vertex, and collided as a trimesh per surface
 * (plain ground, or a transition whose lip level the park reports as `topY`). Rails (copings, curb edges) are tubes,
 * drawn merged and collided one trimesh each, handed to the park with upstream's Rail built in planet metres.
 */

/**
 * The look: two-tone concrete, mid-dark so it reads on snow and sand and against grass and leaves from 40 m and from
 * orbit; a painted line and coping in the district's colour.
 */
export const LANDFORM_LOOK = {
  concrete: new THREE.Color('#6d6f73'),
  concreteAlt: new THREE.Color('#606266'),
  rim: new THREE.Color('#3b3c40'),
  gap: new THREE.Color('#2f3034'),
  /** Walls and transitions: the concrete toward the district's colour by this much. */
  wallTint: 0.22,
  /** One colour per district slot (DISTRICT_COLOURS of them): bright, far from grass, sand, snow and leaves. */
  districts: ['#ff3d8b', '#22c3ff', '#ffd21e', '#9b6bff', '#ff7a1a', '#21e6a8'].map((c) => new THREE.Color(c)),
  /** No district (the Loop between districts): white paint. */
  none: new THREE.Color('#f4f1e8'),
};

const TUBE_SIDES = 6;

export interface BuiltLandforms {
  /** Drawn in planet metres (put it under a group scaled to the planet). */
  group: THREE.Group;
  colliders: RAPIER.Collider[];
  /** Per landform id: its rails, as the park's PlanetRails (copings, curbs). */
  rails: Map<number, PlanetRail[]>;
  triangles: number;
  dispose(): void;
}

export function buildLandforms(
  RAPIER: typeof import('@dimforge/rapier3d-compat').default,
  physics: RAPIER.World,
  body: RAPIER.RigidBody,
  landforms: readonly Landform[],
  park: PlanetPark,
): BuiltLandforms {
  const group = new THREE.Group();
  group.name = 'Landforms';
  const colliders: RAPIER.Collider[] = [];
  const rails = new Map<number, PlanetRail[]>();
  const positions: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  const tubePositions: number[] = [];
  const tubeColours: number[] = [];
  const tubeIndices: number[] = [];
  const colour = new THREE.Color();

  for (const lf of landforms) {
    const m = lf.mesh();
    const base = positions.length / 3;
    const V = m.positions.length / 3;
    for (let v = 0; v < V; v++) {
      positions.push(m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]);
      paintColour(m.paint[v], m.district[v], colour);
      colours.push(colour.r, colour.g, colour.b);
    }
    for (const part of m.parts) {
      // Face out of the planet: flip any triangle whose normal points at the centre.
      const idx = outward(m.positions, part.indices);
      for (let k = 0; k < idx.length; k++) indices.push(idx[k] + base);
      const c = physics.createCollider(
        RAPIER.ColliderDesc.trimesh(m.positions, idx).setCollisionGroups(GROUND_GROUPS).setFriction(0.6),
        body,
      );
      colliders.push(c);
      if (part.tag.transition && part.tag.topRadius !== null) park.addLevelSurface(c, part.tag.name, part.tag.transition, part.tag.topRadius);
      else park.addGround(c, part.tag.name);
    }
    const list: PlanetRail[] = [];
    for (const spec of lf.rails) {
      const tube = tubeMesh(spec);
      const tb = tubePositions.length / 3;
      paintColour(PAINT.coping, spec.district, colour);
      for (let v = 0; v < tube.positions.length / 3; v++) {
        tubePositions.push(tube.positions[v * 3], tube.positions[v * 3 + 1], tube.positions[v * 3 + 2]);
        tubeColours.push(colour.r, colour.g, colour.b);
      }
      for (let k = 0; k < tube.indices.length; k++) tubeIndices.push(tube.indices[k] + tb);
      const c = physics.createCollider(
        RAPIER.ColliderDesc.trimesh(tube.positions, tube.indices).setCollisionGroups(RAIL_GROUPS).setFriction(0.6),
        body,
      );
      colliders.push(c);
      const rail = new Rail(spec.name, spec.points.map((p) => new THREE.Vector3(p[0], p[1], p[2])), {
        closed: spec.closed,
        surfaceOffset: spec.surfaceOffset,
      });
      const box = new THREE.Box3();
      for (let v = 0; v < tube.positions.length / 3; v++) box.expandByPoint(new THREE.Vector3(tube.positions[v * 3], tube.positions[v * 3 + 1], tube.positions[v * 3 + 2]));
      list.push(park.addRail(c, rail, box));
    }
    rails.set(lf.id, list);
  }

  const disposables: { dispose(): void }[] = [];
  const material = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient() });
  disposables.push(material);
  const add = (pos: number[], col: number[], idx: number[], name: string, shadow: boolean) => {
    if (!idx.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
    g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(col), 3));
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from(idx), 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = shadow;
    mesh.layers.enable(SHADOW_LAYER);
    group.add(mesh);
    disposables.push(g);
  };
  add(positions, colours, indices, 'LandformSurfaces', false);
  add(tubePositions, tubeColours, tubeIndices, 'LandformRails', true);
  return {
    group,
    colliders,
    rails,
    triangles: (indices.length + tubeIndices.length) / 3,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

/** The colour of a paint for a district (slot -1: none). */
export function paintColour(paint: number, district: number, out: THREE.Color): THREE.Color {
  const L = LANDFORM_LOOK;
  const dc = district >= 0 ? L.districts[district % DISTRICT_COLOURS] : L.none;
  switch (paint) {
    case PAINT.concrete:
      return out.copy(L.concrete);
    case PAINT.concreteAlt:
      return out.copy(L.concreteAlt);
    case PAINT.line:
    case PAINT.coping:
      return out.copy(dc);
    case PAINT.rim:
      return out.copy(L.rim);
    case PAINT.wall:
      return out.copy(L.concrete).lerp(dc, L.wallTint);
    case PAINT.gap:
      return out.copy(L.gap);
    default:
      return out.copy(L.concrete);
  }
}

/** Indices with every triangle turned to face away from the planet's centre (the origin). */
function outward(positions: Float32Array, indices: Uint32Array): Uint32Array {
  const out = indices.slice();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let t = 0; t < out.length; t += 3) {
    a.fromArray(positions, out[t] * 3);
    b.fromArray(positions, out[t + 1] * 3);
    c.fromArray(positions, out[t + 2] * 3);
    n.subVectors(b, a).cross(c.clone().sub(a));
    // A wall's normal may point sideways; judge by the triangle's centre seen from the planet's centre.
    if (n.dot(a.add(b).add(c)) < 0) {
      const tmp = out[t + 1];
      out[t + 1] = out[t + 2];
      out[t + 2] = tmp;
    }
  }
  return out;
}

/** A tube along a rail's knots (a Catmull-Rom through them, as upstream's Rail), in planet metres. */
function tubeMesh(spec: RailSpec): { positions: Float32Array; indices: Uint32Array } {
  const curve = new THREE.CatmullRomCurve3(
    spec.points.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
    spec.closed,
    'centripetal',
  );
  const len = curve.getLength();
  const segs = Math.max(4, Math.ceil(len / 0.4));
  const frames = curve.computeFrenetFrames(segs, spec.closed);
  const rows = spec.closed ? segs : segs + 1;
  const positions = new Float32Array(rows * TUBE_SIDES * 3);
  const p = new THREE.Vector3();
  const up = new THREE.Vector3();
  const side = new THREE.Vector3();
  for (let i = 0; i < rows; i++) {
    curve.getPointAt(i / segs, p);
    // A frame with one axis toward the planet's centre, so the tube never twists along a long curb.
    const tangent = frames.tangents[i];
    up.copy(p).normalize();
    side.crossVectors(tangent, up).normalize();
    up.crossVectors(side, tangent).normalize();
    for (let k = 0; k < TUBE_SIDES; k++) {
      // Half a side round: a flat face toward either side and a corner up and down. With a corner pointing sideways,
      // a bowl's coping stuck a downward ledge out over the wall for wheels coming up it to catch on.
      const a = ((k + 0.5) / TUBE_SIDES) * Math.PI * 2;
      const x = Math.cos(a) * spec.radius;
      const y = Math.sin(a) * spec.radius;
      const v = (i * TUBE_SIDES + k) * 3;
      positions[v] = p.x + side.x * x + up.x * y;
      positions[v + 1] = p.y + side.y * x + up.y * y;
      positions[v + 2] = p.z + side.z * x + up.z * y;
    }
  }
  const spans = spec.closed ? rows : rows - 1;
  const indices = new Uint32Array(spans * TUBE_SIDES * 6);
  let n = 0;
  for (let i = 0; i < spans; i++) {
    const a = i * TUBE_SIDES;
    const b = ((i + 1) % rows) * TUBE_SIDES;
    for (let k = 0; k < TUBE_SIDES; k++) {
      const k2 = (k + 1) % TUBE_SIDES;
      indices[n++] = a + k;
      indices[n++] = b + k;
      indices[n++] = a + k2;
      indices[n++] = a + k2;
      indices[n++] = b + k;
      indices[n++] = b + k2;
    }
  }
  return { positions, indices };
}
