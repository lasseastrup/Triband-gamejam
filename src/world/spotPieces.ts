import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { applyPaletteLook, toonGradient } from '@engine/render/look.js';
import { GROUND_GROUPS } from '../skate/chassis.js';
import { SkatePark } from '../skate/park.js';
import type { Rail } from '../skate/rail.js';
import { SHADOW_LAYER } from '../render/SunShadow';
import { add, dot, length, normalize, scale, sub, type Vec3 } from '../shared/math';
import { spotAxes, SPOT_SHAPES, SPOT_SKIRT, type GameWorld, type Spot, type SpotKind } from '../shared/world';
import type { PlanetPark } from './PlanetPark';

/**
 * The skate spots' pieces: Featherless's skatepark pieces (public/models/Skatepark.fbx, as the yard uses them), each
 * standing on a concrete pad that meets the hilly ground (the layout in src/shared/world/spots.ts seats the pads).
 *
 * Colliders are made by upstream's own SkatePark from the pieces' meshes (the SPVERT_ transitions with their launch
 * boost, the SPGRIND_ rails with their SPRAILPT_ knots, upstream's collision groups), handed a stand-in world that
 * hangs every collider on the planet body, with the pieces placed in planet metres (PM). Their surfaces and rails are
 * then handed to the PlanetPark, which answers in the skater's rolling frame.
 */

interface PieceDef {
  /** Meshes of Skatepark.fbx that make the piece (rails bring their SPRAILPT_ knots along). */
  meshes: string[];
  /** The model axis the piece is ridden along (it becomes the spot's heading, local +Z). */
  forward: 'x' | 'z';
}

const PIECES: Readonly<Record<SpotKind, PieceDef>> = {
  rail: { meshes: ['SPGRIND_FlatBar'], forward: 'x' },
  ledge: { meshes: ['SPGRIND_LedgeLong'], forward: 'x' },
  rainbow: { meshes: ['SPGRIND_RainbowRail'], forward: 'x' },
  curvedLedge: { meshes: ['SPGRIND_LedgeCurved'], forward: 'x' },
  manual: { meshes: ['SP_ManualPad'], forward: 'x' },
  kicker: { meshes: ['SP_Kicker'], forward: 'x' },
  rollers: { meshes: ['SPVERT_Rollers_45'], forward: 'x' },
  quarter: { meshes: ['SPVERT_QuarterPipeSmall_90'], forward: 'z' },
  spine: { meshes: ['SPVERT_Spine_105'], forward: 'x' },
  funbox: { meshes: ['SPVERT_FunBox_65', 'SPGRIND_FunBoxRail'], forward: 'x' },
  pyramid: { meshes: ['SPVERT_Pyramid_60', 'SPGRIND_PyramidRail'], forward: 'x' },
  miniramp: { meshes: ['SPVERT_MiniRamp_115', 'SP_MiniRampTrim'], forward: 'x' },
  bigQuarter: { meshes: ['SPVERT_QuarterPipeBig_120', 'SP_QuarterPipeBigTrim'], forward: 'x' },
};

/**
 * The pads' look: dark asphalt with a painted line inside the edge, worn darker in the middle where boards roll. Dark
 * so a spot stands out from 40 m on every ground (snow, sand, grass, autumn leaves), and the line says "skate spot".
 */
const PAD_LOOK = {
  asphalt: new THREE.Color('#4a4c50'),
  worn: new THREE.Color('#3b3d41'),
  edge: new THREE.Color('#36373a'),
  line: new THREE.Color('#f2c01e'),
  /** The line's inner and outer distance in from the pad's edge (metres). */
  lineIn: 0.34,
  lineOut: 0.2,
  /** Each pad's asphalt is a little lighter or darker than the next (fraction). */
  vary: 0.08,
};
/** The pad's skirt ends this far under the ground, so its edge never stands proud of the grass. */
const SKIRT_SINK = 0.08;
/** Pad outline vertices are about this far apart (metres). */
const PAD_STEP = 0.9;

/** One piece, ready to place: its meshes posed in the piece's frame (on the pad's top at the origin, heading +Z). */
export interface PieceTemplate {
  kind: SpotKind;
  root: THREE.Group;
  /** Half-extents of the piece itself (metres), to check it fits its pad. */
  half: THREE.Vector3;
}

export type PieceTemplates = Map<SpotKind, PieceTemplate>;

/** Cuts the pieces out of the park model (as loaded by FBXLoader, centimetres). */
export function makePieceTemplates(fbx: THREE.Object3D): PieceTemplates {
  const src = fbx.clone(true);
  src.scale.setScalar(0.01);
  applyPaletteLook(src);
  src.updateMatrixWorld(true);
  const byName = new Map<string, THREE.Mesh>();
  src.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) byName.set(o.name, o as THREE.Mesh);
  });
  const out: PieceTemplates = new Map();
  for (const kind of Object.keys(PIECES) as SpotKind[]) {
    const def = PIECES[kind];
    const meshes: THREE.Mesh[] = [];
    for (const name of def.meshes) {
      const m = byName.get(name);
      if (!m) throw new Error(`Skatepark.fbx has no ${name}`);
      meshes.push(m);
      const rail = /^SPGRIND_(.+)$/.exec(name);
      if (rail) for (const [n, k] of byName) if (n.startsWith(`SPRAILPT_${rail[1]}_`)) meshes.push(k);
    }
    const box = new THREE.Box3();
    for (const m of meshes) if (!m.name.startsWith('SPRAILPT_')) box.expandByObject(m);
    // Centre on the footprint, feet on y = 0, then turn the ridden axis onto +Z.
    const centre = box.getCenter(new THREE.Vector3());
    const place = new THREE.Matrix4()
      .makeRotationY(def.forward === 'x' ? -Math.PI / 2 : 0)
      .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -box.min.y, -centre.z));
    const root = new THREE.Group();
    for (const m of meshes) {
      const c = new THREE.Mesh(m.geometry, m.material);
      c.name = m.name;
      new THREE.Matrix4().multiplyMatrices(place, m.matrixWorld).decompose(c.position, c.quaternion, c.scale);
      root.add(c);
    }
    root.updateMatrixWorld(true);
    const size = box.getSize(new THREE.Vector3());
    const half = def.forward === 'x' ? new THREE.Vector3(size.z / 2, size.y, size.x / 2) : new THREE.Vector3(size.x / 2, size.y, size.z / 2);
    out.set(kind, { kind, root, half });
  }
  return out;
}

/** The spot's pose in PM: its pad top's centre and axes (x across, y up, z along the heading). */
export function spotMatrix(spot: Spot, out = new THREE.Matrix4()): THREE.Matrix4 {
  const { right, up, forward } = spotAxes(spot);
  return out
    .makeBasis(new THREE.Vector3(...right), new THREE.Vector3(...up), new THREE.Vector3(...forward))
    .setPosition(spot.origin[0], spot.origin[1], spot.origin[2]);
}

export interface BuiltSpots {
  /** The pieces and pads, in PM (put it under a group scaled to the planet). */
  group: THREE.Group;
  colliders: RAPIER.Collider[];
  /** Per spot: its rails (the park's PlanetRails), for placing a test rider. */
  rails: Map<number, ReturnType<PlanetPark['addRail']>[]>;
  dispose(): void;
}

/**
 * Builds every spot: colliders on `body` (PM), surfaces and rails into `park`, and one drawable group in PM with the
 * pieces instanced per mesh and the pads merged into one mesh.
 */
export function buildSpots(
  RAPIER: typeof import('@dimforge/rapier3d-compat').default,
  physics: RAPIER.World,
  body: RAPIER.RigidBody,
  world: GameWorld,
  templates: PieceTemplates,
  park: PlanetPark,
): BuiltSpots {
  const group = new THREE.Group();
  group.name = 'Spots';
  const colliders: RAPIER.Collider[] = [];
  const rails = new Map<number, ReturnType<PlanetPark['addRail']>[]>();
  // Upstream's SkatePark builds the colliders; this stand-in world hangs them on the planet body.
  const onBody = { createCollider: (desc: RAPIER.ColliderDesc) => physics.createCollider(desc, body) } as unknown as RAPIER.World;

  const matrices = new Map<SpotKind, THREE.Matrix4[]>();
  const padPositions: number[] = [];
  const padColours: number[] = [];
  for (const spot of world.spots) {
    const t = templates.get(spot.kind)!;
    const m = spotMatrix(spot);
    if (!matrices.has(spot.kind)) matrices.set(spot.kind, []);
    matrices.get(spot.kind)!.push(m);

    // Colliders: the piece posed in PM, run through upstream's park.
    const root = t.root.clone(true);
    m.decompose(root.position, root.quaternion, root.scale);
    root.updateMatrixWorld(true);
    const builder = new SkatePark(RAPIER, onBody);
    builder.add(root);
    const meshes = new Map<string, THREE.Mesh>();
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.set(o.name, o as THREE.Mesh);
    });
    const spotRails: ReturnType<PlanetPark['addRail']>[] = [];
    for (const [handle, info] of builder.surfaces as Map<number, { name: string; transition: { launchBoostScale: number; name: string } | null; box: THREE.Box3 }>) {
      const collider = physics.getCollider(handle);
      colliders.push(collider);
      park.addSurface(collider, info.name, info.transition, topPoint(meshes.get(info.name)!, m));
      const rail = (builder.rails as Map<number, Rail>).get(handle);
      if (rail) spotRails.push(park.addRail(collider, rail, info.box));
    }
    rails.set(spot.id, spotRails);

    // The pad: drawn and solid (a piece on poured ground stands on that instead).
    if (spot.pad === false) continue;
    const { positions: pad, colours } = padTriangles(world, spot);
    for (const v of pad) padPositions.push(v);
    for (const v of colours) padColours.push(v);
    const c = physics.createCollider(
      RAPIER.ColliderDesc.trimesh(Float32Array.from(pad), indexRange(pad.length / 3)).setCollisionGroups(GROUND_GROUPS),
      body,
    );
    park.addGround(c, `pad ${spot.id}`);
    colliders.push(c);
  }

  // Drawing: one InstancedMesh per piece mesh (all spots of a kind), one mesh for all the pads.
  const disposables: { dispose(): void }[] = [];
  const tmp = new THREE.Matrix4();
  for (const [kind, list] of matrices) {
    const t = templates.get(kind)!;
    for (const child of t.root.children as THREE.Mesh[]) {
      if (child.name.startsWith('SPRAILPT_')) continue;
      const inst = new THREE.InstancedMesh(child.geometry, child.material, list.length);
      inst.name = `Spot_${kind}_${child.name}`;
      list.forEach((m, i) => inst.setMatrixAt(i, tmp.multiplyMatrices(m, child.matrix)));
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.castShadow = true;
      inst.layers.enable(SHADOW_LAYER);
      group.add(inst);
      disposables.push(inst);
    }
  }
  if (padPositions.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(padPositions), 3));
    g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(padColours), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient() });
    const pads = new THREE.Mesh(g, mat);
    disposables.push(mat);
    pads.name = 'SpotPads';
    pads.layers.enable(SHADOW_LAYER);
    group.add(pads);
    disposables.push(g);
  }
  return { group, colliders, rails, dispose: () => disposables.forEach((d) => d.dispose()) };
}

/** A mesh's top in PM: the middle of its footprint at its highest point (upstream's `topY` is that height). */
function topPoint(mesh: THREE.Mesh, spot: THREE.Matrix4): Vec3 {
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  const local = g.boundingBox!.clone().applyMatrix4(mesh.matrix);
  const p = new THREE.Vector3((local.min.x + local.max.x) / 2, local.max.y, (local.min.z + local.max.z) / 2).applyMatrix4(spot);
  return [p.x, p.y, p.z];
}

function indexRange(n: number): Uint32Array {
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  return idx;
}

/**
 * The pad as triangles in PM, with a colour per vertex: a flat top (the spot's plane) with a painted line just inside
 * its edge, and a skirt sloping from the edge to a ring sunk just under the ground. Every triangle faces up (out of
 * the ground). The outline runs side by side with the same points on every ring (the corners included), so the
 * line's bands stay straight round the corners.
 */
function padTriangles(world: GameWorld, spot: Spot): { positions: number[]; colours: number[] } {
  const shape = SPOT_SHAPES[spot.kind];
  const { right, up, forward } = spotAxes(spot);
  const at = (x: number, y: number, z: number): Vec3 => add(spot.origin, add(scale(right, x), add(scale(up, y), scale(forward, z))));
  const hw = shape.halfWidth;
  const hl = shape.halfLength;
  // The outline as (side, fraction) pairs, the same for every ring.
  const params: [number, number][] = [];
  for (let side = 0; side < 4; side++) {
    const len = 2 * (side % 2 === 0 ? hw : hl);
    const m = Math.max(2, Math.ceil(len / PAD_STEP));
    for (let i = 0; i < m; i++) params.push([side, i / m]);
  }
  const CORNERS: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const outline = (w: number, l: number, [side, t]: [number, number]): [number, number] => {
    const a = CORNERS[side];
    const b = CORNERS[(side + 1) % 4];
    return [(a[0] + (b[0] - a[0]) * t) * w, (a[1] + (b[1] - a[1]) * t) * l];
  };
  const ringAt = (inset: number) => params.map((p) => {
    const [x, z] = outline(hw - inset, hl - inset, p);
    return at(x, 0, z);
  });
  const edge = ringAt(0);
  const lineOut = ringAt(PAD_LOOK.lineOut);
  const lineIn = ringAt(PAD_LOOK.lineIn);
  const skirt = params.map((p) => {
    const [ox, oz] = outline(hw + SPOT_SKIRT, hl + SPOT_SKIRT, p);
    const q = at(ox, 0, oz);
    const d = normalize(q);
    const ground = scale(d, world.groundRadius(d));
    return at(ox, dot(sub(ground, spot.origin), up) - SKIRT_SINK, oz);
  });
  // A pad's own shade, from its id (the same on every client).
  const k = 1 + PAD_LOOK.vary * (((spot.id * 0.618034) % 1) * 2 - 1);
  const asphalt = PAD_LOOK.asphalt.clone().multiplyScalar(k);
  const worn = PAD_LOOK.worn.clone().multiplyScalar(k);
  const edgeC = PAD_LOOK.edge.clone().multiplyScalar(k);

  const positions: number[] = [];
  const colours: number[] = [];
  const tri = (a: Vec3, b: Vec3, c: Vec3, ca: THREE.Color, cb: THREE.Color, cc: THREE.Color) => {
    const nrm = crossOf(sub(b, a), sub(c, a));
    if (length(nrm) < 1e-9) return;
    if (dot(nrm, up) < 0) {
      [b, c] = [c, b];
      [cb, cc] = [cc, cb];
    }
    positions.push(...a, ...b, ...c);
    colours.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
  };
  const quad = (a: Vec3[], b: Vec3[], ca: THREE.Color, cb: THREE.Color, i: number, j: number) => {
    tri(a[i], b[i], b[j], ca, cb, cb);
    tri(a[i], b[j], a[j], ca, cb, ca);
  };
  const n = params.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    tri(spot.origin, lineIn[i], lineIn[j], worn, asphalt, asphalt);
    quad(lineIn, lineOut, PAD_LOOK.line, PAD_LOOK.line, i, j);
    quad(lineOut, edge, asphalt, asphalt, i, j);
    quad(edge, skirt, edgeC, edgeC, i, j);
  }
  return { positions, colours };
}

function crossOf(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
