/**
 * Combos: each trick adds its points and grows the multiplier; a repeat within one combo is worth less each time;
 * when the link window runs out the combo is banked as points × multiplier. `scoreCombo` is THE scoring function:
 * the client's HUD and the room both call it on the same list of tricks, so they always agree.
 */
import { GRIND_MAX_SECONDS, spinsOf, trickDef, trickLabel, trickPoints, type ComboTrick } from './tricks';

export const COMBO = {
  /** Seconds after landing to start the next trick, before upgrades. */
  linkWindow: 1.6,
  /** A repeat of the same trick (same label) is worth this share of the last time. */
  repeatDecay: 0.75,
  /** A flip caught less than this far round is a bail (upstream TrickScorer). */
  catchToLand: 0.82,
  /** Seconds the board is stunned after a bail. */
  bailStun: 0.8,
  /**
   * A hard slam: an impact closing at this speed or more along the wall's normal is a bail. Measured in the yard: a long
   * push settles at 8 m/s, so a wall head-on or steeper than about 45° at full speed slams; glances under 35° do not.
   */
  slamSpeed: 5.5,
};

/** What a combo may hold before the room calls it implausible. */
export const COMBO_LIMITS = {
  maxTricks: 40,
  maxSpin: 1800,
  /** The longest grind taken: GRIND_MAX_SECONDS (the tracker never reports more) and a second of slack. */
  maxGrindSeconds: GRIND_MAX_SECONDS + 1,
  maxAirMetres: 30,
  /** No air trick takes less than this from pop to landing. */
  minAirSeconds: 0.3,
  /** Slack on the time check, for report timing and lag. */
  slackSeconds: 2,
};

export interface ScoredTrick {
  label: string;
  /** Points after the repeat decay. */
  points: number;
}

export interface ComboScore {
  tricks: ScoredTrick[];
  /** Sum of the tricks' points. */
  base: number;
  multiplier: number;
  /** What banking it pays: round(base × multiplier). */
  total: number;
}

/**
 * Scores a combo. The multiplier is 1 for the first trick and grows by `multGrowth` (1 before upgrades) for each
 * one after it, so n tricks are worth ×n as in upstream's TrickScorer.
 */
export function scoreCombo(tricks: readonly ComboTrick[], multGrowth: number): ComboScore {
  const seen = new Map<string, number>();
  const scored: ScoredTrick[] = [];
  let base = 0;
  for (const trick of tricks) {
    const label = trickLabel(trick);
    const n = seen.get(label) ?? 0;
    seen.set(label, n + 1);
    const points = trickPoints(trick) * Math.pow(COMBO.repeatDecay, n);
    scored.push({ label, points });
    base += points;
  }
  const multiplier = tricks.length === 0 ? 0 : 1 + (tricks.length - 1) * multGrowth;
  return { tricks: scored, base, multiplier, total: Math.round(base * Math.max(1, multiplier)) };
}

/** The least time the tricks can have taken, for the room's rate check. */
export function comboMinSeconds(tricks: readonly ComboTrick[]): number {
  let s = 0;
  for (const t of tricks) s += trickDef(t.id)?.family === 'grind' ? t.seconds : COMBO_LIMITS.minAirSeconds;
  return s;
}

/**
 * Why the room would refuse this combo, or null when it is plausible: known tricks the player has unlocked, amounts
 * in range and only where they belong, and no more tricks than the time since the last combo allows.
 */
export function comboProblem(
  tricks: readonly ComboTrick[],
  unlocked: ReadonlySet<string>,
  secondsSinceLast: number,
): string | null {
  const L = COMBO_LIMITS;
  if (tricks.length === 0) return 'empty';
  if (tricks.length > L.maxTricks) return 'too many tricks';
  for (const t of tricks) {
    const def = trickDef(t.id);
    if (!def) return `unknown trick ${t.id}`;
    if (!unlocked.has(t.id)) return `${t.id} is locked`;
    if (!(t.spin >= 0 && t.spin <= L.maxSpin)) return 'spin out of range';
    if (!(t.seconds >= 0 && t.seconds <= L.maxGrindSeconds)) return 'seconds out of range';
    if (!(t.metres >= 0 && t.metres <= L.maxAirMetres)) return 'metres out of range';
    if (def.family === 'grind' && t.spin > 0) return 'a grind does not spin';
    if (def.family !== 'grind' && t.seconds > 0) return 'only grinds last';
    if (def.family !== 'air' && t.metres > 0) return 'only airs have height';
    if (def.family === 'spin' && spinsOf(t.spin) === 0) return 'a spin under 180';
  }
  if (comboMinSeconds(tricks) > secondsSinceLast + L.slackSeconds) return 'too fast';
  return null;
}
