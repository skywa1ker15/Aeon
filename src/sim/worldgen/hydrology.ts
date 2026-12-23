import type { Planet, PhysicalRules } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** Recomputes `water` from elevation and seaLevel, keeping lakes. Call after any terrain or sea-level change. STUB */
export function refreshWater(_p: Planet): void {}
/** Rivers and lakes from elevation and precip: fills downstream, river and lake cells. Reusable after terrain edits. STUB */
export function routeRivers(_p: Planet): void {}
/** Climate normals from latitude, altitude, winds, currents and rain shadow: fills tempMean, tempSwing, precip. STUB */
export function computeClimateNormals(_p: Planet, _rules: PhysicalRules, _rng: Rng): void {}
/** Biomes from normals; fills biome and initial moisture, soil, vegetation, forest. STUB */
export function assignBiomes(_p: Planet): void {}
/** Groups cells into ecoregions and detects named-feature candidates (features[].name stays ''). STUB */
export function buildRegions(_p: Planet, _rng: Rng): void {}
