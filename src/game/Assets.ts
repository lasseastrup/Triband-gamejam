import RAPIER from '@dimforge/rapier3d-compat';
import type * as THREE from 'three';
import { assetUrl, loadFBX } from '@engine/render/look.js';
import { loadSkateSounds } from '../skate/audio.js';
import { loadBoardModel } from '../skate/look.js';
import { loadBear } from '../rider/bear';
import { makePieceTemplates, type PieceTemplates } from '../world/spotPieces';
import { checkWebAssembly, part } from './startup';

/** What a round needs that is the same for every round: loaded once, during the title. */
export interface GameAssets {
  templates: PieceTemplates;
}

/** The board's sound files, fetched into the cache now and decoded when audio starts (the first touch or key). */
const SOUND_FILES = [
  'Skateboard_Loop',
  'Skateboard_Push_0', 'Skateboard_Push_1', 'Skateboard_Push_2', 'Skateboard_Push_3',
  'Skateboard_Ollie_0', 'Skateboard_Ollie_1', 'Skateboard_Ollie_2', 'Skateboard_Ollie_3',
  'Skateboard_Land_0', 'Skateboard_Land_1', 'Skateboard_Land_2', 'Skateboard_Land_3', 'Skateboard_Land_4',
  'Skateboard_Grind_Metal', 'Skateboard_Grind_Metal_Start',
  'Land_Default_0', 'Land_Default_1', 'Land_Default_2', 'Land_Default_3',
];

/**
 * Loads everything Play needs, in parallel: Rapier, the bear, the board, the park pieces; and warms the sounds. Calls
 * `progress(done, total)` as parts come in. A part that fails rejects with a `StartFailure` naming it (WebAssembly the
 * page may not run is found before Rapier tries, which otherwise never settles); the sounds fail quietly.
 */
export async function loadAssets(progress: (done: number, total: number) => void = () => {}): Promise<GameAssets> {
  let done = 0;
  const total = 4;
  const step = <T>(p: Promise<T>): Promise<T> =>
    p.then((v) => {
      progress(++done, total);
      return v;
    });
  // The sounds decode once audio starts; until then a fetch only fills the cache (a failure is the board's to report).
  for (const n of SOUND_FILES) fetch(assetUrl(`models/sfx/${n}.mp3`)).then((r) => r.arrayBuffer()).catch(() => {});
  void loadSkateSounds();
  const [, , , fbx] = await Promise.all([
    step(part('the physics engine', checkWebAssembly().then(() => RAPIER.init()))),
    step(part('the skater', loadBear())),
    step(part('the board', loadBoardModel())),
    step(part('the skate park', loadFBX('models/Skatepark.fbx') as Promise<THREE.Object3D>)),
  ]);
  return { templates: makePieceTemplates(fbx) };
}
