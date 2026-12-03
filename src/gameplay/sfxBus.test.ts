import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoundInfo, WelcomeMsg } from '../shared/protocol';
import type { SfxSource } from './Sfx';

// The bus on a stand-in AudioContext (node has none): every node takes any call, the master gain's schedule is kept,
// and the clock is set by hand. What is counted is the bus's own voices (`stats().played`).
const audio = vi.hoisted(() => {
  type Call = [string, ...number[]];
  class Param {
    calls: Call[] = [];
    constructor(public value = 1) {}
    setValueAtTime(v: number, t: number) { this.calls.push(['set', v, t]); return this; }
    linearRampToValueAtTime(v: number, t: number) { this.calls.push(['linear', v, t]); return this; }
    exponentialRampToValueAtTime(v: number, t: number) { this.calls.push(['exp', v, t]); return this; }
    setTargetAtTime(v: number, t: number, tau: number) { this.calls.push(['target', v, t, tau]); return this; }
    cancelScheduledValues(t: number) { this.calls.push(['cancel', t]); return this; }
  }
  const node = () => ({
    gain: new Param(), frequency: new Param(), Q: new Param(), pan: new Param(), playbackRate: new Param(),
    threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param(),
    fftSize: 2048, type: '', curve: null as unknown, buffer: null as unknown,
    connect(n: unknown) { return n; }, disconnect() {}, start() {}, stop() {}, getFloatTimeDomainData() {},
  });
  const gains: ReturnType<typeof node>[] = [];
  const ctx = {
    currentTime: 0, sampleRate: 48000, state: 'running', destination: node(),
    createGain() { const g = node(); gains.push(g); return g; },
    createDynamicsCompressor: node, createWaveShaper: node, createAnalyser: node, createOscillator: node,
    createBiquadFilter: node, createBufferSource: node, createStereoPanner: node,
    createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; },
  };
  return { ctx, gains };
});

vi.mock('@engine/audio/synth.js', () => ({
  audioContext: () => audio.ctx,
  onAudio: (fn: (c: unknown) => void) => { fn(audio.ctx); return () => {}; },
}));

const { Sfx } = await import('./Sfx');

const R = 100;
const round = (phase: RoundInfo['phase'], endsAt: number | null = 60) => ({ phase, endsAt, index: 1, seed: 1, attempt: 0, terraform: false, world: 0, label: '', next: null }) as unknown as RoundInfo;

/** A session as the sounds see it: messages are sent by hand, room time is `now`. */
function source(start: RoundInfo | null) {
  const listeners = new Map<string, Set<(m: unknown) => void>>();
  const s = {
    you: 'me' as string | null,
    players: new Map(),
    round: start,
    now: 0,
    roomTime: () => s.now,
    on(event: string, fn: (m: unknown) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return () => listeners.get(event)!.delete(fn);
    },
    emit(event: string, m: unknown) {
      for (const fn of listeners.get(event) ?? []) fn(m);
    },
  };
  return s;
}

const places = () => ({ enemyPosition: () => false, playerPosition: () => false, onBlob: null as ((from: THREE.Vector3, target: THREE.Vector3, flight: number) => void) | null, radius: R });
const up = new THREE.Vector3(0, 1, 0);
const ears = new THREE.Vector3(0, R, 0);
const right = new THREE.Vector3(1, 0, 0);

/** The sounds on a round in play, heard from on top of the planet, with the layer's blob sightings wired. */
function rig(start: RoundInfo | null = round('playing')) {
  const sfx = new Sfx({ radius: R });
  const src = source(start);
  const layer = places();
  sfx.attach(src as unknown as SfxSource);
  sfx.setPlaces(layer, R);
  sfx.frame(ears, right);
  const blob = () => layer.onBlob?.(up, up, 1.2);
  return { sfx, src, layer, blob };
}

beforeEach(() => {
  audio.ctx.currentTime = 0;
  audio.gains.length = 0;
});

describe('the round\'s sounds stop with the round', () => {
  it('hears a blob coming at you in a round', () => {
    const { sfx, blob } = rig();
    const before = sfx.stats().played;
    blob();
    expect(sfx.stats().played).toBe(before + 1);
  });

  it('hears no blob once detached (the layer still reports them)', () => {
    const { sfx, blob } = rig();
    sfx.detach();
    const before = sfx.stats().played;
    blob();
    expect(sfx.stats().played).toBe(before);
  });

  it('hears no blob after the round is over (a late snapshot can still show one)', () => {
    const { sfx, src, blob } = rig();
    src.emit('phase', { t: 'phase', round: round('results'), results: [] });
    const before = sfx.stats().played;
    blob();
    expect(sfx.stats().played).toBe(before);
  });

  it('takes the round from the welcome: a late joiner hears blobs and the last ten seconds', () => {
    // Attached before the room answered (as the game does): no round yet, then a welcome into a round in play.
    const { sfx, src, blob } = rig(null);
    src.emit('welcome', { t: 'welcome', round: round('playing', 20) } as unknown as WelcomeMsg);
    const before = sfx.stats().played;
    blob();
    expect(sfx.stats().played).toBe(before + 1);
    src.now = 9.5;
    sfx.frame(ears, right);
    src.now = 10.5;
    sfx.frame(ears, right);
    expect(sfx.stats().played).toBe(before + 2);
  });
});

describe('the mute', () => {
  it('is silence within a fixed short fade: the master gain reaches exactly 0, and the bus says from when', () => {
    const { sfx } = rig();
    const master = audio.gains[0];
    audio.ctx.currentTime = 3;
    sfx.setMuted(true);
    const last = master.gain.calls[master.gain.calls.length - 1];
    expect(last[0]).toBe('linear');
    expect(last[1]).toBe(0);
    expect(last[2]).toBeGreaterThan(3);
    expect(last[2]).toBeLessThanOrEqual(3.02);
    expect(sfx.stats().quietFrom).toBe(last[2]);
    // Nothing new starts while muted.
    const before = sfx.stats().played;
    sfx.play('wave big');
    expect(sfx.stats().played).toBe(before);
    sfx.setMuted(false);
    expect(sfx.stats().quietFrom).toBeNull();
    sfx.setMuted(false);
  });
});
