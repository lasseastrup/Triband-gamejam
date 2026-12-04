import { describe, expect, it } from 'vitest';
import { scoreCombo, STARTING_TRICKS, type ComboTrick } from '../shared/rules';
import { gestureText, GESTURES, trickRows, unlockedBy } from './catalog';
import { CHAR_EM, ComboModel, fitNewest, gradeOf, GRADES, GRIND_WARNING_SECONDS, HOLD, type ComboInput } from './comboModel';
import { countdownNumber, formatClock, formatCompact, formatMult, formatPoints, ordinal, shortName } from './format';
import { OfferModel } from './offerModel';
import { KeyedPool, RingPool } from './pool';
import { firstSteps, TitleHelpModel } from './widgets/Menus';
import { MAX_ROLLOVERS, XpModel } from './xpModel';

const tr = (id: string, spin = 0, seconds = 0, metres = 0): ComboTrick => ({ id, spin, seconds, metres });
const input = (tricks: ComboTrick[], linkLeft: number | null = 1.6, growth = 1): ComboInput => ({
  tricks,
  score: scoreCombo(tricks, growth),
  linkLeft,
  linkFull: 1.6,
});

describe('format', () => {
  it('groups points and keeps millions readable', () => {
    expect(formatPoints(0)).toBe('0');
    expect(formatPoints(999)).toBe('999');
    expect(formatPoints(1234)).toBe('1,234');
    expect(formatPoints(1234567.4)).toBe('1,234,567');
    expect(formatPoints(-1500)).toBe('-1,500');
    expect(formatPoints(NaN)).toBe('0');
  });

  it('compacts big numbers, rounding down', () => {
    expect(formatCompact(9999)).toBe('9,999');
    expect(formatCompact(12345)).toBe('12.3K');
    expect(formatCompact(123456)).toBe('123K');
    expect(formatCompact(1239999)).toBe('1.23M');
    expect(formatCompact(45_600_000)).toBe('45.6M');
    expect(formatCompact(2_500_000_000)).toBe('2.5B');
  });

  it('formats the clock with tenths at the end', () => {
    expect(formatClock(300)).toBe('5:00');
    expect(formatClock(299.01)).toBe('5:00');
    expect(formatClock(61)).toBe('1:01');
    expect(formatClock(10)).toBe('0:10');
    expect(formatClock(9.41)).toBe('9.5');
    expect(formatClock(0.04)).toBe('0.1');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(-3)).toBe('0:00');
    expect(formatClock(Infinity)).toBe('0:00');
    expect(countdownNumber(2.2)).toBe(3);
    expect(countdownNumber(3)).toBe(3);
    expect(countdownNumber(0)).toBe(0);
  });

  it('writes places as ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(
      ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th'],
    );
  });

  it('formats the multiplier', () => {
    expect(formatMult(3)).toBe('×3');
    expect(formatMult(3.5)).toBe('×3.5');
    expect(formatMult(2.25)).toBe('×2.25');
    expect(formatMult(0)).toBe('×1');
  });

  it('cuts names by what a reader sees as characters', () => {
    expect(shortName('Ada', 12)).toBe('Ada');
    expect(shortName('  ', 12)).toBe('Skater');
    expect(shortName('ABCDEFGHIJKLMNOPQRST', 12)).toBe('ABCDEFGHIJK…');
    // A family emoji is one character, not seven code points.
    const fam = '👨‍👩‍👧‍👦';
    expect(shortName(fam.repeat(5), 3)).toBe(`${fam}${fam}…`);
    expect(shortName('<b>x</b>', 20)).toBe('<b>x</b>');
  });
});

describe('catalog', () => {
  it('has a gesture for every flip and help rows for every trick', () => {
    expect(gestureText(GESTURES.treflip)).toBe('↓←↑');
    expect(gestureText(GESTURES.doubleKick)).toBe('←·←');
    const rows = trickRows(null);
    for (const r of rows) {
      expect(r.gesture !== null || r.how !== null).toBe(true);
      if (['flip', 'varial', 'big'].includes(r.def.family)) expect(r.gesture).not.toBeNull();
    }
    expect(rows.filter((r) => r.unlocked).map((r) => r.def.id).sort()).toEqual([...STARTING_TRICKS].sort());
    expect(rows.find((r) => r.def.id === 'heelflip')?.card).toBe('Heelflip');
  });

  it('marks unlocked tricks from the stats', () => {
    const rows = trickRows([...STARTING_TRICKS, 'heelflip']);
    expect(rows.find((r) => r.def.id === 'heelflip')?.unlocked).toBe(true);
    expect(rows.find((r) => r.def.id === 'laser')?.unlocked).toBe(false);
    expect(unlockedBy('t-varials')).toEqual(['Varial Kickflip', 'Varial Heelflip']);
    expect(unlockedBy('s-hp')).toEqual([]);
  });
});

describe('combo model', () => {
  it('builds the string as tricks land, with spins read as skating games read them', () => {
    const m = new ComboModel();
    expect(m.set(input([tr('kickflip', 360)]))).toEqual(['start']);
    expect(m.view().pieces.map((p) => p.label)).toEqual(['360 Kickflip']);
    const ev = m.set(input([tr('kickflip', 360), tr('50-50', 0, 0.4)]));
    expect(ev).toEqual(['trick', 'mult']);
    const v = m.view();
    expect(v.phase).toBe('live');
    expect(v.pieces.map((p) => p.label)).toEqual(['360 Kickflip', '50-50']);
    expect(v.multiplier).toBe(2);
    expect(v.total).toBe(scoreCombo([tr('kickflip', 360), tr('50-50', 0, 0.4)], 1).total);
  });

  it('marks decayed repeats with their share', () => {
    const m = new ComboModel();
    m.set(input([tr('kickflip'), tr('kickflip'), tr('kickflip')]));
    const p = m.view().pieces;
    expect(p.map((x) => x.decayed)).toEqual([false, true, true]);
    expect(p[1].share).toBeCloseTo(0.75);
    expect(p[2].share).toBeCloseTo(0.5625);
  });

  it('ticks a grind while it lasts and stops when the link window starts', () => {
    const m = new ComboModel();
    m.set(input([tr('Ollie'), tr('Smith', 0, 0.5)], null));
    let last = m.view().pieces.at(-1)!;
    expect(last.live).toBe(true);
    const v0 = m.view().version;
    m.set(input([tr('Ollie'), tr('Smith', 0, 1.5)], null));
    last = m.view().pieces.at(-1)!;
    expect(last.seconds).toBe(1.5);
    expect(last.points).toBeCloseTo(225 + 120 * 1.5);
    // The string itself did not change: the DOM is not rebuilt for a ticking grind.
    expect(m.view().version).toBe(v0);
    expect(m.view().link).toBeNull();
    m.set(input([tr('Ollie'), tr('Smith', 0, 1.6)], 1.6));
    expect(m.view().pieces.at(-1)!.live).toBe(false);
    expect(m.view().link).toBe(1);
  });

  it('makes the link window urgent in its last third', () => {
    const m = new ComboModel();
    m.set(input([tr('Ollie')], 1.0));
    expect(m.view().urgent).toBe(false);
    m.set(input([tr('Ollie')], 0.5));
    expect(m.view().link).toBeCloseTo(0.3125);
    expect(m.view().urgent).toBe(true);
  });

  it('warns of a grind about to end in its last GRIND_WARNING_SECONDS: the link bar drains to the pop, urgent', () => {
    const m = new ComboModel();
    const grind = (seconds: number, grindLeft: number | null) => m.set({ ...input([tr('Ollie'), tr('50-50', 0, seconds)], null), grindLeft });
    grind(9, 3);
    expect(m.view().link).toBeNull();
    expect(m.view().urgent).toBe(false);
    grind(10.5, 1.5);
    expect(m.view().pieces.at(-1)!.live).toBe(true);
    expect(m.view().link).toBeCloseTo(1.5 / GRIND_WARNING_SECONDS);
    expect(m.view().urgent).toBe(true);
    // Off the line, landed: the link window as after any grind.
    m.set({ ...input([tr('Ollie'), tr('50-50', 0, 12)], 1.6), grindLeft: null });
    expect(m.view().link).toBe(1);
    expect(m.view().urgent).toBe(false);
  });

  it('keeps the newest tricks when the string gets long, and shrinks the type first', () => {
    const m = new ComboModel();
    m.setRoom(600, 40);
    const tricks: ComboTrick[] = [];
    const sizes: string[] = [];
    for (let i = 0; i < 14; i++) {
      tricks.push(tr(i % 2 ? 'Boardslide' : 'kickflip', i % 2 ? 0 : 360, i % 2 ? 0.5 : 0));
      m.set(input(tricks));
      sizes.push(m.view().size);
    }
    expect(sizes[0]).toBe('l');
    expect(sizes).toContain('m');
    expect(sizes.at(-1)).toBe('s');
    const v = m.view();
    expect(v.hidden).toBeGreaterThan(0);
    expect(v.pieces.length + v.hidden).toBe(14);
    expect(v.pieces.at(-1)!.label).toBe('Boardslide');
    // What is shown fits the budget of the small size.
    const shown = v.pieces.map((p) => p.label).join(' + ').length + 5;
    expect(shown).toBeLessThanOrEqual(Math.floor(600 / (40 * 0.66 * CHAR_EM)));
  });

  it('always shows the newest trick, however narrow', () => {
    expect(fitNewest(['A long trick name here'], 3)).toEqual({ keep: 1 });
    expect(fitNewest(['a', 'b', 'c'], 100)).toEqual({ keep: 3 });
    expect(fitNewest([], 100)).toEqual({ keep: 0 });
    expect(fitNewest(['aaaa', 'bbbb', 'cccc'], 16)).toEqual({ keep: 2 });
    expect(fitNewest(['aaaa', 'bbbb', 'cccc'], 18)).toEqual({ keep: 3 });
  });

  it('banks with a grade by size and marks a new best', () => {
    expect(gradeOf(100)).toBeNull();
    expect(gradeOf(150)?.word).toBe('NICE');
    expect(gradeOf(1500)?.word).toBe('SICK!');
    expect(gradeOf(9_999_999)?.word).toBe(GRADES[0].word);
    const m = new ComboModel();
    m.setBest(1000);
    m.set(input([tr('kickflip'), tr('kickflip', 360), tr('Smith', 0, 2)]));
    expect(m.bank(2400)).toEqual(['bank']);
    let v = m.view();
    expect(v.phase).toBe('banked');
    expect(v.total).toBe(2400);
    expect(v.grade?.word).toBe('SICK!');
    expect(v.best).toBe(true);
    expect(v.link).toBeNull();
    // The banked display holds, then clears.
    expect(m.step(HOLD.bank)).toEqual([]);
    expect(m.step(1)).toEqual(['clear']);
    expect(m.view().phase).toBe('idle');
    // The next bank under the best is not a best.
    m.set(input([tr('Ollie')]));
    m.bank(600);
    v = m.view();
    expect(v.best).toBe(false);
    expect(v.grade?.word).toBe('SWEET!');
  });

  it('bails: the points are gone and the display clears', () => {
    const m = new ComboModel();
    m.set(input([tr('kickflip'), tr('shoveit')]));
    expect(m.bail()).toEqual(['bail']);
    expect(m.view().phase).toBe('bailed');
    expect(m.view().grade).toBeNull();
    m.step(HOLD.bail + 0.01);
    expect(m.view().phase).toBe('idle');
    // A bail with nothing going is nothing.
    expect(m.bail()).toEqual([]);
  });

  it('ignores the old combo arriving again just after it ended, but takes a new one', () => {
    const m = new ComboModel();
    const old = [tr('kickflip'), tr('Ollie')];
    m.set(input(old));
    m.bank();
    expect(m.set(input(old))).toEqual([]);
    expect(m.view().phase).toBe('banked');
    expect(m.set(input([tr('heelflip')]))).toEqual(['start']);
    expect(m.view().phase).toBe('live');
    expect(m.view().pieces.map((p) => p.label)).toEqual(['Heelflip']);
  });

  it('clears quietly when the combo goes away without an event', () => {
    const m = new ComboModel();
    m.set(input([tr('Ollie')]));
    expect(m.set(null)).toEqual(['clear']);
    expect(m.set(null)).toEqual([]);
    expect(m.view().phase).toBe('idle');
  });

  it('banks even when it never saw the tricks', () => {
    const m = new ComboModel();
    m.bank(5000);
    expect(m.view().phase).toBe('banked');
    expect(m.view().grade?.word).toBe('GNARLY!');
  });
});

describe('xp model', () => {
  it('fills smoothly within a level', () => {
    const x = new XpModel();
    x.set(1, 0, 650);
    x.set(1, 325, 650);
    let f = x.step(0.05);
    expect(f.fill).toBeGreaterThan(0);
    expect(f.fill).toBeLessThan(0.5);
    for (let i = 0; i < 60; i++) f = x.step(1 / 60);
    expect(f.fill).toBeCloseTo(0.5, 2);
    expect(f.levelUps).toBe(0);
  });

  it('rolls over once per level, three levels at once included, and ends at the right fill', () => {
    const x = new XpModel();
    x.set(2, 100, 900);
    x.set(5, 300, 1650);
    let ups = 0;
    let t = 0;
    let f = x.step(0);
    const levels: number[] = [];
    while (t < 3) {
      f = x.step(1 / 60);
      ups += f.levelUps;
      levels.push(f.level);
      t += 1 / 60;
    }
    expect(ups).toBe(3);
    expect(f.level).toBe(5);
    expect(f.fill).toBeCloseTo(300 / 1650, 2);
    // Never skipped a level or went backwards.
    for (let i = 1; i < levels.length; i++) expect(levels[i] - levels[i - 1]).toBeGreaterThanOrEqual(0);
    // A three-level jump takes well under two seconds.
    const y = new XpModel();
    y.set(2, 0, 900);
    y.set(5, 0, 1650);
    let s = 0;
    while (y.pending > 0 && s < 5) {
      y.step(1 / 60);
      s += 1 / 60;
    }
    expect(s).toBeLessThan(1.5);
  });

  it('handles a huge frame and a new round', () => {
    const x = new XpModel();
    x.set(1, 0, 650);
    x.set(10, 50, 2900);
    const f = x.step(10);
    expect(f.level).toBe(10);
    // Only the last few rollovers are animated.
    expect(f.levelUps).toBe(MAX_ROLLOVERS);
    x.set(1, 0, 650);
    expect(x.step(0.016)).toMatchObject({ level: 1, fill: 0 });
  });
});

describe('offer model', () => {
  const msg = { t: 'offer' as const, n: 7, cards: [['s-hp', 2], ['t-heelflip', 1], ['b-fire', 1]] as Array<[string, number]>, until: 106 };

  it('takes a card directly with menu1..3', () => {
    const o = new OfferModel();
    o.open(msg, 100);
    expect(o.state).toBe('open');
    expect(o.action('menu2')).toEqual({ index: 1, n: 7, by: 'player' });
    expect(o.state).toBe('taken');
    // Once taken, nothing else picks.
    expect(o.action('menu3')).toBeNull();
    expect(o.click(0)).toBeNull();
    expect(o.tick(200)).toBeNull();
  });

  it('moves the selection with left and right, wrapping, and confirms it', () => {
    const o = new OfferModel();
    o.open(msg, 100);
    expect(o.selected).toBe(0);
    o.action('menuLeft');
    expect(o.selected).toBe(2);
    o.action('menuRight');
    o.action('menuRight');
    expect(o.selected).toBe(1);
    expect(o.action('confirm')).toEqual({ index: 1, n: 7, by: 'player' });
  });

  it('times out on the first card at `until`', () => {
    const o = new OfferModel();
    o.open(msg, 100);
    expect(o.fraction(100)).toBe(1);
    expect(o.fraction(103)).toBeCloseTo(0.5);
    expect(o.left(104.5)).toBeCloseTo(1.5);
    o.action('menuRight');
    expect(o.tick(105.9)).toBeNull();
    expect(o.tick(106)).toEqual({ index: 0, n: 7, by: 'timeout' });
  });

  it('follows what the room says was picked, and a late resend has less time', () => {
    const o = new OfferModel();
    o.open(msg, 100);
    o.action('menu1');
    expect(o.confirm('b-fire')).toEqual({ index: 2, n: 7, by: 'room' });
    expect(o.confirm('nope')).toBeNull();
    o.open({ ...msg, n: 8 }, 104);
    expect(o.state).toBe('open');
    expect(o.fraction(105)).toBeCloseTo(0.5);
    expect(o.click(5)).toBeNull();
    expect(o.click(2)).toEqual({ index: 2, n: 8, by: 'player' });
  });
});

describe('pools', () => {
  it('reuses the oldest number when every one is busy', () => {
    const p = new RingPool(3, (i) => ({ i }));
    const a = p.take(0);
    const b = p.take(1);
    const c = p.take(2);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(p.take(3)).toBe(a);
    expect(p.busyCount).toBe(3);
    expect(p.expire(2.5, 1)).toEqual([b]);
    expect(p.take(4)).toBe(b);
  });

  it('keeps one tag per key, hides the untouched and reuses them', () => {
    const hidden: number[] = [];
    let made = 0;
    const p = new KeyedPool(() => ({ n: made++ }), (x) => hidden.push(x.n));
    for (let i = 0; i < 16; i++) p.touch(`p${i}`);
    expect(p.sweep()).toBe(0);
    expect(p.size).toBe(16);
    // Next frame only half are on screen.
    for (let i = 0; i < 8; i++) expect(p.touch(`p${i}`).fresh).toBe(false);
    expect(p.sweep()).toBe(8);
    expect(hidden.length).toBe(8);
    // New skaters reuse the hidden nodes: nothing more is created.
    for (let i = 0; i < 8; i++) p.touch(`p${i}`);
    for (let i = 0; i < 8; i++) expect(p.touch(`q${i}`).fresh).toBe(true);
    p.sweep();
    expect(p.created).toBe(16);
    p.clear();
    expect(p.size).toBe(0);
  });
});

describe('title: How to play', () => {
  it('is closed at first; its button opens and closes it', () => {
    const m = new TitleHelpModel();
    expect(m.open).toBe(false);
    expect(m.press('button')).toBe(true);
    expect(m.open).toBe(true);
    expect(m.press('button')).toBe(true);
    expect(m.open).toBe(false);
  });

  it('closes by its close button, Esc and a press outside it; a press inside keeps it open', () => {
    for (const how of ['close', 'escape', 'outside'] as const) {
      const m = new TitleHelpModel();
      m.press('button');
      expect(m.press('inside')).toBe(false);
      expect(m.open).toBe(true);
      expect(m.press(how)).toBe(true);
      expect(m.open, how).toBe(false);
      expect(m.press(how), `${how} when closed changes nothing`).toBe(false);
    }
  });

  it('takes Esc only while open (closed, Esc is the game’s)', () => {
    const m = new TitleHelpModel();
    expect(m.takesKey('Escape')).toBe(false);
    m.press('button');
    expect(m.takesKey('Escape')).toBe(true);
    expect(m.takesKey('Enter')).toBe(false);
    expect(m.takesKey(' ')).toBe(false);
  });

  it('plays while open: confirm plays, open or not, and the panel goes', () => {
    const m = new TitleHelpModel();
    expect(m.menu('confirm')).toBe('play');
    m.press('button');
    expect(m.menu('menuLeft')).toBe(null);
    expect(m.open).toBe(true);
    expect(m.menu('confirm')).toBe('play');
    expect(m.open).toBe(false);
  });

  it('says the first three things in the words of the input in use', () => {
    expect(firstSteps('keyboard')).toBe('WASD to push and steer · hold Space, let go to ollie · draw on WASD as you let go to flip');
    expect(firstSteps('gamepad')).toBe('Left stick to push and steer · hold A, let go to ollie · draw on the stick as you let go to flip');
    expect(firstSteps('touch')).toBe('Drag on the left to push and steer · hold Action, let go to ollie · draw on the stick as you let go to flip');
    for (const d of ['keyboard', 'gamepad', 'touch'] as const) {
      const words = firstSteps(d);
      for (const need of ['steer', 'ollie', 'flip']) expect(words, d).toContain(need);
    }
  });
});
