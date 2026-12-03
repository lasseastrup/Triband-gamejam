import type * as THREE from 'three';
import { setBoardColors } from '../skate/look.js';
import { playerColor } from '../rider/playerColors';

/**
 * How players look on every screen: one colour per player, and the board's colours by the board card it rides.
 *
 * Player ids are made by whoever seats players (the server: a random prefix and a counter in base 36; the loopback:
 * `p1`, `p2`, ...), so they are not a seat number. Every screen hashes the id the same way into the eight colours of
 * `playerColor`, so a player is the same colour for everyone: helmet, name tag, the gameplay layer's marks.
 */
export function colourIndexOf(id: string): number {
  // FNV-1a: short ids that differ in one character still land apart.
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % 8;
}

/** A player's colour (CSS, sRGB). */
export function colourOf(id: string): string {
  return playerColor(colourIndexOf(id));
}

type BoardColours = Record<string, string | null>;

/**
 * The six board looks: none (the model's own colours) and one per board card. Every part not named goes back to the
 * model's colour, so changing boards never leaves a part of the last one behind.
 */
const PLAIN: BoardColours = { wheels: null, hubs: null, bearings: null, trucks: null, grip: null, deck: null, deckAccent: null, risers: null, bolts: null };
export const BOARD_LOOKS: Readonly<Record<string, BoardColours>> = {
  none: PLAIN,
  'b-cruiser': { ...PLAIN, wheels: '#f2c14e', hubs: '#2b6cb0', deckAccent: '#3aa0d8', deck: '#d9b380', trucks: '#c9ccd4' },
  'b-popsicle': { ...PLAIN, wheels: '#ffffff', hubs: '#f05aa6', deckAccent: '#f05aa6', deck: '#f3d9e6', grip: '#262b2b' },
  'b-fire': { ...PLAIN, wheels: '#ffb22e', hubs: '#d0281c', deckAccent: '#e8402f', deck: '#7a2a16', trucks: '#2a2a2a' },
  'b-ice': { ...PLAIN, wheels: '#dff6ff', hubs: '#5cc8f2', deckAccent: '#8fdcff', deck: '#cfe9f5', trucks: '#e6f2f8' },
  'b-heavy': { ...PLAIN, wheels: '#3b3b3b', hubs: '#8a8f99', deckAccent: '#4a4f57', deck: '#5b4a3a', trucks: '#2b2d31', bolts: '#c9a227' },
};

/** Paints a board model in the look of a board card (null or an unknown card: the plain board). */
export function applyBoardLook(board: THREE.Object3D, card: string | null | undefined): void {
  setBoardColors(board, BOARD_LOOKS[card ?? 'none'] ?? PLAIN);
}
