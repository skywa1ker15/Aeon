/** Puts the rolled beginning into words. Everything said here is measured from the finished world, never taken from the plan. */
import { TECH_INDEX } from '../constants.ts'
import type { Tech } from '../constants.ts'
import { altitude, distanceKm } from '../core/geo.ts'
import { TECH_DEFS } from '../systems/technology.ts'
import type { Settlement, World } from '../types.ts'
import type { Roll } from './genesis-scenarios.ts'
import { ISLAND_SHARE } from './genesis-scenarios.ts'
import { describeSite, ISOLATION } from './genesis-sites.ts'
import type { Survey } from './genesis-sites.ts'

/** A founding people as it was really created. */
export interface FounderGroup {
  name: string
  cultureId: number
  languageId: number
  religionId: number
  /** Mean allele per locus. */
  profile: Uint8Array
  /** Index of the earlier group it branched from, or -1. */
  kin: number
  /** Home cell its bands spread out from. */
  core: number
  bands: Settlement[]
  population: number
  techs: Set<Tech>
  mtLines: number[]
  yLines: number[]
}

export interface Neighbour { group: number; km: number; sameLand: boolean; /** So far away, or across the sea, that meeting is a matter of centuries. */ isolated: boolean }

/** Nearest other people to each group, measured band to band. */
export function nearestNeighbours(w: World, s: Survey, groups: FounderGroup[]): (Neighbour | null)[] {
  const p = w.planet
  return groups.map((a, i) => {
    let best: Neighbour | null = null
    groups.forEach((b, j) => {
      if (i === j) return
      for (const x of a.bands) for (const y of b.bands) {
        const km = distanceKm(p, x.cell, y.cell)
        if (best && km >= best.km) continue
        const sameLand = s.mass[x.cell] === s.mass[y.cell]
        best = { group: j, km, sameLand, isolated: km >= ISOLATION * p.radiusKm || (!sameLand && km >= 0.3 * p.radiusKm) }
      }
    })
    return best
  })
}

/** Peoples whose nearest camps are closer than this will soon run into each other. */
const NEIGHBOUR_KM = 350
const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']
const digits = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',')
const kmText = (km: number): string => `${digits(km < 100 ? km : Math.round(km / 10) * 10)} km`
const percent = (x: number): string => `${Math.round(x * 100)} percent`
const count = (n: number, one: string, many = `${one}s`): string => `${digits(n)} ${n === 1 ? one : many}`
const list = (xs: string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)
const sentence = (x: string): string => x[0]!.toUpperCase() + x.slice(1)
const techName = (t: Tech): string => (TECH_DEFS[TECH_INDEX[t]]?.name ?? t.replaceAll('_', ' ')).toLowerCase()
const the = (g: FounderGroup): string => `the ${g.name}`

const TIMES: Partial<Record<Roll['condition']['key'], string>> = {
  ice_age_end: ' at the end of an ice age', volcanic_winter: ' under a dimmed sun', abundance: ' in a time of plenty', lean: ' in a lean time', warm_spell: ' in a warm age',
}

/** Where all the groups live, when one phrase fits every one of them. */
function sharedPlace(w: World, s: Survey, groups: FounderGroup[]): string {
  const p = w.planet
  const all = (test: (c: number) => boolean): boolean => groups.every((g) => test(g.core))
  const lands = new Set(groups.map((g) => s.mass[g.core])).size, oneLand = lands === 1
  if (all((c) => s.masses[s.mass[c]!]!.cells <= ISLAND_SHARE * s.landCells)) return groups.length === 1 ? ' on an island' : oneLand ? ' on one island' : lands === groups.length ? ' on separate islands' : ' on small islands'
  if (all((c) => altitude(p, c) > 900)) return ' in the high country'
  if (all((c) => p.precip[c]! < 400)) return ' in a dry land'
  if (all((c) => p.river[c]! > 0.5)) return ' on the rivers'
  if (all((c) => s.coast[c] === 1)) return ' along the coast'
  return oneLand ? '' : ` on ${(NUMBER_WORDS[lands] ?? String(lands)).toLowerCase()} landmasses`
}

/** `grudges` is the number of people who name an enemy in another group. */
export function scenarioTitle(w: World, s: Survey, roll: Roll, groups: FounderGroup[], near: (Neighbour | null)[], grudges: number): string {
  const n = groups.length
  const time = TIMES[roll.condition.key] ?? ''
  const place = sharedPlace(w, s, groups)
  if (n === 1) return `${sentence(the(groups[0]!))}, alone${place}${time}`
  if (grudges > 0) return `${sentence(list(groups.map(the)))}, old enemies${place}${time}`
  const apart = near.every((x) => x?.isolated)
  if (n === 2 && !apart) return `${sentence(list(groups.map(the)))}${place}${time}`
  const spread = apart ? 'isolated' : near.every((x) => x!.km < NEIGHBOUR_KM) ? 'neighbouring' : 'scattered'
  return `${NUMBER_WORDS[n] ?? n} ${spread} peoples${place}${time}`
}

export function scenarioSummary(w: World, s: Survey, roll: Roll, groups: FounderGroup[], near: (Neighbour | null)[], grudges: number): string {
  const people = groups.reduce((sum, g) => sum + g.population, 0)
  const bands = groups.reduce((sum, g) => sum + g.bands.length, 0)
  const say: string[] = []
  if (groups.length === 1) {
    say.push(`${sentence(the(groups[0]!))} are the only people in the world: ${digits(people)} of them in ${count(bands, 'band')}, living in ${describeSite(w, s, groups[0]!.core)}.`)
  } else {
    say.push(`${digits(people)} people in ${count(bands, 'band')} make up ${groups.length} peoples: ${list(groups.map((g) => `${the(g)} (${g.population})`))}.`)
    const kin = groups.map((parent, i) => ({ parent, offshoots: groups.filter((g) => g.kin === i).map(the) })).filter((x) => x.offshoots.length > 0)
    if (kin.length > 0) say.push(`${sentence(kin.map((x) => `${list(x.offshoots)} branched off from ${the(x.parent)}`).join('; '))}.`)
    let closest = 0
    near.forEach((x, i) => { if (x!.km < near[closest]!.km) closest = i })
    const c = near[closest]!
    const alone = groups.filter((_, i) => near[i]!.isolated)
    const pair = `${the(groups[closest]!)} and ${the(groups[c.group]!)}`
    if (groups.length === 2 || alone.length < groups.length) say.push(`${groups.length === 2 ? sentence(pair) : `The two nearest peoples, ${pair},`} live ${kmText(c.km)} apart${c.sameLand ? '' : ' with water between them'}.`)
    if (groups.length > 2 && alone.length > 0) {
      const km = kmText(Math.min(...near.filter((x) => x!.isolated).map((x) => x!.km)))
      say.push(alone.length === 1 ? `${sentence(the(alone[0]!))} are isolated: the nearest other people is ${km} away.` : `${alone.length === groups.length ? 'All of them' : sentence(list(alone.map(the)))} are isolated, each at least ${km} from anyone else.`)
    }
    if (grudges > 0) say.push(`${count(grudges, 'adult')} ${grudges === 1 ? 'names' : 'name'} an enemy among the other people.`)
  }
  const a = Math.round(roll.anomaly * 10) / 10
  const climate = Math.abs(a) < 0.3 ? 'The climate is close to its long-run average' : `The climate is ${Math.abs(a).toFixed(1)} °C ${a < 0 ? 'colder' : 'warmer'} than its long-run average`
  say.push(`${climate}${roll.aerosol > 0 ? `, and volcanic dust keeps out ${roll.aerosol.toFixed(1)} W/m² of sunlight` : ''}.`)
  say.push(`Wild animals stand at ${percent(roll.game)} of their usual numbers and wild plants at ${percent(roll.plants)}. The bands carry food for about ${roll.stores.toFixed(1)} seasons.`)
  const shared = [...groups[0]!.techs].filter((t) => groups.every((g) => g.techs.has(t)))
  say.push(`${groups.length === 1 ? 'They know' : 'All of them know'} ${list(shared.map(techName))}.`)
  return say.join(' ')
}

/** One group's entry in the scenario: place, ties and what it knows beyond fire and stone. */
export function groupNote(w: World, s: Survey, groups: FounderGroup[], near: (Neighbour | null)[], i: number): string {
  const g = groups[i]!
  const extra = [...g.techs].filter((t) => t !== 'fire' && t !== 'stone_tools').map(techName)
  const say = [`${sentence(the(g))}: ${count(g.bands.length, 'band')} in ${describeSite(w, s, g.core)}.`]
  if (g.kin >= 0) say.push(`Branched off from ${the(groups[g.kin]!)}.`)
  const x = near[i]
  if (x) say.push(`Nearest other people: ${the(groups[x.group]!)}, ${kmText(x.km)} away${x.sameLand ? '' : ' across water'}.`)
  say.push(extra.length > 0 ? `Besides fire and stone tools they know ${list(extra)}.` : 'They know only fire and stone tools.')
  return say.join(' ')
}
