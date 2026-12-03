/**
 * The buildings' colours: the planet's props and the set dressing's paint (src/dressing/palette.ts), and the six
 * district colours of the terraformed ground (src/world/landformMeshes.ts LANDFORM_LOOK.districts, copied here: that
 * module pulls in physics, and a building only needs six numbers). A district's colour runs through its doors,
 * awnings and signs so a district reads from a board.
 */
export { PAINT } from '../dressing/palette';

/** The districts' paint, in slot order (`lot.district`). */
export const DISTRICT_COLOURS: readonly number[] = [0xff3d8b, 0x22c3ff, 0xffd21e, 0x9b6bff, 0xff7a1a, 0x21e6a8];
/** No district: the Loop's white paint. */
export const NO_DISTRICT = 0xf4f1e8;

/** Wall colours by use: plaster, painted brick and render for homes and shops, brick and concrete for flats and works. */
export const WALLS = {
  home: [0xf1e4cb, 0xe9cfa9, 0xd8e3e8, 0xf3d6c9, 0xdfe6c8, 0xf6efe1],
  shop: [0xf1e4cb, 0xe3c7a1, 0xcfe0e6, 0xefd0c4, 0xf6efe1],
  flats: [0xb5674a, 0xc98a5e, 0x9e5b45, 0xd8cbb4, 0xbfb6a8, 0xa9b4b8],
  works: [0x9aa4a8, 0xb8b1a1, 0x7f8b8f, 0xc4b59a, 0x8f9a86],
  landmark: [0xe8e2d4, 0xd9dde0, 0xcfc6b5],
} as const;

/** Roofs: tiles and slate for the pitched ones, felt and gravel for flat ones, sheet metal for works. */
export const ROOFS = {
  tile: [0xb24a32, 0x9c3f2c, 0xc0623f, 0x7d4a3a],
  slate: [0x4c5560, 0x5d6670, 0x3f4650],
  flat: [0x6d6a66, 0x7c776f, 0x5f5d5a],
  metal: [0x7d8a90, 0x8f9a8a, 0x6f7f8a],
} as const;

export const TRIM = {
  light: 0xf6f2ea,
  dark: 0x2b2a33,
  stone: 0xc9c2b3,
  plinth: 0x6c6862,
  frame: 0x3a3d45,
  glass: 0x2a3d52,
  steel: 0x8e979e,
  darkSteel: 0x3f464c,
  wood: 0x8a5a3b,
  concrete: 0xb9b5ad,
} as const;

/** A district's paint, or the Loop's white. */
export function districtColour(district: number): number {
  return district >= 0 ? DISTRICT_COLOURS[district % DISTRICT_COLOURS.length] : NO_DISTRICT;
}

/** A slot's paint (slots wrap), or the Loop's white for none. */
export function slotColour(slot: number): number {
  return slot >= 0 ? DISTRICT_COLOURS[slot % DISTRICT_COLOURS.length] : NO_DISTRICT;
}

/** `a` toward `b` by `t` (0..1), per channel. */
export function mixColour(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/**
 * Pitched roofs by district slot: one tone a district, so a district of homes or old town reads from orbit as a
 * patch of one colour (terracotta, blue slate, green copper, plum, ochre, teal), and touching districts differ.
 */
export const DISTRICT_ROOFS: readonly number[] = [0xb8473a, 0x3f5a7a, 0x4f8a64, 0x7a3f66, 0xc4862e, 0x2f7378];

/** Walls by district kind (city planets): glass, stone and pale render downtown, brick midtown, bright old town. */
export const KIND_WALLS = {
  downtown: [0xd9dde0, 0xc8ccd0, 0xb9c4cc, 0xe8e2d4, 0xa7b3bd, 0xd6cfc2],
  midtown: [0xb5674a, 0xc98a5e, 0x9e5b45, 0xd8cbb4, 0xbf7b58, 0xa9706a],
  oldtown: [0xf2c46d, 0xe98a6a, 0x8cc4c0, 0xf3e1b8, 0xd9a4c4, 0xb6d37e, 0xf6efe1, 0xe7b07a],
  residential: [0xf1e4cb, 0xe9cfa9, 0xd8e3e8, 0xf3d6c9, 0xdfe6c8, 0xf6efe1],
  harbour: [0x9aa4a8, 0x7f8b8f, 0x5f7f96, 0xb8b1a1, 0x8f6a5a, 0x6f8f7a],
  park: [0xf1e4cb, 0xdfe6c8],
} as const;
