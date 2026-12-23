/** The weather record: what each region is used to, so that a hazard can be judged against its own normal. */
import { isLand } from '../../core/geo.ts'
import type { ClimateState, Planet, World } from '../../types.ts'

type WeatherRecord = NonNullable<ClimateState['record']>
export interface Weather {
  record: WeatherRecord
  season: number
  /** Share of the region's ground that lost its snow since last season. */
  melt: Float32Array
}

/** Cells read per region. Weather is smooth over a region of about fifty cells, so a few give its mean. */
const SAMPLES = 3
/** Seasons of record before anything counts as abnormal. */
export const WARM_UP = 20

const blank = (n: number): WeatherRecord => ({
  seasons: 0, rain: new Float32Array(n * 4), temp: new Float32Array(n * 4), lastRain: new Float32Array(n * 4),
  lastTemp: new Float32Array(n), tempSpread: new Float32Array(n).fill(0.8), snow: new Float32Array(n), dry: new Uint8Array(n), sites: new Int32Array(n * SAMPLES).fill(-1),
})
function chooseSites(p: Planet, sites: Int32Array): void {
  for (const { index, cells, marine } of p.regions) {
    for (let k = 0; k < SAMPLES; k++) sites[index * SAMPLES + k] = marine || cells.length === 0 ? -1 : cells[Math.floor(((k * 2 + 1) * cells.length) / (SAMPLES * 2))]!
  }
}

/** Reads this season's weather over land into the record. Normals are running means over 30 years, so they follow slow climate change. */
export function observe(w: World): Weather {
  const p = w.planet, n = p.regions.length, season = w.tick % 4
  let rec = w.climate.record
  if (!rec || rec.dry.length !== n) rec = w.climate.record = blank(n)
  // Regions can be redrawn when the terrain is edited, so the sites are chosen again now and then.
  if (rec.seasons % 80 === 0) chooseSites(p, rec.sites)
  const { rain, temp, snow } = p, { sites, rain: normalRain, temp: normalTemp, lastRain, lastTemp, tempSpread, snow: lastSnow, dry } = rec
  const years = Math.floor(rec.seasons / 4), rate = 1 / Math.min(30, years + 1)
  const melt = new Float32Array(n)
  for (let r = 0; r < n; r++) {
    const a = sites[r * SAMPLES]!
    if (a < 0) continue
    const at = r * 4 + season, b = sites[r * SAMPLES + 1]!, c = sites[r * SAMPLES + 2]!
    const mm = (rain[a]! + rain[b]! + rain[c]!) / SAMPLES
    const degrees = (temp[a]! + temp[b]! + temp[c]!) / (SAMPLES * 100)
    const cover = (snow[a]! + snow[b]! + snow[c]!) / (SAMPLES * 255)
    melt[r] = Math.max(0, lastSnow[r]! - cover)
    lastSnow[r] = cover
    lastRain[at] = mm
    lastTemp[r] = degrees
    normalRain[at]! += (mm - normalRain[at]!) * rate
    if (years >= 3) {
      const off = degrees - normalTemp[at]!
      tempSpread[r]! += (off * off - tempSpread[r]!) / 60
    }
    normalTemp[at]! += (degrees - normalTemp[at]!) * rate
    // A season that is always rainless neither starts nor breaks a dry run.
    const usual = normalRain[at]!, base = r * 4
    const matters = usual > 0.08 * (normalRain[base]! + normalRain[base + 1]! + normalRain[base + 2]! + normalRain[base + 3]!)
    if (matters ? mm < 0.85 * usual : dry[r]! > 0) dry[r] = Math.min(250, dry[r]! + 1)
    else if (matters) dry[r] = 0
  }
  rec.seasons++
  return { record: rec, season, melt }
}

/** Share of the normal rain that did not fall over the last `seasons` (up to 4). Negative after a wet spell. */
export function rainDeficit(wx: Weather, r: number, seasons: number): number {
  let got = 0, usual = 0
  for (let k = 0; k < Math.min(4, seasons); k++) {
    const at = r * 4 + ((wx.season - k) & 3)
    got += wx.record.lastRain[at]!
    usual += wx.record.rain[at]!
  }
  return usual > 1 ? 1 - got / usual : 0
}
/** This season's rain over the seasonal normal. */
export const wetness = (wx: Weather, r: number): number => wx.record.lastRain[r * 4 + wx.season]! / Math.max(5, wx.record.rain[r * 4 + wx.season]!)
/** Degrees above the seasonal normal, and the same in units of the region's usual swing. */
export function warmth(wx: Weather, r: number): { degrees: number; swings: number } {
  const degrees = wx.record.lastTemp[r]! - wx.record.temp[r * 4 + wx.season]!
  return { degrees, swings: degrees / Math.sqrt(Math.max(0.25, wx.record.tempSpread[r]!)) }
}

/** Season index as felt at a latitude: 0 spring .. 3 winter. */
export const localSeason = (p: Planet, cell: number, season: number): number => (p.grid.lat[cell]! >= 0 ? season : (season + 2) % 4)

/** Prevailing wind: eastward and northward parts. Trades blow west and toward the equator, mid-latitude winds east. */
export function prevailingWind(p: Planet, cell: number): [number, number] {
  const lat = p.grid.lat[cell]!, a = Math.abs(lat), pole = lat >= 0 ? 1 : -1
  return a < 0.52 ? [-0.95, -0.3 * pole] : a < 1.05 ? [0.95, 0.3 * pole] : [-0.9, -0.4 * pole]
}
/** Cosine between the direction from cell a to its neighbour b and a wind given as [east, north]. */
export function along(p: Planet, a: number, b: number, wind: readonly [number, number]): number {
  const q = p.grid.pos
  const x = q[a * 3]!, y = q[a * 3 + 1]!, z = q[a * 3 + 2]!
  const dx = q[b * 3]! - x, dy = q[b * 3 + 1]! - y, dz = q[b * 3 + 2]! - z
  const r = Math.sqrt(x * x + z * z) || 1e-6
  const east = (-z * dx + x * dz) / r
  const north = (-y * x * dx - y * z * dz) / r + r * dy
  const len = Math.sqrt(east * east + north * north) || 1
  return (east * wind[0] + north * wind[1]) / len
}
/** The neighbour that lies most nearly in the given direction. */
export function stepToward(p: Planet, cell: number, wind: readonly [number, number]): number {
  let best = cell, most = -Infinity
  for (let k = 0; k < 6; k++) {
    const n = p.grid.neighbors[cell * 6 + k]!
    if (n < 0) continue
    const a = along(p, cell, n, wind)
    if (a > most) { most = a; best = n }
  }
  return best
}

/** How readily a cell burns, 0..1: standing fuel, dryness and warmth together. Fields and grazed ground break up the fuel. */
export function flammability(p: Planet, c: number): number {
  if (!isLand(p, c)) return 0
  const fuel = Math.min(1, 0.35 * p.vegetation[c]! + 0.75 * p.forest[c]!) * (1 - 0.8 * p.farmed[c]!)
  const dry = Math.min(1, Math.max(0, (0.5 - p.moisture[c]!) / 0.38))
  const heat = Math.min(1, Math.max(0, (p.temp[c]! / 100 - 10) / 20))
  return fuel * dry * heat
}
