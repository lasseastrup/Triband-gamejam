/**
 * The dressing's colours (sRGB hex). The paint is the game's own: the HUD's pink, yellow and cyan (src/hud/hud.css,
 * `--sp-*`) and the pads' yellow line (src/world/spotPieces.ts), so the world and the interface read as one game. The
 * rest (steel, wood, concrete) sits near the props' own fixed colours (src/render/propGeometry.ts) so a mast stands in a
 * village as naturally as a house does.
 */
export const PAINT = {
  pink: 0xff3d8b,
  yellow: 0xffd21f,
  cyan: 0x34e2ff,
  orange: 0xff8c1a,
  green: 0x5cf07f,
  red: 0xff2f45,
  white: 0xfffdf5,
  ink: 0x170f33,
  /** The pads' painted line. */
  padLine: 0xf2c01e,
} as const;

export const MATERIAL = {
  steel: 0x8e959e,
  darkSteel: 0x4a4f57,
  concrete: 0xb8b2a6,
  darkConcrete: 0x8f8a82,
  wood: 0x6b4a33,
  plank: 0xb0835a,
  rubber: 0x26232b,
  grip: 0x2a2730,
  lens: 0xfff3d6,
  canvas: 0xf1e4cb,
} as const;

/**
 * The districts' colours by paint slot (District.colour): the same as src/world/landformMeshes.ts paints a district's
 * lines and coping with, so a plaza's flags and benches match its concrete.
 */
export const DISTRICT_PAINT: readonly number[] = [0xff3d8b, 0x22c3ff, 0xffd21e, 0x9b6bff, 0xff7a1a, 0x21e6a8];

/** Team colours for flags, bunting, barrels and decks: the HUD's paint, in pairs that read from far away. */
export const TEAM_PAIRS: readonly (readonly [number, number])[] = [
  [PAINT.pink, PAINT.yellow],
  [PAINT.cyan, PAINT.pink],
  [PAINT.yellow, PAINT.ink],
  [PAINT.cyan, PAINT.yellow],
  [PAINT.pink, PAINT.white],
  [PAINT.orange, PAINT.cyan],
  [PAINT.ink, PAINT.cyan],
  [PAINT.green, PAINT.pink],
];

/** The bunting's pennants, in order along the string. */
export const BUNTING = [PAINT.pink, PAINT.yellow, PAINT.cyan, PAINT.white, PAINT.orange] as const;

/** The lamps' light at night (linear-ish multipliers are applied in the shaders). */
export const LAMP_LIGHT = 0xffe2a8;
