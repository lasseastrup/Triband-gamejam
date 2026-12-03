/**
 * Number, time and name formatting for the HUD. Pure functions, so they are tested in Node and the widgets never
 * format the same thing two ways.
 */

/** "1,234,567": grouped with thin-free commas (locale-independent, so screenshots and tests agree everywhere). */
export function formatPoints(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const v = Math.round(Math.abs(n));
  const s = String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return n < 0 && v !== 0 ? `-${s}` : s;
}

/** "980", "12.3K", "1.24M": short enough for a name tag or a scoreboard row on a phone. */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const sign = n < 0 ? '-' : '';
  const v = Math.abs(Math.round(n));
  if (v < 10000) return sign + formatPoints(v);
  if (v < 1e6) return `${sign}${trim(v / 1e3, v < 1e5 ? 1 : 0)}K`;
  if (v < 1e9) return `${sign}${trim(v / 1e6, v < 1e7 ? 2 : v < 1e8 ? 1 : 0)}M`;
  return `${sign}${trim(v / 1e9, 1)}B`;
}

/** Rounds down (a score never reads higher than it is) and drops trailing zeros. */
function trim(x: number, digits: number): string {
  const f = 10 ** digits;
  return String(Math.floor(x * f) / f);
}

/**
 * The round clock: "4:59" (whole seconds, rounded up, so it shows 0:00 only when time is up), and "9.4" with tenths
 * in the last `tenthsBelow` seconds, where every tenth matters.
 */
export function formatClock(seconds: number, tenthsBelow = 10): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  if (seconds < tenthsBelow) return (Math.ceil(seconds * 10) / 10).toFixed(1);
  const s = Math.ceil(seconds);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** A whole-second countdown: 3, 2, 1 (never 0 while time is left). */
export const countdownNumber = (seconds: number): number => Math.max(0, Math.ceil(seconds - 1e-6));

/** "1st", "2nd", "3rd", "4th", "11th", "22nd". */
export function ordinal(n: number): string {
  const v = Math.max(0, Math.floor(n));
  const tens = v % 100;
  if (tens >= 11 && tens <= 13) return `${v}th`;
  switch (v % 10) {
    case 1:
      return `${v}st`;
    case 2:
      return `${v}nd`;
    case 3:
      return `${v}rd`;
    default:
      return `${v}th`;
  }
}

/** "×3", "×3.5", "×3.25": the multiplier as a skating game prints it. */
export function formatMult(m: number): string {
  if (!Number.isFinite(m) || m <= 0) return '×1';
  return `×${Math.round(m * 100) / 100}`;
}

/** "1.6s" (one decimal). */
export const formatSeconds = (s: number): string => `${Math.max(0, s).toFixed(1)}s`;

let segmenter: { segment(s: string): Iterable<{ segment: string }> } | null | undefined;

/** User-perceived characters (an emoji with modifiers is one), so a name is cut where a reader would cut it. */
export function graphemes(s: string): string[] {
  if (segmenter === undefined) {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => typeof segmenter }).Segmenter;
    segmenter = Seg ? new Seg(undefined, { granularity: 'grapheme' }) : null;
  }
  if (segmenter) return Array.from(segmenter.segment(s), (x) => x.segment);
  return Array.from(s);
}

/** A name cut to `max` characters with an ellipsis; untrusted text stays text (callers use textContent). */
export function shortName(name: string, max: number): string {
  const g = graphemes(String(name ?? '').trim());
  if (g.length === 0) return 'Skater';
  return g.length <= max ? g.join('') : `${g.slice(0, Math.max(1, max - 1)).join('')}…`;
}
