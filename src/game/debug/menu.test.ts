import { debugShortcuts, tuningFeatures, tuningGroups } from '@engine/debug/tuning.js';
import { describe, expect, it } from 'vitest';
import {
  changedCount,
  featurePage,
  ONLINE_WHY,
  shortcutRows,
  TITLE_WHY,
  type DebugGroup,
  type DebugMode,
  type DebugRef,
} from '../../hud/debugModel';
import * as rules from '../../shared/rules';
import { applyBoardStats, boardTuningNow, NEUTRAL_BOARD_STATS } from '../skater/boardStats';
import { LOOK, SOLO, STREET } from '../tuning';
import { boardSection, createDebugSource, FEATURES } from './menu';

let mode: DebugMode = 'solo';
const source = createDebugSource(() => mode);
const groups = () => tuningGroups() as DebugGroup[];
const ref = (game: string, key: string): DebugRef => {
  const group = groups().find((g) => g.game === game)!;
  return { group, knob: group.knobs.find((k) => k.key === key)! };
};
/** The board's top speed as it drives now (the cards' factor on it). */
const topSpeed = () => boardTuningNow()['DRIVE.topSpeed'];
/** Every plain number, list and table of the rule book, as text. */
const ruleBook = () => JSON.stringify(Object.entries(rules).filter(([, v]) => typeof v !== 'function'));

describe("the debug menu's registry", () => {
  it('gives every board knob a place: its group the feature, the start of its label the section', () => {
    for (const g of groups()) {
      for (const k of g.knobs) if (!k.debug) expect(k.category, `${g.game}.${k.key}`).toBeTruthy();
    }
    const features = tuningFeatures() as { name: string; sections: { name: string }[] }[];
    expect(features.map((f) => f.name)).toEqual(FEATURES);
    const sections = (name: string) => features.find((f) => f.name === name)!.sections.map((s) => s.name);
    expect(sections('Camera').slice(0, 2)).toEqual(['Lens', 'Street camera']);
    expect(sections('Round')).toEqual(['Enemies', 'Rewards']);
    expect(sections('Look')).toEqual(['Sky', 'Light']);
    expect(sections('Display')).toEqual(['']);
    // A label without a section of its own: under the section it starts with, else at the top, with no heading.
    expect(ref('skate-drive', 'hardFloor').knob.category).toBe('Drive/Hard floor');
    expect(sections('Push')[0]).toBe('');
    expect(boardSection('Hover: ride height', ['Hover'])).toBe('Hover');
    expect(boardSection('Hard floor (anti-clip)', ['Hard', 'Hard floor'])).toBe('Hard floor');
    expect(boardSection('Flip tricks from stick motions', ['Flip'])).toBe('Flip');
    expect(boardSection('Flipper', ['Flip'])).toBe('');
    expect(boardSection('Master volume', ['Roll', 'Push'])).toBe('');
  });

  it("has the game's own 20 to 35 knobs and 5 to 8 shortcuts, which are the round's", () => {
    const own = groups().filter((g) => g.game.startsWith('shred-'));
    const knobs = own.flatMap((g) => g.knobs.filter((k) => !k.debug));
    expect(knobs.length).toBeGreaterThanOrEqual(20);
    expect(knobs.length).toBeLessThanOrEqual(35);
    const shortcuts = debugShortcuts() as DebugRef[];
    expect(shortcuts.length).toBeGreaterThanOrEqual(5);
    expect(shortcuts.length).toBeLessThanOrEqual(8);
    expect(shortcuts.every((s) => s.knob.solo)).toBe(true);
  });

  it('shows the round disabled online, with why, and everything else as it is', () => {
    const disabled = () => featurePage(source, 'Round')!.flatMap((s) => s.rows).filter((r) => !r.enabled);
    mode = 'solo';
    expect(disabled()).toEqual([]);
    mode = 'online';
    expect(disabled().map((r) => r.why)).toEqual(Array(5).fill(ONLINE_WHY));
    expect(featurePage(source, 'Look')!.flatMap((s) => s.rows).every((r) => r.enabled)).toBe(true);
    expect(shortcutRows(source).every((r) => !r.enabled && r.why === ONLINE_WHY)).toBe(true);
    mode = 'title';
    expect(disabled()).toEqual([]);
    expect(shortcutRows(source).filter((r) => !r.enabled).every((r) => r.why === TITLE_WHY)).toBe(true);
    expect(shortcutRows(source).find((r) => r.label === 'Invulnerable')!.enabled).toBe(true);
    mode = 'solo';
  });

  it("shows, sets, copies and resets a board number without the cards' factor on it", async () => {
    const top = ref('skate-drive', 'topSpeed');
    const base = top.knob.value as number;
    applyBoardStats({ ...NEUTRAL_BOARD_STATS, topSpeed: 1.3 });
    expect(topSpeed()).toBeCloseTo(base * 1.3, 10);
    expect(source.value(top)).toBe(base);
    expect(source.note(top)).toBe('×1.30 from your cards now');
    expect(changedCount(source)).toBe(0);

    let told = 0;
    let seen: unknown = null;
    const stop = source.subscribe(() => {
      told++;
      seen = source.value(top);
    });
    source.set(top, base + 1);
    source.set(top, base + 2);
    expect(told).toBe(0);
    await Promise.resolve();
    // Told once, after the change: the number as tuned, the card's factor back on the board.
    expect([told, seen]).toEqual([1, base + 2]);
    expect(topSpeed()).toBeCloseTo((base + 2) * 1.3, 10);
    expect(JSON.parse(source.changes())).toEqual({ 'skate-drive': { topSpeed: base + 2 } });
    expect(changedCount(source)).toBe(1);

    source.reset();
    await Promise.resolve();
    expect(source.value(top)).toBe(base);
    expect(topSpeed()).toBeCloseTo(base * 1.3, 10);
    applyBoardStats(NEUTRAL_BOARD_STATS);
    expect(topSpeed()).toBe(base);
    stop();
  });

  it("never touches the rule book, and Reset all brings every knob back to the game's numbers", () => {
    const book = ruleBook();
    const extremes: [string, string, unknown][] = [
      ['shred-solo', 'enemies', 3],
      ['shred-solo', 'enemySpeed', 3],
      ['shred-solo', 'enemyDamage', 5],
      ['shred-solo', 'gain', 10],
      ['shred-solo', 'magnet', 20],
      ['shred-solo', 'invulnerable', true],
      ['shred-look', 'exposure', 3],
      ['shred-street', 'on', false],
    ];
    for (const [game, key, v] of extremes) source.set(ref(game, key), v);
    expect([SOLO.enemies, SOLO.gain, SOLO.invulnerable, LOOK.exposure, STREET.on]).toEqual([3, 10, true, 3, false]);
    expect(ruleBook()).toBe(book);

    source.reset();
    expect(changedCount(source)).toBe(0);
    expect([SOLO.enemies, SOLO.enemySpeed, SOLO.enemyDamage, SOLO.gain, SOLO.magnet]).toEqual([1, 1, 1, 1, 1]);
    expect([LOOK.exposure, STREET.on]).toEqual([1, true]);
    // A shortcut is not tuning: Reset all leaves it as it is.
    expect(SOLO.invulnerable).toBe(true);
    source.set(ref('shred-solo', 'invulnerable'), false);
    expect(ruleBook()).toBe(book);
  });
});
