/**
 * What of the set dressing stands in the way of a look: each drawn item as a few boxes round what you see of it (not
 * what collides: a tree's crown and a planter's planting are seen and not solid), in planet metres, found near a
 * segment through a grid. A read-only query on the layout: nothing here changes what is placed, drawn or collided.
 * Used by the chase camera (game/StreetCamera.ts). Allocation-free per query.
 */
import { KIND_INFO, type DressingItem, type DressingKind } from './layout';
import { template, type V3 } from './models';

/** What part of an item a box is: its body, a tree's crown or trunk, a mast's pole or head. */
export type SightPart = 'body' | 'crown' | 'trunk' | 'pole' | 'head';
export const SIGHT_PARTS: readonly SightPart[] = ['body', 'crown', 'trunk', 'pole', 'head'];

/** A box in model space (metres at scale 1, +Y up, the foot at y = 0). */
export interface SightBox {
  part: SightPart;
  centre: V3;
  half: V3;
}

/** Metres: a box narrower than this from every side (a pole, a trunk) may cross the view (the camera's ruling). */
export const THIN = 0.4;
/** Metres a tree's crown starts at in its model (the trunk is below). */
const CROWN_FROM = 2.15;

const cache = new Map<string, readonly SightBox[]>();

function bounds(pos: readonly number[], keep: (y: number) => boolean): SightBox['centre'][] | null {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const y = pos[i + 1];
    if (!keep(y)) continue;
    x0 = Math.min(x0, pos[i]);
    x1 = Math.max(x1, pos[i]);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    z0 = Math.min(z0, pos[i + 2]);
    z1 = Math.max(z1, pos[i + 2]);
  }
  if (x0 > x1) return null;
  return [
    [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2],
    [(x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2],
  ];
}

const box = (part: SightPart, b: V3[] | null): SightBox[] => (b ? [{ part, centre: b[0], half: b[1] }] : []);

/**
 * The boxes round what is seen of a kind of item (model space). Most are the bounds of the model; a tree is its
 * trunk and its crown; a mast (street lamp, floodlight, flagpole) is its pole and its head; a crane is what collides
 * (its jib is high over everything); bunting and wall lamps are none.
 */
export function sightBoxes(kind: DressingKind, variant: number): readonly SightBox[] {
  const key = `${kind}:${variant}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let out: SightBox[] = [];
  if (kind === 'bunting' || kind === 'wallLamp') out = [];
  else {
    const t = template(kind, variant);
    const pos = t.solid.pos;
    if (kind === 'tree') {
      // The crown is stacked cones: a box per band between the heights its rings stand at (a cone's widest in a band
      // is at one of its ends), so the narrow foot of a crown is not taken for its widest.
      const levels: number[] = [];
      for (let i = 1; i < pos.length; i += 3) if (pos[i] >= CROWN_FROM) levels.push(Math.round(pos[i] * 20) / 20);
      levels.sort((a, b) => a - b);
      const kept: number[] = [];
      for (const y of levels) if (!kept.length || y - kept[kept.length - 1] >= 0.3) kept.push(y);
      const top = levels[levels.length - 1];
      if (kept.length && kept[kept.length - 1] < top) kept[kept.length - 1] = top;
      const crown: SightBox[] = [];
      for (let k = 0; k + 1 < kept.length; k++) {
        const ya = kept[k], yb = kept[k + 1];
        const b = bounds(pos, (y) => y >= ya - 0.15 && y <= yb + 0.15 && y >= CROWN_FROM);
        if (b) crown.push({ part: 'crown', centre: [b[0][0], (ya + yb) / 2, b[0][2]], half: [b[1][0], (yb - ya) / 2, b[1][2]] });
      }
      out = [...box('trunk', bounds(pos, (y) => y < CROWN_FROM)), ...crown];
    } else if (kind === 'streetLamp' || kind === 'floodlight' || kind === 'flagpole') {
      const all = bounds(pos, () => true);
      const pole = t.colliders.find((c) => c.type === 'cylinder');
      if (all && pole && pole.type === 'cylinder') {
        const top = all[0][1] + all[1][1];
        const headFrom = top * 0.85;
        out = [
          { part: 'pole', centre: [pole.centre[0], headFrom / 2, pole.centre[2]], half: [pole.radius, headFrom / 2, pole.radius] },
          ...box('head', bounds(pos, (y) => y >= headFrom)),
        ];
      } else out = box('body', all);
    } else if (kind === 'crane') {
      out = t.colliders.map((c) =>
        c.type === 'box'
          ? { part: 'body' as const, centre: c.centre, half: c.half }
          : { part: 'body' as const, centre: c.centre, half: [c.radius, c.halfHeight, c.radius] as V3 },
      );
    } else out = box('body', bounds(pos, () => true));
  }
  cache.set(key, out);
  return out;
}

/** Floats per box: centre (3), x, y (up), z axes (9), half extents in metres (3). */
const F = 15;
const CELLS = 128;
const HALF_CELLS = 64;

/** One box against a segment (`FurnitureSight.test`). Params are shares of the segment, from its start (0) to its end (1). */
export interface SightHit {
  /** Where the segment first enters the box (0 if it starts inside), or -1 when it misses. */
  enter: number;
  /** The segment's least distance to the box (0 when it passes through) and the share where it is least. */
  distance: number;
  at: number;
  /** Where the segment's ground track enters and leaves the box's footprint grown by the margin (-1: never). */
  over: number;
  leave: number;
  /** Whether the segment's start (the rider) or its end (the camera) is inside the box. */
  startInside: boolean;
  endInside: boolean;
}

const _a = [0, 0, 0];
const _b = [0, 0, 0];

/**
 * Every drawn item's sight boxes in planet metres, in a grid of `cell`-metre cubes for queries near a segment.
 * Built once per round (a few thousand items: a few milliseconds); a query allocates nothing.
 */
export class FurnitureSight {
  /** Boxes, F floats each (see `F`). */
  readonly data: Float64Array;
  /** Per box: the item's index in the list it was made from, and the part. */
  readonly item: Int32Array;
  readonly part: Uint8Array;
  /** Per box: 1 when it is thin (narrower than THIN from every side: a pole, a trunk). */
  readonly thin: Uint8Array;
  readonly count: number;
  private readonly cells = new Map<number, Int32Array>();
  private readonly stamp: Int32Array;
  private query = 0;

  constructor(
    readonly items: readonly DressingItem[],
    private readonly cell = 4,
  ) {
    const list: number[] = [];
    const items_: number[] = [];
    const parts: number[] = [];
    const thin: number[] = [];
    items.forEach((it, i) => {
      const up = it.up;
      const z = it.forward;
      // x = up × forward, as Dressing.addColliders poses a model.
      const x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
      const xl = Math.hypot(x[0], x[1], x[2]) || 1;
      x[0] /= xl;
      x[1] /= xl;
      x[2] /= xl;
      const s = it.scale;
      for (const b of sightBoxes(it.kind, it.variant)) {
        const c = b.centre;
        const centre = [0, 1, 2].map((k) => it.pos[k] + (x[k] * c[0] + up[k] * c[1] + z[k] * c[2]) * s);
        list.push(...centre, ...x, ...up, ...z, b.half[0] * s, b.half[1] * s, b.half[2] * s);
        items_.push(i);
        parts.push(SIGHT_PARTS.indexOf(b.part));
        thin.push(2 * Math.max(b.half[0], b.half[2]) * s < THIN ? 1 : 0);
      }
    });
    this.data = Float64Array.from(list);
    this.item = Int32Array.from(items_);
    this.part = Uint8Array.from(parts);
    this.thin = Uint8Array.from(thin);
    this.count = items_.length;
    this.stamp = new Int32Array(this.count);
    // The grid: each box in every cell its bounding sphere's cube touches.
    const lists = new Map<number, number[]>();
    for (let i = 0; i < this.count; i++) {
      const o = i * F;
      const r = Math.hypot(this.data[o + 12], this.data[o + 13], this.data[o + 14]);
      const lo = [0, 1, 2].map((k) => Math.floor((this.data[o + k] - r) / cell));
      const hi = [0, 1, 2].map((k) => Math.floor((this.data[o + k] + r) / cell));
      for (let ix = lo[0]; ix <= hi[0]; ix++)
        for (let iy = lo[1]; iy <= hi[1]; iy++)
          for (let iz = lo[2]; iz <= hi[2]; iz++) {
            const key = this.key(ix, iy, iz);
            let l = lists.get(key);
            if (!l) lists.set(key, (l = []));
            l.push(i);
          }
    }
    for (const [k, l] of lists) this.cells.set(k, Int32Array.from(l));
  }

  /** The item kind of box `i`. */
  kind(i: number): DressingKind {
    return this.items[this.item[i]].kind;
  }

  /** The part of box `i`. */
  partOf(i: number): SightPart {
    return SIGHT_PARTS[this.part[i]];
  }

  /** Box `i`'s top: metres over its item's foot. */
  top(i: number): number {
    const o = i * F;
    const it = this.items[this.item[i]];
    const up = it.up;
    return (this.data[o] - it.pos[0]) * up[0] + (this.data[o + 1] - it.pos[1]) * up[1] + (this.data[o + 2] - it.pos[2]) * up[2] + this.data[o + 13];
  }

  /** Box `i`'s top over a point (metres along `up`, a unit vector). */
  boxTop(i: number, x: number, y: number, z: number, up: { x: number; y: number; z: number }): number {
    const o = i * F;
    const d = this.data;
    return (d[o] - x) * up.x + (d[o + 1] - y) * up.y + (d[o + 2] - z) * up.z + d[o + 13];
  }

  /** Box `i`'s height (metres). */
  height(i: number): number {
    return 2 * this.data[i * F + 13];
  }

  /** Box `i`'s widest horizontal extent (metres). */
  width(i: number): number {
    return 2 * Math.max(this.data[i * F + 12], this.data[i * F + 14]);
  }

  /** Whether item `kind` is solid (has colliders). */
  static solid(kind: DressingKind): boolean {
    return KIND_INFO[kind].solid;
  }

  private key(ix: number, iy: number, iz: number): number {
    return ((ix + HALF_CELLS) * CELLS + (iy + HALF_CELLS)) * CELLS + (iz + HALF_CELLS);
  }

  /**
   * The boxes that may come within `pad` metres of the segment a→b: their indices into `out` (up to its length), how
   * many. Each box once.
   */
  near(ax: number, ay: number, az: number, bx: number, by: number, bz: number, pad: number, out: Int32Array): number {
    const c = this.cell;
    const q = ++this.query;
    let n = 0;
    const x0 = Math.floor((Math.min(ax, bx) - pad) / c), x1 = Math.floor((Math.max(ax, bx) + pad) / c);
    const y0 = Math.floor((Math.min(ay, by) - pad) / c), y1 = Math.floor((Math.max(ay, by) + pad) / c);
    const z0 = Math.floor((Math.min(az, bz) - pad) / c), z1 = Math.floor((Math.max(az, bz) + pad) / c);
    for (let ix = x0; ix <= x1; ix++)
      for (let iy = y0; iy <= y1; iy++)
        for (let iz = z0; iz <= z1; iz++) {
          const l = this.cells.get(this.key(ix, iy, iz));
          if (!l) continue;
          for (let k = 0; k < l.length; k++) {
            const i = l[k];
            if (this.stamp[i] === q) continue;
            this.stamp[i] = q;
            if (n < out.length) out[n++] = i;
          }
        }
    return n;
  }

  /** Squared distance from a local point to box `o`'s extents. */
  private dist2(o: number, x: number, y: number, z: number): number {
    const d = this.data;
    const dx = Math.max(0, Math.abs(x) - d[o + 12]);
    const dy = Math.max(0, Math.abs(y) - d[o + 13]);
    const dz = Math.max(0, Math.abs(z) - d[o + 14]);
    return dx * dx + dy * dy + dz * dz;
  }

  /** The segment a→b against box `i`, into `hit`; `margin` grows the footprint for `over`. */
  test(i: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, margin: number, hit: SightHit): SightHit {
    const d = this.data;
    const o = i * F;
    // Into the box's frame.
    for (let k = 0; k < 3; k++) {
      const ux = d[o + 3 + 3 * k], uy = d[o + 4 + 3 * k], uz = d[o + 5 + 3 * k];
      _a[k] = (ax - d[o]) * ux + (ay - d[o + 1]) * uy + (az - d[o + 2]) * uz;
      _b[k] = (bx - d[o]) * ux + (by - d[o + 1]) * uy + (bz - d[o + 2]) * uz;
    }
    const h0 = d[o + 12], h1 = d[o + 13], h2 = d[o + 14];
    hit.startInside = Math.abs(_a[0]) <= h0 && Math.abs(_a[1]) <= h1 && Math.abs(_a[2]) <= h2;
    hit.endInside = Math.abs(_b[0]) <= h0 && Math.abs(_b[1]) <= h1 && Math.abs(_b[2]) <= h2;
    // Slabs: the box, and the footprint grown by the margin (any height).
    let t0 = 0, t1 = 1, f0 = 0, f1 = 1;
    for (let k = 0; k < 3; k++) {
      const h = k === 0 ? h0 : k === 1 ? h1 : h2;
      const s = _a[k], e = _b[k] - _a[k];
      if (Math.abs(e) < 1e-9) {
        if (Math.abs(s) > h) t0 = 2;
        if (k !== 1 && Math.abs(s) > h + margin) f0 = 2;
        continue;
      }
      let lo = (-h - s) / e, hi = (h - s) / e;
      if (lo > hi) [lo, hi] = [hi, lo];
      t0 = Math.max(t0, lo);
      t1 = Math.min(t1, hi);
      if (k !== 1) {
        let flo = (-h - margin - s) / e, fhi = (h + margin - s) / e;
        if (flo > fhi) [flo, fhi] = [fhi, flo];
        f0 = Math.max(f0, flo);
        f1 = Math.min(f1, fhi);
      }
    }
    hit.enter = t0 <= t1 ? t0 : -1;
    hit.over = f0 <= f1 ? f0 : -1;
    hit.leave = f0 <= f1 ? f1 : -1;
    if (hit.enter >= 0) {
      hit.distance = 0;
      hit.at = hit.enter;
      return hit;
    }
    // Least distance: convex along the segment, so a golden-section search.
    let lo = 0, hi = 1;
    const g = 0.381966;
    let m1 = lo + g * (hi - lo), m2 = hi - g * (hi - lo);
    const ex = _b[0] - _a[0], ey = _b[1] - _a[1], ez = _b[2] - _a[2];
    let v1 = this.dist2(o, _a[0] + ex * m1, _a[1] + ey * m1, _a[2] + ez * m1);
    let v2 = this.dist2(o, _a[0] + ex * m2, _a[1] + ey * m2, _a[2] + ez * m2);
    for (let it = 0; it < 22; it++) {
      if (v1 < v2) {
        hi = m2;
        m2 = m1;
        v2 = v1;
        m1 = lo + g * (hi - lo);
        v1 = this.dist2(o, _a[0] + ex * m1, _a[1] + ey * m1, _a[2] + ez * m1);
      } else {
        lo = m1;
        m1 = m2;
        v1 = v2;
        m2 = hi - g * (hi - lo);
        v2 = this.dist2(o, _a[0] + ex * m2, _a[1] + ey * m2, _a[2] + ez * m2);
      }
    }
    const at = (lo + hi) / 2;
    const e0 = this.dist2(o, _a[0], _a[1], _a[2]);
    const e1 = this.dist2(o, _b[0], _b[1], _b[2]);
    let best = this.dist2(o, _a[0] + ex * at, _a[1] + ey * at, _a[2] + ez * at);
    hit.at = at;
    if (e0 < best) {
      best = e0;
      hit.at = 0;
    }
    if (e1 < best) {
      best = e1;
      hit.at = 1;
    }
    hit.distance = Math.sqrt(best);
    return hit;
  }
}

/** A fresh SightHit to reuse. */
export const sightHit = (): SightHit => ({ enter: -1, distance: Infinity, at: 0, over: -1, leave: -1, startInside: false, endInside: false });
