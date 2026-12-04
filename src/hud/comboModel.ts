/**
 * The combo's view model: what the combo widget shows, decided without the DOM so it can be tested.
 *
 * The game feeds it the running combo as data (`set`, every frame or whenever it changes) and two events (`bank`,
 * `bail`). The model owns presentation and timing: which tricks of a long string still fit (newest always), how big
 * the type is, which repeats have decayed, the grind that is still ticking, the link window, the banked total's grade
 * and how long the bank or the bail stays on screen.
 */
import { trickDef, trickPoints, type ComboScore, type ComboTrick } from '../shared/rules';

export interface ComboInput {
  tricks: readonly ComboTrick[];
  /** `scoreCombo(tricks, stats.multGrowth)`. */
  score: ComboScore;
  /** Seconds left in the link window, or null while a trick is under way (in the air, on a rail). */
  linkLeft: number | null;
  /** The link window's full length (`stats.linkWindow`). */
  linkFull: number;
  /**
   * Seconds before the line lets go of a grinding board (`tracker.grindLeft`: GRIND_MAX_SECONDS from the grind's
   * start), or null/absent. In its last GRIND_WARNING_SECONDS the link bar shows it draining, urgent.
   */
  grindLeft?: number | null;
}

/** The grind's end is shown this long before it comes (the link bar, urgent, draining to the pop). */
export const GRIND_WARNING_SECONDS = 2;

export type ComboPhase = 'idle' | 'live' | 'banked' | 'bailed';
export type ComboSize = 'l' | 'm' | 's';
export type ComboEvent = 'start' | 'trick' | 'mult' | 'bank' | 'bail' | 'clear';

export interface ComboPiece {
  label: string;
  /** Points after the repeat decay. */
  points: number;
  /** Share of the trick's undecayed points (1 for a first time). */
  share: number;
  /** A repeat worth less than the first time. */
  decayed: boolean;
  /** A grind still going: its time and points tick. */
  live: boolean;
  seconds: number;
}

export interface Grade {
  min: number;
  word: string;
  /** 0 (smallest) up: how hard the bank is shown. */
  tier: number;
}

/** Banked totals and their words, biggest first. A combo under the first threshold makes no shockwave either. */
export const GRADES: readonly Grade[] = [
  { min: 60000, word: 'PLANET SHREDDER!', tier: 6 },
  { min: 25000, word: 'UNREAL!!', tier: 5 },
  { min: 10000, word: 'INSANE!', tier: 4 },
  { min: 4000, word: 'GNARLY!', tier: 3 },
  { min: 1500, word: 'SICK!', tier: 2 },
  { min: 600, word: 'SWEET!', tier: 1 },
  { min: 150, word: 'NICE', tier: 0 },
];

export const gradeOf = (total: number): Grade | null => GRADES.find((g) => total >= g.min) ?? null;

/** A banked combo smaller than this is not celebrated as a new best (the round's first ollie would be one). */
export const BEST_MIN = 300;

/** How long the result stays (seconds); a bigger grade stays a little longer. */
export const HOLD = { bank: 1.5, bankPerTier: 0.15, bail: 1.3 };

/** After a bank or a bail, the same tricks arriving again this soon are the old combo, not a new one. */
const STALE_SECONDS = 0.3;

/** Type scale for the trick string by its full length, and each size's factor of the largest font. */
const SIZES: ReadonlyArray<{ size: ComboSize; upTo: number; factor: number }> = [
  { size: 'l', upTo: 22, factor: 1 },
  { size: 'm', upTo: 40, factor: 0.8 },
  { size: 's', upTo: Infinity, factor: 0.66 },
];
/** Width of an average character of the trick string, in ems (measured: Arial Black italic, mixed case, about 0.45). */
export const CHAR_EM = 0.52;
const JOIN = ' + ';

export interface ComboView {
  phase: ComboPhase;
  /** The tricks that fit, oldest first, newest last. */
  pieces: readonly ComboPiece[];
  /** Older tricks left off the front. */
  hidden: number;
  size: ComboSize;
  base: number;
  multiplier: number;
  total: number;
  /** Link window left, 0..1, or null while a trick is under way; in a grind's last GRIND_WARNING_SECONDS, that time left. */
  link: number | null;
  /** The last third of the link window, or a grind about to end. */
  urgent: boolean;
  grade: Grade | null;
  /** The banked total beat the round's best. */
  best: boolean;
  /** Changes whenever the trick string changes (labels, decay, count, fit), so the DOM is rebuilt only then. */
  version: number;
}

export class ComboModel {
  private phase: ComboPhase = 'idle';
  private all: ComboPiece[] = [];
  private shown: ComboPiece[] = [];
  private hidden = 0;
  private size: ComboSize = 'l';
  private base = 0;
  private multiplier = 0;
  private total = 0;
  private link: number | null = null;
  /** A grind in its last GRIND_WARNING_SECONDS: the line is about to let go of the board. */
  private grindEnding = false;
  private grade: Grade | null = null;
  private best = false;
  private bestKnown = 0;
  private bestAtStart = 0;
  private hold = 0;
  private sinceEnd = Infinity;
  private endedKey = '';
  private endedCount = 0;
  private lastKey = '';
  private lastCount = 0;
  private key = '';
  private version = 0;
  private widthPx = 900;
  private fontPx = 40;

  /** The width the string may take and the largest font size, in px (on resize). */
  setRoom(widthPx: number, fontPx: number): void {
    if (widthPx === this.widthPx && fontPx === this.fontPx) return;
    this.widthPx = Math.max(60, widthPx);
    this.fontPx = Math.max(8, fontPx);
    this.fit();
  }

  /** The player's best banked combo this round (from `PrivateState.bestCombo`). */
  setBest(best: number): void {
    // A new round resets it: follow it down as well as up.
    this.bestKnown = best;
    if (this.phase !== 'live') this.bestAtStart = best;
  }

  /** The running combo, or null when there is none. */
  set(input: ComboInput | null): ComboEvent[] {
    const events: ComboEvent[] = [];
    const tricks = input?.tricks ?? [];
    if (tricks.length === 0 || !input) {
      if (this.phase === 'live') {
        this.phase = 'idle';
        events.push('clear');
      }
      return events;
    }
    const key = tricks.map(keyOf).join('|');
    if (this.phase === 'banked' || this.phase === 'bailed') {
      // The game may still be holding the combo it just ended for a frame or two.
      if (this.sinceEnd < STALE_SECONDS && key.startsWith(this.endedKey) && tricks.length <= this.endedCount) return events;
    }
    if (this.phase !== 'live') {
      this.phase = 'live';
      this.grade = null;
      this.best = false;
      this.bestAtStart = this.bestKnown;
      this.all = [];
      events.push('start');
    }
    const before = this.all.length;
    const mult = this.multiplier;
    const s = input.score;
    const grinding = input.linkLeft === null && trickDef(tricks[tricks.length - 1].id)?.family === 'grind';
    this.all = tricks.map((t, i) => {
      const scored = s.tricks[i];
      const full = trickPoints(t);
      const points = scored ? scored.points : full;
      const share = full > 0 ? points / full : 1;
      return {
        label: scored?.label || labelFallback(t),
        points,
        share,
        decayed: share < 0.999,
        live: grinding && i === tricks.length - 1,
        seconds: t.seconds,
      };
    }).filter((p) => p.label !== '');
    this.base = s.base;
    this.multiplier = s.multiplier;
    this.total = s.total;
    this.link = input.linkLeft === null ? null : clamp01(input.linkLeft / Math.max(1e-6, input.linkFull));
    const grindLeft = input.grindLeft ?? null;
    this.grindEnding = grinding && grindLeft !== null && grindLeft <= GRIND_WARNING_SECONDS;
    if (this.grindEnding) this.link = clamp01(grindLeft! / GRIND_WARNING_SECONDS);
    if (tricks.length > before && before > 0) events.push('trick');
    if (this.multiplier > mult + 1e-9 && before > 0) events.push('mult');
    const newKey = this.all.map((p) => `${p.label}:${p.decayed ? Math.round(p.share * 100) : 1}:${p.live ? 1 : 0}`).join('|');
    if (newKey !== this.key) {
      this.key = newKey;
      this.fit();
    } else {
      // Same string (a grind ticking): fresh numbers, same nodes.
      this.shown = this.all.slice(this.all.length - this.shown.length);
    }
    this.lastKey = key;
    this.lastCount = tricks.length;
    return events;
  }

  /** The combo was banked; `total` is what was paid (the room's word, else the running total). */
  bank(total?: number): ComboEvent[] {
    const paid = Math.max(0, Math.round(total ?? this.total));
    this.total = paid;
    this.grade = gradeOf(paid);
    this.best = paid >= BEST_MIN && paid > this.bestAtStart;
    if (this.best) this.bestKnown = Math.max(this.bestKnown, paid);
    this.end('banked', HOLD.bank + HOLD.bankPerTier * (this.grade?.tier ?? 0));
    return ['bank'];
  }

  /** The skater bailed: the combo is lost. */
  bail(): ComboEvent[] {
    // A bail with no combo going loses nothing: nothing to say.
    if (this.phase !== 'live') return [];
    this.grade = null;
    this.best = false;
    this.end('bailed', HOLD.bail);
    return ['bail'];
  }

  /** Advances the bank and bail displays (seconds of real time). */
  step(dt: number): ComboEvent[] {
    this.sinceEnd += dt;
    if (this.phase !== 'banked' && this.phase !== 'bailed') return [];
    this.hold -= dt;
    if (this.hold > 0) return [];
    this.phase = 'idle';
    return ['clear'];
  }

  view(): ComboView {
    return {
      phase: this.phase,
      pieces: this.shown,
      hidden: this.hidden,
      size: this.size,
      base: this.base,
      multiplier: this.multiplier,
      total: this.total,
      link: this.phase === 'live' ? this.link : null,
      urgent: this.phase === 'live' && this.link !== null && (this.grindEnding || this.link < 1 / 3),
      grade: this.grade,
      best: this.best,
      version: this.version,
    };
  }

  private end(phase: 'banked' | 'bailed', hold: number): void {
    this.phase = phase;
    this.hold = hold;
    this.sinceEnd = 0;
    this.endedKey = this.lastKey;
    this.endedCount = this.lastCount;
    this.link = null;
    this.grindEnding = false;
  }

  /** Picks the type size by the whole string's length, then keeps the newest tricks that fit the width. */
  private fit(): void {
    // A decayed share ("56%") and a ticking grind ("1.7s +429") take room of their own.
    const labels = this.all.map((p) => p.label + (p.decayed ? '000' : '') + (p.live ? '0000000000' : ''));
    const fullLen = labels.join(JOIN).length;
    const tier = SIZES.find((s) => fullLen <= s.upTo) ?? SIZES[SIZES.length - 1];
    const budget = Math.floor(this.widthPx / (this.fontPx * tier.factor * CHAR_EM));
    const { keep } = fitNewest(labels, budget);
    this.size = tier.size;
    this.hidden = this.all.length - keep;
    this.shown = this.all.slice(this.all.length - keep);
    this.version++;
  }
}

/**
 * How many of the newest labels fit `budget` characters joined with " + ", leaving room for a "+N" chip when some
 * are dropped. Always at least one: the newest trick is always shown.
 */
export function fitNewest(labels: readonly string[], budget: number): { keep: number } {
  const n = labels.length;
  if (n === 0) return { keep: 0 };
  let len = labels[n - 1].length;
  let keep = 1;
  for (let i = n - 2; i >= 0; i--) {
    const next = len + JOIN.length + labels[i].length;
    const chip = i > 0 ? 5 : 0; // "+12 " in front when older ones are still left off
    if (next + chip > budget) break;
    len = next;
    keep++;
  }
  return { keep };
}

const keyOf = (t: ComboTrick) => `${t.id}/${Math.round(t.spin)}`;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function labelFallback(t: ComboTrick): string {
  return trickDef(t.id)?.name ?? t.id;
}
