/**
 * Named views of a city planet for dev/buildings.html (`__buildings.look(name)`): where the camera stands and what it
 * looks at, worked out from the plan, so the same view comes back on every run. Board-height views stand 1.2 m over
 * the right-hand carriageway of a road; orbit views name the direction under the camera.
 */
import { add, normalize, scale, sub, type Vec3 } from '../src/shared/math';
import type { CityPlan, DistrictKind } from '../src/shared/world/city/sphere';
import { polarDir } from '../src/shared/world/city/sphere/frame';
import { cityChart } from '../src/shared/world/city/chart';
import { lotAxes, lotPoint } from '../src/shared/world/lots';

export type LookView = { kind: 'orbit'; dir: Vec3; dist: number } | { kind: 'eye'; C: Vec3; T: Vec3; what: string };

export const LOOKS = ['orbit-centre', 'orbit-edge', 'ring', 'oldtown', 'quay', 'homes', 'landmarks', 'square', 'market', 'park'] as const;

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
export function lookAt(plan: CityPlan, name: string, ground: (d: Vec3) => number, R: number): LookView | null {
  const eye = (d: Vec3, h: number) => scale(d, ground(d) + h);
  const roadIn = (pred: (cell: number, cls: string, role: string) => boolean) =>
    plan.roads.filter((r) => pred(r.cell, r.cls, r.role)).sort((a, b) => b.length - a.length)[0] ?? null;
  /** On road r, `frac` of the way along, on its right-hand carriageway, looking along it (or at `target`). */
  // 'landmark-<k>': the k-th landmark from 40 m off its front, from half its height.
  const lm = /^landmark-([0-9]+)$/.exec(name);
  if (lm) {
    const id = plan.landmarks[Number(lm[1])];
    const lot = id === undefined ? null : plan.lots.find((l) => l.id === id);
    if (!lot) return null;
    const C = eye(walk(lot.dir, lot.front, 75, R), 34);
    return { kind: 'eye', C, T: eye(lot.dir, 24), what: `landmark ${lm[1]}` };
  }
  switch (name) {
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
    case 'square':
    case 'market':
    case 'park': {
      const blocks = plan.blocks.filter((b) =>
        name === 'square' ? b.square : name === 'park' ? b.use === 'park' : plan.cells[b.cell]?.kind !== 'park' && b.use === 'plaza' && !b.square && !b.pocket,
      );
      const b = blocks.sort((x, y) => y.area - x.area)[0];
      if (!b) return null;
      const chart = chartOf(plan.cells[b.cell].chart);
      const n = b.outline.length / 2;
      let cx = 0;
      let cz = 0;
      for (let k = 0; k < n; k++) {
        cx += b.outline[k * 2] / n;
        cz += b.outline[k * 2 + 1] / n;
      }
      // From its first corner, pulled 25 % in, looking across to the middle.
      const C = chart(b.outline[0] * 0.75 + cx * 0.25, b.outline[1] * 0.75 + cz * 0.25);
      return { kind: 'eye', C: eye(C, 1.6), T: eye(chart(cx, cz), 1.0), what: name };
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

function chartOf(data: Parameters<typeof cityChart>[0]): (x: number, z: number) => Vec3 {
  const c = cityChart(data);
  return (x, z) => c.toDir(x, z, [0, 0, 0]);
}
