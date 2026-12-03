import { describe, expect, it } from 'vitest';
import {
  PLAYER_STATUS,
  PROTOCOL_VERSION,
  cleanName,
  parseClientMessage,
  statusCards,
  statusOrbitBoards,
  statusSparkler,
  type Report,
} from './protocol';
import { cardById } from './rules';

const report = (): Report => [10, 80, 3, 5.5, 0, 0, 0, 1, 1, -80, 2, 1];

describe('parseClientMessage', () => {
  it('accepts every good message, as objects or JSON text', () => {
    const good = [
      { t: 'hello', v: PROTOCOL_VERSION, name: 'Bear' },
      { t: 's', d: report(), b: [1, 2.5, 'x', [0, 'ollie'], { a: 1 }, null, true] },
      { t: 'combo', k: [['kickflip', 180, 0, 0], ['50-50', 0, 1.2, 0]] },
      { t: 'bail', water: true },
      { t: 'bail' },
      { t: 'pick', n: 3, card: 2 },
      { t: 'ping', n: 12.5 },
    ];
    for (const m of good) {
      expect(parseClientMessage(m)).not.toBeNull();
      expect(parseClientMessage(JSON.stringify(m))).not.toBeNull();
    }
    expect(parseClientMessage({ t: 'bail' })).toEqual({ t: 'bail', water: false });
  });

  it('cleans names', () => {
    expect(cleanName('  Bear\u0000\u202e  ')).toBe('Bear');
    expect(cleanName('')).toBe('Skater');
    expect(cleanName('x'.repeat(50)).length).toBe(20);
    expect(parseClientMessage({ t: 'hello', v: 1, name: '\u0007' })).toEqual({ t: 'hello', v: 1, name: 'Skater' });
  });

  it('rejects malformed input', () => {
    const d = report();
    const nan = [...d];
    nan[0] = NaN;
    const inf = [...d];
    inf[3] = Infinity;
    const badQ = [...d];
    badQ[7] = 5;
    const far = [...d];
    far[0] = 1e9;
    const fast = [...d];
    fast[3] = 1000;
    const flags = [...d];
    flags[11] = 1.5;
    const deep = [[[[[1]]]]];
    const bad: unknown[] = [
      null,
      42,
      'not json',
      '{"t":"hello"',
      [],
      {},
      { t: 'nope' },
      { t: 'hello', v: '1', name: 'x' },
      { t: 'hello', v: 1 },
      { t: 'hello', v: 1, name: 'x'.repeat(500) },
      { t: 's', d: d.slice(0, 11), b: [] },
      { t: 's', d: nan, b: [] },
      { t: 's', d: inf, b: [] },
      { t: 's', d: badQ, b: [] },
      { t: 's', d: far, b: [] },
      { t: 's', d: fast, b: [] },
      { t: 's', d: flags, b: [] },
      { t: 's', d, b: 'pack' },
      { t: 's', d, b: deep },
      { t: 's', d, b: ['x'.repeat(100)] },
      { t: 's', d, b: Array.from({ length: 65 }, () => 0) },
      { t: 's', d, b: [NaN] },
      { t: 's', d, b: [() => 1] },
      { t: 's', d: d.map(String), b: [] },
      { t: 'combo', k: [] },
      { t: 'combo', k: 'kickflip' },
      { t: 'combo', k: [['kickflip', -1, 0, 0]] },
      { t: 'combo', k: [['kickflip', 0, 0]] },
      { t: 'combo', k: [['', 0, 0, 0]] },
      { t: 'combo', k: [[7, 0, 0, 0]] },
      { t: 'combo', k: [['kickflip', NaN, 0, 0]] },
      { t: 'combo', k: Array.from({ length: 41 }, () => ['Ollie', 0, 0, 0]) },
      { t: 'bail', water: 'yes' },
      { t: 'pick', n: 1, card: 3 },
      { t: 'pick', n: -1, card: 0 },
      { t: 'pick', n: 1.5, card: 0 },
      { t: 'ping' },
      { t: 'ping', n: 'x' },
      'x'.repeat(10000),
    ];
    for (const m of bad) expect(parseClientMessage(m), JSON.stringify(m)?.slice(0, 80)).toBeNull();
  });

  it('copies what it accepts, so later changes to the input do not reach the room', () => {
    const d = report();
    const m = parseClientMessage({ t: 's', d, b: [] });
    d[0] = 999;
    expect(m && m.t === 's' && m.d[0]).toBe(10);
  });
});

describe('player status', () => {
  it('carries orbit boards and sparkler rails next to its flags', () => {
    const flags = PLAYER_STATUS.alive | PLAYER_STATUS.mercy;
    for (let orbit = 0; orbit <= 7; orbit++) {
      for (let sparkler = 0; sparkler <= 3; sparkler++) {
        const status = flags | statusCards(orbit, sparkler);
        expect(statusOrbitBoards(status)).toBe(orbit);
        expect(statusSparkler(status)).toBe(sparkler);
        expect(status & 15).toBe(flags);
      }
    }
    // Out of range is clamped, never spilled into the neighbouring bits.
    expect(statusOrbitBoards(statusCards(9, 0))).toBe(7);
    expect(statusSparkler(statusCards(9, 0))).toBe(0);
    expect(statusOrbitBoards(statusCards(0, 9))).toBe(0);
    expect(statusSparkler(statusCards(0, 9))).toBe(3);
    expect(statusCards(-1, -1)).toBe(0);
    // Every level the cards reach fits.
    expect(cardById('w-orbit')!.maxLevel).toBeLessThanOrEqual(7);
    expect(cardById('a-sparkler')!.maxLevel).toBeLessThanOrEqual(3);
  });
});
