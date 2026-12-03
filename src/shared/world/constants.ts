/**
 * The world is the same for every client and for the room, whatever the render quality (see "One world for
 * everyone" in docs/ARCHITECTURE.md). These two numbers decide the terrain mesh and the props, so they are fixed.
 */

/** Icosphere frequency of the terrain mesh (the upper bound handed to the generator as `maxFrequency`). */
export const TERRAIN_FREQUENCY = 96;

/** Budget of trees, rocks and houses handed to `placeProps`. */
export const MAX_PROPS = 3500;
