import { describe, expect, it } from 'vitest';
import { checkWebAssembly, explainStartFailure, part, startUp, StartFailure } from './startup';

const target = () => Promise.resolve({ kind: 'loopback' as const });

describe('start-up', () => {
  it('reports the assets and the target when both load', async () => {
    const r = await startUp({ assets: () => Promise.resolve({ templates: 1 }), target });
    expect(r).toEqual({ ok: true, assets: { templates: 1 }, target: { kind: 'loopback' } });
  });

  it('reports a failed state, naming the part, when the asset step rejects', async () => {
    const r = await startUp({ assets: () => part('the bear', Promise.reject(new Error('404 Not Found'))), target });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toBe('Shred Planet cannot start: the bear did not load (404 Not Found).');
  });

  it('says WebAssembly may not run when the physics step is refused by a policy', async () => {
    const refused = { compile: () => Promise.reject(new Error("WebAssembly.compile(): Refused to compile or instantiate WebAssembly module because 'wasm-unsafe-eval' is not an allowed source")) };
    const r = await startUp({ assets: () => part('the physics engine', checkWebAssembly(refused)), target });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/not allowed to run WebAssembly/);
  });

  it('says the same when the physics engine itself fails with a CSP CompileError', () => {
    const err = new StartFailure('the physics engine', new Error('CompileError: WebAssembly.instantiate(): violates the following Content Security policy directive'));
    expect(explainStartFailure(err)).toMatch(/not allowed to run WebAssembly/);
  });

  it('a browser without WebAssembly (null) cannot start either', async () => {
    await expect(checkWebAssembly(null)).rejects.toMatchObject({ noWasm: true });
  });

  it('never rejects, also when finding the server throws', async () => {
    const r = await startUp({ assets: () => Promise.resolve(1), target: () => Promise.reject(new Error('boom')) });
    expect(r).toEqual({ ok: false, message: 'Shred Planet cannot start: boom.' });
  });

  it('this runtime compiles WebAssembly (the check passes where it may)', async () => {
    await expect(checkWebAssembly()).resolves.toBeUndefined();
  });
});
