/**
 * The players' helmet colours, in sRGB. Eight that tell apart at a glance on a phone, in sunlight and in shade, and
 * away from the bear's own browns and the board's wood: a player is `PLAYER_COLORS[index % 8]`, the index handed out
 * by whoever seats players (the room), so every screen shows a player in the same colour.
 */
export const PLAYER_COLORS: readonly string[] = [
  '#e8402f', // red
  '#f58a1f', // orange
  '#f4d02a', // yellow
  '#4cc23a', // green
  '#19b8c4', // teal
  '#2f63e0', // blue
  '#9a4fe0', // purple
  '#f05aa6', // pink
];

/** The colour of player `index` (any integer: it wraps). */
export function playerColor(index: number): string {
  const n = PLAYER_COLORS.length;
  return PLAYER_COLORS[((Math.trunc(index) % n) + n) % n];
}
