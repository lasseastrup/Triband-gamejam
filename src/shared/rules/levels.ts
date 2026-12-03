/** The XP curve and level-up offers ("Levelling" in GAME-DESIGN.md). */

/** XP from level `level` to the next: 400 + 250 × level (level 1 → 2 costs 650). */
export const xpToNext = (level: number): number => 400 + 250 * level;

/** Total XP needed to reach `level` from level 1. */
export function xpForLevel(level: number): number {
  let s = 0;
  for (let l = 1; l < level; l++) s += xpToNext(l);
  return s;
}

/** The level and the XP into it for a running total of XP. */
export function levelOf(totalXp: number): { level: number; into: number; next: number } {
  let level = 1;
  let left = Math.max(0, totalXp);
  while (left >= xpToNext(level)) {
    left -= xpToNext(level);
    level++;
  }
  return { level, into: left, next: xpToNext(level) };
}

export const OFFER = {
  cards: 3,
  /** Seconds to choose (shielded meanwhile) before the first card is taken for you. */
  timeout: 6,
};
