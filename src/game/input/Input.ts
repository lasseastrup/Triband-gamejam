import { TouchControls } from './TouchControls';

/**
 * The player's controls from keyboard, gamepad, touch and test scripts, merged the way the web skateboard's engine
 * merges them (flamingo-web-engine `sim/input.js` and the skateboard's `SkateButtons`), so riding feels the same:
 *
 * - the stick: keyboard as a normalised 2D composite (opposite keys cancel), a gamepad's left stick and the touch
 *   stick through a radial dead zone (0.125 to 0.925, rescaled); the largest input wins;
 * - the action button (crouch, release to ollie): Space or E, the pad's A or X, the touch Action button.
 *
 * Menus (the level-up cards) get generic presses: 1 / 2 / 3, left / right and confirm, drained by `takeMenu()`.
 */

/** Things that can be held: the action button, or a direction pushed like a key. */
export type HoldAction = 'action' | 'forward' | 'back' | 'left' | 'right';
/** One-off presses for menus. */
export type MenuAction = 'menu1' | 'menu2' | 'menu3' | 'menuLeft' | 'menuRight' | 'confirm';
export type InputAction = HoldAction | MenuAction;

/** One fixed tick of input. */
export interface InputFrame {
  /** x right, y forward (up on screen); length at most 1. */
  readonly move: { x: number; y: number };
  /** The action button is down. */
  readonly action: boolean;
}

/** What the skateboard reads (`board.input` in the vendored `board.js`). */
export interface BoardInput {
  hasDriver: boolean;
  cameraAlignedInput: { set(x: number, y: number, z: number): unknown };
  absoluteInput: { set(x: number, y: number, z: number): unknown };
  actionHeld: boolean;
}

/** The camera's flat forward and right in the rider's world (the skate camera's `groundBasis()`). */
export interface GroundBasis {
  f: { x: number; z: number };
  r: { x: number; z: number };
}

/** What a skater reads each tick. */
export interface InputSource {
  sample(dt: number): InputFrame;
}

const KEYS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  action: ['Space', 'KeyE'],
};
const MENU_KEYS: Record<string, MenuAction> = {
  Digit1: 'menu1',
  Digit2: 'menu2',
  Digit3: 'menu3',
  Numpad1: 'menu1',
  Numpad2: 'menu2',
  Numpad3: 'menu3',
  ArrowLeft: 'menuLeft',
  KeyA: 'menuLeft',
  ArrowRight: 'menuRight',
  KeyD: 'menuRight',
  Space: 'confirm',
  Enter: 'confirm',
  NumpadEnter: 'confirm',
};
const GAME_KEYS = new Set([...Object.values(KEYS).flat(), ...Object.keys(MENU_KEYS)]);

/**
 * A menu press waits this long to be taken (the engine's PRESS_KEEP): steering with A and D while riding must not
 * leave a pile of left / right presses for the next menu.
 */
const MENU_KEEP_MS = 300;

// The engine's pad and touch dead zone (TUNING.input).
const DEAD_MIN = 0.125;
const DEAD_MAX = 0.925;

// Standard gamepad mapping.
const PAD_A = 0;
const PAD_X = 2;
const PAD_LEFT = 14;
const PAD_RIGHT = 15;

export function radialDeadZone(x: number, y: number): [number, number] {
  const m = Math.hypot(x, y);
  if (m < DEAD_MIN) return [0, 0];
  const s = Math.min(1, (m - DEAD_MIN) / (DEAD_MAX - DEAD_MIN)) / m;
  return [x * s, y * s];
}

/**
 * Turns a tick's input into the board's, as upstream's riding mode (`SkateMode.step`) does: the stick is turned into
 * the world by the camera's ground basis (`cameraAlignedInput`, despite its name a world direction), and projected
 * back onto the camera (`absoluteInput`: the stick as drawn on screen, which the flip gestures read).
 */
export function toBoardInput(frame: InputFrame, basis: GroundBasis, out: BoardInput): void {
  const { f, r } = basis;
  const wishX = f.x * frame.move.y + r.x * frame.move.x;
  const wishZ = f.z * frame.move.y + r.z * frame.move.x;
  out.hasDriver = true;
  out.cameraAlignedInput.set(wishX, 0, wishZ);
  out.absoluteInput.set(wishX * r.x + wishZ * r.z, 0, wishX * f.x + wishZ * f.z);
  out.actionHeld = frame.action;
}

interface Scripted {
  holds: Map<HoldAction, number>;
  stick: { x: number; y: number; left: number } | null;
}

export interface GameInputOptions {
  /** Show the touch stick and Action button (default: on, they appear once the screen is touched). */
  touch?: boolean;
}

export class GameInput implements InputSource {
  /** False: nothing comes through (a menu over a game that goes on). Scripted input still does. */
  enabled = true;
  readonly touch: TouchControls | null;
  private readonly down = new Set<string>();
  private readonly menu: { action: MenuAction; at: number }[] = [];
  private readonly padPrev = new Map<number, boolean>();
  private readonly scripted: Scripted = { holds: new Map(), stick: null };
  /** Scripted taps of the action button wait for a tick to be seen. */
  private pendingTap = false;
  private readonly frame = { move: { x: 0, y: 0 }, action: false };

  constructor(private readonly target: Window = window, options: GameInputOptions = {}) {
    this.touch = options.touch === false ? null : new TouchControls();
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
  }

  dispose(): void {
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.touch?.dispose();
  }

  /** Hold an action (or a direction) for `seconds` of game time. */
  hold(action: HoldAction, seconds: number): void {
    this.scripted.holds.set(action, Math.max(this.scripted.holds.get(action) ?? 0, seconds));
  }

  /** Push the stick to (x right, y forward) for `seconds` of game time. */
  stick(x: number, y: number, seconds: number): void {
    const m = Math.hypot(x, y);
    const s = m > 1 ? 1 / m : 1;
    this.scripted.stick = { x: x * s, y: y * s, left: seconds };
  }

  /** A press: a menu event, or the action button down for one tick. */
  tap(action: InputAction): void {
    if (action === 'action') this.pendingTap = true;
    else if (isMenuAction(action)) this.pushMenu(action);
    else this.hold(action, 0);
  }

  /** The menu presses since the last call (and not older than MENU_KEEP_MS). */
  takeMenu(): MenuAction[] {
    this.pollPadMenu();
    const now = performance.now();
    return this.menu.splice(0).filter((p) => now - p.at <= MENU_KEEP_MS).map((p) => p.action);
  }

  /** Per render frame: the touch controls' drawing. */
  render(showAction = true): void {
    this.touch?.render(showAction);
  }

  /** One fixed tick of `dt` seconds: the merged stick and button, and the scripted input's clock. */
  sample(dt: number): InputFrame {
    const on = this.enabled;
    // Keyboard: a 2D composite, opposite keys cancel, diagonals normalised (Unity's DigitalNormalized).
    let x = on ? this.key('right') - this.key('left') : 0;
    let y = on ? this.key('forward') - this.key('back') : 0;
    const km = Math.hypot(x, y);
    if (km > 0) [x, y] = [x / km, y / km];
    let action = on && KEYS.action.some((k) => this.down.has(k));

    const pad = on ? firstPad() : null;
    if (pad) {
      const [px, py] = radialDeadZone(pad.axes[0] ?? 0, -(pad.axes[1] ?? 0));
      if (Math.hypot(px, py) > Math.hypot(x, y)) [x, y] = [px, py];
      if (pad.buttons[PAD_A]?.pressed || pad.buttons[PAD_X]?.pressed) action = true;
    }
    this.pollPadMenu();

    if (on && this.touch) {
      const t = this.touch.read();
      const [tx, ty] = radialDeadZone(t.x, t.y);
      if (Math.hypot(tx, ty) > Math.hypot(x, y)) [x, y] = [tx, ty];
      if (this.touch.actionHeld) action = true;
    }

    // Scripted input works like one more device, and also while disabled (tests drive menus that way).
    const s = this.scripted;
    let sx = (s.holds.has('right') ? 1 : 0) - (s.holds.has('left') ? 1 : 0);
    let sy = (s.holds.has('forward') ? 1 : 0) - (s.holds.has('back') ? 1 : 0);
    const sm = Math.hypot(sx, sy);
    if (sm > 0) [sx, sy] = [sx / sm, sy / sm];
    if (s.stick && Math.hypot(s.stick.x, s.stick.y) > Math.hypot(sx, sy)) [sx, sy] = [s.stick.x, s.stick.y];
    if (Math.hypot(sx, sy) > Math.hypot(x, y)) [x, y] = [sx, sy];
    if (s.holds.has('action') || this.pendingTap) action = true;
    this.pendingTap = false;
    for (const [k, left] of s.holds) {
      if (left - dt <= 1e-9) s.holds.delete(k);
      else s.holds.set(k, left - dt);
    }
    if (s.stick) {
      s.stick.left -= dt;
      if (s.stick.left <= 1e-9) s.stick = null;
    }

    this.frame.move.x = x;
    this.frame.move.y = y;
    this.frame.action = action;
    return this.frame;
  }

  private pushMenu(action: MenuAction): void {
    this.menu.push({ action, at: performance.now() });
    if (this.menu.length > 16) this.menu.shift();
  }

  private key(name: keyof typeof KEYS): number {
    return KEYS[name].some((k) => this.down.has(k)) ? 1 : 0;
  }

  /** A gamepad's d-pad and A as menu presses (edges, checked whenever input is read). */
  private pollPadMenu(): void {
    const pad = this.enabled ? firstPad() : null;
    if (!pad) return;
    const edge = (button: number, action: MenuAction) => {
      const pressed = !!pad.buttons[button]?.pressed;
      if (pressed && !this.padPrev.get(button)) this.pushMenu(action);
      this.padPrev.set(button, pressed);
    };
    edge(PAD_LEFT, 'menuLeft');
    edge(PAD_RIGHT, 'menuRight');
    edge(PAD_A, 'confirm');
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (GAME_KEYS.has(e.code)) e.preventDefault(); // Space and the arrows would scroll the page
    if (e.repeat || !this.enabled) return;
    this.down.add(e.code);
    const m = MENU_KEYS[e.code];
    if (m) this.pushMenu(m);
  };

  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.down.delete(e.code);
  };

  private readonly onBlur = () => {
    this.down.clear();
  };
}

function isMenuAction(a: InputAction): a is MenuAction {
  return a.startsWith('menu') || a === 'confirm';
}

function firstPad(): Gamepad | null {
  const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected) return p;
  return null;
}
