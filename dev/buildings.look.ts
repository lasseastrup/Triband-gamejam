/**
 * Named views of a city planet for dev/buildings.html (`__buildings.look(name)`): where the camera stands and what it
 * looks at, worked out from the plan, so the same view comes back on every run. Board-height views stand 1.2 m over
 * the right-hand carriageway of a road; orbit views name the direction under the camera.
 */
import { add, normalize, scale, sub, type Vec3 } from '../src/shared/math';
import type { CityPlan, DistrictKind } from '../src/shared/world/city/sphere';
import { polarDir } from '../src/shared/world/city/sphere/frame';
import { lotAxes, lotPoint } from '../src/shared/world/lots';

export type LookView = { kind: 'orbit'; dir: Vec3; dist: number } | { kind: 'eye'; C: Vec3; T: Vec3; what: string };

export const LOOKS = ['orbit-centre', 'orbit-edge', 'ring', 'oldtown', 'quay', 'homes', 'landmarks', 'square', 'plaza', 'market', 'park', 'quayside'] as const;

/** What a view reads of world.openGround. */
export interface OpenGroundLike {
  readonly kind: string;
  readonly area: number;
  readonly centre: Vec3;
  readonly radius: number;
  readonly axis: Vec3;
  readonly length: number;
  readonly width: number;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at = (line: number[], i: number): Vec3 => [line[i * 3], line[i * 3 + 1], line[i * 3 + 2]];
const tangentAlong = (p: Vec3, q: Vec3): Vec3 => {
  const d = sub(q, p);
  return normalize(sub(d, scale(p, dot(d, p))));
};
/** A point `m` metres along the ground from `p` toward tangent `t`. */
const walk = (p: Vec3, t: Vec3, m: number, R: number): Vec3 => normalize(add(scale(p, Math.cos(m / R)), scale(t, Math.sin(m / R))));

/**
 * The view `name` on `plan`, with `ground(dir)` the radius of the ground there. Null when the planet has nothing of
 * the kind (an old town, a quay).
 */
export function lookAt(plan: CityPlan, name: string, ground: (d: Vec3) => number, R: number, open: readonly OpenGroundLike[] = []): LookView | null {
  const eye = (d: Vec3, h: number) => scale(d, ground(d) + h);
  const toCentre = toCentreOf(plan);
  const roadIn = (pred: (cell: number, cls: string, role: string) => boolean) =>
    plan.roads.filter((r) => pred(r.cell, r.cls, r.role)).sort((a, b) => b.length - a.length)[0] ?? null;
  /** On road r, `frac` of the way along, on its right-hand carriageway, looking along it (or at `target`). */
  // 'landmark-<k>': the k-th landmark from 40 m off its front, from half its height.
  const lm = /^landmark-([0-9]+)$/.exec(name);
  if (lm) {
    const id = plan.landmarks[Number(lm[1])];
    const lot = id === undefined ? null : plan.lots.find((l) => l.id === id);
    if (!lot) return null;
    const C = eye(walk(lot.dir, lot.front, 45, R), 30);
    return { kind: 'eye', C, T: eye(lot.dir, 12), what: `landmark ${lm[1]}` };
  }
  // The open ground (world.openGround): the biggest of the kind, seen from 6 m up just outside its edge, across it.
  const og = (kinds: string[]) => open.filter((o) => kinds.includes(o.kind)).sort((a, b) => b.area - a.area)[0];
  const across = (o: OpenGroundLike | undefined, what: string, back = 4, up = 6): LookView | null => {
    if (!o) return null;
    const b = normalize([o.centre[1] * o.axis[2] - o.centre[2] * o.axis[1], o.centre[2] * o.axis[0] - o.centre[0] * o.axis[2], o.centre[0] * o.axis[1] - o.centre[1] * o.axis[0]]);
    const C = walk(walk(o.centre, o.axis, -(o.length / 2 + back), R), b, o.width * 0.2, R);
    return { kind: 'eye', C: eye(C, up), T: eye(o.centre, 0.5), what };
  };
  switch (name) {
    case 'square':
      return across(og(['square']), 'a square: furniture round an empty middle');
    case 'plaza':
      return across(og(['bigPlaza', 'middle']), 'the big plaza', 6, 8);
    case 'market':
      return across(og(['market']), 'the market');
    case 'park':
      return across(og(['park']), 'the park', 6, 9);
    case 'quayside': {
      // The quay: from over the water, back at its edge.
      const o = og(['quay']);
      if (!o) return null;
      const C = walk(o.centre, toCentre(o.centre), -(o.radius + 14), R);
      return { kind: 'eye', C: eye(C, 7), T: eye(o.centre, 1), what: 'the quay from the water' };
    }
    case 'orbit-centre':
      return { kind: 'orbit', dir: plan.frame.centre, dist: 2.8 };
    case 'orbit-edge': {
      // Over the edge of town, toward the sea: the bearing with the most shore.
      const n = plan.outline.reach.length;
      let best = 0;
      for (let i = 0; i < n; i++) if (plan.outline.shore[i] > plan.outline.shore[best] || (plan.outline.shore[i] === plan.outline.shore[best] && plan.outline.reach[i] > plan.outline.reach[best])) best = i;
      return { kind: 'orbit', dir: polarDir(plan.frame, plan.level, plan.outline.reach[best] * 0.85, (best / n) * Math.PI * 2), dist: 2.8 };
    }
    case 'ring': {
      const r = roadIn((_c, _cls, role) => role === 'ring');
      if (!r) return null;
      // On its outer carriageway, looking across the median and the central plaza at the landmark.
      const p = at(r.line, Math.floor(r.line.length / 3 / 3));
      const c = plan.frame.centre;
      const out = normalize(sub(p, scale(c, dot(p, c))));
      const q = walk(p, out, plan.classes[r.cls].median / 2 + plan.classes[r.cls].carriageway / 4, R);
      return { kind: 'eye', C: eye(q, 1.2), T: scale(c, plan.level + 16), what: 'on the Ring, looking at the middle' };
    }
    case 'oldtown':
    case 'homes':
    case 'quay': {
      // In the street before a row of the kind: 2.5 m out from the kerb, looking along the fronts.
      const kinds: DistrictKind[] = name === 'oldtown' ? ['oldtown', 'midtown'] : name === 'homes' ? ['residential'] : ['harbour'];
      for (const k of kinds) {
        const v = beforeRow(plan, k, eye, name === 'quay');
        if (v) return { ...v, what: k === 'oldtown' ? 'a street of the old town' : k === 'midtown' ? 'a midtown street (no old town on this planet)' : k === 'residential' ? 'a street of homes' : 'by the harbour, toward the quay' };
      }
      return null;
    }
    case 'landmarks': {
      // On a planet this small the roofs hide a landmark from the street before the next one rises over the horizon:
      // the town from a low oblique, 0.7 R up and back from the landmarks' middle, so all of them stand in one frame
      // against the sky and the curve of the ground.
      const marks = plan.landmarks.map((id) => plan.lots.find((l) => l.id === id)!.dir);
      const mid = normalize(marks.reduce((acc, m) => add(acc, m), [0, 0, 0] as Vec3));
      let away = tangentAlong(mid, plan.frame.centre);
      if (!Number.isFinite(away[0]) || dot(mid, plan.frame.centre) > 0.9999) away = tangentAlong(mid, marks[1] ?? marks[0]);
      const C = eye(walk(mid, scale(away, -1), R * 0.55, R), R * 0.7);
      return { kind: 'eye', C, T: eye(mid, 0), what: 'the landmarks from a low oblique' };
    }
  }
  return null;
}

/** Before the longest row of lots of kind `k` (by its cell), looking along it; on the quay side for the harbour. */
function beforeRow(plan: CityPlan, k: DistrictKind, eye: (d: Vec3, h: number) => Vec3, quay: boolean): { kind: 'eye'; C: Vec3; T: Vec3 } | null {
  const byBlock = new Map<number, number[]>();
  plan.lots.forEach((l, i) => {
    const b = plan.blocks[plan.lotBlocks[i]];
    if (l.use === 'landmark' || plan.cells[b.cell]?.kind !== k) return;
    const list = byBlock.get(b.id) ?? [];
    list.push(i);
    byBlock.set(b.id, list);
  });
  let best: number[] | null = null;
  for (const list of byBlock.values()) if (!best || list.length > best.length) best = list;
  if (!best) return null;
  const lot = plan.lots[best[Math.floor(best.length / 2)]];
  const ax = lotAxes(lot);
  const out = lot.depth / 2 + 4.5;
  const P = (x: number, z: number): Vec3 => normalize(lotPoint(ax, x, 0, z));
  void quay;
  return { kind: 'eye', C: eye(P(-lot.width / 2 - 9, out), 1.2), T: eye(P(lot.width / 2 + 12, lot.depth / 2 - 1), 4) };
}

function toCentreOf(plan: CityPlan): (p: Vec3) => Vec3 {
  return (p) => tangentAlong(p, plan.frame.centre);
}

