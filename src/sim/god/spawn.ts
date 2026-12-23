/** Brings new people and new places into being for the owner's commands. Everyone enters through lifecycle.spawnPerson. */
import { GENOME_BYTES, TECH_INDEX, TICKS_PER_YEAR } from '../constants.ts'
import type { Tech } from '../constants.ts'
import { bitSet } from '../core/bitset.ts'
import { cellAngle } from '../core/grid.ts'
import type { Rng } from '../core/rng.ts'
import type { Culture, Language, Religion, Settlement, World } from '../types.ts'
import { createCulture } from '../systems/culture.ts'
import { createMap, reveal, shareMap } from '../systems/exploration.ts'
import { adaptProfile, conceive, founderGenome, founderProfile, homelandOf } from '../systems/genetics.ts'
import { createLanguage, placeName } from '../systems/language.ts'
import { spawnPerson, type SpawnOptions } from '../systems/lifecycle.ts'
import { createReligion } from '../systems/religion.ts'
import { newSettlement } from '../systems/settlements.ts'
import { planGroup } from '../worldgen/genesis-families.ts'
import { livingCount, type Act } from './power.ts'

export const WHO = ['families', 'adults', 'children', 'women', 'men'] as const
export type Who = (typeof WHO)[number]

/** What a people made from nothing knows on its first day. */
const FIRST_SKILLS: readonly Tech[] = ['fire', 'stone_tools', 'hafting', 'cordage', 'shelter']
/** Gives the genome of someone without known parents; undefined = like the residents of the settlement. */
export type GenePool = (rng: Rng) => Uint8Array | undefined

/** Null when the world can hold `count` more people under the owner's population limit. */
export function roomFor(w: World, count: number): string | null {
  const now = livingCount(w), limit = w.config.maxPopulation
  return now + count <= limit ? null : `the world holds ${now} people and its population limit is ${limit}. Raise the limit or create at most ${Math.max(0, limit - now)}`
}

/** Adds one created person who belongs to the settlement in every way. */
export function createOne(a: Act, rng: Rng, s: Settlement, o: Omit<SpawnOptions, 'as' | 'settlementId'>): number {
  return spawnPerson(a.w, rng, { ...o, settlementId: s.id, as: 'created', culture: s.cultureId, language: s.languageId, religion: s.religionId })
}

/**
 * Creates exactly `count` people. `families` gives couples, their children and a few elders, with
 * real parents and inherited genomes; the other groups are unrelated individuals.
 */
export function createPeople(a: Act, s: Settlement, count: number, who: Who, key: string, genes: GenePool = () => undefined): number[] {
  const { w } = a
  const rng = a.rng(key)
  const rows: number[] = []
  const pooled = (): Pick<SpawnOptions, 'genome'> => { const genome = genes(rng); return genome ? { genome } : {} }
  if (who === 'families') {
    const plan = planGroup(rng.fork('families'), count).people
    const ids: number[] = plan.map(() => 0)
    const surname = new Map<number, string>()
    plan.forEach((x, i) => {
      if (!x.alive) return
      const mother = ids[x.mother] ?? 0, father = ids[x.father] ?? 0, family = surname.get(x.family)
      const row = createOne(a, rng, s, { sex: x.sex, ageYears: x.age / TICKS_PER_YEAR, mother, father, ...(family ? { family } : {}), ...(mother || father ? {} : pooled()) })
      if (!family) surname.set(x.family, w.people.family[row]!)
      ids[i] = w.people.id[row]!
      rows.push(row)
    })
    plan.forEach((x, i) => {
      const partner = ids[x.spouse] ?? 0
      if (!ids[i] || !partner) return
      const row = w.people.row(ids[i])
      w.people.spouse[row] = partner
      w.people.relate(row, partner, 'lover', rng.int(35, 80))
    })
  } else for (let i = 0; i < count; i++) {
    const sex = who === 'women' ? 0 : who === 'men' ? 1 : ((i & 1) as 0 | 1)
    rows.push(createOne(a, rng, s, { sex, ageYears: who === 'children' ? rng.range(1, 13) : rng.range(18, 45), ...pooled() }))
  }
  a.refresh()
  s.population += rows.length
  s.peakPopulation = Math.max(s.peakPopulation, s.population)
  return rows
}

/** Living settlement closest to a cell. */
export function nearestSettlement(w: World, cell: number, skip = 0): Settlement | undefined {
  let best: Settlement | undefined, bd = Infinity
  for (const s of w.settlements) {
    if (s.endedTick >= 0 || s.id === skip) continue
    const d = cellAngle(w.planet.grid, s.cell, cell)
    if (d < bd) { bd = d; best = s }
  }
  return best
}

export interface Heritage { culture: Culture; language: Language; religion: Religion; known: Uint32Array | null; mapId: number; genes: GenePool }

/** The way of life of an existing settlement, or an entirely new one grounded in the place. */
export function heritage(a: Act, cell: number, source: Settlement | undefined): Heritage {
  const { w } = a
  if (source) return { culture: w.cultures.must(source.cultureId), language: w.languages.must(source.languageId), religion: w.religions.must(source.religionId), known: source.known, mapId: source.mapId, genes: childrenOf(a, source) }
  const language = createLanguage(w, a.rng('language'))
  const name = placeName(w, language.id, a.rng('people name'), 'people')
  const culture = createCulture(w, a.rng('culture'), { name, cell })
  const religion = createReligion(w, a.rng('religion'), { cultureId: culture.id, languageId: language.id, cell, kind: 'animism' })
  const profile = adaptProfile(a.rng('homeland'), founderProfile(a.rng('gene pool')), homelandOf(w, cell), 0.85)
  return { culture, language, religion, known: null, mapId: 0, genes: (rng) => founderGenome(rng, profile) }
}

/** New people of an old stock: each could be the child of two adults of that settlement. */
function childrenOf(a: Act, s: Settlement): GenePool {
  const p = a.w.people
  const adults = a.ctx.residents(s.id).filter((r) => p.ageYears(r, a.w.tick) >= 16)
  const women = adults.filter((r) => p.sex[r] === 0), men = adults.filter((r) => p.sex[r] === 1)
  const genome = (row: number): Uint8Array => p.genome.subarray(row * GENOME_BYTES, (row + 1) * GENOME_BYTES)
  return (rng) => (women.length > 0 && men.length > 0 ? conceive(rng, genome(rng.pick(women)), genome(rng.pick(men)), a.w.config.rates.mutation) : undefined)
}

/** An empty settlement on a free land cell, with its own map. People and stock follow. */
export function placeSettlement(a: Act, cell: number, from: Heritage, o: { name: string; mobile: boolean }): Settlement {
  const { w, ctx } = a
  const map = createMap(w)
  reveal(w, map.id, cell, 3)
  if (from.mapId) shareMap(ctx, from.mapId, map.id)
  const s = newSettlement(w, {
    name: o.name || placeName(w, from.language.id, a.rng('place name'), 'settlement'), cell, mobile: o.mobile, cultureId: from.culture.id, languageId: from.language.id, religionId: from.religion.id,
    mapId: map.id,
  })
  if (from.known) s.known.set(from.known)
  else for (const tech of FIRST_SKILLS) bitSet(s.known, TECH_INDEX[tech])
  return s
}
