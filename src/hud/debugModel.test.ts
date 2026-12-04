import { describe, expect, it } from 'vitest';
import {
  changedCount,
  changedText,
  featurePage,
  featuresOf,
  featureSummaries,
  formatValue,
  ONLINE_WHY,
  RELOAD_HINT,
  rowLabel,
  rowOf,
  shortcutRows,
  sliderValue,
  TITLE_WHY,
  waitingForRestart,
  type DebugFeature,
  type DebugGroup,
  type DebugKnob,
  type DebugMode,
  type DebugSource,
} from './debugModel';

/** A registry in miniature, as `defineTuning` keeps one: knobs with their defaults, the live values beside them. */
function registry(withFeatures = true) {
  const group = (game: string, knobs: DebugKnob[]): DebugGroup => {
    const values: Record<string, unknown> = {};
    for (const k of knobs) if (k.type !== 'action') values[k.key] = k.value;
    return { game, knobs: knobs.map((k) => ({ ...k, atLoad: k.value })), values };
  };
  const slider = (key: string, label: string, max: number, step: number, value: number, unit: string, more = {}) =>
    ({ key, label, type: 'slider', min: 0, max, step, value, unit, ...more }) as DebugKnob;
  const wall = { category: 'Camera/Wall' };
  const street = group('street', [
    { key: 'on', label: 'Street camera', type: 'bool', value: true, category: 'Camera' },
    slider('gap', 'Wall: gap kept', 2, 0.05, 0.4, 'm', wall),
    slider('swing', 'Wall: swing at most', 150, 1, 108, '°', wall),
  ]);
  const enemies = { category: 'Round/Enemies', solo: true, hint: 'From the next wave' };
  const round = group('round', [
    slider('enemies', 'Enemies alive', 3, 0.25, 1, '×', enemies),
    { key: 'god', label: 'Invulnerable', type: 'bool', value: false, debug: true, solo: true },
    { key: 'wave', label: 'Wave now', type: 'action', debug: true, solo: true },
  ]);
  const options = [
    { value: 'auto', label: 'Auto' },
    { value: 'low', label: 'Low' },
  ];
  const quality = { key: 'quality', label: 'Render quality', type: 'choice', options, value: 'auto', reload: true };
  const display = group('display', [{ ...quality, type: 'choice', category: 'Display' }]);
  const groups = [street, round, display];
  const ref = (g: DebugGroup, key: string) => ({ group: g, knob: g.knobs.find((k) => k.key === key)! });
  const features: DebugFeature[] = [
    { name: 'Round', sections: [{ name: 'Enemies', rows: [ref(round, 'enemies')] }] },
    {
      name: 'Camera',
      sections: [
        { name: '', rows: [ref(street, 'on')] },
        { name: 'Wall', rows: [ref(street, 'gap'), ref(street, 'swing')] },
      ],
    },
    { name: 'Display', sections: [{ name: '', rows: [ref(display, 'quality')] }] },
  ];
  let mode: DebugMode = 'solo';
  const runs: string[] = [];
  const source: DebugSource = {
    groups: () => groups,
    features: () => (withFeatures ? features : null),
    shortcuts: () => groups.flatMap((g) => g.knobs.filter((k) => k.debug).map((knob) => ({ group: g, knob }))),
    value: (r) => r.group.values[r.knob.key],
    note: () => '',
    set: (r, v) => {
      (r.group.values as Record<string, unknown>)[r.knob.key] = v;
    },
    run: (r) => void runs.push(r.knob.key),
    reset: () => {},
    changes: () => '{}',
    kept: () => true,
    restart: () => {},
    mode: () => mode,
    subscribe: () => () => {},
  };
  return { source, ref, street, round, display, runs, setMode: (m: DebugMode) => (mode = m) };
}

describe('the debug menu model', () => {
  it('shows a value with its unit, on its step', () => {
    const slider = (unit: string, step: number): DebugKnob => ({ key: 'k', label: 'K', type: 'slider', unit, step });
    expect(formatValue(slider('m', 0.05), 0.4)).toBe('0.40 m');
    expect(formatValue(slider('°', 1), 108)).toBe('108°');
    expect(formatValue(slider('×', 0.05), 1.5)).toBe('×1.50');
    expect(formatValue(slider('m/s', 0.5), 6)).toBe('6.0 m/s');
    expect(formatValue(slider('', 0.1), 0.5)).toBe('0.5');
    // A default no stop of the slider lands on (the sun's 57.4°) keeps two more places.
    expect(formatValue(slider('°', 1), 57.4321)).toBe('57.43°');
    expect(formatValue({ key: 'b', label: 'B', type: 'bool' }, true)).toBe('On');
    expect(formatValue({ key: 'b', label: 'B', type: 'bool' }, false)).toBe('Off');
    const { display } = registry();
    expect(formatValue(display.knobs[0], 'low')).toBe('Low');
  });

  it('builds a feature page from the registry: sections, labels less their section, hints, what changed', () => {
    const { source, street, ref } = registry();
    const page = featurePage(source, 'Camera')!;
    expect(page.map((s) => s.name)).toEqual(['', 'Wall']);
    expect(page[1].rows.map((r) => [r.label, r.text, r.changed])).toEqual([
      ['Gap kept', '0.40 m', false],
      ['Swing at most', '108°', false],
    ]);
    expect(page[1].rows[0].id).toBe('street.gap');
    expect(rowLabel('Hard floor (anti-clip)', 'Hard floor')).toBe('Hard floor (anti-clip)');
    source.set(ref(street, 'gap'), 0.8);
    expect(featurePage(source, 'Camera')![1].rows[0]).toMatchObject({ text: '0.80 m', changed: true });
    expect(changedCount(source)).toBe(1);
    expect(featureSummaries(source).map((f) => [f.name, f.knobs, f.changed])).toEqual([
      ['Round', 1, 0],
      ['Camera', 3, 1],
      ['Display', 1, 0],
    ]);
    expect(featurePage(source, 'Round')![0].rows[0].hint).toBe('From the next wave');
    expect(featurePage(source, 'Nowhere')).toBeNull();
  });

  it('counts no shortcut as a change', () => {
    const { source, round, ref } = registry();
    source.set(ref(round, 'god'), true);
    expect(changedCount(source)).toBe(0);
    expect(shortcutRows(source).map((r) => [r.label, r.text, r.changed])).toEqual([
      ['Invulnerable', 'On', false],
      ['Wave now', '', false],
    ]);
  });

  it('disables the solo-only knobs online, and the round shortcuts on the title, saying why', () => {
    const { source, setMode } = registry();
    const round = () => featurePage(source, 'Round')![0].rows[0];
    const camera = () => featurePage(source, 'Camera')![1].rows[0];
    expect([round().enabled, camera().enabled]).toEqual([true, true]);
    expect(shortcutRows(source).every((r) => r.enabled)).toBe(true);

    setMode('online');
    expect(round()).toMatchObject({ enabled: false, why: ONLINE_WHY });
    expect(camera()).toMatchObject({ enabled: true, why: '' });
    expect(shortcutRows(source).map((r) => r.why)).toEqual([ONLINE_WHY, ONLINE_WHY]);
    expect(featureSummaries(source).map((f) => f.why)).toEqual([ONLINE_WHY, '', '']);

    // On the title the round's knobs wait for the next solo round; its shortcuts have nothing to act on.
    setMode('title');
    expect(round().enabled).toBe(true);
    expect(shortcutRows(source).map((r) => [r.label, r.enabled, r.why])).toEqual([
      ['Invulnerable', true, ''],
      ['Wave now', false, TITLE_WHY],
    ]);
  });

  it('lists one feature per group when no knob has a category, shortcuts left out', () => {
    const { source } = registry(false);
    expect(featuresOf(source).map((f) => [f.name, f.sections[0].rows.map((r) => r.knob.key)])).toEqual([
      ['street', ['on', 'gap', 'swing']],
      ['round', ['enemies']],
      ['display', ['quality']],
    ]);
  });

  it('snaps a slider to its step, inside its range', () => {
    const knob: DebugKnob = { key: 'k', label: 'K', type: 'slider', min: 0, max: 2, step: 0.05 };
    expect(sliderValue(knob, 0.351)).toBe(0.35);
    expect(sliderValue(knob, 0.1 + 0.2)).toBe(0.3);
    expect(sliderValue(knob, 7)).toBe(2);
    expect(sliderValue(knob, -1)).toBe(0);
    expect(sliderValue({ ...knob, min: 0.5, max: 20, step: 0.5 }, 3.2)).toBe(3);
  });

  it('offers a restart once a reload knob changed, and says when it acts', () => {
    const { source, display, ref } = registry();
    const quality = ref(display, 'quality');
    expect(rowOf(source, quality).hint).toBe(RELOAD_HINT);
    expect(waitingForRestart(source)).toEqual([]);
    source.set(quality, 'low');
    expect(waitingForRestart(source)).toEqual(['Render quality']);
    source.set(quality, 'auto');
    expect(waitingForRestart(source)).toEqual([]);
  });

  it('words the count', () => {
    expect([changedText(0), changedText(1), changedText(4)]).toEqual(['Nothing changed', '1 changed', '4 changed']);
  });
});
