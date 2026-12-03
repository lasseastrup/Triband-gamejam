import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { toonGradient } from '@engine/render/look.js';
import { GROUND_GROUPS, RAIL_GROUPS } from '../skate/chassis.js';
import { Rail } from '../skate/rail.js';
import { SHADOW_LAYER } from '../render/SunShadow';
import { terrainMaterial } from '../render/materials/terrain';
import { sampleSurface, type SurfaceHit, type SurfaceMesh } from '../planet/props';
import { cityPaint } from './cityPaint';
import type { GameWorld } from '../shared/world';
import { CityGround, DISTRICT_COLOURS, PAINT, type Landform, type LandformMesh, type RailSpec } from '../shared/world/landforms';
import type { RibbonMesh } from '../shared/world/landforms/ribbon';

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
  /** The city's tiles and kerb rails, built near the board first (null on a planet without one). */
  city: CityTiles | null;
  /** Triangles drawn so far (the city's grow as its tiles are built). */
  readonly triangles: number;
  dispose(): void;
}

/**
 * The city's ground on the client, tile by tile: each tile a mesh and a trimesh collider, and with it the kerb rails of
 * every group it lists (each group once). `ensure` builds what lies within some metres of a point at once and then
 * more, nearest first, until a time budget is spent: the first frame builds the streets round the board, and the rest
 * comes a few tiles a frame. The room never builds any of it.
 */
export class CityTiles {
  /** Tiles built and in all; triangles drawn; milliseconds spent building. */
  built = 0;
  /** Metres from the last `ensure`'s point to the nearest tile it built (Infinity: it built none). */
  nearestBuilt = Infinity;
  readonly total: number;
  triangles = 0;
  ms = 0;
  private readonly done: Uint8Array;
  private readonly groupDone: Uint8Array;
  private readonly colour = new THREE.Color();

  constructor(
    private readonly RAPIER: typeof import('@dimforge/rapier3d-compat').default,
    private readonly physics: RAPIER.World,
    private readonly body: RAPIER.RigidBody,
    private readonly park: PlanetPark,
    readonly ground: CityGround,
    private readonly group: THREE.Group,
    private readonly material: THREE.Material,
    private readonly colliders: RAPIER.Collider[],
    private readonly rails: PlanetRail[],
    private readonly disposables: { dispose(): void }[],
  ) {
    this.total = ground.pieces.length;
    this.done = new Uint8Array(this.total);
    this.groupDone = new Uint8Array(ground.groupCount);
  }

  /** Disposed with its landforms: builds nothing more (its physics world is gone). */
  close(): void {
    this.closed = true;
  }
  private closed = false;

  /** Everything built? */
  get complete(): boolean {
    return this.built === this.total;
  }

  /**
   * Builds every tile within `metres` of `dir` (unit), then more, nearest first, while less than `budgetMs` has gone
   * and fewer than `most` of those more are built. Returns the tiles built. (Physics passes `budgetMs` Infinity and a
   * count: which colliders exist after a tick must not depend on the clock.)
   */
  ensure(dir: readonly number[], metres: number, budgetMs: number, most = Infinity): number {
    this.nearestBuilt = Infinity;
    if (this.complete || this.closed) return 0;
    const t0 = performance.now();
    const R = this.ground.Rm;
    const order: { i: number; m: number }[] = [];
    this.ground.pieces.forEach((p, i) => {
      if (this.done[i]) return;
      const c = p.centre;
      const a = Math.acos(Math.max(-1, Math.min(1, c[0] * dir[0] + c[1] * dir[1] + c[2] * dir[2])));
      order.push({ i, m: Math.max(0, a - p.reach) * R });
    });
    order.sort((x, y) => x.m - y.m || x.i - y.i);
    let n = 0;
    let more = 0;
    for (const { i, m } of order) {
      if (m > metres) {
        if (more >= most || performance.now() - t0 >= budgetMs) break;
        more++;
      }
      if (n === 0) this.nearestBuilt = m;
      this.buildTile(i);
      n++;
    }
    this.ms += performance.now() - t0;
    return n;
  }

  private buildTile(i: number): void {
    this.done[i] = 1;
    this.built++;
    const piece = this.ground.pieces[i];
    const m = piece.mesh();
    const idx = m.parts[0].indices;
    if (idx.length) {
      const col = new Float32Array(m.paint.length * 3);
      for (let v = 0; v < m.paint.length; v++) {
        paintColour(m.paint[v], m.district[v], this.colour);
        col[v * 3] = this.colour.r;
        col[v * 3 + 1] = this.colour.g;
        col[v * 3 + 2] = this.colour.b;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, this.material);
      mesh.name = `City ${piece.key}`;
      mesh.receiveShadow = true;
      mesh.layers.enable(SHADOW_LAYER);
      this.group.add(mesh);
      this.disposables.push(g);
      this.triangles += idx.length / 3;
      const c = this.physics.createCollider(this.RAPIER.ColliderDesc.trimesh(m.positions, idx).setCollisionGroups(GROUND_GROUPS).setFriction(0.6), this.body);
      this.colliders.push(c);
      this.park.addGround(c, m.parts[0].tag.name);
    }
    for (const g of piece.groups) {
      if (this.groupDone[g]) continue;
      this.groupDone[g] = 1;
      const specs = this.ground.groupRails(g);
      if (!specs.length) continue;
      const pos: number[] = [];
      const cols: number[] = [];
      const ids: number[] = [];
      for (const spec of specs) {
        const tube = tubeMesh(spec);
        const base = pos.length / 3;
        paintColour(PAINT.coping, spec.district, this.colour);
        for (let v = 0; v < tube.positions.length / 3; v++) {
          pos.push(tube.positions[v * 3], tube.positions[v * 3 + 1], tube.positions[v * 3 + 2]);
          cols.push(this.colour.r, this.colour.g, this.colour.b);
        }
        for (let k = 0; k < tube.indices.length; k++) ids.push(tube.indices[k] + base);
        this.rails.push(addRail(this.RAPIER, this.physics, this.body, this.park, this.colliders, spec, tube));
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(cols), 3));
      geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(ids), 1));
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.material);
      mesh.name = `Kerbs ${g}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.layers.enable(SHADOW_LAYER);
      this.group.add(mesh);
      this.disposables.push(geo);
      this.triangles += ids.length / 3;
    }
  }
}

/** A rail's tube as a collider and the park's rail (upstream's Rail in planet metres). */
function addRail(
  RAPIER: typeof import('@dimforge/rapier3d-compat').default,
  physics: RAPIER.World,
  body: RAPIER.RigidBody,
  park: PlanetPark,
  colliders: RAPIER.Collider[],
  spec: RailSpec,
  tube: { positions: Float32Array; indices: Uint32Array },
): PlanetRail {
  const c = physics.createCollider(RAPIER.ColliderDesc.trimesh(tube.positions, tube.indices).setCollisionGroups(RAIL_GROUPS).setFriction(0.6), body);
  colliders.push(c);
  const rail = new Rail(spec.name, spec.points.map((p) => new THREE.Vector3(p[0], p[1], p[2])), {
    closed: spec.closed,
    surfaceOffset: spec.surfaceOffset,
  });
  const box = new THREE.Box3();
  for (let v = 0; v < tube.positions.length / 3; v++) box.expandByPoint(new THREE.Vector3(tube.positions[v * 3], tube.positions[v * 3 + 1], tube.positions[v * 3 + 2]));
  const r = park.addRail(c, rail, box);
  r.kerb = spec.kerb === true;
  return r;
}

/** Every live build's GPU resources (geometries and materials) not yet disposed. */
const LIVE = new Set<{ dispose(): void }[]>();

/**
 * Geometries and materials of the landforms (the city's tiles and kerbs included) built and not yet disposed, over
 * every PlanetWorld alive: after the last one's dispose() it is 0. Tiles still queued own nothing until built.
 */
export function liveLandformResources(): number {
  let n = 0;
  for (const list of LIVE) n += list.length;
  return n;
}

export function buildLandforms(
  RAPIER: typeof import('@dimforge/rapier3d-compat').default,
  physics: RAPIER.World,
  body: RAPIER.RigidBody,
  landforms: readonly Landform[],
  park: PlanetPark,
  /**
   * `paint`: the world whose city gets its street paint (cityPaint.ts), drawn only. `ground`: the world whose terrain
   * the ribbons' feathers are drawn as (`FeatherGround`); without it they are drawn as concrete.
   */
  options: { lazyCity?: boolean; paint?: GameWorld; ground?: GameWorld } = {},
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
  const feathers = options.ground ? new FeatherGround(options.ground) : null;

  const disposables: { dispose(): void }[] = [];
  LIVE.add(disposables);
  const material = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient() });
  disposables.push(material);
  let city: CityTiles | null = null;
  for (const lf of landforms) {
    if (lf instanceof CityGround) {
      // The city: a mesh and a collider per tile (about 24 m) and its kerb rails per group, built near the board first
      // (CityTiles.ensure), so the half behind the planet is culled and the broad phase sees small boxes.
      const list: PlanetRail[] = [];
      rails.set(lf.id, list);
      city = new CityTiles(RAPIER, physics, body, park, lf, group, material, colliders, list, disposables);
      if (!options.lazyCity) city.ensure(lf.centre, Infinity, Infinity);
      continue;
    }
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
      // A ribbon's feather is drawn as the ground it lies on (FeatherGround), and collided with the rest.
      const drawn = feathers ? feathers.take(m, idx) : idx;
      for (let k = 0; k < drawn.length; k++) indices.push(drawn[k] + base);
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
      list.push(addRail(RAPIER, physics, body, park, colliders, spec, tube));
    }
    rails.set(lf.id, list);
  }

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
  const featherMesh = feathers?.build('LandformFeathers', disposables) ?? null;
  if (featherMesh) group.add(featherMesh);
  const featherTriangles = feathers?.triangles ?? 0;
  let paintTriangles = 0;
  if (options.paint) {
    const p = cityPaint(options.paint);
    if (p.indices.length) {
      // Lifted a centimetre and offset in depth: paint never fights the street under it.
      const pm = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient(), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
      disposables.push(pm);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(p.positions), 3));
      g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(p.colours), 3));
      g.setIndex(new THREE.BufferAttribute(Uint32Array.from(p.indices), 1));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      disposables.push(g);
      const mesh = new THREE.Mesh(g, pm);
      mesh.name = 'CityPaint';
      mesh.receiveShadow = true;
      group.add(mesh);
      paintTriangles = p.indices.length / 3;
    }
  }
  return {
    group,
    colliders,
    rails,
    city,
    get triangles() {
      return (indices.length + tubeIndices.length) / 3 + featherTriangles + paintTriangles + (city?.triangles ?? 0);
    },
    dispose: () => {
      city?.close();
      disposables.forEach((d) => d.dispose());
      disposables.length = 0;
      LIVE.delete(disposables);
    },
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

/** What `buildTitleGround` makes: one group to draw, nothing collided. */
export interface TitleGround {
  /** In planet metres (scale it by 1 / R under the planet's spin). */
  readonly group: THREE.Group;
  readonly triangles: number;
  /** Milliseconds: the city's coarse ground, the other landforms, the paint. */
  readonly ms: { city: number; landforms: number; paint: number };
  dispose(): void;
}

/**
 * The poured ground of a planet seen from orbit (the title screen), drawn only and built in one go, without Rapier:
 * the city as `CityGround.coarseMesh` (each block flat at its level in its district's colour, carriageways a kerb
 * lower, no kerb rails), every other landform's mesh and rails as the round draws them, and the street paint. What
 * the round builds as tiles and colliders (`buildLandforms`) is for riding; this is for looking at.
 */
export function buildTitleGround(world: GameWorld): TitleGround {
  /** Mesh cells (2.4 m) per coarse cell: 4.8 m squares cut once along the kerb, a third of the cost of 2.4 m ones. */
  const TITLE_CELLS = 2;
  const group = new THREE.Group();
  group.name = 'TitleGround';
  const disposables: { dispose(): void }[] = [];
  LIVE.add(disposables);
  // Both faces: the coarse city's kerb faces and sea wall stand upright, and nobody looks at them from below.
  const material = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient(), side: THREE.DoubleSide });
  disposables.push(material);
  const colour = new THREE.Color();
  let triangles = 0;
  const mesh = (positions: Float32Array, colours: Float32Array, indices: Uint32Array, name: string, normals: Float32Array | null, mat: THREE.Material = material) => {
    if (!indices.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(colours, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    if (normals) g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    else g.computeVertexNormals();
    g.computeBoundingSphere();
    disposables.push(g);
    const m = new THREE.Mesh(g, mat);
    m.name = name;
    m.receiveShadow = true;
    group.add(m);
    triangles += indices.length / 3;
  };

  let t0 = performance.now();
  const city = world.landforms.find((lf): lf is CityGround => lf instanceof CityGround);
  if (city) {
    const c = city.coarseMesh(TITLE_CELLS);
    const V = c.paint.length;
    const col = new Float32Array(V * 3);
    const nrm = new Float32Array(V * 3);
    for (let v = 0; v < V; v++) {
      paintColour(c.paint[v], c.district[v], colour);
      col[v * 3] = colour.r;
      col[v * 3 + 1] = colour.g;
      col[v * 3 + 2] = colour.b;
      const x = c.positions[v * 3];
      const y = c.positions[v * 3 + 1];
      const z = c.positions[v * 3 + 2];
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      nrm[v * 3] = x / l;
      nrm[v * 3 + 1] = y / l;
      nrm[v * 3 + 2] = z / l;
    }
    mesh(c.positions, col, c.indices, 'TitleCity', nrm);
  }
  const cityMs = performance.now() - t0;

  t0 = performance.now();
  // Every other landform's mesh and its rails' tubes, each merged into one geometry (typed arrays sized first).
  const others = world.landforms.filter((lf) => !(lf instanceof CityGround));
  const surfaces = others.map((lf) => lf.mesh());
  const feathers = new FeatherGround(world);
  const tubes = others.flatMap((lf) => lf.rails.map((spec) => ({ spec, tube: tubeMesh(spec) })));
  const merge = (parts: { positions: Float32Array; indices: readonly Uint32Array[]; colour: (v: number) => THREE.Color }[], name: string) => {
    let V = 0;
    let I = 0;
    for (const p of parts) {
      V += p.positions.length / 3;
      for (const idx of p.indices) I += idx.length;
    }
    const pos = new Float32Array(V * 3);
    const col = new Float32Array(V * 3);
    const ind = new Uint32Array(I);
    let v0 = 0;
    let i0 = 0;
    for (const p of parts) {
      pos.set(p.positions, v0 * 3);
      const n = p.positions.length / 3;
      for (let v = 0; v < n; v++) {
        const c = p.colour(v);
        col[(v0 + v) * 3] = c.r;
        col[(v0 + v) * 3 + 1] = c.g;
        col[(v0 + v) * 3 + 2] = c.b;
      }
      for (const idx of p.indices) {
        for (let k = 0; k < idx.length; k++) ind[i0 + k] = idx[k] + v0;
        i0 += idx.length;
      }
      v0 += n;
    }
    mesh(pos, col, ind, name, null);
  };
  merge(
    surfaces.map((m) => ({
      positions: m.positions,
      indices: m.parts.map((part) => feathers.take(m, outward(m.positions, part.indices))),
      colour: (v: number) => paintColour(m.paint[v], m.district[v], colour),
    })),
    'TitleLandforms',
  );
  const featherMesh = feathers.build('TitleFeathers', disposables);
  if (featherMesh) {
    group.add(featherMesh);
    triangles += feathers.triangles;
  }
  merge(
    tubes.map(({ spec, tube }) => ({ positions: tube.positions, indices: [tube.indices], colour: () => paintColour(PAINT.coping, spec.district, colour) })),
    'TitleRails',
  );
  const landformsMs = performance.now() - t0;

  t0 = performance.now();
  const p = city ? cityPaint(world) : null;
  if (p && p.indices.length) {
    const pm = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient(), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    disposables.push(pm);
    mesh(Float32Array.from(p.positions), Float32Array.from(p.colours), Uint32Array.from(p.indices), 'TitlePaint', null, pm);
  }
  const paintMs = performance.now() - t0;

  return {
    group,
    triangles,
    ms: { city: cityMs, landforms: landformsMs, paint: paintMs },
    dispose: () => {
      group.removeFromParent();
      disposables.forEach((d) => d.dispose());
      disposables.length = 0;
      LIVE.delete(disposables);
    },
  };
}

/**
 * The ribbons' feathers (the 1.2 m strips beside their edges and past their free ends, dropping into the ground) drawn
 * as the ground they replaced. The graded ground lies 5 mm under a feather (types.ts besideLevel), so the feather is the
 * ground ridden there; drawn as concrete fading to the dark rim it was a dark band with a saw-tooth outer edge where the
 * coarse terrain's triangles rise through it. Here its triangles (`RibbonMesh.feather`) leave the landform mesh and are
 * drawn as one mesh with the terrain's own material, each vertex carrying what the terrain carries under it (the
 * triangle GameWorld.sample reads: its normal, climate data `aData` and `aAO`), so the shader paints it as the
 * ground beside. The positions are the feather's own: what is drawn is what is collided. Built once with the
 * landforms, never per frame.
 */
class FeatherGround {
  private readonly positions: number[] = [];
  private readonly indices: number[] = [];
  private readonly hit: SurfaceHit = { radius: 0, height: 0, nx: 0, ny: 0, nz: 0 };
  /** The terrain mesh with each channel in turn where sampleSurface reads its height (data.x): data.xyzw, then ao. */
  private readonly channels: SurfaceMesh[];

  constructor(private readonly world: GameWorld) {
    const m = world.terrain.mesh;
    const V = m.positions.length / 3;
    const ao = new Float32Array(V * 4);
    for (let v = 0; v < V; v++) ao[v * 4] = m.ao[v];
    // (Same positions: sampleSurface's triangle locator is cached by them, so these share the world's.)
    this.channels = [m.data, m.data.subarray(1), m.data.subarray(2), m.data.subarray(3), ao].map((data) => ({ positions: m.positions, normals: m.normals, data, indices: m.indices }));
  }

  get triangles(): number {
    return this.indices.length / 3;
  }

  /** Takes a mesh's feather triangles out of `idx` (its one part's, outward) and returns the rest, drawn as concrete. */
  take(m: LandformMesh, idx: Uint32Array): Uint32Array {
    const flags = (m as Partial<RibbonMesh>).feather;
    if (!flags || flags.length * 3 !== idx.length) return idx;
    const rest: number[] = [];
    const mine = new Map<number, number>();
    for (let t = 0; t < flags.length; t++) {
      if (!flags[t]) {
        rest.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const v = idx[t * 3 + c];
        let w = mine.get(v);
        if (w === undefined) {
          w = this.positions.length / 3;
          mine.set(v, w);
          this.positions.push(m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]);
        }
        this.indices.push(w);
      }
    }
    return Uint32Array.from(rest);
  }

  /**
   * The mesh, in planet units like the terrain (the shader's detail and climate read planet units) and scaled back to
   * metres for a group in planet metres. Its geometry joins `disposables`; the material is the view's terrain material
   * (terrain.ts `terrainMaterial`), never disposed here. Built before the view made it (the dev page builds its world
   * first), the mesh draws nothing (no colour, no depth) until the first frame after it exists, then takes it.
   */
  build(name: string, disposables: { dispose(): void }[]): THREE.Mesh | null {
    if (!this.indices.length) return null;
    const R = this.world.radius;
    const T = this.world.terrain.mesh;
    const V = this.positions.length / 3;
    const pos = new Float32Array(V * 3);
    const nrm = new Float32Array(V * 3);
    const data = new Float32Array(V * 4);
    const ao = new Float32Array(V);
    const h = this.hit;
    for (let v = 0; v < V; v++) {
      const x = this.positions[v * 3];
      const y = this.positions[v * 3 + 1];
      const z = this.positions[v * 3 + 2];
      pos[v * 3] = x / R;
      pos[v * 3 + 1] = y / R;
      pos[v * 3 + 2] = z / R;
      for (let c = 0; c < 5; c++) {
        if (!sampleSurface(this.channels[c], x, y, z, h)) {
          // The locator misses only on a degenerate direction: the nearest vertex's.
          const n = this.world.nearestVertex([x, y, z]);
          h.height = c < 4 ? T.data[n * 4 + c] : T.ao[n];
          [h.nx, h.ny, h.nz] = this.world.vertexDir(n);
        }
        if (c < 4) data[v * 4 + c] = h.height;
        else ao[v] = h.height;
      }
      // The terrain's normal under it, not the feather's own: lit as the ground beside it is.
      nrm[v * 3] = h.nx;
      nrm[v * 3 + 1] = h.ny;
      nrm[v * 3 + 2] = h.nz;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('aData', new THREE.BufferAttribute(data, 4));
    g.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from(this.indices), 1));
    g.computeBoundingSphere();
    disposables.push(g);
    const ground = terrainMaterial();
    let wait: THREE.Material | null = null;
    if (!ground) {
      wait = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
      disposables.push(wait);
    }
    const mesh = new THREE.Mesh(g, ground ?? wait!);
    if (!ground) {
      mesh.onBeforeRender = () => {
        const m = terrainMaterial();
        if (!m) return;
        mesh.material = m;
        mesh.onBeforeRender = () => {};
      };
    }
    mesh.name = name;
    mesh.scale.setScalar(R);
    mesh.receiveShadow = true;
    mesh.layers.enable(SHADOW_LAYER);
    return mesh;
  }
}
