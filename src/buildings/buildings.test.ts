import { describe, expect, it } from 'vitest';
import { cross, normalize, type Vec3 } from '../shared/math';
import { lotAxes, lotLocal, lotRow, type Lot, type LotUse } from '../shared/world/lots';
import { bakeBuildings } from './Buildings';
import { checkRow, finiteMesh, longestGroundEdge } from './checks';
import { FOUNDATION, buildingHeight, designBuilding, storeysFor } from './design';
import { buildBuildingGeometry, exposedPieces } from './geometry';

const R = 78;

function lot(over: Partial<Lot> = {}): Lot {
  const dir = normalize([0.3, 0.8, -0.52]);
  const front = normalize(cross(dir, [0, 0, 1]));
  return { id: 3, district: 2, dir, level: R + 1.5, front, width: 8, depth: 10, storeys: 3, use: 'home', sides: ['yard', 'yard', 'yard'], seed: 7, ...over };
}

const USES: [LotUse, number[]][] = [
  ['home', [1, 2]],
  ['shop', [1, 2, 3, 4]],
  ['flats', [3, 4, 5, 6]],
  ['works', [1, 2]],
  ['landmark', [9, 12, 14]],
];

function terrace(uses: LotUse[], storeys: number[], level = R + 1.5): Lot[] {
  const dir = normalize([0.3, 0.8, -0.52]);
  const front = normalize(cross(dir, [0, 0, 1]));
  const widths = uses.map((_, i) => [8, 7, 10, 8.5, 12, 9][i % 6]);
  return lotRow({
    frame: { dir, front, radius: level },
    start: -widths.reduce((t, w) => t + w, 0) / 2,
    lots: uses.map((use, i) => ({ width: widths[i], depth: 11, level, use, storeys: storeys[i] })),
    district: 1,
    firstId: 0,
    seed: 99,
    ends: ['street', 'yard'],
  });
}

describe('a building designed from its lot', () => {
  it('is the same building twice', () => {
    for (const [use, list] of USES) {
      for (const storeys of list) {
        const l = lot({ use, storeys, seed: 11 + storeys });
        expect(JSON.stringify(designBuilding(l))).toBe(JSON.stringify(designBuilding({ ...l })));
      }
    }
  });

  it('keeps each use within its storeys and puts the roof above the walls', () => {
    for (const [use, list] of USES) {
      for (const storeys of list) {
        const d = designBuilding(lot({ use, storeys }));
        expect(d.storeys).toBe(storeysFor({ use, storeys }));
        expect(d.tiers[0].y0).toBe(0);
        const top = d.tiers[d.tiers.length - 1];
        expect(buildingHeight(lot({ use, storeys }))).toBeGreaterThanOrEqual(top.y1);
        // The ground floor is the tallest storey.
        expect(d.groundHeight).toBeGreaterThanOrEqual(d.storeyHeight);
      }
    }
    expect(designBuilding(lot({ use: 'home', storeys: 2 })).roof.kind).not.toBe('flat');
    expect(designBuilding(lot({ use: 'works', storeys: 1 })).roof.kind).toBe('shed');
  });

  it('makes the landmark the tallest thing a planet has', () => {
    let tallest = 0;
    for (const [use, list] of USES) {
      if (use === 'landmark') continue;
      for (const storeys of list) for (let seed = 0; seed < 20; seed++) tallest = Math.max(tallest, buildingHeight(lot({ use, storeys, seed })));
    }
    for (let seed = 0; seed < 20; seed++) expect(buildingHeight(lot({ use: 'landmark', storeys: 9, seed }))).toBeGreaterThan(tallest + 5);
  });

  it('gives a corner lot a second front and keeps details off party walls', () => {
    const d = designBuilding(lot({ use: 'flats', storeys: 4, sides: ['street', 'joined', 'yard'] }));
    expect(d.ground.left).toBeDefined();
    expect(d.doors.some((dr) => dr.side === 'left')).toBe(true);
    for (const it of d.details) if (['ac', 'vent', 'balcony', 'fireEscape'].includes(it.kind)) expect(d.sides[it.side]).not.toBe('joined');
  });

  it('varies: many lots give many different buildings', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 60; seed++) {
      for (const [use, list] of USES) {
        const d = designBuilding(lot({ use, storeys: list[seed % list.length], seed }));
        seen.add([d.use, d.storeys, d.roof.kind, d.tiers[0].windows, d.wall, d.awning ? 1 : 0, d.sign?.kind, d.roofLogo?.kind, d.details.length].join());
      }
    }
    expect(seen.size).toBeGreaterThan(200);
  });
});

describe('a building built', () => {
  it('builds every use with numbers only, cut onto the planet in short pieces', () => {
    for (const [use, list] of USES) {
      for (const storeys of list) {
        for (const sides of [
          ['yard', 'yard', 'yard'],
          ['street', 'joined', 'yard'],
          ['joined', 'joined', 'street'],
        ] as Lot['sides'][]) {
          const l = lot({ use, storeys, sides, width: use === 'landmark' ? 14 : 9, depth: use === 'landmark' ? 16 : 11 });
          const b = buildBuildingGeometry(l);
          expect(finiteMesh(b.mesh)).toBe(true);
          expect(b.triangles).toBeGreaterThan(50);
          expect(longestGroundEdge(b.mesh, l)).toBeLessThan(3.2);
          expect(b.collider.index.length).toBeGreaterThan(0);
          expect([...b.collider.position].every(Number.isFinite)).toBe(true);
        }
      }
    }
  });

  it('stands on its lot: walls on the lot edges, nothing below the plinth', () => {
    const l = lot({ use: 'flats', storeys: 4 });
    const b = buildBuildingGeometry(l);
    const axes = lotAxes(l);
    const p = b.mesh.position;
    let minY = Infinity;
    for (let i = 0; i < p.length; i += 3) minY = Math.min(minY, lotLocal(axes, [p[i], p[i + 1], p[i + 2]] as Vec3)[1]);
    expect(minY).toBeGreaterThan(-FOUNDATION - 0.01);
  });

  it('is the same mesh twice', () => {
    const l = lot({ use: 'shop', storeys: 3, sides: ['street', 'joined', 'yard'] });
    const a = buildBuildingGeometry(l);
    const b = buildBuildingGeometry({ ...l });
    expect(a.mesh.position).toEqual(b.mesh.position);
    expect(a.mesh.index).toEqual(b.mesh.index);
  });
});

describe('a terrace row', () => {
  it('takes away what the neighbour draws: the taller wall shows only above the lower one', () => {
    const pieces = exposedPieces([{ u0: 0, u1: 10, y0: 9, y1: 9, tier: 0 }], -0.8, [{ segs: [{ u0: -1, u1: 11, y0: 6, y1: 6, tier: 0 }], bottom: -0.8 }]);
    expect(pieces).toEqual([{ u0: 0, u1: 10, b0: 6, b1: 6, t0: 9, t1: 9, tier: 0 }]);
    // A gable against a flat top: two pieces where the gable rises over it.
    const gable = exposedPieces(
      [
        { u0: 0, u1: 5, y0: 5, y1: 8, tier: 0 },
        { u0: 5, u1: 10, y0: 8, y1: 5, tier: 0 },
      ],
      -0.8,
      [{ segs: [{ u0: 0, u1: 10, y0: 6, y1: 6, tier: 0 }], bottom: -0.8 }],
    );
    expect(gable.length).toBe(2);
    expect(gable[0].u0).toBeCloseTo(5 / 3, 6);
    expect(gable[1].u1).toBeCloseTo(10 - 5 / 3, 6);
  });

  it('shares its walls with no gap and no doubled face (six lots, every use)', () => {
    const rows: [LotUse[], number[]][] = [
      [['home', 'home', 'shop', 'flats', 'works', 'shop'], [1, 2, 3, 5, 1, 2]],
      [['flats', 'flats', 'flats', 'flats', 'flats', 'flats'], [3, 6, 4, 4, 5, 3]],
      [['shop', 'home', 'landmark', 'home', 'works', 'flats'], [4, 2, 10, 1, 2, 6]],
    ];
    for (const [uses, storeys] of rows) {
      const r = checkRow(terrace(uses, storeys));
      expect(r.pairs).toBe(5);
      expect(r.problems).toEqual([]);
      expect(r.gaps).toBe(0);
      expect(r.doubles).toBe(0);
      expect(r.cornerGap).toBeLessThan(0.02);
      expect(r.samples).toBeGreaterThan(1000);
    }
  });
});

describe('a planet of buildings', () => {
  it('keeps one landmark, the tallest asked for', () => {
    const lots = terrace(['landmark', 'home', 'landmark', 'home', 'landmark', 'home'], [9, 1, 12, 2, 10, 1]);
    const baked = bakeBuildings(lots, 'medium');
    expect(baked.designs.filter((d) => d.use === 'landmark').length).toBe(1);
    expect(baked.designs[2].use).toBe('landmark');
    expect(baked.demoted).toBe(2);
  });

  it('fits 150 buildings in the triangle budget', () => {
    const lots: Lot[] = [];
    const uses: LotUse[] = ['home', 'shop', 'flats', 'works', 'shop', 'home'];
    for (let r = 0; r < 25; r++) {
      const dir = normalize([Math.cos(r * 0.9), 0.4 + 0.05 * r, Math.sin(r * 0.9)]);
      const front = normalize(cross(dir, [0, 1, 0]));
      const row = lotRow({
        frame: { dir, front, radius: R },
        start: -24,
        lots: uses.map((use, i) => ({ width: 7 + ((i * 3 + r) % 5), depth: 11, level: R, use, storeys: [2, 3, 5, 1, 2, 1][(i + r) % 6] })),
        district: r % 6,
        firstId: lots.length,
        seed: r,
      });
      lots.push(...row);
    }
    const medium = bakeBuildings(lots, 'medium');
    const low = bakeBuildings(lots, 'low');
    expect(medium.designs.length).toBe(150);
    expect(medium.mesh.index.length / 3).toBeLessThan(120_000);
    expect(low.mesh.index.length / 3).toBeLessThan(60_000);
  });
});

describe('a terrace on a slope', () => {
  it('steps from level to level with its walls and fronts still meeting', () => {
    const dir = normalize([0.3, 0.8, -0.52]);
    const front = normalize(cross(dir, [0, 0, 1]));
    const levels = [R + 1.5, R + 2.4, R + 3.9, R + 3.1, R + 0.8, R + 1.2];
    const row = lotRow({
      frame: { dir, front, radius: R },
      start: -27.25,
      lots: (['home', 'shop', 'flats', 'home', 'works', 'shop'] as LotUse[]).map((use, i) => ({ width: [8, 7, 10, 8.5, 12, 9][i], depth: 11, use, storeys: [2, 3, 4, 1, 1, 2][i], level: levels[i] })),
      district: 4,
      firstId: 0,
      seed: 5,
    });
    const r = checkRow(row);
    expect(r.pairs).toBe(5);
    expect(r.problems).toEqual([]);
    expect(r.cornerGap).toBeLessThan(0.02);
  });
});

describe('neighbours 10 cm apart', () => {
  it('cut their eaves back so neither roof reaches over the other lot', () => {
    const dir = normalize([0.3, 0.8, -0.52]);
    const front = normalize(cross(dir, [0, 0, 1]));
    let pitched = 0;
    for (let seed = 1; seed <= 8; seed++) {
      // Two lots on one street line, not joined, 10 cm apart (a garden wall closes the gap below 2.3 m: above it, the roofs).
      const a = lotRow({ frame: { dir, front, radius: R }, start: -8.1, lots: [{ width: 8, depth: 9, level: R, use: 'home', storeys: 1 }], district: 1, firstId: 0, seed });
      const b = lotRow({ frame: { dir, front, radius: R }, start: 0, lots: [{ width: 7, depth: 9, level: R, use: 'home', storeys: 1 }], district: 1, firstId: 1, seed: seed + 50 });
      const baked = bakeBuildings([...a, ...b], 'medium');
      if (baked.designs.some((d) => d.roof.kind === 'flat')) continue;
      pitched++;
      for (const [i, j] of [
        [0, 1],
        [1, 0],
      ]) {
        const other = baked.lots[j];
        const ax = lotAxes(other);
        const p = baked.colliders[i].position;
        let into = 0;
        for (let v = 0; v < p.length; v += 3) {
          const l = Math.hypot(p[v], p[v + 1], p[v + 2]);
          if (l - other.level < 2.4) continue;
          const q = lotLocal(ax, [p[v] / l, p[v + 1] / l, p[v + 2] / l]);
          into = Math.max(into, Math.min(other.width / 2 - Math.abs(q[0]), other.depth / 2 - Math.abs(q[2])));
        }
        expect(into).toBeLessThan(0.01);
      }
    }
    expect(pitched).toBeGreaterThan(0);
  });
});
