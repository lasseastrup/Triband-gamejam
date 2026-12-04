import { describe, expect, it } from 'vitest';
import { COMBO, COMBO_LIMITS } from '../../shared/rules/combo';
import { GRIND_MAX_SECONDS, MIN_GRIND_SECONDS, type ComboTrick } from '../../shared/rules/tricks';
import { ComboTracker, type TrackerEvent } from './ComboTracker';

const DT = 0.02;

/** A board stand-in: its heading and state, changed by the test between ticks. */
function rig() {
  const board = { heading: 0, state: { isGrinding: false, anyProbeGrounded: true, airborne: false } };
  const tracker = new ComboTracker();
  const banked: ComboTrick[][] = [];
  const bails: string[] = [];
  tracker.onBank = (t) => banked.push(t);
  tracker.onBail = (r) => bails.push(r);
  const tick = (events: TrackerEvent[] = [], n = 1) => {
    for (let i = 0; i < n; i++) tracker.step(DT, board, i === 0 ? events : []);
  };
  /** n ticks in the air turning `degrees` in all. */
  const air = (n: number, degrees = 0) => {
    board.state.anyProbeGrounded = false;
    for (let i = 0; i < n; i++) {
      board.heading += (degrees * Math.PI) / 180 / n;
      tick();
    }
  };
  const land = () => {
    board.state.anyProbeGrounded = true;
    board.state.airborne = false;
    tick([{ type: 'land' }]);
  };
  return { board, tracker, banked, bails, tick, air, land };
}

const ticks = (seconds: number) => Math.ceil(seconds / DT) + 1;

describe('ComboTracker', () => {
  it('a plain ollie lands, the link window runs on the ground, and the combo banks', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(30);
    expect(r.tracker.tricks).toEqual([]);
    expect(r.tracker.linkLeft).toBeNull();
    r.land();
    expect(r.tracker.tricks).toEqual([{ id: 'Ollie', spin: 0, seconds: 0, metres: 0 }]);
    expect(r.tracker.linkLeft).toBeCloseTo(COMBO.linkWindow - DT, 5);
    r.tick([], Math.floor(COMBO.linkWindow / DT) - 4);
    expect(r.banked).toEqual([]);
    r.tick([], 4);
    expect(r.banked).toEqual([[{ id: 'Ollie', spin: 0, seconds: 0, metres: 0 }]]);
    expect(r.tracker.tricks).toEqual([]);
    expect(r.tracker.linkLeft).toBeNull();
  });

  it('a flip carries the spin made in its air; under 130° is no spin', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: { id: 'kickflip' } }]);
    r.air(40, -185);
    r.land();
    expect(r.tracker.tricks[0].id).toBe('kickflip');
    expect(r.tracker.tricks[0].spin).toBeCloseTo(185, 0);
    r.tick([{ type: 'ollie', trick: { id: 'shoveit' } }]);
    r.air(40, 120);
    r.land();
    expect(r.tracker.tricks[1]).toEqual({ id: 'shoveit', spin: 0, seconds: 0, metres: 0 });
  });

  it('linking: a trick started within the window joins the combo; the window is tracker.linkWindow', () => {
    const r = rig();
    r.tracker.linkWindow = 0.5;
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(20);
    r.land();
    r.tick([], 20);
    expect(r.tracker.linkLeft).toBeGreaterThan(0);
    r.tick([{ type: 'ollie', trick: { id: 'kickflip' } }]);
    expect(r.tracker.linkLeft).toBeNull();
    r.air(20);
    r.land();
    r.tick([], ticks(0.5));
    expect(r.banked.map((c) => c.map((t) => t.id))).toEqual([['Ollie', 'kickflip']]);
  });

  it('a flicker of airborne after the landing (no land event follows) does not hold the link window open', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(20);
    r.land();
    r.board.state.airborne = true; // the board's flag, a tick late, with the wheels down
    r.tick();
    r.board.state.airborne = false;
    r.tick([], ticks(COMBO.linkWindow));
    expect(r.banked.map((c) => c.map((t) => t.id))).toEqual([['Ollie']]);
  });

  it('a spin off a bump with no pop is a Spin; no spin, no trick', () => {
    const r = rig();
    r.board.state.airborne = true;
    r.air(30, 200);
    r.land();
    expect(r.tracker.tricks).toHaveLength(1);
    expect(r.tracker.tricks[0].id).toBe('Spin');
    // The air is seen from the first airborne tick (the board's own flag lags the take-off a little).
    expect(r.tracker.tricks[0].spin).toBeGreaterThan(185);
    r.board.state.airborne = true;
    r.air(30, 20);
    r.land();
    expect(r.tracker.tricks).toHaveLength(1);
  });

  it('a grind counts from MIN_GRIND_SECONDS, its seconds grow live, and grindEnd sets the board\'s count', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(15);
    r.board.state.isGrinding = true;
    r.tick([{ type: 'grindStart', style: 'Boardslide' }]);
    expect(r.tracker.tricks.map((t) => t.id)).toEqual(['Ollie']);
    r.tick([], Math.floor(MIN_GRIND_SECONDS / DT) - 1);
    expect(r.tracker.tricks.map((t) => t.id)).toEqual(['Ollie']);
    r.tick();
    expect(r.tracker.tricks.map((t) => t.id)).toEqual(['Ollie', 'Boardslide']);
    const before = r.tracker.tricks[1].seconds;
    r.tick([], 25);
    expect(r.tracker.tricks[1].seconds).toBeCloseTo(before + 25 * DT, 5);
    expect(r.tracker.linkLeft).toBeNull();
    r.board.state.isGrinding = false;
    r.board.state.anyProbeGrounded = true;
    r.tick([{ type: 'grindEnd', style: 'Boardslide', seconds: 0.7, jumped: false }]);
    expect(r.tracker.tricks[1].seconds).toBe(0.7);
    expect(r.tracker.linkLeft).not.toBeNull();
  });

  it('a grind lasts GRIND_MAX_SECONDS at most: grindLeft counts down, then grindOver asks the board to leave the line', () => {
    const r = rig();
    expect(r.tracker.grindLeft).toBeNull();
    expect(r.tracker.grindOver).toBe(false);
    r.board.state.isGrinding = true;
    r.tick([{ type: 'grindStart', style: '50-50' }]);
    // Not yet a trick (MIN_GRIND_SECONDS), but already counting down.
    expect(r.tracker.grindLeft).toBeCloseTo(GRIND_MAX_SECONDS - DT, 5);
    r.tick([], Math.round(10 / DT) - 1);
    expect(r.tracker.grindLeft).toBeCloseTo(GRIND_MAX_SECONDS - 10, 5);
    expect(r.tracker.grindOver).toBe(false);
    r.tick([], Math.round(2 / DT));
    expect(r.tracker.grindOver).toBe(true);
    expect(r.tracker.grindLeft).toBe(0);
    // A board that has not left yet earns nothing more: the seconds stop at the cap, which the room takes.
    r.tick([], 50);
    expect(r.tracker.tricks[0].seconds).toBe(GRIND_MAX_SECONDS);
    expect(GRIND_MAX_SECONDS).toBeLessThanOrEqual(COMBO_LIMITS.maxGrindSeconds);
    // The board's own count at its end is a tick or more over: capped too.
    r.board.state.isGrinding = false;
    r.board.state.anyProbeGrounded = false;
    r.tick([{ type: 'grindEnd', style: '50-50', seconds: GRIND_MAX_SECONDS + 1, jumped: true }]);
    expect(r.tracker.tricks[0].seconds).toBe(GRIND_MAX_SECONDS);
    expect(r.tracker.grindLeft).toBeNull();
    expect(r.tracker.grindOver).toBe(false);
  });

  it('the line letting go: the pop scores nothing, the link window runs from the landing and the combo banks', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(20);
    r.board.state.isGrinding = true;
    r.tick([{ type: 'grindStart', style: 'Boardslide' }]);
    r.tick([], Math.ceil(GRIND_MAX_SECONDS / DT));
    expect(r.tracker.grindOver).toBe(true);
    // The board pops off (grind.js's jump-off: grindEnd jumped, no ollie event), flies a second, lands rolling.
    r.board.state.isGrinding = false;
    r.board.state.anyProbeGrounded = false;
    r.tick([{ type: 'grindEnd', style: 'Boardslide', seconds: GRIND_MAX_SECONDS + DT, jumped: true }]);
    expect(r.tracker.linkLeft).toBeNull();
    r.air(50);
    r.land();
    expect(r.tracker.tricks).toEqual([
      { id: 'Ollie', spin: 0, seconds: 0, metres: 0 },
      { id: 'Boardslide', spin: 0, seconds: GRIND_MAX_SECONDS, metres: 0 },
    ]);
    expect(r.tracker.linkLeft).toBeCloseTo(COMBO.linkWindow - DT, 5);
    r.tick([], ticks(COMBO.linkWindow));
    expect(r.banked).toHaveLength(1);
    expect(r.banked[0].map((t) => t.id)).toEqual(['Ollie', 'Boardslide']);
    expect(r.bails).toEqual([]);
  });

  it('a rider may grind again at once, the same line too: a new grind with its own 12 s, a repeat in the combo', () => {
    const r = rig();
    r.board.state.isGrinding = true;
    r.tick([{ type: 'grindStart', style: '50-50' }], ticks(GRIND_MAX_SECONDS));
    expect(r.tracker.grindOver).toBe(true);
    r.board.state.isGrinding = false;
    r.board.state.anyProbeGrounded = false;
    r.tick([{ type: 'grindEnd', style: '50-50', seconds: GRIND_MAX_SECONDS, jumped: true }]);
    r.air(30);
    // Back on the rail before the landing: the air ends on it, the new grind counts afresh.
    r.board.state.isGrinding = true;
    r.tick([{ type: 'grindStart', style: '50-50' }]);
    expect(r.tracker.grindOver).toBe(false);
    expect(r.tracker.grindLeft).toBeCloseTo(GRIND_MAX_SECONDS - DT, 5);
    r.tick([], ticks(3));
    expect(r.tracker.tricks.map((t) => t.id)).toEqual(['50-50', '50-50']);
    expect(r.tracker.tricks[1].seconds).toBeCloseTo(3 + 2 * DT, 5);
    expect(r.banked).toEqual([]);
  });

  it('a grind shorter than MIN_GRIND_SECONDS is nothing', () => {
    const r = rig();
    r.board.state.isGrinding = true;
    r.tick([{ type: 'grindStart', style: '50-50' }], 3);
    r.board.state.isGrinding = false;
    r.tick([{ type: 'grindEnd', style: '50-50', seconds: 0.06, jumped: false }]);
    expect(r.tracker.tricks).toEqual([]);
  });

  it('jumping off a rail is air: a spin there is a Spin, landed on the ground', () => {
    const r = rig();
    r.board.state.isGrinding = true;
    r.tick([{ type: 'grindStart', style: '50-50' }], 20);
    r.board.state.isGrinding = false;
    r.board.state.anyProbeGrounded = false;
    r.tick([{ type: 'grindEnd', style: '50-50', seconds: 0.4, jumped: true }]);
    expect(r.tracker.linkLeft).toBeNull();
    r.air(30, 180);
    r.land();
    expect(r.tracker.tricks.map((t) => t.id)).toEqual(['50-50', 'Spin']);
  });

  it('a vert air carries its metres over the lip', () => {
    const r = rig();
    r.tick([{ type: 'vertPop' }]);
    r.air(50, 360);
    r.tick([{ type: 'vertLanded', height: 1.8 }]);
    r.land();
    expect(r.tracker.tricks).toHaveLength(1);
    expect(r.tracker.tricks[0].id).toBe('VertAir');
    expect(r.tracker.tricks[0].metres).toBe(1.8);
    expect(r.tracker.tricks[0].spin).toBeCloseTo(360, 0);
  });

  it('a flip caught short of COMBO.catchToLand bails, loses the combo and stuns', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(20);
    r.land();
    r.tick([{ type: 'ollie', trick: { id: 'kickflip' } }]);
    r.air(10);
    r.board.state.anyProbeGrounded = true;
    r.tick([{ type: 'land' }, { type: 'flipLanded', completion: COMBO.catchToLand - 0.05, onRail: false }]);
    expect(r.bails).toEqual(['catch']);
    expect(r.tracker.tricks).toEqual([]);
    expect(r.tracker.stunned).toBe(true);
    r.tick([], ticks(COMBO.bailStun));
    expect(r.tracker.stunned).toBe(false);
    expect(r.banked).toEqual([]);
  });

  it('a flip caught clean, or short on a rail, is no bail', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: { id: 'kickflip' } }]);
    r.air(20);
    r.board.state.anyProbeGrounded = true;
    r.tick([{ type: 'land' }, { type: 'flipLanded', completion: COMBO.catchToLand + 0.01, onRail: false }]);
    r.tick([{ type: 'flipLanded', completion: 0.3, onRail: true }]);
    expect(r.bails).toEqual([]);
    expect(r.tracker.tricks.map((t) => t.id)).toEqual(['kickflip']);
  });

  it('a slam is an impact closing at COMBO.slamSpeed along the normal; one bail per stun', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(20);
    r.land();
    r.tick([{ type: 'impact', closing: COMBO.slamSpeed - 0.1 }]);
    expect(r.bails).toEqual([]);
    expect(r.tracker.tricks).toHaveLength(1);
    r.tick([{ type: 'impact', closing: COMBO.slamSpeed }]);
    expect(r.bails).toEqual(['slam']);
    r.tick([{ type: 'impact', closing: 9 }]);
    expect(r.bails).toEqual(['slam']);
    r.tick([], ticks(COMBO.bailStun));
    r.tick([{ type: 'impact', closing: 9 }]);
    expect(r.bails).toEqual(['slam', 'slam']);
  });

  it('bail(reason) from outside clears the combo, even mid-air, and stuns', () => {
    const r = rig();
    r.tick([{ type: 'ollie', trick: null }]);
    r.air(20);
    r.land();
    r.tick([{ type: 'ollie', trick: { id: 'kickflip' } }]);
    r.air(5);
    r.tracker.bail('water');
    expect(r.bails).toEqual(['water']);
    expect(r.tracker.tricks).toEqual([]);
    expect(r.tracker.stunLeft).toBe(COMBO.bailStun);
    r.land();
    expect(r.tracker.tricks).toEqual([]);
  });

  it('reset clears the combo and the stun', () => {
    const r = rig();
    r.tracker.bail('death');
    r.tracker.reset();
    expect(r.tracker.stunned).toBe(false);
    expect(r.tracker.tricks).toEqual([]);
  });
});
