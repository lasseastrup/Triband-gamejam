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
