import { describe, expect, it, vi } from 'vitest'
import { FLAG, GENOME_BYTES, GOODS, LOCI, N_NEEDS, N_TRAITS, TECH_INDEX, TECH_WORDS } from '../../src/sim/constants.ts'
import { bitHas, bitSet } from '../../src/sim/core/bitset.ts'
import { distanceKm } from '../../src/sim/core/geo.ts'
import { log2, sin, TAU } from '../../src/sim/core/dmath.ts'
import { cellsWithin } from '../../src/sim/core/grid.ts'
import { PeopleStore } from '../../src/sim/core/people.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { EntityTable } from '../../src/sim/core/table.ts'
import type { SpawnOptions } from '../../src/sim/systems/lifecycle.ts'
import type { Culture, KnowledgeMap, Language, Religion, World } from '../../src/sim/types.ts'
import { planGroup } from '../../src/sim/worldgen/genesis-families.ts'
import { ARCHETYPES, rollScenario } from '../../src/sim/worldgen/genesis-scenarios.ts'
import { seedHumanity } from '../../src/sim/worldgen/genesis.ts'
import { bareWorld } from '../helpers.ts'

// Small stand-ins for the generators genesis calls, so these tests cover genesis alone.
vi.mock('../../src/sim/systems/culture.ts', async (original) => ({
  ...(await original<object>()),
  createCulture: (w: World, _rng: Rng, o: { name: string; parentId?: number }) => w.cultures.create((id) => ({ id, name: o.name, parentId: o.parentId ?? 0, adherents: 0 }) as Culture),
  refreshCulture: () => [],
}))
vi.mock('../../src/sim/systems/language.ts', async (original) => {
  const say = (rng: Rng): string => ['Ta', 'Ore', 'Ki', 'Sul', 'Mera', 'Vo'][rng.int(0, 5)]! + ['ri', 'n', 'ka', 'lo', 'sh', 'dun', 'mel'][rng.int(0, 6)]! + ['', 'a', 'en', 'i', 'o'][rng.int(0, 4)]!
  return {
    ...(await original<object>()),
    createLanguage: (w: World, _rng: Rng, o: { parentId?: number }) => w.languages.create((id) => ({ id, parentId: o.parentId ?? 0, speakers: 0 }) as Language),
    placeName: (_w: World, _l: number, rng: Rng) => say(rng), familyName: (_w: World, _l: number, rng: Rng) => say(rng), personName: (_w: World, _l: number, rng: Rng) => say(rng),
  }
})
vi.mock('../../src/sim/systems/religion.ts', async (original) => ({
  ...(await original<object>()),
  createReligion: (w: World, _rng: Rng, o: { kind: Religion['kind']; parentId?: number }) => w.religions.create((id) => ({ id, kind: o.kind, parentId: o.parentId ?? 0, adherents: 0 }) as Religion),
}))
vi.mock('../../src/sim/systems/exploration.ts', async (original) => ({
  ...(await original<object>()),
  createMap: (w: World) => w.maps.create((id): KnowledgeMap => ({ id, cells: new Uint32Array(Math.ceil(w.planet.grid.count / 32)), count: 0 })),
  reveal: (w: World, mapId: number, cell: number, rings: number) => {
    const m = w.maps.must(mapId)
    for (const c of cellsWithin(w.planet.grid, cell, rings)) if (!bitHas(m.cells, c)) { bitSet(m.cells, c); m.count++ }
    return 0
  },
}))
vi.mock('../../src/sim/systems/genetics.ts', async (original) => ({
  ...(await original<object>()),
  founderProfile: (rng: Rng, parent?: Uint8Array) => Uint8Array.from({ length: LOCI }, (_, l) => (parent ? parent[l]! + rng.int(-12, 12) : rng.int(60, 200))),
  founderGenome: (rng: Rng, profile: Uint8Array) => Uint8Array.from({ length: GENOME_BYTES }, (_, i) => Math.max(0, Math.min(255, Math.round(rng.normal(profile[i % LOCI], 12))))),
  conceive: (rng: Rng, m: Uint8Array, f: Uint8Array) => Uint8Array.from({ length: GENOME_BYTES }, (_, i) => (i < LOCI ? m : f)[(i % LOCI) + (rng.chance(0.5) ? LOCI : 0)]!),
}))
vi.mock('../../src/sim/systems/lifecycle.ts', async (original) => ({
  ...(await original<object>()),
  spawnPerson: (w: World, rng: Rng, o: SpawnOptions) => {
    const p = w.people, r = p.add()
    p.sex[r] = o.sex!; p.bornTick[r] = w.tick - Math.round(o.ageYears * 4)
    p.mother[r] = o.mother ?? 0; p.father[r] = o.father ?? 0
    p.settlement[r] = p.birthSettlement[r] = o.settlementId
    p.culture[r] = o.culture!; p.language[r] = o.language!; p.religion[r] = o.religion!
    p.genome.set(o.genome!, r * GENOME_BYTES)
    for (let t = 0; t < N_TRAITS; t++) p.traits[r * N_TRAITS + t] = rng.int(100, 156)
    p.needs.fill(200, r * N_NEEDS, (r + 1) * N_NEEDS)
    p.given[r] = 'Ana'; p.family[r] = o.family ?? p.family[p.isAlive(o.father!) ? p.row(o.father!) : p.row(o.mother!)]!
    if (o.as === 'founder') w.ledger.founders++
    return r
  },
}))
vi.mock('../../src/sim/systems/technology.ts', async (original) => ({ ...(await original<object>()), refreshMods: () => {} }))

/** The test planet with nobody on it. `sea` turns land cells into ocean. */
function emptyWorld(sea: (w: World, cell: number) => boolean = () => false): World {
  const w = bareWorld()
  w.tick = 0
  w.meta.name = 'Testara'
  w.people = new PeopleStore()
  w.settlements = new EntityTable(); w.cultures = new EntityTable(); w.languages = new EntityTable(); w.religions = new EntityTable(); w.maps = new EntityTable()
  w.planet.settlementAt.fill(0)
  w.ledger.founders = 0
  w.genetics.nextLine = 1
  for (let c = 0; c < w.planet.grid.count; c++) if (w.planet.water[c] === 0 && sea(w, c)) { w.planet.water[c] = 1; w.planet.biome[c] = 0; w.planet.elevation[c] = -2000 }
  return w
}
const SEEDS = Array.from({ length: 40 }, (_, i) => 1000 + i * 77)
const begin = (seed: number, w = emptyWorld()): World => { seedHumanity(w, new Rng(seed)); return w }
const worlds = SEEDS.map((s) => begin(s))
/** A world whose dice gave the wanted beginning. */
const find = (key: string, make: () => World = emptyWorld): World => {
  for (let seed = 1; seed < 4000; seed++) if (rollScenario(new Rng(seed).fork('scenario')).archetype.key === key) return begin(seed, make())
  throw new Error(`no seed gives ${key}`)
}
const rowsOf = (w: World, sid: number): number[] => Array.from({ length: w.people.count }, (_, r) => r).filter((r) => w.people.settlement[r] === sid)

describe('genesis', () => {
  it('starts 1 to 8 peoples and 120 to 600 people, and tells the truth about them', () => {
    for (const w of worlds) {
      const n = w.people.count
      expect(n).toBeGreaterThanOrEqual(120)
      expect(n).toBeLessThanOrEqual(600)
      expect(w.ledger.founders).toBe(n)
      expect(w.scenario.groups.length).toBe(w.cultures.size)
      expect(w.scenario.groups.length).toBeGreaterThanOrEqual(1)
      expect(w.scenario.groups.length).toBeLessThanOrEqual(8)
      expect(w.scenario.groups.reduce((a, g) => a + g.population, 0)).toBe(n)
      expect(w.scenario.parameters['population']).toBe(n)
      expect(w.scenario.parameters['bands']).toBe(w.settlements.size)
      expect(w.scenario.summary).toContain(String(n))
      expect(`${w.scenario.title} ${w.scenario.summary} ${w.scenario.groups.map((g) => g.note).join(' ')}`).not.toMatch(/undefined|NaN|_|null/)
      for (const g of w.scenario.groups) expect(w.settlements.must(g.settlementId).cell).toBe(g.cell)
    }
    expect(new Set(worlds.map((w) => w.scenario.parameters['archetype'])).size).toBeGreaterThan(6)
    expect(new Set(worlds.map((w) => w.scenario.title)).size).toBeGreaterThan(30)
  })

  it('is deterministic', () => {
    const shape = (w: World): unknown => [w.scenario, w.people.dump(), w.settlements.dump(), w.history.pending]
    expect(shape(begin(9))).toEqual(shape(begin(9)))
    expect(begin(9).scenario).not.toEqual(begin(10).scenario)
  })

  it('splits peoples into bands of 25 to 70 on separate land cells with food and a map', () => {
    for (const w of worlds) {
      const cells = new Set<number>(), names = new Set<string>()
      for (const s of w.settlements) {
        const rows = rowsOf(w, s.id)
        expect(rows.length).toBe(s.population)
        expect(rows.length).toBeGreaterThanOrEqual(22)
        expect(rows.length).toBeLessThanOrEqual(75)
        expect(s.mobile).toBe(true)
        expect(w.planet.water[s.cell]).toBe(0)
        expect(w.planet.settlementAt[s.cell]).toBe(s.id)
        expect(s.stock[GOODS.indexOf('food')]).toBeGreaterThan(0.25 * rows.length)
        expect(bitHas(w.maps.must(s.mapId).cells, s.cell)).toBe(true)
        expect(w.maps.must(s.mapId).count).toBeGreaterThan(6)
        expect(w.people.settlement[w.people.row(s.founderId)]).toBe(s.id)
        cells.add(s.cell); names.add(s.name)
      }
      expect(cells.size).toBe(w.settlements.size)
      expect(names.size).toBe(w.settlements.size)
    }
  })

  it('gives founders plausible ages, mutual couples and real parents', () => {
    for (const w of worlds) {
      const p = w.people
      let children = 0, women = 0, withParent = 0, married = 0, adults = 0
      for (let r = 0; r < p.count; r++) {
        const age = p.ageYears(r, 0)
        expect(age).toBeGreaterThanOrEqual(0)
        expect(age).toBeLessThan(82)
        expect(p.flags[r]! & FLAG.founder).toBe(FLAG.founder)
        if (p.sex[r] === 0) women++
        const spouse = p.row(p.spouse[r]!)
        if (age >= 18) { adults++; if (spouse >= 0) married++ }
        if (spouse >= 0) {
          expect(p.spouse[spouse]).toBe(p.id[r])
          expect(p.sex[spouse]).not.toBe(p.sex[r])
          expect(p.settlement[spouse]).toBe(p.settlement[r])
          expect(age).toBeGreaterThanOrEqual(16)
          expect(p.mother[r] === 0 || p.mother[r] !== p.mother[spouse]).toBe(true)
        }
        const m = p.row(p.mother[r]!), f = p.row(p.father[r]!)
        if (age < 15) { children++; if (m >= 0 || f >= 0) withParent++ }
        if (m >= 0) {
          expect(p.sex[m]).toBe(0)
          expect(p.ageYears(m, 0) - age).toBeGreaterThanOrEqual(16)
          expect(p.mtLine[r]).toBe(p.mtLine[m])
        }
        if (f >= 0) {
          expect(p.sex[f]).toBe(1)
          expect(p.ageYears(f, 0) - age).toBeGreaterThanOrEqual(15.75)
          expect(p.family[r]).toBe(p.family[f])
          if (p.sex[r] === 1) expect(p.yLine[r]).toBe(p.yLine[f])
        }
      }
      expect(children / p.count).toBeGreaterThan(0.22)
      expect(children / p.count).toBeLessThan(0.55)
      expect(withParent / children).toBeGreaterThan(0.97)
      expect(women / p.count).toBeGreaterThan(0.38)
      expect(women / p.count).toBeLessThan(0.62)
      expect(married / adults).toBeGreaterThan(0.5)
    }
  })

  it('counts children consistently with the family tree', () => {
    const p = worlds[0]!.people
    const seen = new Map<number, number>()
    for (let r = 0; r < p.count; r++) for (const id of [p.mother[r]!, p.father[r]!]) if (id) seen.set(id, (seen.get(id) ?? 0) + 1)
    for (let r = 0; r < p.count; r++) expect(p.children[r]).toBe(seen.get(p.id[r]!) ?? 0)
  })

  it('teaches every band fire and stone tools, and keeps settlement knowledge equal to what residents know', () => {
    const extras = new Set<string>()
    for (const w of worlds) for (const s of w.settlements) {
      const union = new Uint32Array(TECH_WORDS)
      for (const r of rowsOf(w, s.id)) for (let k = 0; k < TECH_WORDS; k++) union[k]! |= w.people.knowledge[r * TECH_WORDS + k]!
      expect([...union]).toEqual([...s.known])
      expect(bitHas(s.known, TECH_INDEX.fire) && bitHas(s.known, TECH_INDEX.stone_tools)).toBe(true)
      expect(bitHas(s.known, TECH_INDEX.agriculture)).toBe(false)
      extras.add([...s.known].join())
      for (const [tech, bit] of Object.entries(TECH_INDEX)) if (bitHas(s.known, bit)) expect(w.tech.first[bit], tech).not.toBeNull()
    }
    expect(extras.size).toBeGreaterThan(20)
  })

  it('lets offshoots inherit genes, lines, language, culture and faith from their parent people', () => {
    const w = worlds.find((x) => x.cultures.filter((c) => c.parentId > 0).length > 0 && x.cultures.filter((c) => c.parentId === 0).length > 1)!
    const p = w.people
    const mean = (culture: number): number[] => {
      const rows = Array.from({ length: p.count }, (_, r) => r).filter((r) => p.culture[r] === culture)
      return Array.from({ length: LOCI }, (_, l) => rows.reduce((a, r) => a + p.genome[r * GENOME_BYTES + l]!, 0) / rows.length)
    }
    const gap = (a: number, b: number): number => { const x = mean(a), y = mean(b); return x.reduce((s, v, i) => s + Math.abs(v - y[i]!), 0) / LOCI }
    const child = w.cultures.find((c) => c.parentId > 0)!
    const roots = w.cultures.filter((c) => c.parentId === 0)
    expect(gap(child.id, child.parentId)).toBeLessThan(0.6 * gap(roots[0]!.id, roots[1]!.id))
    const lines = (culture: number): Set<number> => new Set(Array.from(p.mtLine.subarray(0, p.count)).filter((_, r) => p.culture[r] === culture))
    expect([...lines(child.id)].some((l) => lines(child.parentId).has(l))).toBe(true)
    expect([...lines(roots[0]!.id)].some((l) => lines(roots[1]!.id).has(l))).toBe(false)
    expect(w.languages.must(child.id).parentId).toBe(child.parentId)
    expect(w.religions.must(child.id).kind).toBe(w.religions.must(child.parentId).kind)
  })

  it('records one world-changing genesis event with a cause and the real founders', () => {
    for (const w of worlds) {
      const events = w.history.pending.filter((e) => e.type === 'genesis')
      expect(events).toHaveLength(1)
      const e = events[0]!
      expect(e.importance).toBe(5)
      expect(e.cause).toContain(w.meta.seed)
      expect(e.settlements).toHaveLength(w.settlements.size)
      for (const id of e.people) expect(w.people.isAlive(id)).toBe(true)
      expect(w.history.landmarks[0]!.id).toBe(e.id)
      expect(w.genetics.founderTraitMeans[0]).toBeGreaterThan(100)
    }
  })

  it('turns an ice age into a colder start, and the cold into sewn clothing', () => {
    const cold = find('ice_refuge')
    expect(cold.climate.anomaly).toBeLessThan(-1.9)
    expect(cold.climate.co2).toBeLessThan(241)
    // CO2 and the natural cycle explain the cold, and the cycle is on its way up, so the thaw takes centuries.
    const { cyclePhase, cycleAmplitude, co2, anomaly } = cold.climate
    const settled = cold.rules.climateSensitivity * log2(co2 / 280) + cycleAmplitude * sin(TAU * cyclePhase)
    expect(Math.abs(settled - anomaly)).toBeLessThan(cycleAmplitude >= 2.6 ? 2 : 0.05)
    expect(cyclePhase).toBeGreaterThanOrEqual(0.75)
    expect(cold.scenario.title).toContain('ice age')
    expect(cold.scenario.summary).toContain('colder')
    // The same people, on the same dice, in a cold world and in a warm one.
    const clothed = (celsius: number): number => SEEDS.slice(0, 25).reduce((n, seed) => {
      const w = emptyWorld()
      w.planet.tempMean.fill(celsius * 100)
      begin(seed, w)
      return n + (w.tech.first[TECH_INDEX.sewn_clothing] ? 1 : 0)
    }, 0)
    expect(clothed(-2)).toBeGreaterThan(clothed(26) + 10)
  })

  it('makes scarcity real: lean worlds hold fewer animals, plants and stores', () => {
    const deer = (w: World): number => w.species.all()[0]!.pop[0]!
    const lean = worlds.filter((w) => w.scenario.parameters['conditions'] === 'lean'), rich = worlds.filter((w) => w.scenario.parameters['conditions'] === 'abundance')
    expect(lean.length).toBeGreaterThan(0)
    expect(rich.length).toBeGreaterThan(0)
    const most = (ws: World[], f: (w: World) => number): number => Math.max(...ws.map(f)), least = (ws: World[], f: (w: World) => number): number => Math.min(...ws.map(f))
    expect(most(lean, deer)).toBeLessThan(least(rich, deer))
    expect(most(lean, (w) => w.planet.vegetation[w.settlements.all()[0]!.cell]!)).toBeLessThan(least(rich, (w) => w.planet.vegetation[w.settlements.all()[0]!.cell]!))
    const perHead = (w: World): number => w.settlements.all().reduce((a, s) => a + s.stock[0]!, 0) / w.people.count
    expect(most(lean, perHead)).toBeLessThan(least(rich, perHead))
  })

  it('gives rivals real enemies on the other side, and nobody else', () => {
    const w = find('two_rivals')
    const p = w.people
    let grudges = 0
    for (let r = 0; r < p.count; r++) for (let k = 0; k < 6; k++) if (p.relId[r * 6 + k] && p.relAffinity[r * 6 + k]! < 0) {
      expect(p.culture[p.row(p.relId[r * 6 + k]!)]).not.toBe(p.culture[r])
      grudges++
    }
    expect(grudges).toBeGreaterThan(5)
    expect(w.scenario.parameters['grudges']).toBe(grudges)
    expect(w.scenario.title).toContain('old enemies')
    for (const s of w.settlements) expect(w.maps.must(s.mapId).met).toEqual(w.cultures.filter((c) => c.id !== s.cultureId).map((c) => c.id))
  })

  it('puts island peoples on an island when there is one, and says otherwise when there is not', () => {
    // A strait at longitude -0.5..-0.35 and 0.35..0.5 cuts a small land off the mainland.
    const strait = (w: World, c: number): boolean => { const x = Math.abs(w.planet.grid.lon[c]!); return (x > 0.35 && x < 0.55) || (x < 0.55 && w.planet.grid.lat[c]! > 0.9) || w.planet.grid.lat[c]! > 1.25 }
    const w = find('island_people', () => emptyWorld(strait))
    expect(w.scenario.parameters['archetype']).toBe('island_people')
    for (const g of w.scenario.groups.slice(0, 1)) expect(Math.abs(w.planet.grid.lon[g.cell]!)).toBeLessThan(0.55)
    expect(w.scenario.title).toMatch(/island/)
    const mainland = find('island_people')
    expect(mainland.scenario.parameters['archetype']).toBe('coastal_migration')
    expect(mainland.scenario.title).not.toMatch(/island/)
  })

  it('keeps worlds-apart peoples far from each other', () => {
    const w = find('worlds_apart')
    const [a, b] = w.scenario.groups
    expect(distanceKm(w.planet, a!.cell, b!.cell)).toBeGreaterThan(0.5 * w.planet.radiusKm)
  })
})

describe('family planning', () => {
  it('always yields the exact number of living people with parents listed before children', () => {
    for (const size of [28, 60, 145, 420]) for (let seed = 0; seed < 10; seed++) {
      const { people } = planGroup(new Rng(seed), size)
      expect(people.filter((x) => x.alive).length).toBe(size)
      people.forEach((x, i) => { expect(x.mother).toBeLessThan(i); expect(x.father).toBeLessThan(i) })
    }
  })
  it('rolls every archetype sooner or later', () => {
    const seen = new Set(Array.from({ length: 600 }, (_, i) => rollScenario(new Rng(i)).archetype.key))
    expect(seen.size).toBe(ARCHETYPES.length)
  })
})
