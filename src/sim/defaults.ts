import type { PhysicalRules, SimConfig } from './types.ts'

export const DEFAULT_CONFIG: SimConfig = {
  gridLevel: 6, yearsPerCycle: 25, maxYearsPerRun: 400, maxRunSeconds: 900, maxPopulation: 9000,
  rates: { discovery: 1, mutation: 1, fertility: 1, mortality: 1, hazards: 1, disease: 1, conflict: 1, migration: 1, culturalDrift: 1, ecology: 1 },
}
export const DEFAULT_RULES: PhysicalRules = {
  version: 1, gravity: 9.81, solarConstant: 1, axialTilt: 23.5, temperatureOffset: 0, rainfall: 1, photosynthesis: 1, climateSensitivity: 3, geologicalActivity: 1, overrides: [],
}
