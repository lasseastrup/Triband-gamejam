import type { Command, GameInput, HoldAction, InputAction } from './input/Input';

/**
 * `window.__game`: what a browser test (tools/smoke.mjs) or a person at the console can read and drive. Every page
 * that runs a game exposes one (see "Testing and debugging" in docs/ARCHITECTURE.md).
 */
export interface GameTestApi {
  /** A plain JSON snapshot of the page's state; `phase` and `errors` are always there. */
  state(): { phase: string; errors: string[]; [key: string]: unknown };
  /** Scripted input: holds and stick pushes run in game time, so a slow machine plays the same moves. */
  input: {
    hold(action: HoldAction, seconds: number): void;
    stick(x: number, y: number, seconds: number): void;
    tap(action: InputAction): void;
    /** The game's page: a command as if its key was pressed (pause: Escape, mute: M, debug: the backquote). */
    command?(c: Command): void;
  };
  [key: string]: unknown;
}

declare global {
  interface Window {
    __game?: GameTestApi;
  }
}

/** The scripted half of a GameInput, as the test API hands it out. */
export function scriptedInput(input: GameInput): GameTestApi['input'] {
  return {
    hold: (action, seconds) => input.hold(action, seconds),
    stick: (x, y, seconds) => input.stick(x, y, seconds),
    tap: (action) => input.tap(action),
  };
}

/** Collects uncaught errors and rejected promises for `state().errors`. */
export function collectErrors(): string[] {
  const errors: string[] = [];
  const push = (text: string) => {
    errors.push(text);
    if (errors.length > 20) errors.shift();
  };
  addEventListener('error', (e) => push(String(e.error?.stack ?? e.message)));
  addEventListener('unhandledrejection', (e) => push(String(e.reason?.stack ?? e.reason)));
  return errors;
}
