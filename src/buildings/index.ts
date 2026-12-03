// The buildings on the planet's lots. See Buildings.ts (drawing, colliders), design.ts (what stands on a lot),
// geometry.ts (its shell) and row.ts (who stands against whom).
export { Buildings, bakeBuildings, buildingGeometry, prewarmBuildings, worldLots, type BakedBuildings, type BuildingsParams, type BuildingsStats } from './Buildings';
export { FOUNDATION, SIDES, STYLE, WINDOW, buildingHeight, designBuilding, roofRise, storeysFor, type BuildingDesign, type Side } from './design';
export { buildBuildingGeometry, buildInto, exposedPieces, roofAt, sideProfile, wallProfile, type BuildQuality, type BuiltBuilding, type NeighbourProfile } from './geometry';
export { createBuildingMaterial, type BuildingUniforms } from './material';
export { Mesher, MAX_EDGE, type ColliderArrays, type MeshArrays } from './mesher';
export { findNeighbours, type Placed } from './row';
export { checkRow, finiteMesh, longestGroundEdge, type RowReport } from './checks';
