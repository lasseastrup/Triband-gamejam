/** Orbs: points lying on the ground ("Orbs" in GAME-DESIGN.md). */
export const ORBS = {
  /** Seconds an orb lies before it is gone... */
  lifetime: 40,
  /** ...blinking for the last this many. */
  blink: 8,
  minValue: 20,
  maxValue: 300,
  /** One drop makes at most this many orbs (a huge drop makes orbs worth more than maxValue). */
  maxPerDrop: 24,
  /** A drop scatters its orbs this far (metres) around where it fell. */
  scatter: 2.5,
  /**
   * Metres an orb keeps from every lot. A board rides up to a wall but not flush with it, and an orb drawn half in a
   * wall reads as lost; a metre out it is in plain sight on the pavement, and a rider passing along the wall (the
   * pick-up reach is 3 m at the least) takes it without aiming for it.
   */
  lotClear: 1,
  /** Metres apart the orbs of a drop are kept, at the least (two closer read as one). */
  apart: 0.3,
  /** Kill-bonus orbs belong to the killer for this long, then to anyone. */
  reserved: 8,
  /** Oldest orbs go first past this many on the ground. */
  maxOnGround: 400,
};

/** Splits `amount` points into orbs worth 20 to 300 each (fewer, bigger orbs for bigger drops). */
export function splitOrbs(amount: number): number[] {
  const total = Math.floor(amount);
  if (total < ORBS.minValue) return total > 0 ? [ORBS.minValue] : [];
  const byMax = Math.ceil(total / ORBS.maxValue);
  const byFeel = Math.round(total / 80);
  const n = Math.max(1, Math.min(ORBS.maxPerDrop, Math.floor(total / ORBS.minValue), Math.max(byMax, byFeel)));
  const each = Math.floor(total / n);
  const out = new Array<number>(n).fill(each);
  out[0] += total - each * n;
  return out;
}
