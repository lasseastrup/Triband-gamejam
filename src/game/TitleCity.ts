import * as THREE from 'three';
import type { App } from '../app/App';
import { Buildings } from '../buildings/Buildings';
import type { QualityLevel } from '../render/quality';
import type { GameWorld } from '../shared/world';
import { buildTitleGround, type TitleGround } from '../world/landformMeshes';

/**
 * The title's planet's city: its poured ground as a planet seen from orbit draws it (`buildTitleGround`: the city
 * coarse, every other landform and the street paint, drawn only, no physics) and its buildings on `world.lots`.
 *
 * Both are built whole before the title is shown: the ground in one go (66 to 163 ms), the buildings at boot in slices
 * of about 12 ms (`Buildings.create`), behind "Forming a tiny planet…". Nothing is built while the title shows.
 *
 * The App draws only the open terrain of such a world (`openTerrainIndices`): the ground fills the streets in.
 */
export class TitleCity {
  /** In planet units, under the planet's spin. */
  readonly group = new THREE.Group();
  readonly buildings: Buildings;
  /** Milliseconds: the ground (its city, other landforms, paint), the buildings. */
  readonly ms: { ground: number; city: number; landforms: number; paint: number; buildings: number };
  private readonly ground: TitleGround;
  /** The title frame (`update` calls) in which each of the ground's meshes was first drawn (-1: not yet). */
  private readonly firstDrawn: number[];
  /** Title frames so far: one per `update`, which the game calls before each frame is drawn. */
  private frame = 0;

  private constructor(world: GameWorld, buildings: Buildings, buildingsMs: number) {
    const t0 = performance.now();
    this.ground = buildTitleGround(world);
    const ground = performance.now() - t0;
    this.buildings = buildings;
    const g = this.ground.ms;
    this.ms = { ground, city: g.city, landforms: g.landforms, paint: g.paint, buildings: buildingsMs };
    this.group.name = 'TitleCity';
    this.group.scale.setScalar(1 / world.radius);
    this.group.add(this.ground.group, this.buildings.group);
    // For the page checks: which of the ground's meshes the first frame that drew any of them drew.
    const meshes = this.ground.group.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh);
    this.firstDrawn = meshes.map(() => -1);
    meshes.forEach((m, i) => {
      // (A frame draws in several passes, the shadows' and the post-processing's: the renderer's own frame counter
      // counts passes, so the title's frames are counted here.)
      m.onBeforeRender = () => {
        if (this.firstDrawn[i] < 0) this.firstDrawn[i] = this.frame;
      };
    });
  }

  /** The city of a world with one (null for a world without poured ground or lots). */
  static async create(world: GameWorld, app: App, quality: QualityLevel): Promise<TitleCity | null> {
    if (world.landforms.length === 0 && world.lots.length === 0) return null;
    // The buildings bake in slices of about 12 ms (the title's line drawn between), then the GPU objects.
    const t0 = performance.now();
    const buildings = await Buildings.create({ world, quality, light: app.planet.uniforms }, { sliceMs: 12 });
    return new TitleCity(world, buildings, performance.now() - t0);
  }

  /**
   * The ground as the page checks read it: its meshes and triangles, how many of its meshes the first frame that drew
   * any of them drew (all of them: the whole city at once), and what it took.
   */
  get groundState(): { meshes: number; triangles: number; drawn: number; firstFrame: number; ms: TitleCity['ms'] } {
    const drawnAt = this.firstDrawn.filter((f) => f >= 0);
    const firstFrame = drawnAt.length ? Math.min(...drawnAt) : -1;
    return {
      meshes: this.firstDrawn.length,
      triangles: this.ground.triangles,
      drawn: firstFrame < 0 ? 0 : drawnAt.filter((f) => f === firstFrame).length,
      firstFrame,
      ms: this.ms,
    };
  }

  show(app: App, on: boolean): void {
    if (on) app.planet.spin.add(this.group);
    else this.group.removeFromParent();
  }

  /** Per frame while shown: the buildings stand in the planet's light. */
  update(app: App, time: number): void {
    this.frame++;
    this.buildings.update(time, app.planet.uniforms.uSunDir.value);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.buildings.dispose();
    this.ground.dispose();
  }
}
