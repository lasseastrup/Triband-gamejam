/**
 * Start-up: what a round needs (the assets) and where to play, or why the game cannot start here, in plain words.
 * A failed part is a `StartFailure` naming the part; WebAssembly a page may not run (a content security policy
 * without 'wasm-unsafe-eval', or a browser without it) gets its own sentence, since nothing the player does helps.
 */

/** A part a round needs that did not load. */
export class StartFailure extends Error {
  constructor(
    /** The part in words ("the physics engine"). */
    readonly part: string,
    readonly reason: unknown,
    /** WebAssembly may not run on this page. */
    readonly noWasm = false,
  ) {
    super(`${part}: ${reasonText(reason)}`);
    this.name = 'StartFailure';
  }
}

export type StartResult<A, T> = { ok: true; assets: A; target: T } | { ok: false; message: string };

/** Runs both steps; any rejection becomes `{ ok: false, message }` (never a rejection). */
export async function startUp<A, T>(steps: { assets: () => Promise<A>; target: () => Promise<T> }): Promise<StartResult<A, T>> {
  try {
    const [assets, target] = await Promise.all([steps.assets(), steps.target()]);
    return { ok: true, assets, target };
  } catch (err) {
    return { ok: false, message: explainStartFailure(err) };
  }
}

/** The line the title shows when the game cannot start. */
export function explainStartFailure(err: unknown): string {
  if (err instanceof StartFailure && (err.noWasm || looksLikeWasmBlocked(err.reason))) {
    return 'Shred Planet cannot start here: this page is not allowed to run WebAssembly, which its physics engine needs.';
  }
  if (looksLikeWasmBlocked(err)) return explainStartFailure(new StartFailure('the physics engine', err, true));
  if (err instanceof StartFailure) return `Shred Planet cannot start: ${err.part} did not load (${reasonText(err.reason)}).`;
  return `Shred Planet cannot start: ${reasonText(err)}.`;
}

/** Rejects (a `StartFailure`, `noWasm`) when this page cannot compile WebAssembly; a policy refuses even 8 bytes. */
export async function checkWebAssembly(wasm: { compile(bytes: Uint8Array): Promise<unknown> } | null | undefined = (globalThis as { WebAssembly?: { compile(bytes: Uint8Array): Promise<unknown> } }).WebAssembly): Promise<void> {
  if (!wasm) throw new StartFailure('the physics engine', 'no WebAssembly in this browser', true);
  try {
    // The smallest module: the magic number and version 1.
    await wasm.compile(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  } catch (err) {
    throw new StartFailure('the physics engine', err, true);
  }
}

/** A step that names its part when it fails. */
export function part<T>(name: string, p: Promise<T>): Promise<T> {
  return p.catch((err: unknown) => {
    throw err instanceof StartFailure ? err : new StartFailure(name, err);
  });
}

function looksLikeWasmBlocked(err: unknown): boolean {
  const text = reasonText(err);
  return /WebAssembly/i.test(text) && /Content Security Policy|wasm-unsafe-eval|CompileError/i.test(text);
}

function reasonText(reason: unknown): string {
  if (reason instanceof Error) return reason.message || reason.name;
  return String(reason);
}
