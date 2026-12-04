import { describe, expect, it } from 'vitest';
import { GameInput, radialDeadZone, toBoardInput, type BoardInput } from './Input';

const vec = () => {
  const v = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) {
    v.x = x;
    v.y = y;
    v.z = z;
    return v;
  } };
  return v;
};

function boardInput() {
  return { hasDriver: false, cameraAlignedInput: vec(), absoluteInput: vec(), actionHeld: false } satisfies BoardInput;
}

/** A GameInput with no DOM: no touch controls, events from a plain target. */
const scriptedOnly = () => new GameInput(new EventTarget() as unknown as Window, { touch: false });

describe('toBoardInput', () => {
  it('turns the stick into the world by the camera basis, as upstream SkateMode does', () => {
    // Camera looking along +X: forward f = (1, 0), right r = (-f.z, f.x) = (0, 1).
    const out = boardInput();
    toBoardInput({ move: { x: 0.5, y: 1 }, action: true }, { f: { x: 1, z: 0 }, r: { x: 0, z: 1 } }, out);
    expect(out.hasDriver).toBe(true);
    expect(out.actionHeld).toBe(true);
    expect([out.cameraAlignedInput.x, out.cameraAlignedInput.z]).toEqual([1, 0.5]);
    // absoluteInput is the stick again, x right and z up on screen (what the flip gestures read).
    expect([out.absoluteInput.x, out.absoluteInput.z]).toEqual([0.5, 1]);
  });
});

describe('radialDeadZone', () => {
  it('drops small pushes and rescales the rest to reach 1 before the rim', () => {
    expect(radialDeadZone(0.1, 0)).toEqual([0, 0]);
    expect(radialDeadZone(0.925, 0)[0]).toBeCloseTo(1);
    expect(radialDeadZone(0, 0.525)[1]).toBeCloseTo(0.5);
  });
});

describe('GameInput scripted input', () => {
  it('holds an action for the given game time, whatever the frame rate', () => {
    const input = scriptedOnly();
    input.hold('action', 0.1);
    const held = [0, 1, 2, 3, 4, 5].map(() => input.sample(0.02).action);
    expect(held).toEqual([true, true, true, true, true, false]);
  });

  it('pushes the stick and lets go', () => {
    const input = scriptedOnly();
    input.stick(0, 2, 0.04);
    expect(input.sample(0.02).move).toEqual({ x: 0, y: 1 });
    expect(input.sample(0.02).move.y).toBe(1);
    expect(input.sample(0.02).move.y).toBe(0);
  });

  it('taps the action button for exactly one tick, and queues menu presses', () => {
    const input = scriptedOnly();
    input.tap('action');
    input.tap('menu2');
    input.tap('confirm');
    expect(input.sample(0.02).action).toBe(true);
    expect(input.sample(0.02).action).toBe(false);
    expect(input.takeMenu()).toEqual(['menu2', 'confirm']);
    expect(input.takeMenu()).toEqual([]);
  });

  it('reads the keyboard: WASD as a normalised stick, Space as the action, digits as menu presses', () => {
    const target = new EventTarget();
    const input = new GameInput(target as unknown as Window, { touch: false });
    const key = (type: string, code: string) => {
      const e = new Event(type) as Event & { code: string; repeat: boolean };
      e.code = code;
      e.repeat = false;
      target.dispatchEvent(e);
    };
    key('keydown', 'KeyW');
    key('keydown', 'KeyD');
    key('keydown', 'Space');
    key('keydown', 'Digit3');
    const f = input.sample(0.02);
    expect(f.move.x).toBeCloseTo(Math.SQRT1_2);
    expect(f.move.y).toBeCloseTo(Math.SQRT1_2);
    expect(f.action).toBe(true);
    expect(input.takeMenu()).toEqual(['menuRight', 'confirm', 'menu3']);
    key('keyup', 'Space');
    expect(input.sample(0.02).action).toBe(false);
  });
});

describe('GameInput keys, commands and the pad', () => {
  const keyer = () => {
    const target = new EventTarget();
    const input = new GameInput(target as unknown as Window, { touch: false });
    const key = (type: string, code: string, on: EventTarget = target) => {
      const e = new Event(type, { bubbles: true }) as Event & { code: string; repeat: boolean };
      e.code = code;
      e.repeat = false;
      on.dispatchEvent(e);
    };
    return { target, input, key };
  };

  it('leaves keys typed into a text field to the field', () => {
    const { input, target } = keyer();
    const field = { tagName: 'INPUT' };
    for (const code of ['KeyW', 'Space', 'Digit2', 'Escape', 'KeyM']) {
      const e = new Event('keydown') as Event & { code: string; repeat: boolean };
      e.code = code;
      e.repeat = false;
      Object.defineProperty(e, 'target', { value: field });
      target.dispatchEvent(e);
    }
    const f = input.sample(0.02);
    expect([f.move.x, f.move.y, f.action]).toEqual([0, 0, false]);
    expect(input.takeMenu()).toEqual([]);
    expect(input.takeCommands()).toEqual([]);
  });

  it('turns Escape and P into pause and M into mute, and fills a caller\'s array', () => {
    const { input, key } = keyer();
    key('keydown', 'Escape');
    key('keyup', 'Escape');
    key('keydown', 'KeyP');
    key('keydown', 'KeyM');
    const out: string[] = ['stale'];
    out.length = 0;
    expect(input.takeCommands(out as never[])).toBe(out);
    expect(out).toEqual(['pause', 'pause', 'mute']);
    expect(input.device).toBe('keyboard');
  });

  it('turns the backquote into the debug menu, and nothing else', () => {
    const { input, key } = keyer();
    key('keydown', 'Backquote');
    key('keyup', 'Backquote');
    expect(input.takeCommands()).toEqual(['debug']);
    expect(input.sample(0.02).action).toBe(false);
  });

  it('reads the pad: X, Y and B pick the cards, A is the action and confirm, Start pauses', () => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    const pad = { connected: true, axes: [0, 0, 0, 0], buttons };
    const nav = globalThis.navigator as unknown as { getGamepads?: () => unknown[] } | undefined;
    const had = nav && 'getGamepads' in nav;
    const old = nav?.getGamepads;
    const host = (nav ?? {}) as { getGamepads?: () => unknown[] };
    if (!nav) (globalThis as unknown as { navigator: unknown }).navigator = host;
    host.getGamepads = () => [pad];
    try {
      const input = scriptedOnly();
      buttons[2].pressed = true; // X
      let f = input.sample(0.02);
      expect(f.action).toBe(false);
      expect(input.takeMenu()).toEqual(['menu1']);
      buttons[2].pressed = false;
      buttons[3].pressed = true; // Y
      buttons[1].pressed = true; // B
      input.sample(0.02);
      expect(input.takeMenu()).toEqual(['menu2', 'menu3']);
      buttons[3].pressed = buttons[1].pressed = false;
      buttons[0].pressed = true; // A
      f = input.sample(0.02);
      expect(f.action).toBe(true);
      expect(input.takeMenu()).toEqual(['confirm']);
      buttons[9].pressed = true; // Start
      input.sample(0.02);
      expect(input.takeCommands()).toEqual(['pause']);
      expect(input.device).toBe('gamepad');
    } finally {
      if (!nav) delete (globalThis as unknown as { navigator?: unknown }).navigator;
      else if (had) host.getGamepads = old;
      else delete host.getGamepads;
    }
  });
});
