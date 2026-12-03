// The whole layer fed by hand-made samples on a smooth 100 m planet: rows become instances in the right place, the
// pools stop growing once warm, and nothing turns NaN. No renderer: three.js objects work without one.
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { EnemySample, PlayerSample, Sample } from '../net/snapshots';
import { PLAYER_STATUS, statusCards, type OrbRow, type Report } from '../shared/protocol';
import { ENEMY_KINDS } from '../shared/rules';
import { GameplayLayer } from './GameplayLayer';

const R = 100;
const world = { radius: R, groundRadius: () => R };

function dirAt(i: number, spread: number): [number, number, number] {
  const v = new THREE.Vector3(Math.sin(i * 1.7) * spread, Math.cos(i * 2.3) * spread, 1).normalize();
  return [v.x, v.y, v.z];
}

function player(id: string, status: number): PlayerSample {
  const report: Report = [0, 0, R, 6, 0, 0, 0, 1, 1, 0, 0, 1];
  return { id, status, hp: 1, level: 3, pos: [0, 0, R], from: report, to: report, packFrom: [], packTo: [], alpha: 0 };
}

function sample(time: number, enemies: EnemySample[], players: PlayerSample[]): Sample {
  return { time, alpha: 0, players, enemies, shots: [] } as Sample;
}

function meshes(layer: GameplayLayer): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  layer.group.traverse((o) => out.push(o));
  return out;
}

function hasNaN(layer: GameplayLayer): boolean {
  for (const o of meshes(layer)) {
    if (!(o instanceof THREE.InstancedMesh)) continue;
    const a = o.instanceMatrix.array;
    for (let i = 0; i < o.count * 16; i++) if (!Number.isFinite(a[i])) return true;
  }
  return false;
}

describe('GameplayLayer', () => {
  it('draws each enemy row as an instance standing on the ground', () => {
    const layer = new GameplayLayer({ world });
    const enemies: EnemySample[] = [];
    for (let i = 0; i < 120; i++) enemies.push({ id: i + 1, kind: i % ENEMY_KINDS.length, dir: dirAt(i, 0.3), hp: 1, status: 0 });
    const players = [player('a', PLAYER_STATUS.alive)];
    for (let f = 0; f < 60; f++) layer.update(1 / 60, sample(f / 60, enemies, players), f / 60);
    const stats = layer.stats();
    expect(stats.enemies).toBe(120);
    expect(stats.drawCalls).toBeLessThanOrEqual(16);
    // Three instanced meshes, one per kind, sharing the 120.
    const kinds = meshes(layer).filter((o) => o.name.startsWith('enemies-')) as THREE.InstancedMesh[];
    expect(kinds.reduce((n, m) => n + m.count, 0)).toBe(120);
    // Every enemy sits on the 100 m sphere (its position a little above, within a few metres).
    const p = new THREE.Vector3();
    for (const e of enemies) {
      expect(layer.enemyPosition(e.id, p)).toBe(true);
      expect(p.length()).toBeGreaterThan(R - 0.01);
      expect(p.length()).toBeLessThan(R + 4);
      p.normalize();
      expect(p.dot(new THREE.Vector3(...e.dir))).toBeGreaterThan(0.999);
    }
    expect(hasNaN(layer)).toBe(false);
  });

  it('lets gone enemies die out and stops allocating once warm', () => {
    const layer = new GameplayLayer({ world });
    const players = [player('a', PLAYER_STATUS.alive)];
    let next = 1;
    let live: EnemySample[] = [];
    let t = 0;
    let warm = 0;
    for (let f = 0; f < 600; f++) {
      // Churn: a few die and a few spawn every frame, about 80 alive.
      live = live.filter((e) => (e.id * 7 + f) % 50 !== 0);
      while (live.length < 80) live.push({ id: next++, kind: next % 3, dir: dirAt(next, 0.4), hp: 0.5, status: 0 });
      t += 1 / 60;
      layer.update(1 / 60, sample(t, live, players), t);
      if (f === 300) warm = layer.enemies.pool.allocated;
    }
    // Live plus the dying ones' flourish; after the warm-up the pool reuses, it does not grow.
    expect(layer.enemies.pool.allocated).toBe(warm);
    expect(hasNaN(layer)).toBe(false);
    // All gone: after the death flourish nothing is left.
    for (let f = 0; f < 60; f++) {
      t += 1 / 60;
      layer.update(1 / 60, sample(t, [], players), t);
    }
    expect(layer.stats().enemies).toBe(0);
  });

  it('mirrors the orbs map and flies taken ones away', () => {
    const layer = new GameplayLayer({ world });
    const orbs = new Map<number, OrbRow>();
    for (let i = 0; i < 150; i++) {
      const d = dirAt(i + 300, 0.5);
      orbs.set(i + 1, [i + 1, d[0], d[1], d[2], 20 + (i % 15) * 20, 60, i % 5 === 0 ? 'b' : '', 30]);
    }
    const source = {
      you: 'a',
      orbs,
      fires: new Map(),
      players: new Map(),
      on: () => () => {},
    };
    layer.attach(source);
    const players = [player('a', PLAYER_STATUS.alive)];
    for (let f = 0; f < 30; f++) layer.update(1 / 60, sample(f / 60, [], players), f / 60);
    expect(layer.stats().orbs).toBe(150);
    // Taken: the session drops them from the map, then says `took`.
    const ids = [1, 2, 3, 4, 5];
    for (const id of ids) orbs.delete(id);
    layer.onTook({ t: 'took', ids, by: 'a', total: 0 } as never);
    layer.update(1 / 60, sample(0.6, [], players), 0.6);
    expect(layer.stats().orbs).toBe(150);
    for (let f = 0; f < 60; f++) layer.update(1 / 60, sample(1 + f / 60, [], players), 1 + f / 60);
    expect(layer.stats().orbs).toBe(145);
    expect(hasNaN(layer)).toBe(false);
  });

  it('reads shields and orbit boards from the player status', () => {
    const layer = new GameplayLayer({ world });
    const status = PLAYER_STATUS.alive | PLAYER_STATUS.shielded | statusCards(3, 2);
    for (let f = 0; f < 10; f++) layer.update(1 / 60, sample(f / 60, [], [player('a', status)]), f / 60);
    const s = layer.stats();
    expect(s.shields).toBe(1);
    expect(s.orbitBoards).toBe(3);
    expect(layer.players.orbitBoards('a')).toBe(3);
    // A stand-in (empty pack) is drawn for the bot-like player.
    expect(s.standIns).toBe(1);
  });

  it('keeps a shockwave and its aftershock alive for their look time, then frees them', () => {
    const layer = new GameplayLayer({ world });
    const players = [player('a', PLAYER_STATUS.alive)];
    layer.wave(new THREE.Vector3(0, 0, 1), 8, 40, false, 'plain');
    layer.wave(new THREE.Vector3(0, 0, 1), 5, 20, true, 'ice');
    layer.update(1 / 60, sample(0, [], players), 0);
    expect(layer.stats().waves).toBe(2);
    for (let f = 0; f < 90; f++) layer.update(1 / 60, sample(f / 60, [], players), f / 60);
    expect(layer.stats().waves).toBe(0);
  });

  it('shows skate juice: board events, and speed, carving and grinding off the motion alone', () => {
    const layer = new GameplayLayer({ world });
    const status = PLAYER_STATUS.alive;
    const at = (a: number, h = 0) => {
      const v = new THREE.Vector3(Math.sin(a), 0, Math.cos(a)).multiplyScalar(R + 0.3 + h);
      return [v.x, v.y, v.z] as [number, number, number];
    };
    // A skater going round at 12 m/s, then turning hard, then grinding.
    let a = 0;
    const p = player('a', status);
    const frame = (f: number, dt: number, grinding = false) => {
      p.pos = at(a);
      p.to[11] = grinding ? 4 : 1;
      layer.update(dt, sample(f * dt, [], [p]), f * dt);
    };
    for (let f = 0; f < 60; f++) {
      a += (12 / R) / 60;
      frame(f, 1 / 60);
    }
    expect(layer.stats().skateFx).toBeGreaterThan(0);
    expect(layer.stats().particles).toBeGreaterThan(0);
    layer.skate('a', 'land', null, 1);
    layer.skate('a', 'bail', null, 1);
    layer.boardEvent('a', { type: 'push', kick: true });
    layer.boardEvent('a', { type: 'flipLanded' });
    // An unknown player with no place: nothing (and no throw).
    layer.skate('nobody', 'slam');
    layer.skate('nobody', 'slam', new THREE.Vector3(0, 0, R));
    for (let f = 60; f < 90; f++) frame(f, 1 / 60, true);
    const s = layer.stats();
    expect(s.skateEvents).toBe(4);
    expect(s.skateFx).toBeGreaterThan(0);
    expect(hasNaN(layer)).toBe(false);
  });
});
