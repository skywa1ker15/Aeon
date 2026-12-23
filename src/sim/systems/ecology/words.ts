/** Words for places, animals and amounts in ecology's events. */
import type { Region, Settlement, SimContext, World } from '../../types.ts'

/** "the savanna at 12° south, 40° east", or the name people gave a feature there. */
export function describeRegion(w: World, r: Region): string {
  const p = w.planet
  const named = p.features.find((f) => f.name !== '' && p.region[f.cell] === r.index)
  if (named) return named.name
  const c = r.cells[r.cells.length >> 1] ?? 0
  const lat = Math.round((p.grid.lat[c]! * 180) / Math.PI), lon = Math.round((p.grid.lon[c]! * 180) / Math.PI)
  return `the ${r.biome.replaceAll('_', ' ')} at ${Math.abs(lat)}° ${lat < 0 ? 'south' : 'north'}, ${Math.abs(lon)}° ${lon < 0 ? 'west' : 'east'}`
}

export const settlementsIn = (ctx: SimContext, r: number): Settlement[] => ctx.settlements().filter((s) => ctx.w.planet.region[s.cell] === r)

/** "Orun", "Orun and Teva", "Orun, Teva and 3 other settlements" */
export function nameList(xs: readonly { name: string }[]): string {
  if (xs.length <= 2) return xs.map((x) => x.name).join(' and ')
  if (xs.length === 3) return `${xs[0]!.name}, ${xs[1]!.name} and ${xs[2]!.name}`
  return `${xs[0]!.name}, ${xs[1]!.name} and ${xs.length - 2} other settlements`
}

const SAME = /(deer|sheep|moose|elk|buffalo|bison|antelope|fish|trout|salmon|carp|cod|char|krill|shrimp|grouse|tuna|ibex)$/
const ODD: readonly (readonly [RegExp, string])[] = [[/wolf$/, 'wolves'], [/\box$/, 'oxen'], [/mouse$/, 'mice'], [/goose$/, 'geese'], [/([^aeiou])y$/, '$1ies'], [/(s|x|z|ch|sh|mosquito)$/, '$1es']]
/** Plural of an animal's name: "Dusk wolves", "Pale deer", "Marsh foxes". */
export function herd(name: string): string {
  if (SAME.test(name)) return name
  const odd = ODD.find(([ending]) => ending.test(name))
  return odd ? name.replace(odd[0], odd[1]) : `${name}s`
}

export const percent = (x: number): string => `${Math.round(x * 100)} percent`
/** Rounded for reading: "7", "340", "12,000", "3.2 million". Independent of locale. */
export function count(n: number): string {
  if (n >= 1e9) return `${Math.round(n / 1e8) / 10} billion`
  if (n >= 1e6) return `${Math.round(n / 1e5) / 10} million`
  let unit = 1
  while (n / unit >= 100) unit *= 10
  return String(Math.round(n / unit) * unit).replace(/\B(?=(\d{3})+$)/g, ',')
}
/** "3,200 kg", "2.4 kg", "85 g", "0.6 g" */
export const mass = (kg: number): string => (kg >= 10 ? `${count(kg)} kg` : kg >= 1 ? `${Math.round(kg * 10) / 10} kg` : kg >= 0.01 ? `${count(kg * 1000)} g` : `${Math.round(kg * 10_000) / 10} g`)
