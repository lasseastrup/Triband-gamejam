/**
 * The game's sounds, synthesised with WebAudio (no files): tricks and combos, shockwaves, hits and deaths in the swarm,
 * orbs, cards, levels, your hurts and deaths and respawns, shields, a spitter's blob coming at you, bails and slams,
 * the countdown, the last ten seconds and the round's end.
 *
 * It feeds itself like the layer: `attach(session)` listens to the room's messages and `frame(ears, right)` once a frame
 * says where the local skater is and which way the camera's right points. A thing that happens somewhere is heard from
 * there: quieter with distance, panned by the camera's right, not played at all when far. Only three things are told
 * directly, because only the game knows them: `trick(multiplier)`, `bail(slam)` and that `frame` call.
 *
 * One AudioContext for the page: the engine's (`@engine/audio/synth.js`), which the skateboard's sounds use too, so one
 * touch unlocks both. The sounds go through a bus of their own (master gain, a compressor and a soft clipper, so a
 * swarm dying cannot clip) with a voice cap (`VoiceSlots`), so it cannot stutter the audio thread either. `setMuted`
 * silences this bus and every skate audio handed to `muteWith`.
 *
 * The old names (`pop`, `splash`, `impact`, `shoot`, `warp`, `engine`) still work, mapped to the nearest new sound.
 */
import * as THREE from 'three';
import { audioContext, onAudio } from '@engine/audio/synth.js';
import type {
  BankedMsg,
  DeathMsg,
  HitsMsg,
  PhaseMsg,
  PickedMsg,
  PlayerInfo,
  PrivateState,
  RoundInfo,
  SavedMsg,
  SpawnMsg,
  TookMsg,
  WaveMsg,
} from '../shared/protocol';
import type { SessionEvents } from '../net/Session';
import type { WaveDeck } from './Effects';
import { SFX_LOOK, WAVE_LOOK } from './looks';
import { RateGate, VoiceSlots, audibility, bankSize, crossedSecond, panOf, streakRatio, trickRatio, waveLoudness } from './sfxMath';

const MUTE_KEY = 'shredplanet.muted';

/**
 * The mute (and the volume) moves the master gain in a straight line over this many seconds and lands on the value
 * exactly: a tap on mute is silence 10 ms later, short enough to be at once to the ear and long enough not to click.
 * (An eased `setTargetAtTime` never lands: a loud sound ringing at the mute was still heard a tenth of a second on.)
 */
const GAIN_RAMP = 0.01;

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the choice lasts for the page */
  }
}

/** What the sounds listen to: the `Session` is one. */
export interface SfxSource {
  readonly you: string | null;
  readonly players: ReadonlyMap<string, PlayerInfo>;
  readonly round: RoundInfo | null;
  roomTime(): number;
  on<K extends keyof SessionEvents>(event: K, fn: (value: SessionEvents[K]) => void): () => void;
}

/** Where things are, for sounds that happen somewhere: the `GameplayLayer` is one. */
export interface SfxPlaces {
  enemyPosition(id: number, out: THREE.Vector3): boolean;
  playerPosition(id: string, out: THREE.Vector3): boolean;
  /** Set by the sounds: a blob was spat at `target` (unit directions), landing in `flight` seconds. */
  onBlob: ((from: THREE.Vector3, target: THREE.Vector3, flight: number) => void) | null;
  /** The planet's radius in metres (a blob's directions become places with it). */
  readonly radius?: number;
}

export interface SfxOptions {
  /** Positions for hits, deaths and other players (the layer). Without it, those sounds play where you are. */
  places?: SfxPlaces | null;
  /** The planet's radius in metres, for sounds given as unit directions (waves, spawns, blobs). */
  radius?: number;
  /** Master volume 0..1 (default `SFX_LOOK.volume`). */
  volume?: number;
}

/** Every sound by name, for a test panel (`play`). */
export const SOUND_NAMES = [
  'trick', 'combo', 'combo big', 'wave', 'wave big', 'aftershock', 'wave fire', 'wave ice', 'enemy hit', 'enemy dies',
  'orb', 'orb streak', 'level up', 'cards', 'card picked', 'hurt', 'dead', 'respawn', 'second wind', 'shield up',
  'shield gone', 'blob incoming', 'splash', 'bail', 'slam', 'countdown', 'go', 'last ten', 'round over',
  'other dies',
] as const;
export type SoundName = (typeof SOUND_NAMES)[number];

export interface SfxStats {
  /** Sounds playing now, the most at once so far, the cap, and how many were played and dropped. */
  voices: number;
  peakVoices: number;
  cap: number;
  played: number;
  dropped: number;
  /** Whether the context exists and runs (it waits for the first touch or key). */
  running: boolean;
  /** Muted: the audio time (`currentTime`) from which the bus is silent (the mute's ramp is over); null when not muted. */
  quietFrom: number | null;
  /** How much audio the meter holds, in seconds (its window): a read just after `quietFrom` still sees what came before. */
  meterWindow: number;
}

const _at = new THREE.Vector3();
const _to = new THREE.Vector3();

type Wave = OscillatorType;

export class Sfx {
  muted: boolean;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private meterData: Float32Array<ArrayBuffer> | null = null;
  private noise: AudioBuffer | null = null;
  private volume: number;
  private places: SfxPlaces | null;
  private radius: number;
  private readonly ears = new THREE.Vector3();
  private readonly right = new THREE.Vector3(1, 0, 0);
  private hasEars = false;
  private readonly voices = new VoiceSlots(SFX_LOOK.voices, SFX_LOOK.worldVoices);
  private readonly gates = {
    hit: new RateGate(1 / SFX_LOOK.hitsPerSecond, SFX_LOOK.hitsPerSecond, 1),
    die: new RateGate(1 / SFX_LOOK.deathsPerSecond, SFX_LOOK.deathsPerSecond, 1),
    hurt: new RateGate(0.2, 4, 1),
    other: new RateGate(0.25, 4, 1),
    orb: new RateGate(0.045, 12, 1),
  };
  private readonly alsoMuted = new Set<{ muted: boolean }>();
  private source: SfxSource | null = null;
  private unsubscribe: Array<() => void> = [];
  // Streaks and the round, between frames.
  private orbStreak = 0;
  private orbAt = -1e9;
  private phase: RoundInfo['phase'] | null = null;
  private endsAt: number | null = null;
  private leftBefore = Infinity;
  private me: { level: number; shield: number } | null = null;
  private quietFrom: number | null = null;

  constructor(options: SfxOptions = {}) {
    this.muted = storageGet(MUTE_KEY) === '1';
    this.volume = options.volume ?? SFX_LOOK.volume;
    this.places = options.places ?? null;
    this.radius = options.radius ?? options.places?.radius ?? 100;
    if (this.places) this.places.onBlob = this.blobSeen;
    // The engine's context: built on the first touch or key (or at once when it already runs).
    onAudio((ctx: AudioContext) => this.build(ctx));
  }

  // --- Set-up --------------------------------------------------------------------------------------------------

  private build(ctx: AudioContext): void {
    if (this.ctx) return;
    this.ctx = ctx;
    // master (volume, mute) -> compressor (evens out a crowd) -> soft clipper (never past full scale) -> meter -> out
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 8;
    comp.ratio.value = 12;
    comp.attack.value = 0.002;
    comp.release.value = 0.15;
    const clip = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 1.4) / Math.tanh(1.4) * 0.97;
    }
    clip.curve = curve;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    master.connect(comp).connect(clip).connect(analyser).connect(ctx.destination);
    this.master = master;
    this.bus = master;
    this.analyserNode = analyser;
    this.meterData = new Float32Array(analyser.fftSize);
    const len = Math.floor(ctx.sampleRate);
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  /** The layer (positions of enemies and players, and blob sightings). */
  setPlaces(places: SfxPlaces | null, radius?: number): void {
    if (this.places && this.places.onBlob === this.blobSeen) this.places.onBlob = null;
    this.places = places;
    if (places) places.onBlob = this.blobSeen;
    if (radius) this.radius = radius;
  }

  /** The planet's radius in metres (a new round's world). */
  setRadius(radius: number): void {
    this.radius = radius;
  }

  /**
   * Listens to the session: wave, hits, took, death, saved, spawn, phase, offer, picked, banked, me. Returns a
   * function that stops listening.
   */
  attach(source: SfxSource): () => void {
    this.detach();
    this.source = source;
    this.setRound(source.round);
    this.unsubscribe = [
      source.on('wave', (m) => this.onWave(m)),
      source.on('hits', (m) => this.onHits(m)),
      source.on('took', (m) => this.onTook(m)),
      source.on('death', (m) => this.onDeath(m)),
      source.on('saved', (m) => this.onSaved(m)),
      source.on('spawn', (m) => this.onSpawn(m)),
      source.on('phase', (m) => this.onPhase(m)),
      source.on('offer', () => this.cards()),
      source.on('picked', (m) => this.onPicked(m)),
      source.on('banked', (m) => this.onBanked(m)),
      source.on('me', (m) => this.onMe(m)),
      source.on('welcome', (w) => {
        this.me = null;
        this.orbStreak = 0;
        // A late joiner (or a reconnect) gets no phase message for the round it lands in: the welcome carries it.
        this.setRound(w.round);
      }),
    ];
    return () => this.detach();
  }

  /** Stops listening to the round: its messages, its ticks and the blobs the layer sees (`setPlaces` stays). */
  detach(): void {
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    this.source = null;
    this.setRound(null);
  }

  private setRound(round: RoundInfo | null): void {
    this.phase = round?.phase ?? null;
    this.endsAt = round?.endsAt ?? null;
    this.leftBefore = Infinity;
  }

  /**
   * Once a frame: the local skater's position (planet metres, the layer's space) and the camera's right vector (unit,
   * the same space). Sounds are heard from `ears`; the countdown and the last ten seconds tick from here.
   */
  frame(ears: THREE.Vector3, right: THREE.Vector3): void {
    this.ears.copy(ears);
    this.right.copy(right);
    this.hasEars = true;
    const src = this.source;
    if (!src || this.endsAt === null) return;
    const left = this.endsAt - src.roomTime();
    if (this.phase === 'countdown') {
      if (crossedSecond(this.leftBefore, left, 3)) this.play('countdown');
    } else if (this.phase === 'playing') {
      const s = crossedSecond(this.leftBefore, left, 10);
      if (s) this.lastTen(s);
    }
    this.leftBefore = left;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    storageSet(MUTE_KEY, muted ? '1' : '0');
    for (const a of this.alsoMuted) a.muted = muted;
    this.quietFrom = null;
    if (this.ctx && this.master) {
      const end = this.rampMaster(muted ? 0 : this.volume);
      if (muted) this.quietFrom = end;
    }
  }

  /** The master gain to `value` in a straight line over `GAIN_RAMP`, from where it is now; returns when it lands. */
  private rampMaster(value: number): number {
    const ctx = this.ctx!;
    const g = this.master!.gain;
    const now = ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(value, now + GAIN_RAMP);
    return now + GAIN_RAMP;
  }

  /** Master volume 0..1. */
  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.ctx && this.master && !this.muted) this.rampMaster(this.volume);
  }

  /**
   * Another sound source that `setMuted` should silence too (the skateboard's `SkateAudio`, whose `muted` it reads):
   * one mute for everything. Returns a function that lets go of it.
   */
  muteWith(audio: { muted: boolean }): () => void {
    this.alsoMuted.add(audio);
    audio.muted = this.muted;
    return () => this.alsoMuted.delete(audio);
  }

  stats(): SfxStats {
    const ctx = this.ctx;
    return {
      voices: ctx ? this.voices.busy(ctx.currentTime) : 0,
      peakVoices: this.voices.peak,
      cap: this.voices.total,
      played: this.voices.played,
      dropped: this.voices.dropped,
      running: !!ctx && ctx.state === 'running',
      quietFrom: this.muted ? (this.quietFrom ?? 0) : null,
      meterWindow: ctx && this.analyserNode ? this.analyserNode.fftSize / ctx.sampleRate : 0,
    };
  }

  /** The level on the bus right now (after the clipper): the largest sample and the RMS of the last ~40 ms. */
  meter(): { peak: number; rms: number } {
    const a = this.analyserNode;
    const d = this.meterData;
    if (!a || !d) return { peak: 0, rms: 0 };
    a.getFloatTimeDomainData(d);
    let peak = 0;
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
      const v = Math.abs(d[i]);
      if (v > peak) peak = v;
      sum += v * v;
    }
    return { peak, rms: Math.sqrt(sum / d.length) };
  }

  /** The bus's meter (for a test that reads it itself). */
  get analyser(): AnalyserNode | null {
    return this.analyserNode;
  }

  dispose(): void {
    this.detach();
    if (this.places && this.places.onBlob === this.blobSeen) this.places.onBlob = null;
    this.master?.disconnect();
    this.master = this.bus = null;
    this.alsoMuted.clear();
  }

  // --- What the game says directly -----------------------------------------------------------------------------

  /** A trick landed in a combo at multiplier `multiplier` (1, 2, 3...): a tick that climbs with the combo. */
  trick(multiplier: number): void {
    const v = this.voice(null, 1, 0.25, true);
    if (!v) return;
    const t = v.t;
    const f = SFX_LOOK.trickBase * trickRatio(multiplier);
    this.tone(v.out, 'triangle', f, f, t, 0.003, 0.14, 0.22);
    this.tone(v.out, 'square', f * 2, f * 2, t, 0.002, 0.05, 0.035);
    this.hiss(v.out, 'highpass', 5000, 0.7, t, 0.001, 0.02, 0.08);
  }

  /** You bailed (a fall) or slammed (hit something hard). */
  bail(slam = false): void {
    const v = this.voice(null, 1, slam ? 0.45 : 0.3, true);
    if (!v) return;
    const t = v.t;
    this.hiss(v.out, 'bandpass', 700, 0.8, t, 0.003, slam ? 0.25 : 0.18, slam ? 0.5 : 0.35, 300);
    this.tone(v.out, 'sine', 150, 50, t, 0.004, 0.22, slam ? 0.6 : 0.4);
    if (slam) {
      this.hiss(v.out, 'bandpass', 1400, 1.2, t + 0.09, 0.002, 0.12, 0.35, 600);
      this.tone(v.out, 'sine', 110, 40, t + 0.09, 0.004, 0.25, 0.45);
    }
  }

  // --- The room's messages (wired by `attach`; public so a page or a test can drive them) ----------------------

  onWave(m: WaveMsg): void {
    const board = this.source?.players.get(m.by)?.board;
    const deck: WaveDeck = board === 'b-fire' ? 'fire' : board === 'b-ice' ? 'ice' : 'plain';
    _at.set(m.at[0], m.at[1], m.at[2]).normalize().multiplyScalar(this.R);
    this.wave(m.damage, m.after, deck, m.by === this.source?.you ? null : _at);
  }

  onHits(m: HitsMsg): void {
    const you = this.source?.you;
    for (const h of m.h) {
      if (h[0] === 1) {
        if (h[1] === you && h[2] > 0) this.hurt();
        continue;
      }
      const at = this.places?.enemyPosition(h[1], _at) ? _at : null;
      if (h[3]) this.enemyDies(at);
      else this.enemyHit(at);
    }
  }

  onTook(m: TookMsg): void {
    if (!m.by || m.by !== this.source?.you) return;
    for (let i = 0; i < m.ids.length; i++) this.orb();
  }

  onDeath(m: DeathMsg): void {
    if (m.id === this.source?.you) this.dead();
    else {
      _at.set(m.at[0], m.at[1], m.at[2]);
      this.otherDies(_at);
    }
  }

  onSaved(m: SavedMsg): void {
    if (m.id === this.source?.you) this.secondWind(null);
    else if (this.places?.playerPosition(m.id, _at)) this.secondWind(_at);
  }

  onSpawn(m: SpawnMsg): void {
    if (m.id === this.source?.you) this.respawn(null);
  }

  onPhase(m: PhaseMsg): void {
    const before = this.phase;
    this.phase = m.round.phase;
    this.endsAt = m.round.endsAt;
    this.leftBefore = Infinity;
    if (m.round.phase === 'playing' && before === 'countdown') this.play('go');
    else if (before === 'playing' && m.round.phase !== 'playing') this.play('round over');
  }

  onPicked(m: PickedMsg): void {
    if (m.id === this.source?.you) this.play('card picked');
  }

  onBanked(m: BankedMsg): void {
    if (m.by === this.source?.you) this.combo(m.total, null);
    else if (this.places?.playerPosition(m.by, _at)) this.combo(m.total, _at);
  }

  onMe(m: PrivateState): void {
    const before = this.me;
    if (before) {
      if (m.level > before.level) this.play('level up');
      if (m.alive && m.shield > 0.05 && before.shield <= 0.05) this.play('shield up');
      else if (m.alive && m.shield <= 0.05 && before.shield > 0.05) this.play('shield gone');
      before.level = m.level;
      before.shield = m.shield;
    } else this.me = { level: m.level, shield: m.shield };
  }

  // --- Sounds --------------------------------------------------------------------------------------------------

  /** Any sound by name, `at` a place in planet metres (null: where you are), `strength` 0..1 where it has one. */
  play(name: SoundName, at: THREE.Vector3 | null = null, strength = 1): void {
    switch (name) {
      case 'trick':
        return this.trick(1 + Math.round(strength * 6));
      case 'combo':
        return this.combo(300, at);
      case 'combo big':
        return this.combo(12000, at);
      case 'wave':
        return this.wave(25 * strength, false, 'plain', at);
      case 'wave big':
        return this.wave(200 * strength, false, 'plain', at);
      case 'aftershock':
        return this.wave(30 * strength, true, 'plain', at);
      case 'wave fire':
        return this.wave(60 * strength, false, 'fire', at);
      case 'wave ice':
        return this.wave(60 * strength, false, 'ice', at);
      case 'enemy hit':
        return this.enemyHit(at);
      case 'enemy dies':
        return this.enemyDies(at);
      case 'orb':
        this.orbStreak = 0;
        return this.orb();
      case 'orb streak':
        return this.orb();
      case 'level up':
        return this.chord(null, [0, 4, 7, 12, 16], SFX_LOOK.levelBase, 0.07, 'triangle', 0.3, 0.17, true, 2093);
      case 'cards':
        return this.cards();
      case 'card picked':
        return this.chord(null, [0, 7], 659, 0.07, 'triangle', 0.22, 0.2, true);
      case 'hurt':
        return this.hurt();
      case 'dead':
        return this.dead();
      case 'respawn':
        return this.respawn(at);
      case 'second wind':
        return this.secondWind(at);
      case 'shield up':
        return this.shieldUp();
      case 'shield gone':
        return this.shieldGone();
      case 'blob incoming':
        return this.blobIncoming(at, 1.2);
      case 'splash':
        return this.splashAt(at);
      case 'bail':
        return this.bail(false);
      case 'slam':
        return this.bail(true);
      case 'countdown': {
        const v = this.voice(null, 1, 0.2, true);
        if (v) this.tone(v.out, 'sine', 880, 880, v.t, 0.003, 0.14, 0.3);
        return;
      }
      case 'go':
        return this.chord(null, [0, 4, 7, 12], 880, 0, 'triangle', 0.6, 0.11, true);
      case 'last ten':
        return this.lastTen(Math.max(1, Math.round(10 - strength * 9)));
      case 'round over':
        return this.chord(null, [7, 4, 0, -12], 392, 0.18, 'sawtooth', 0.5, 0.12, true);
      case 'other dies':
        return this.otherDies(at);
    }
  }

  /** A combo banked: an arpeggio as long as the total is big, and a shimmer under the big ones. */
  private combo(total: number, at: THREE.Vector3 | null): void {
    const size = bankSize(total);
    const notes = 3 + Math.round(size * 4);
    const steps = [0, 4, 7, 12, 16, 19, 24];
    const v = this.voice(at, at ? 0.5 : 1, notes * 0.055 + 0.7, at === null, SFX_LOOK.farOther);
    if (!v) return;
    for (let i = 0; i < notes; i++) {
      const f = SFX_LOOK.comboBase * 2 ** (steps[i] / 12);
      this.tone(v.out, 'triangle', f, f, v.t + i * 0.055, 0.004, 0.28, 0.15);
      this.tone(v.out, 'sine', f * 2, f * 2, v.t + i * 0.055, 0.004, 0.18, 0.05);
    }
    if (size > 0.3) this.hiss(v.out, 'highpass', 6000, 0.7, v.t + 0.05, notes * 0.05, 0.5, 0.1 * size);
  }

  /** A shockwave: a thump and a whoosh by damage, an aftershock quieter and higher; fire crackles, ice rings. */
  private wave(damage: number, after: boolean, deck: WaveDeck, at: THREE.Vector3 | null): void {
    const k = waveLoudness(damage, WAVE_LOOK.weakDamage, WAVE_LOOK.strongDamage);
    const level = (0.4 + 0.6 * k) * (after ? 0.5 : 1);
    const len = 0.35 + 0.4 * k;
    const v = this.voice(at, level, len + 0.1, at === null, SFX_LOOK.farWave * (0.6 + 0.6 * k));
    if (!v) return;
    const t = v.t;
    const f0 = after ? 170 : 115 - 25 * k;
    this.tone(v.out, 'sine', f0, f0 * 0.35, t, 0.004, len * 0.8, 0.55);
    this.hiss(v.out, 'lowpass', 2600, 0.9, t, 0.01, len, 0.3, after ? 900 : 260);
    if (deck === 'fire') {
      for (let i = 0; i < 7; i++) this.hiss(v.out, 'bandpass', 1800 + Math.random() * 2500, 3, t + Math.random() * len, 0.001, 0.03, 0.18);
    } else if (deck === 'ice') {
      const parts = [2637, 3520, 4186];
      for (let i = 0; i < parts.length; i++) {
        const f = parts[i] * (1 + (Math.random() - 0.5) * 0.04);
        this.tone(v.out, 'sine', f, f, t + 0.02 + i * 0.03, 0.002, 0.45, 0.05);
      }
    }
  }

  /** A hit in the swarm: a short slap, varied, gated to a steady patter. */
  private enemyHit(at: THREE.Vector3 | null): void {
    if (!this.ctx || !this.gates.hit.take(this.ctx.currentTime)) return;
    const v = this.voice(at, 0.45, 0.09, false, SFX_LOOK.farSwarm);
    if (!v) return;
    const f = 900 + Math.random() * 900;
    this.hiss(v.out, 'bandpass', f, 1.5, v.t, 0.002, 0.05, 0.3);
    const p = 220 + Math.random() * 120;
    this.tone(v.out, 'sine', p, p * 0.6, v.t, 0.002, 0.05, 0.12);
  }

  /** An enemy popping: a bloop that drops, pitch varied so a dozen in a row do not drone. */
  private enemyDies(at: THREE.Vector3 | null): void {
    if (!this.ctx || !this.gates.die.take(this.ctx.currentTime)) return;
    const v = this.voice(at, 0.55, 0.2, false, SFX_LOOK.farSwarm);
    if (!v) return;
    const f = 360 + Math.random() * 200;
    this.tone(v.out, 'sine', f, f * 0.35, v.t, 0.003, 0.14, 0.32);
    this.hiss(v.out, 'lowpass', 1800, 0.8, v.t, 0.002, 0.12, 0.16, 400);
  }

  /** An orb taken: a bell that climbs a semitone an orb while the streak lasts. */
  private orb(): void {
    const ctx = this.ctx;
    if (!ctx || !this.gates.orb.take(ctx.currentTime)) return;
    const now = ctx.currentTime;
    this.orbStreak = now - this.orbAt < SFX_LOOK.streakGap ? this.orbStreak + 1 : 0;
    this.orbAt = now;
    const v = this.voice(null, 1, 0.25, true);
    if (!v) return;
    const f = SFX_LOOK.orbBase * streakRatio(this.orbStreak);
    this.tone(v.out, 'sine', f, f, v.t, 0.002, 0.18, 0.18);
    this.tone(v.out, 'sine', f * 2.01, f * 2.01, v.t, 0.002, 0.09, 0.06);
  }

  /** Cards opening: a swish up and two chimes. */
  private cards(): void {
    const v = this.voice(null, 1, 0.6, true);
    if (!v) return;
    this.hiss(v.out, 'bandpass', 400, 2, v.t, 0.15, 0.2, 0.14, 3000);
    this.tone(v.out, 'triangle', 784, 784, v.t + 0.12, 0.004, 0.35, 0.12);
    this.tone(v.out, 'triangle', 1175, 1175, v.t + 0.2, 0.004, 0.35, 0.12);
  }

  private hurt(): void {
    if (!this.ctx || !this.gates.hurt.take(this.ctx.currentTime)) return;
    const v = this.voice(null, 1, 0.25, true);
    if (!v) return;
    this.tone(v.out, 'sine', 180, 70, v.t, 0.003, 0.18, 0.45);
    this.tone(v.out, 'sawtooth', 140, 90, v.t, 0.003, 0.12, 0.07);
  }

  /** You died: a sinking slide over a heavy thump. */
  private dead(): void {
    const v = this.voice(null, 1, 1.05, true);
    if (!v) return;
    this.tone(v.out, 'sawtooth', 330, 90, v.t, 0.01, 0.9, 0.09);
    this.tone(v.out, 'triangle', 220, 60, v.t, 0.01, 0.9, 0.12);
    this.tone(v.out, 'sine', 120, 40, v.t, 0.004, 0.5, 0.55);
  }

  /** Someone else died over there. */
  private otherDies(at: THREE.Vector3 | null): void {
    if (!this.ctx || !this.gates.other.take(this.ctx.currentTime)) return;
    const v = this.voice(at, 0.45, 0.6, false, SFX_LOOK.farOther);
    if (!v) return;
    this.tone(v.out, 'triangle', 300, 110, v.t, 0.01, 0.5, 0.15);
    this.tone(v.out, 'sine', 110, 45, v.t, 0.004, 0.35, 0.35);
  }

  /** You came back: a rising sweep and a ping. */
  private respawn(at: THREE.Vector3 | null): void {
    const v = this.voice(at, 1, 1.0, at === null, SFX_LOOK.farOther);
    if (!v) return;
    this.tone(v.out, 'sine', 220, 880, v.t, 0.35, 0.45, 0.14);
    this.hiss(v.out, 'bandpass', 500, 1.5, v.t, 0.3, 0.4, 0.05, 4000);
    this.tone(v.out, 'sine', 1760, 1760, v.t + 0.45, 0.003, 0.4, 0.08);
  }

  /** Second Wind: a bright rising triad over a whoosh. */
  private secondWind(at: THREE.Vector3 | null): void {
    const v = this.voice(at, at ? 0.5 : 1, 0.8, at === null, SFX_LOOK.farOther);
    if (!v) return;
    const steps = [0, 4, 7, 12];
    for (let i = 0; i < steps.length; i++) {
      const f = 784 * 2 ** (steps[i] / 12);
      this.tone(v.out, 'sine', f, f, v.t + i * 0.04, 0.004, 0.45, 0.1);
    }
    this.hiss(v.out, 'highpass', 2000, 0.7, v.t, 0.08, 0.4, 0.12);
  }

  private shieldUp(): void {
    const v = this.voice(null, 1, 0.6, true);
    if (!v) return;
    this.tone(v.out, 'sine', 880, 880, v.t, 0.06, 0.5, 0.1);
    this.tone(v.out, 'sine', 1320, 1320, v.t, 0.08, 0.45, 0.07);
    this.hiss(v.out, 'highpass', 3000, 0.7, v.t, 0.05, 0.3, 0.05, 8000);
  }

  private shieldGone(): void {
    const v = this.voice(null, 1, 0.3, true);
    if (!v) return;
    this.tone(v.out, 'triangle', 1320, 440, v.t, 0.003, 0.25, 0.12);
  }

  /** A blob coming at you: a whistle rising for as long as it flies, from where it was spat. */
  private blobIncoming(at: THREE.Vector3 | null, flight: number): void {
    const f = Math.max(0.3, Math.min(2.5, flight));
    const v = this.voice(at, 0.9, f + 0.1, true, SFX_LOOK.farSwarm);
    if (!v) return;
    // Heard at once (a slow swell was too quiet to warn), held while it flies, with a warble so it reads as a threat.
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(650, v.t);
    o.frequency.exponentialRampToValueAtTime(1500, v.t + f);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 11;
    const depth = ctx.createGain();
    depth.gain.value = 40;
    lfo.connect(depth).connect(o.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, v.t);
    g.gain.linearRampToValueAtTime(0.16, v.t + 0.06);
    g.gain.setValueAtTime(0.16, v.t + f - 0.08);
    g.gain.linearRampToValueAtTime(0.0001, v.t + f);
    o.connect(g).connect(v.out);
    o.start(v.t);
    lfo.start(v.t);
    o.stop(v.t + f + 0.02);
    lfo.stop(v.t + f + 0.02);
  }

  private splashAt(at: THREE.Vector3 | null): void {
    const v = this.voice(at, 0.8, 0.35, false, SFX_LOOK.farSwarm);
    if (!v) return;
    this.hiss(v.out, 'lowpass', 3000, 0.6, v.t, 0.004, 0.3, 0.28, 500);
    this.tone(v.out, 'sine', 200, 90, v.t, 0.003, 0.12, 0.15);
  }

  /** A tick of the last ten seconds: a wood block, higher for the last three. */
  private lastTen(second: number): void {
    const v = this.voice(null, 1, 0.12, true);
    if (!v) return;
    const f = second <= 3 ? 1600 : 1200;
    this.tone(v.out, 'sine', f, f * 0.9, v.t, 0.001, 0.06, 0.28);
    this.hiss(v.out, 'bandpass', 2500, 3, v.t, 0.001, 0.02, 0.12);
  }

  /** Notes `steps` semitones above `base`, `gap` seconds apart (0: together), with an optional sparkle on top. */
  private chord(at: THREE.Vector3 | null, steps: readonly number[], base: number, gap: number, type: Wave, decay: number, peak: number, priority: boolean, sparkle = 0): void {
    const v = this.voice(at, 1, steps.length * gap + decay + 0.3, priority);
    if (!v) return;
    for (let i = 0; i < steps.length; i++) {
      const f = base * 2 ** (steps[i] / 12);
      if (type === 'sawtooth') this.hiss(v.out, 'lowpass', f * 3, 0.5, v.t + i * gap, 0.01, decay, 0.02);
      this.tone(v.out, type, f, f, v.t + i * gap, 0.006, decay, peak);
    }
    if (sparkle) this.tone(v.out, 'sine', sparkle, sparkle, v.t + steps.length * gap, 0.003, 0.5, 0.05);
  }

  private readonly blobSeen = (from: THREE.Vector3, target: THREE.Vector3, flight: number): void => {
    // A blob is the round's news: not heard when the sounds are not listening to a round in play (detached, or the
    // round over while the layer still shows a late snapshot's blob).
    if (!this.hasEars || !this.source || this.phase !== 'playing') return;
    // Only blobs landing near you are heard (a blob anywhere else is not news).
    _to.copy(target).multiplyScalar(this.R);
    if (_to.distanceTo(this.ears) > SFX_LOOK.blobNear) return;
    _at.copy(from).multiplyScalar(this.R);
    this.blobIncoming(_at, flight);
  };

  // --- The old flight game's names, kept for callers written against them ----------------------------------------

  /** Something blown apart (now: an enemy popping). */
  pop(): void {
    this.enemyDies(null);
  }

  /** (Now: a blob's splash.) */
  splash(): void {
    this.splashAt(null);
  }

  /** (Now: a hit in the swarm.) */
  impact(): void {
    this.enemyHit(null);
  }

  /** (Now: a trick tick.) */
  shoot(_pan = 0): void {
    void _pan;
    this.trick(1);
  }

  /** (Now: the respawn sweep.) */
  warp(): void {
    this.respawn(null);
  }

  /** (No engine on a skateboard: the board's own sounds roll.) */
  engine(_level = 0, _boost = 0): void {
    void _level;
    void _boost;
  }

  // --- Building blocks -----------------------------------------------------------------------------------------

  /** The planet's radius: the layer's when it has one (it follows a new round's world), else the one given. */
  private get R(): number {
    return this.places?.radius ?? this.radius;
  }

  private get live(): AudioContext | null {
    const ctx = this.ctx ?? (audioContext() as AudioContext | null);
    if (ctx && !this.ctx) this.build(ctx);
    return this.ctx && this.bus && !this.muted && this.ctx.state === 'running' ? this.ctx : null;
  }

  /**
   * A voice for one sound: its gain (level times how far it is) and pan into the bus, holding a slot for `length`
   * seconds; null when it is muted, too far, or the cap is reached. `at` null: where you are.
   */
  private voice(at: THREE.Vector3 | null, level: number, length: number, priority: boolean, far: number = SFX_LOOK.farSwarm): { out: AudioNode; t: number } | null {
    const ctx = this.live;
    if (!ctx || !this.bus) return null;
    let gain = level;
    let pan = 0;
    if (at && this.hasEars) {
      const a = audibility(at.distanceTo(this.ears), SFX_LOOK.near, far);
      if (a < 0.02) return null;
      gain *= a;
      pan = panOf(at, this.ears, this.right);
    }
    const t = ctx.currentTime + 0.005;
    if (!this.voices.take(ctx.currentTime, t + length, priority)) return null;
    const g = ctx.createGain();
    g.gain.value = gain;
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p).connect(this.bus);
    } else g.connect(this.bus);
    return { out: g, t };
  }

  /** A tone from `f0` gliding to `f1`, rising in `attack` and dying over `decay`. */
  private tone(dest: AudioNode, type: Wave, f0: number, f1: number, t: number, attack: number, decay: number, peak: number): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + attack + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + attack + decay + 0.03);
  }

  /** Filtered noise; `sweepTo` moves the filter there over the sound. */
  private hiss(dest: AudioNode, type: BiquadFilterType, freq: number, q: number, t: number, attack: number, decay: number, peak: number, sweepTo = 0): void {
    const ctx = this.ctx!;
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    n.playbackRate.value = 0.85 + Math.random() * 0.3;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + attack + decay);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    n.connect(f).connect(g).connect(dest);
    n.start(t, Math.random() * 0.4);
    n.stop(t + attack + decay + 0.03);
  }
}
