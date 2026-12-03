// The set dressing: what says skaters live on this planet. See Dressing.ts (drawing, colliders) and layout.ts (where).
export { Dressing, bakeItems, itemsToDraw, prewarmDressing, type DressingParams, type DressingStats } from './Dressing';
export {
  DRESSING_KINDS,
  KIND_INFO,
  RAIL_CLEAR,
  SPAWN_CLEAR,
  inSpotLane,
  layoutDressing,
  padDistance,
  type DressingItem,
  type DressingKind,
  type DressingLayout,
  type DressingOptions,
  type DressingWorld,
} from './layout';
export { createDressingMaterials, type DressingLight, type DressingUniforms } from './material';
export { template } from './models';
