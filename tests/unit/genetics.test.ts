import { describe, expect, it } from 'vitest'
import { GENOME_BYTES, LOCI, N_PERSONALITY, N_TRAITS, TRAITS } from '../../src/sim/constants.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import {
  adaptProfile, altitudeTolerance, areCloseKin, coldTolerance, conceive, express, famineResistance, founderGenome, founderProfile, geneticsSystem, gravityTolerance, heatTolerance,
  hereditaryConditions, hereditaryRisk, infectionResistance, kinship, nextLineage, suitedSkin, sunMismatch,
} from '../../src/sim/systems/genetics.ts'
import type { HistoricalEvent, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

const HEIGHT = TRAITS.indexOf('height'), COLD = TRAITS.indexOf('cold_adapt'), DAIRY = TRAITS.indexOf('dairy_digestion'), EYE_LOCUS = 5, DAIRY_LOCUS = 42
const genomeOf = (w: World, r: number): Uint8Array => w.people.genome.slice(r * GENOME_BYTES, (r + 1) * GENOME_BYTES)
const traitOf = (w: World, r: number, t: number): number => w.people.traits[r * N_TRAITS + t]!
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length

/** Two settlements whose people have genomes drawn from one or two founder profiles. */
function founders(seed: string, size: number, separate: boolean): { w: World; rng: Rng } {
  const w = bareWorld({ seed, size })
  const rng = new Rng(w.meta.seedHash)
  const first = founderProfile(rng), second = separate ? founderProfile(rng) : first
  for (let r = 0; r < w.people.count; r++) {
    w.people.genome.set(founderGenome(rng, w.people.settlement[r] === 1 ? first : second), r * GENOME_BYTES)
    express(w, r, rng)
  }
  return { w, rng }
}
const measure = (w: World): void => { recount(w); geneticsSystem.run!(createContext(w)) }

/** Replaces each settlement's people by one new generation born to parents that `fit` lets reproduce. */
function nextGeneration(w: World, rng: Rng, fit: (row: number) => boolean = () => true): void {
  const p = w.people
  const before = p.count
  for (const s of [1, 2]) {
    const here = Array.from({ length: before }, (_, r) => r).filter((r) => p.settlement[r] === s)
    const mothers = here.filter((r) => p.sex[r] === 0 && fit(r)), fathers = here.filter((r) => p.sex[r] === 1 && fit(r))
    for (let i = 0; i < here.length; i++) {
      const m = rng.pick(mothers), f = rng.pick(fathers)
      const genome = conceive(rng, genomeOf(w, m), genomeOf(w, f), 1)
      const r = p.add()
      p.genome.set(genome, r * GENOME_BYTES)
      p.sex[r] = i % 2 === 0 ? 0 : 1
      p.bornTick[r] = w.tick + 5 * 4
      p.settlement[r] = p.birthSettlement[r] = p.culture[r] = s
      p.mtLine[r] = nextLineage(w, p.mtLine[m]!, rng)
      p.yLine[r] = p.sex[r] === 1 ? nextLineage(w, p.yLine[f]!, rng) : 0
      express(w, r, rng)
    }
  }
  p.dead.fill(1, 0, before)
  p.sweep()
  w.tick += 25 * 4
}
/** Ages everyone to 20, so that they count as parents. */
const grownUp = (w: World): void => { w.people.bornTick.fill(w.tick - 20 * 4, 0, w.people.count) }

describe('founders and inheritance', () => {
  it('draws founder genotypes in Hardy-Weinberg proportions', () => {
    const rng = new Rng(1)
    const profile = founderProfile(rng)
    profile[EYE_LOCUS] = 102 // 40 percent dark alleles
    const seen = [0, 0, 0]
    for (let i = 0; i < 2000; i++) { const g = founderGenome(rng, profile); seen[(g[EYE_LOCUS]! >> 7) + (g[EYE_LOCUS + LOCI]! >> 7)]!++ }
    expect(seen[0]! / 2000).toBeCloseTo(0.36, 1)
    expect(seen[1]! / 2000).toBeCloseTo(0.48, 1)
    expect(seen[2]! / 2000).toBeCloseTo(0.16, 1)
  })

  it('fits a people to the land its ancestors lived in, and leaves the mind out of it', () => {
    const w = bareWorld({ seed: 'homes', size: 120 })
    const TROPICS = { latitude: 0.05, mean: 27, winter: 24, altitude: 200 }, NORTH = { latitude: -1.05, mean: 1, winter: -14, altitude: 200 }, PLATEAU = { latitude: 0.5, mean: 6, winter: 0, altitude: 4200 }
    const people = (home: typeof NORTH, seed: number): ((t: number) => number) => {
      const rng = new Rng(seed), profile = adaptProfile(rng, founderProfile(new Rng(seed)), home, 0.9)
      for (let r = 0; r < w.people.count; r++) { w.people.genome.set(founderGenome(rng, profile), r * GENOME_BYTES); express(w, r, rng) }
      const n = w.people.count, sums = Array.from({ length: N_TRAITS }, (_, t) => mean(Array.from({ length: n }, (_, r) => traitOf(w, r, t))))
      return (t) => sums[t]!
    }
    const T = (t: (typeof TRAITS)[number]): number => TRAITS.indexOf(t)
    const gaps: number[] = []
    for (let seed = 1; seed <= 12; seed++) {
      const south = people(TROPICS, seed), north = people(NORTH, seed)
      expect(south(T('skin_tone'))).toBeGreaterThan(north(T('skin_tone')) + 70)
      expect(south(T('heat_adapt'))).toBeGreaterThan(north(T('heat_adapt')) + 15)
      expect(north(T('cold_adapt'))).toBeGreaterThan(south(T('cold_adapt')) + 15)
      gaps.push(south(T('cognition')) - north(T('cognition')))
      expect(Math.abs(gaps.at(-1)!)).toBeLessThan(12)
    }
    expect(Math.abs(mean(gaps))).toBeLessThan(4)
    const high = people(PLATEAU, 3)(T('altitude_adapt')), highest = altitudeTolerance(w, 0) + altitudeTolerance(w, 1)
    expect(high).toBeGreaterThan(people(NORTH, 3)(T('altitude_adapt')) + 20)
    expect(highest).toBeGreaterThan(1.2)
    // Too light for the tropics, too dark for long winters, and right for the latitude in between.
    const skin = TRAITS.indexOf('skin_tone')
    const burden = (tone: number, latitude: number): number => { w.people.traits[skin] = tone; return sunMismatch(w, 0, suitedSkin(latitude)) }
    expect(burden(60, 0)).toBeGreaterThan(0.8)
    expect(burden(200, 1.1)).toBeGreaterThan(0.8)
    expect(burden(suitedSkin(0.6), 0.6)).toBe(0)
  })

  it('grows light-boned children under a weak pull and short ones under a strong one', () => {
    const { w } = founders('pull', 120, false)
    const grow = (gravity: number): [number, number] => {
      w.rules.gravity = gravity
      const rng = new Rng(5)
      for (let r = 0; r < w.people.count; r++) express(w, r, rng)
      const all = Array.from({ length: w.people.count }, (_, r) => r)
      return [mean(all.map((r) => traitOf(w, r, HEIGHT))), mean(all.map((r) => traitOf(w, r, TRAITS.indexOf('strength'))))]
    }
    const light = grow(3), usual = grow(9.81), heavy = grow(18)
    expect(light[0]).toBeGreaterThan(usual[0] + 8)
    expect(light[1]).toBeLessThan(usual[1] - 15)
    expect(heavy[0]).toBeLessThan(usual[0] - 6)
    const strong = Array.from({ length: w.people.count }, (_, r) => r).sort((a, b) => traitOf(w, b, TRAITS.indexOf('strength')) - traitOf(w, b, HEIGHT) - traitOf(w, a, TRAITS.indexOf('strength')) + traitOf(w, a, HEIGHT))
    expect(gravityTolerance(w, strong[0]!)).toBeGreaterThan(gravityTolerance(w, strong.at(-1)!) + 0.3)
  })
  it('passes on one strand of each parent, keeping neighbours together and shuffling chromosomes', () => {
    const rng = new Rng(2)
    // Every byte names the grandparent it came from: 10 or 20 in the mother, 30 or 40 in the father.
    const mother = new Uint8Array(GENOME_BYTES).fill(10, 0, LOCI).fill(20, LOCI), father = new Uint8Array(GENOME_BYTES).fill(30, 0, LOCI).fill(40, LOCI)
    let neighbours = 0, ends = 0, chromosomes = 0, strangers = 0
    const n = 3000
    for (let i = 0; i < n; i++) {
      const c = conceive(rng, mother, father, 0)
      c.forEach((x, k) => { if (k < LOCI ? x !== 10 && x !== 20 : x !== 30 && x !== 40) strangers++ })
      if (c[0] === c[1]) neighbours++
      if (c[0] === c[7]) ends++
      if (c[7] === c[8]) chromosomes++
    }
    expect(strangers).toBe(0)
    expect(neighbours / n).toBeGreaterThan(0.8)
    expect(ends / n).toBeLessThan(neighbours / n - 0.1)
    expect(chromosomes / n).toBeCloseTo(0.5, 1)
    expect(conceive(new Rng(9), mother, father, 1)).toEqual(conceive(new Rng(9), mother, father, 1))
  })

  it('mutates rarely, mostly in small steps, in proportion to the rate', () => {
    const parent = new Uint8Array(GENOME_BYTES).fill(100)
    const count = (rate: number): { changed: number; small: number } => {
      const rng = new Rng(3)
      let changed = 0, small = 0
      for (let i = 0; i < 2000; i++) for (const x of conceive(rng, parent, parent, rate)) if (x !== 100) { changed++; if (Math.abs(x - 100) <= 42) small++ }
      return { changed, small }
    }
    const normal = count(1), high = count(10)
    expect(count(0).changed).toBe(0)
    expect(normal.changed / 2000).toBeGreaterThan(0.2)
    expect(normal.changed / 2000).toBeLessThan(0.7)
    expect(high.changed / normal.changed).toBeGreaterThan(7)
    expect(high.small / high.changed).toBeGreaterThan(0.85)
    expect(high.small).toBeLessThan(high.changed)
  })

  it('keeps lineage tags except for rare new branches', () => {
    const w = bareWorld()
    const rng = new Rng(4)
    const start = w.genetics.nextLine
    expect(nextLineage(w, 0, rng)).toBe(start)
    const tags = Array.from({ length: 5000 }, () => nextLineage(w, 7, rng))
    const fresh = tags.filter((t) => t !== 7)
    expect(fresh.length).toBeGreaterThan(5)
    expect(fresh.length).toBeLessThan(100)
    expect(new Set(fresh).size).toBe(fresh.length)
    expect(w.genetics.nextLine).toBe(start + 1 + fresh.length)
  })
})

describe('expression', () => {
  it('makes children resemble their parents in height, and personality only partly', () => {
    const { w, rng } = founders('family', 400, false)
    const p = w.people
    const slope = (value: (r: number) => number): number => {
      const xs: number[] = [], ys: number[] = []
      const child = p.add()
      p.settlement[child] = 1
      for (let i = 0; i < 1500; i++) {
        const m = rng.int(0, 399) * 2, f = rng.int(0, 399) * 2 + 1
        p.genome.set(conceive(rng, genomeOf(w, m), genomeOf(w, f), 1), child * GENOME_BYTES)
        p.sex[child] = 0
        express(w, child, rng)
        xs.push((value(m) + value(f)) / 2); ys.push(value(child))
      }
      const mx = mean(xs), my = mean(ys)
      return xs.reduce((s, x, i) => s + (x - mx) * (ys[i]! - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0)
    }
    const height = slope((r) => traitOf(w, r, HEIGHT)), curiosity = slope((r) => p.personality[r * N_PERSONALITY]!)
    expect(height).toBeGreaterThan(0.6)
    expect(height).toBeLessThan(1)
    expect(curiosity).toBeGreaterThan(0.25)
    expect(curiosity).toBeLessThan(0.65)
  })

  it('makes men taller on average, and famine stunts children without touching their genes', () => {
    const { w, rng } = founders('growth', 300, false)
    const p = w.people
    const rows = Array.from({ length: p.count }, (_, r) => r)
    const height = (sex: number, s = 0): number => mean(rows.filter((r) => p.sex[r] === sex && (s === 0 || p.settlement[r] === s)).map((r) => traitOf(w, r, HEIGHT)))
    expect(height(1) - height(0)).toBeGreaterThan(30)
    const genes = p.genome.slice()
    p.bornTick.fill(w.tick, 0, p.count)
    const start = [height(0, 1), height(0, 2)]
    w.settlements.must(1).foodSecurity = 0.2
    for (let y = 0; y < 12; y++) { w.tick += 4; measure(w) }
    expect(start[0]! - height(0, 1)).toBeGreaterThan(18)
    expect(height(0, 2)).toBe(start[1])
    expect(p.genome).toEqual(genes)
    w.settlements.must(2).foodSecurity = 0.2
    for (const r of rows) express(w, r, rng)
    expect(height(0)).toBeLessThan(mean(start) - 5)
  })

  it('needs one copy of the milk gene, and rates tolerances around 1', () => {
    const { w, rng } = founders('milk', 40, false)
    const p = w.people
    const digest = (mother: number, father: number): number => {
      p.genome[DAIRY_LOCUS] = mother; p.genome[DAIRY_LOCUS + LOCI] = father
      express(w, 0, rng)
      return traitOf(w, 0, DAIRY)
    }
    expect(digest(64, 64)).toBeLessThan(90)
    expect(digest(192, 64)).toBeGreaterThan(160)
    expect(digest(64, 192)).toBeGreaterThan(160)
    for (const f of [coldTolerance, heatTolerance, infectionResistance, famineResistance]) {
      const all = Array.from({ length: p.count }, (_, r) => f(w, r))
      expect(Math.min(...all)).toBeGreaterThanOrEqual(0.6)
      expect(Math.max(...all)).toBeLessThanOrEqual(1.4)
      expect(mean(all)).toBeGreaterThan(0.85)
      expect(mean(all)).toBeLessThan(1.15)
    }
    // Where herds are kept, digesting milk helps in hunger.
    const poor = famineResistance(w, 0)
    const s = w.settlements.must(1)
    s.stock.fill(s.population * 2)
    expect(famineResistance(w, 0)).toBeGreaterThan(poor)
  })
})

describe('kinship and inherited illness', () => {
  it('recognises near relatives from the family tree', () => {
    const w = bareWorld()
    const p = w.people
    const person = (mother = -1, father = -1): number => {
      const r = p.add()
      p.bornTick[r] = p.count
      if (mother >= 0) p.mother[r] = p.id[mother]!
      if (father >= 0) p.father[r] = p.id[father]!
      return r
    }
    const [gm, gf, x, y] = [person(), person(), person(), person()]
    const a = person(gm, gf), b = person(gm, gf), half = person(gm, x)
    const ca = person(a, x), cb = person(y, b)
    expect(kinship(w, a, b)).toBe(0.25)
    expect(kinship(w, a, gm)).toBe(0.25)
    expect(kinship(w, a, half)).toBe(0.125)
    expect(kinship(w, ca, b)).toBe(0.125)
    expect(kinship(w, ca, cb)).toBe(0.0625)
    expect(kinship(w, cb, ca)).toBe(0.0625)
    for (const [i, j] of [[a, b], [gm, a], [ca, b], [half, a], [gm, ca]] as const) expect(areCloseKin(w, i, j)).toBe(true)
    for (const [i, j] of [[ca, cb], [x, y], [a, y]] as const) expect(areCloseKin(w, i, j)).toBe(false)
  })

  it('makes children of siblings ill more often than children of strangers', () => {
    const rng = new Rng(6)
    const profile = founderProfile(rng)
    expect(hereditaryRisk(new Uint8Array(GENOME_BYTES).fill(128))).toBe(0)
    let inbred = 0, outbred = 0
    const n = 3000
    for (let i = 0; i < n; i++) {
      const [m, f, other] = [founderGenome(rng, profile), founderGenome(rng, profile), founderGenome(rng, profile)]
      const sister = conceive(rng, m, f, 1), brother = conceive(rng, m, f, 1)
      const child = conceive(rng, sister, brother, 1)
      if (hereditaryRisk(child) > 0) { inbred++; expect(hereditaryConditions(child).length).toBeGreaterThan(0) }
      if (hereditaryRisk(conceive(rng, sister, other, 1)) > 0) outbred++
    }
    expect(outbred / n).toBeLessThan(0.05)
    expect(inbred).toBeGreaterThan(outbred * 2)
  })
})

describe('the gene pool', () => {
  it('measures variety, distance and gene flow, the same way every time', () => {
    const one = founders('pool', 150, false).w, two = founders('pool', 150, true).w, again = founders('pool', 150, true).w
    for (const w of [one, two, again]) measure(w)
    expect(two.genetics.diversity).toBeGreaterThan(0.5)
    expect(two.genetics.diversity).toBeLessThan(0.9)
    expect(one.genetics.fst).toBeLessThan(0.01)
    expect(two.genetics.fst).toBeGreaterThan(0.015)
    expect(two.genetics.effectivePopulation).toBeGreaterThan(20)
    expect(two.genetics.effectivePopulation).toBeLessThan(300)
    expect(two.genetics.mtLines).toBe(150)
    expect(two.genetics).toEqual(again.genetics)
    expect(two.genetics.populations.map((x) => [x.size, x.isolation])).toEqual([[150, 1], [150, 1]])
    // Newcomers from the other people show up as gene flow and end the isolation.
    for (let r = 0; r < 15; r++) two.people.birthSettlement[r] = 2
    two.tick += 20
    measure(two)
    const mixed = two.genetics.populations.find((x) => x.cultureId === 1)!
    expect(mixed.inflow).toBeCloseTo(0.1)
    expect(mixed.isolation).toBeLessThan(0.1)
  })

  it('records a bottleneck with the famine behind it, but not when people only change culture', () => {
    const collapse = (how: (w: World, row: number) => void): HistoricalEvent[] => {
      const { w } = founders('collapse', 100, false)
      measure(w)
      w.tick += 4
      const ctx = createContext(w)
      const famine = ctx.emit({ type: 'famine', importance: 2, title: 'Famine in Orun', description: '', cause: 'Rain failed', settlements: [1] })
      ctx.signals.hardship.set(1, famine)
      for (let r = 0; r < 70; r++) how(w, r)
      w.people.sweep()
      w.tick += 4
      measure(w)
      w.tick += 4
      measure(w)
      return w.history.pending.filter((e) => e.type === 'bottleneck')
    }
    const deaths = collapse((w, r) => { w.people.dead[r] = 1 })
    expect(deaths).toHaveLength(1)
    expect(deaths[0]!.title).toBe('The Oru have fallen from 100 people to 30')
    expect(deaths[0]!.cause).toContain('Famine in Orun')
    expect(deaths[0]!.causes).toHaveLength(1)
    expect(collapse((w, r) => { w.people.culture[r] = 2 })).toHaveLength(0)
  })

  it('evolves cold adaptation when the cold decides who has children, and says so', () => {
    const run = (cold: boolean): World => {
      const { w, rng } = founders('ice', 150, false)
      measure(w)
      for (let g = 0; g < 6; g++) {
        nextGeneration(w, rng, cold ? (r) => coldTolerance(w, r) > 1 : undefined)
        grownUp(w)
        measure(w)
      }
      return w
    }
    const cold = run(true), mild = run(false)
    const gain = (w: World): number => w.genetics.traitMeans[COLD]! - w.genetics.founderTraitMeans[COLD]!
    expect(gain(cold)).toBeGreaterThan(15)
    expect(gain(cold)).toBeGreaterThan(Math.abs(gain(mild)) + 10)
    const event = cold.history.pending.find((e) => e.type === 'evolution' && e.data['trait'] === 'cold_adapt')!
    expect(event.title).toBe('People have become better adapted to cold by inheritance')
    expect(Number(event.data['to'])).toBeGreaterThanOrEqual(Number(event.data['from']) + 12)
    expect(event.cause.length).toBeGreaterThan(10)
    const home = cold.settlements.must(event.settlements[0]!)
    expect(event.cell).toBe(home.cell)
  })

  it('reports two peoples that kept apart for centuries and drifted', () => {
    const { w, rng } = founders('islands', 40, false)
    measure(w)
    const start = w.genetics.fst
    for (let g = 0; g < 14; g++) { nextGeneration(w, rng); grownUp(w); measure(w) }
    expect(w.genetics.fst).toBeGreaterThan(start + 0.05)
    const apart = w.history.pending.filter((e) => e.title === 'The Oru and the Teva have grown genetically apart')
    expect(apart.length).toBeGreaterThan(0)
    expect(apart[0]!.tick - 400).toBeGreaterThanOrEqual(200 * 4)
    expect(apart[0]!.cause).toMatch(/km apart, and none of their 80 living members were born among the other people/)
  })
})
