/** Climate, weather and land. Slow planetary balance first, then this season's weather, then the slow layers of the land. */
import type { System } from '../types.ts'
import { migrateBiomes } from './environment-biomes.ts'
import { runClimate } from './environment-climate.ts'
import { runCoast } from './environment-coast.ts'
import { runLand } from './environment-land.ts'
import { runWeather } from './environment-weather.ts'

export { potentialBiome } from './environment-biomes.ts'
export { climateDrivers, naturalCycle } from './environment-climate.ts'
export { FOREST_COVER, globalWarming, rainRatio, seasonalRain, seasonalTemperature } from './environment-weather.ts'

export const environmentSystem: System = {
  name: 'environment',
  run(ctx) {
    runClimate(ctx)
    runCoast(ctx)
    runWeather(ctx)
    runLand(ctx)
    migrateBiomes(ctx)
  },
}
