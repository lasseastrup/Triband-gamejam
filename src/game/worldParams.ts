import { propScale, sanitizeParams, type PlanetParams } from '../planet/params';
import { randomPlanet } from '../planet/randomize';

/**
 * TEMPORARY: the world a seed makes, until `src/shared/world` has the real one (seed -> params, radius in metres,
 * spawn points, skate spots). A later phase switches the game over to it and deletes this file. Until then: a random
 * Pocket world at Tinyplanet's tiny size, not spinning (the game will roll the planet under the skater instead).
 */
export interface TemporaryWorld {
  seed: number;
  params: PlanetParams;
  /** The planet's radius in metres: a tree is 4.5 m tall (see "Frames" in docs/ARCHITECTURE.md). */
  radiusMetres: number;
}

const SIZE = 0.05;

export function temporaryWorld(seed: number): TemporaryWorld {
  const params = sanitizeParams({ ...randomPlanet('pocket', seed), size: SIZE, spinSpeed: 0 });
  return { seed, params, radiusMetres: 4.5 / propScale(params.size) };
}
