import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GROUND_GROUPS, RAIL_GROUPS } from '../src/skate/chassis.js';
import { Rail } from '../src/skate/rail.js';
import type { SkatePark } from '../src/skate/park.js';

/**
 * The yard's lab (`dev/yard.html?lab=1`): skate shapes built in code, the way the planet's landforms are, so the
 * board's needs can be measured (src/skate/GEOMETRY.md). Nothing here is in the default yard.
 *
 * Every piece is a trimesh collider (plus a mesh to look at) registered in the yard's SkatePark the way Skatepark.fbx's
 * pieces are: `SPVERT_<name>_<boost>` transitions with a `topY`, rails with knots. Pieces stand on a 400 m square of
 * flat ground east of the yard (x 60..460, z -200..200), each at the place a test gives.
 *
 *   const lab = new YardLab(RAPIER, world, park, scene);
 *   lab.quarterPipe({ at: [100, 0, 0], yaw: 0, radius: 3, height: 2.5, ... });   // returns the piece
 *   lab.clear();                                                                   // every piece gone
 */

type V3 = [number, number, number];

export interface Piece {
  name: string;
  colliders: RAPIER.Collider[];
  meshes: THREE.Object3D[];
  rails: Rail[];
  /** Points a test may want (the lip, the coping's start, ...), in the yard's world. */
  marks: Record<string, V3>;
}

interface SurfaceInfo {
  name: string;
  transition: { launchBoostScale: number; name: string } | null;
  topY: number;
  topYAt?: (p: { x: number; y: number; z: number }) => number;
}

/** The lab's ground: 400 m square, its top at y = 0. */
export const LAB = { x0: 60, x1: 460, z0: -200, z1: 200 };

const grey = new THREE.MeshStandardMaterial({ color: '#b9b4aa', roughness: 0.9, side: THREE.DoubleSide, flatShading: true });
const coping = new THREE.MeshStandardMaterial({ color: '#d0473a', roughness: 0.5 });

export class YardLab {
  readonly pieces: Piece[] = [];
  private readonly surfaces: Map<number, SurfaceInfo>;
  private readonly railMap: Map<number, Rail>;
  private readonly railList: Rail[];
  private readonly transitions: SurfaceInfo[];

  constructor(
    private readonly world: RAPIER.World,
    park: SkatePark,
    private readonly scene: THREE.Object3D,
  ) {
    const p = park as unknown as { surfaces: Map<number, SurfaceInfo>; rails: Map<number, Rail>; railList: Rail[]; transitions: SurfaceInfo[] };
    this.surfaces = p.surfaces;
    this.railMap = p.rails;
    this.railList = p.railList;
    this.transitions = p.transitions;
    const ground = new THREE.Mesh(new THREE.BoxGeometry(LAB.x1 - LAB.x0, 0.1, LAB.z1 - LAB.z0), new THREE.MeshStandardMaterial({ color: '#8f8a83' }));
    ground.position.set((LAB.x0 + LAB.x1) / 2, -0.05, (LAB.z0 + LAB.z1) / 2);
    scene.add(ground);
    park.box(new THREE.Vector3((LAB.x0 + LAB.x1) / 2, -0.05, (LAB.z0 + LAB.z1) / 2), new THREE.Vector3((LAB.x1 - LAB.x0) / 2, 0.05, (LAB.z1 - LAB.z0) / 2));
  }

  /** Removes every piece. */
  clear(): void {
    for (const piece of this.pieces) this.remove(piece);
    this.pieces.length = 0;
  }

  remove(piece: Piece): void {
    for (const c of piece.colliders) {
      this.surfaces.delete(c.handle);
      this.railMap.delete(c.handle);
      this.world.removeCollider(c, false);
    }
    for (const r of piece.rails) {
      const i = this.railList.indexOf(r);
      if (i >= 0) this.railList.splice(i, 1);
    }
    for (const m of piece.meshes) m.removeFromParent();
    const i = this.pieces.indexOf(piece);
    if (i >= 0) this.pieces.splice(i, 1);
  }

  // ---- Shapes ---------------------------------------------------------------------------------------------------

  /**
   * A quarter pipe facing -Z in its own frame (you ride toward +Z to climb it), placed at `at` turned by `yaw`: a
   * circular transition of `radius` up to `height` (the lip angle is acos(1 - height / radius)), a deck `deck` m deep,
   * `width` wide, tagged SPVERT_ with `boost` (100 = 1.0). With `coping`, a straight rail along the lip.
   */
  quarterPipe(o: { at: V3; yaw?: number; radius: number; height: number; width?: number; deck?: number; boost?: number; coping?: boolean; topY?: number; segments?: number; name?: string }): Piece {
    const width = o.width ?? 6, deck = o.deck ?? 2, R = o.radius, H = Math.min(o.height, R * 1.999);
    const lip = Math.acos(Math.max(-1, 1 - H / R));
    const n = o.segments ?? Math.max(4, Math.ceil(lip / ((5 * Math.PI) / 180)));
    // The profile in (z, y): the transition, then the deck.
    const profile: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const a = (lip * i) / n;
      profile.push([R * Math.sin(a), R * (1 - Math.cos(a))]);
    }
    const lipZ = profile[profile.length - 1][0];
    profile.push([lipZ + deck, H]);
    const xs = [-width / 2, width / 2];
    const verts: V3[] = [];
    for (const [z, y] of profile) for (const x of xs) verts.push([x, y, z]);
    // A back wall down to the ground, so it is a solid block.
    verts.push([-width / 2, 0, lipZ + deck], [width / 2, 0, lipZ + deck]);
    const idx: number[] = [];
    for (let i = 0; i + 1 < profile.length; i++) quad(idx, i * 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    const last = (profile.length - 1) * 2;
    quad(idx, last, last + 1, last + 3, last + 2);
    const name = o.name ?? `QP_r${R}_h${H}`;
    const piece = this.piece(name);
    const m = placeMatrix(o.at, o.yaw ?? 0);
    const world = verts.map((v) => apply(m, v));
    this.addSurface(piece, world, idx, { name: `SPVERT_${name}_${o.boost ?? 100}`, transition: { launchBoostScale: (o.boost ?? 100) / 100, name }, topY: o.topY ?? o.at[1] + H });
    piece.marks.lip = apply(m, [0, H, lipZ]);
    piece.marks.foot = apply(m, [0, 0, 0]);
    if (o.coping) this.addRail(piece, `${name}_coping`, [apply(m, [-width / 2, H + 0.02, lipZ]), apply(m, [width / 2, H + 0.02, lipZ])], false, 0.035);
    return piece;
  }

  /**
   * A round bowl sunk into a deck: plan radius `planRadius` at the lip, a circular transition of `radius` up to
   * `height` (lip angle as the quarter pipe), a flat bottom inside, and a square deck around it out to `deckOut`
   * beyond the lip, its top at `at[1] + height`. With `coping`, one closed rail round the lip. `topY`: 'piece' (one
   * number, the lip), or a number.
   */
  bowl(o: { at: V3; planRadius: number; radius: number; height: number; deckOut?: number; boost?: number; coping?: boolean; around?: number; topY?: number; name?: string }): Piece {
    const R = o.radius, H = Math.min(o.height, R * 1.999), Rp = o.planRadius, deckOut = o.deckOut ?? 3;
    const lip = Math.acos(Math.max(-1, 1 - H / R));
    const lipIn = R * Math.sin(lip); // the transition's plan depth
    const bottomR = Rp - lipIn;
    if (bottomR < 0.2) throw new Error('the bowl is too small for its transition');
    const n = Math.max(4, Math.ceil(lip / ((5 * Math.PI) / 180)));
    const segs = o.around ?? Math.max(24, Math.ceil((2 * Math.PI * Rp) / 0.6));
    // Rings from the middle out: the centre, the bottom's edge, the transition, the lip.
    const rings: [number, number][] = [[0, 0], [bottomR * 0.5, 0]];
    for (let i = 0; i <= n; i++) {
      const a = (lip * i) / n;
      rings.push([bottomR + R * Math.sin(a), R * (1 - Math.cos(a))]);
    }
    const verts: V3[] = [];
    const [cx, cy, cz] = o.at;
    for (const [r, y] of rings) for (let k = 0; k < segs; k++) {
      const a = (2 * Math.PI * k) / segs;
      verts.push([cx + Math.cos(a) * r, cy + y, cz + Math.sin(a) * r]);
    }
    const idx: number[] = [];
    for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs;
      quad(idx, i * segs + k, i * segs + k1, (i + 1) * segs + k1, (i + 1) * segs + k);
    }
    const name = o.name ?? `BOWL_p${Rp}_r${R}_h${H}`;
    const piece = this.piece(name);
    this.addSurface(piece, verts, idx, { name: `SPVERT_${name}_${o.boost ?? 100}`, transition: { launchBoostScale: (o.boost ?? 100) / 100, name }, topY: o.topY ?? cy + H });
    // The deck: a square ring from the lip out (a separate, plain collider: upstream's decks are their own meshes).
    const dv: V3[] = [];
    const di: number[] = [];
    const outer = Rp + deckOut;
    for (let k = 0; k < segs; k++) {
      const a = (2 * Math.PI * k) / segs;
      const c = Math.cos(a), s = Math.sin(a);
      const m = Math.max(Math.abs(c), Math.abs(s));
      dv.push([cx + c * Rp, cy + H, cz + s * Rp], [cx + (c / m) * outer, cy + H, cz + (s / m) * outer]);
    }
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs;
      quad(di, k * 2, k1 * 2, k1 * 2 + 1, k * 2 + 1);
    }
    this.addSurface(piece, dv, di, { name: `${name}_deck`, transition: null, topY: cy + H });
    piece.marks.centre = [cx, cy, cz];
    if (o.coping) {
      const knots: V3[] = [];
      const kn = Math.max(8, Math.ceil((2 * Math.PI * Rp) / 1.5));
      for (let k = 0; k < kn; k++) {
        const a = (2 * Math.PI * k) / kn;
        knots.push([cx + Math.cos(a) * (Rp + 0.03), cy + H + 0.02, cz + Math.sin(a) * (Rp + 0.03)]);
      }
      this.addRail(piece, `${name}_coping`, knots, true, 0.035);
    }
    return piece;
  }

  /** A box of ground: a curb, a step, a block (centre, half sizes, yaw). With `rail`, a rail along its top edge on +Z. */
  block(o: { at: V3; half: V3; yaw?: number; rail?: 'edge' | 'middle' | null; railRadius?: number; name?: string; railOnly?: boolean }): Piece {
    const name = o.name ?? `BLOCK_${o.half.join('x')}`;
    const piece = this.piece(name);
    const m = placeMatrix(o.at, o.yaw ?? 0);
    const [hx, hy, hz] = o.half;
    const v: V3[] = [];
    for (const y of [-hy, hy]) for (const z of [-hz, hz]) for (const x of [-hx, hx]) v.push(apply(m, [x, y, z]));
    // 0..3 bottom (z-,x-),(z-,x+),(z+,x-),(z+,x+); 4..7 top.
    const idx: number[] = [];
    quad(idx, 4, 5, 7, 6); // top
    quad(idx, 0, 2, 3, 1); // bottom
    quad(idx, 0, 1, 5, 4); // -z
    quad(idx, 2, 6, 7, 3); // +z
    quad(idx, 0, 4, 6, 2); // -x
    quad(idx, 1, 3, 7, 5); // +x
    if (!o.railOnly) this.addSurface(piece, v, idx, { name, transition: null, topY: o.at[1] + hy });
    if (o.rail) {
      const z = o.rail === 'edge' ? hz : 0;
      this.addRail(piece, `${name}_rail`, [apply(m, [-hx, hy, z]), apply(m, [hx, hy, z])], false, o.railRadius ?? 0.03);
    }
    piece.marks.top = apply(m, [0, hy, 0]);
    return piece;
  }

  /**
   * Ground as a height field over a rectangle in the piece's frame (x across -w/2..w/2, z along 0..len): rollers, a
   * slope, a kicker, a landing, a berm's bank. `f(x, z)` gives the height. Tagged a transition with `boost` (or plain).
   */
  field(o: { at: V3; yaw?: number; width: number; length: number; f: (x: number, z: number) => number; dx?: number; dz?: number; boost?: number | null; topY?: number; name?: string; skirt?: boolean }): Piece {
    const dx = o.dx ?? 0.5, dz = o.dz ?? 0.25;
    const nx = Math.max(1, Math.round(o.width / dx)), nz = Math.max(1, Math.round(o.length / dz));
    const m = placeMatrix(o.at, o.yaw ?? 0);
    const v: V3[] = [];
    let top = -Infinity;
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const x = -o.width / 2 + (o.width * i) / nx, z = (o.length * j) / nz;
      const y = o.f(x, z);
      top = Math.max(top, y);
      v.push(apply(m, [x, y, z]));
    }
    const idx: number[] = [];
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      quad(idx, a, a + 1, a + nx + 2, a + nx + 1);
    }
    const name = o.name ?? 'FIELD';
    const piece = this.piece(name);
    const boost = o.boost ?? null;
    this.addSurface(piece, v, idx, {
      name: boost !== null ? `SPVERT_${name}_${boost}` : name,
      transition: boost !== null ? { launchBoostScale: boost / 100, name } : null,
      topY: o.topY ?? o.at[1] + top,
    });
    piece.marks.start = apply(m, [0, o.f(0, 0), 0]);
    piece.marks.end = apply(m, [0, o.f(0, o.length), o.length]);
    return piece;
  }

  /** A berm: a banked arc turning left by `turn` radians at centre-line radius `radius`, banked `bank` degrees. */
  berm(o: { at: V3; yaw?: number; radius: number; bank: number; width?: number; turn?: number; boost?: number | null; name?: string }): Piece {
    const width = o.width ?? 4, turn = o.turn ?? Math.PI, R = o.radius;
    const tan = Math.tan((o.bank * Math.PI) / 180);
    const nA = Math.max(8, Math.ceil((turn * R) / 0.5)), nW = Math.max(2, Math.ceil(width / 0.5));
    const m = placeMatrix(o.at, o.yaw ?? 0);
    // The arc's centre is at (-R, 0) in the piece's frame; the board enters at (0, 0) heading +Z and turns left (-X).
    const v: V3[] = [];
    for (let i = 0; i <= nA; i++) {
      const a = (turn * i) / nA;
      for (let j = 0; j <= nW; j++) {
        const off = -width / 2 + (width * j) / nW; // + outward
        const r = R + off;
        // Banked about the centre line: the outside is higher. Raised so the inside edge is at 0.
        const y = (off + width / 2) * tan;
        v.push(apply(m, [-R + Math.cos(a) * r, y, Math.sin(a) * r]));
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < nA; i++) for (let j = 0; j < nW; j++) {
      const a = i * (nW + 1) + j;
      quad(idx, a, a + 1, a + nW + 2, a + nW + 1);
    }
    const name = o.name ?? `BERM_r${R}_b${o.bank}`;
    const piece = this.piece(name);
    const boost = o.boost === undefined ? 100 : o.boost;
    this.addSurface(piece, v, idx, {
      name: boost !== null ? `SPVERT_${name}_${boost}` : name,
      transition: boost !== null ? { launchBoostScale: boost / 100, name } : null,
      topY: o.at[1] + width * tan,
    });
    piece.marks.entry = apply(m, [0, (width / 2) * tan, 0]);
    return piece;
  }

  // ---- Plumbing -------------------------------------------------------------------------------------------------

  private piece(name: string): Piece {
    const p: Piece = { name, colliders: [], meshes: [], rails: [], marks: {} };
    this.pieces.push(p);
    return p;
  }

  private addSurface(piece: Piece, verts: V3[], idx: number[], info: SurfaceInfo, groups = GROUND_GROUPS): RAPIER.Collider {
    const v = new Float32Array(verts.length * 3);
    verts.forEach((p, i) => v.set(p, i * 3));
    const c = this.world.createCollider(RAPIER.ColliderDesc.trimesh(v, new Uint32Array(idx)).setCollisionGroups(groups).setFriction(0.6));
    piece.colliders.push(c);
    if (groups === GROUND_GROUPS) {
      this.surfaces.set(c.handle, info);
      if (info.transition) this.transitions.push(info);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, grey);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    piece.meshes.push(mesh);
    return c;
  }

  /** A rail: a tube of `radius` through the knots (its collider), and upstream's Rail on the same knots. */
  addRail(piece: Piece, name: string, knots: V3[], closed: boolean, radius: number): Rail {
    const rail = new Rail(name, knots.map((k) => new THREE.Vector3(...k)), { closed, surfaceOffset: 0.1 });
    // The collider: a tube along the rail's own samples (a closed rail's tube closes).
    const pts = rail.points;
    const sides = 6;
    const verts: V3[] = [];
    const count = closed ? pts.length - 1 : pts.length;
    for (let i = 0; i < count; i++) {
      const p = pts[i];
      const q = pts[Math.min(pts.length - 1, i + 1)], o = pts[Math.max(0, i - 1)];
      const t = new THREE.Vector3().subVectors(q, o).normalize();
      const side = new THREE.Vector3().crossVectors(t, new THREE.Vector3(0, 1, 0));
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      side.normalize();
      const up = new THREE.Vector3().crossVectors(side, t).normalize();
      for (let k = 0; k < sides; k++) {
        const a = (2 * Math.PI * k) / sides;
        verts.push([p.x + (side.x * Math.cos(a) + up.x * Math.sin(a)) * radius, p.y + (side.y * Math.cos(a) + up.y * Math.sin(a)) * radius, p.z + (side.z * Math.cos(a) + up.z * Math.sin(a)) * radius]);
      }
    }
    const idx: number[] = [];
    const rings = closed ? count : count - 1;
    for (let i = 0; i < rings; i++) for (let k = 0; k < sides; k++) {
      const i1 = (i + 1) % count, k1 = (k + 1) % sides;
      quad(idx, i * sides + k, i * sides + k1, i1 * sides + k1, i1 * sides + k);
    }
    const v = new Float32Array(verts.length * 3);
    verts.forEach((p, i) => v.set(p, i * 3));
    const c = this.world.createCollider(RAPIER.ColliderDesc.trimesh(v, new Uint32Array(idx)).setCollisionGroups(RAIL_GROUPS).setFriction(0.6));
    piece.colliders.push(c);
    rail.colliders.push(c);
    this.railMap.set(c.handle, rail);
    this.railList.push(rail);
    piece.rails.push(rail);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, coping);
    this.scene.add(mesh);
    piece.meshes.push(mesh);
    return rail;
  }
}

function quad(idx: number[], a: number, b: number, c: number, d: number): void {
  idx.push(a, b, c, a, c, d);
}

function placeMatrix(at: V3, yaw: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(yaw).setPosition(at[0], at[1], at[2]);
}

function apply(m: THREE.Matrix4, v: V3): V3 {
  const p = new THREE.Vector3(...v).applyMatrix4(m);
  return [p.x, p.y, p.z];
}
