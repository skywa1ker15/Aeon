import { describe, expect, it } from 'vitest'
import { CULTURE_AXES, DEATH_CAUSES, FLAG, GENOME_BYTES, LOCI, MEMORY_KINDS, MODS, N_MEMORIES, N_NEEDS, N_PERSONALITY, N_RELATIONS, N_TRAITS, NEEDS, OCCUPATIONS, PERSONALITY, RELATION_KINDS, TECH_WORDS, TRAITS } from '../../src/sim/constants.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import { areCloseKin } from '../../src/sim/systems/genetics.ts'
import { lifecycleSystem, marry, spawnPerson, TUNE } from '../../src/sim/systems/lifecycle.ts'
import type { SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

const FOOD = NEEDS.indexOf('food'), WARMTH = NEEDS.indexOf('warmth')
const deaths = (w: World, cause: (typeof DEATH_CAUSES)[number]): number => w.ledger.deathsByCause[DEATH_CAUSES.indexOf(cause)]!
const living = (w: World): number[] => Array.from({ length: w.people.count }, (_, r) => r).filter((r) => !w.people.dead[r])
const balance = (w: World): number => w.ledger.founders + w.ledger.births + w.ledger.created - w.ledger.deaths - w.ledger.removed

/** Runs only this system. `before` sets needs and other columns that belong to systems which are not running. */
function live(w: World, years: number, before: (ctx: SimContext) => void = () => {}, after: (ctx: SimContext) => void = () => {}): void {
  for (let t = 0; t < years * 4; t++) {
    w.tick++
    const p = w.people
    p.needs.fill(225, 0, p.count * N_NEEDS)
    for (const s of w.settlements) { s.foodSecurity = 1.6; s.sanitation = 0.65 }
    const ctx = createContext(w)
    before(ctx)
    lifecycleSystem.run!(ctx)
    after(ctx)
    p.sweep()
    recount(w)
  }
}
const setNeed = (w: World, need: number, value: number): void => { for (let r = 0; r < w.people.count; r++) w.people.needs[r * N_NEEDS + need] = value }
const adults = (w: World, sex: 0 | 1, sid = 1): number[] => living(w).filter((r) => w.people.sex[r] === sex && w.people.settlement[r] === sid && w.people.ageYears(r, w.tick) >= 20)

describe('spawnPerson', () => {
  it('fills in children from their parents and newcomers from the place, by the local descent rule', () => {
    const w = bareWorld()
    const p = w.people
    const mother = adults(w, 0).find((r) => p.spouse[r]! > 0)!, father = p.row(p.spouse[mother]!)
    const kids = p.children[mother]!, births = w.ledger.births
    const row = spawnPerson(w, new Rng(5), { settlementId: 1, ageYears: 0, mother: p.id[mother]!, father: p.id[father]!, as: 'birth' })
    expect(w.ledger.births).toBe(births + 1)
    expect(p.children[mother]).toBe(kids + 1)
    expect([p.mother[row], p.father[row]]).toEqual([p.id[mother], p.id[father]])
    expect(p.mtLine[row]).toBe(p.mtLine[mother])
    expect(p.given[row]).not.toBe('')
    expect(p.family[row]).toBe(p.family[father])
    expect([p.culture[row], p.language[row], p.religion[row], p.settlement[row]]).toEqual([1, 1, 1, 1])
    // Each half of the genome is one gamete: every allele comes from one of that parent's two strands, bar a rare mutation.
    const strands = (child: number, parent: number, half: number): number => {
      let same = 0
      for (let l = 0; l < LOCI; l++) {
        const allele = p.genome[child * GENOME_BYTES + half * LOCI + l]
        if (allele === p.genome[parent * GENOME_BYTES + l] || allele === p.genome[parent * GENOME_BYTES + LOCI + l]) same++
      }
      return same
    }
    expect(strands(row, mother, 0)).toBeGreaterThan(LOCI - 5)
    expect(strands(row, father, 1)).toBeGreaterThan(LOCI - 5)
    expect(p.affinity(row, p.id[mother]!)).toBeGreaterThan(0)

    const adult = spawnPerson(w, new Rng(1), { settlementId: 1, ageYears: 30, as: 'created' })
    expect([...p.knowledge.subarray(adult * TECH_WORDS, (adult + 1) * TECH_WORDS)]).toEqual([...w.settlements.must(1).known])
    expect(p.skills[adult * 16]!).toBeGreaterThan(15)
    expect(p.flags[adult]! & FLAG.godMade).toBeTruthy()
    expect(w.ledger.created).toBe(1)

    const axes = w.cultures.must(1).axes
    axes[CULTURE_AXES.indexOf('martial')] = 0.1
    axes[CULTURE_AXES.indexOf('kinship')] = 0.9
    p.family[mother] = 'Motherline'
    const child = spawnPerson(w, new Rng(2), { settlementId: 1, ageYears: 0, mother: p.id[mother]!, father: p.spouse[mother]!, as: 'birth' })
    expect(p.family[child]).toBe('Motherline')
    expect(balance(w)).toBe(living(w).length)
  })
})

describe('marriage', () => {
  it('links both partners, ends earlier marriages and records leaders', () => {
    const w = bareWorld()
    const p = w.people
    const ctx = createContext(w)
    const [a, other] = adults(w, 0).filter((r) => p.spouse[r]! > 0) as [number, number]
    const left = p.row(p.spouse[a]!), b = p.row(p.spouse[other]!)
    p.flags[b]! |= FLAG.leader
    marry(ctx, a, b)
    expect(p.spouse[a]).toBe(p.id[b])
    expect(p.spouse[b]).toBe(p.id[a])
    expect([p.spouse[left], p.spouse[other]]).toEqual([0, 0])
    const event = w.history.recent.findLast((e) => e.title.endsWith('married'))!
    expect(event.importance).toBe(1)
    expect(event.cause.length).toBeGreaterThan(10)
    expect(event.people).toEqual([p.id[a], p.id[b]])
  })

  it('never joins close kin, and lets the widowed marry again', () => {
    const w = bareWorld({ seed: 'kin', size: 40 })
    const widows = new Set<number>()
    let weddings = 0, remarried = 0
    live(w, 60, undefined, () => {
      const p = w.people
      for (const e of w.history.pending) {
        if (e.type === 'death') { const r = p.row(p.spouse[p.row(e.people[0]!)]!); if (r >= 0) widows.add(p.id[r]!) }
        if (e.type !== 'marriage' || !e.title.endsWith('married')) continue
        const [a, b] = e.people.map((id) => p.row(id)) as [number, number]
        weddings++
        if (e.people.some((id) => widows.has(id))) remarried++
        expect(areCloseKin(w, a, b)).toBe(false)
        expect(p.sex[a]).not.toBe(p.sex[b])
      }
      w.history.pending.length = 0
    })
    expect(weddings).toBeGreaterThan(20)
    expect(remarried).toBeGreaterThan(2)
  })
})

describe('causes and consequences', () => {
  it('children remember the death of a parent, the young more deeply', () => {
    const w = bareWorld()
    const p = w.people, kind = MEMORY_KINDS.indexOf('death_of_parent')
    const child = living(w).find((r) => p.row(p.mother[r]!) >= 0 && p.ageYears(r, w.tick) < 14)!
    const mother = p.row(p.mother[child]!), motherId = p.id[mother]!
    const ctx = createContext(w)
    ctx.kill(mother, 'accident')
    const slot = Array.from({ length: N_MEMORIES }, (_, i) => child * N_MEMORIES + i).find((at) => p.memKind[at] === kind)!
    expect([p.memRef[slot], p.memTick[slot]]).toEqual([motherId, w.tick])
    expect(p.memValence[slot]).toBeLessThan(-60)
    expect(p.stress[child]).toBeGreaterThanOrEqual(0.3)
    expect(living(w).filter((r) => p.mother[r] !== motherId).some((r) => p.memKind.subarray(r * N_MEMORIES, (r + 1) * N_MEMORIES).includes(kind))).toBe(false)
  })

  it('hunger kills, prevents conception and points back at its cause', () => {
    const fed = bareWorld({ seed: 'hunger', size: 150 }), hungry = bareWorld({ seed: 'hunger', size: 150 })
    let drought = 0
    live(fed, 4)
    live(hungry, 4, (ctx) => {
      setNeed(ctx.w, FOOD, 45)
      drought ||= ctx.emit({ type: 'drought', importance: 2, title: 'Drought around Orun', description: 'No rain fell for two seasons.', cause: 'Test drought.' })
      ctx.signals.hardship.set(1, drought)
    })
    expect(deaths(fed, 'starvation')).toBe(0)
    expect(deaths(hungry, 'starvation')).toBeGreaterThan(20)
    expect(hungry.people.count).toBeLessThan(fed.people.count * 0.85)
    expect(hungry.ledger.births).toBeLessThan(fed.ledger.births / 2)
    const event = hungry.history.pending.find((e) => e.type === 'death' && e.cause === 'starvation' && e.settlements[0] === 1)!
    expect(event.causes).toContain(drought)
  })

  it('cold selects for people whose bodies tolerate it', () => {
    const w = bareWorld({ seed: 'cold', size: 400 })
    const p = w.people, trait = TRAITS.indexOf('cold_adapt')
    for (let r = 0; r < p.count; r++) p.traits[r * N_TRAITS + trait] = r % 2 ? 230 : 30
    w.planet.temp.fill(-2000)
    live(w, 2, () => setNeed(w, WARMTH, 25))
    const born = 400
    const hardy = living(w).filter((r) => p.bornTick[r]! <= born && p.traits[r * N_TRAITS + trait]! === 230).length
    const tender = living(w).filter((r) => p.bornTick[r]! <= born && p.traits[r * N_TRAITS + trait]! === 30).length
    expect(deaths(w, 'exposure')).toBeGreaterThan(50)
    expect(hardy).toBeGreaterThan(tender * 1.2)
  })

  it('thin air costs fewer children among people adapted to it', () => {
    const w = bareWorld({ seed: 'heights', size: 400 })
    const p = w.people, home = w.settlements.must(1), k = TRAITS.indexOf('altitude_adapt'), rows = living(w)
    const lost = (altitude: number): [number, number] => {
      w.planet.elevation[home.cell] = altitude
      const dead: [number, number] = [0, 0]
      for (let round = 0; round < 40; round++) {
        for (const r of rows) { p.settlement[r] = home.id; p.health[r] = 1; p.bornTick[r] = w.tick - 2; p.traits.fill(128, r * N_TRAITS, (r + 1) * N_TRAITS); p.traits[r * N_TRAITS + k] = r % 2 ? 235 : 20 }
        p.needs.fill(225, 0, p.count * N_NEEDS)
        w.tick++
        lifecycleSystem.run!(createContext(w))
        for (const r of rows) if (p.dead[r]) dead[(r % 2) as 0 | 1]++
        p.dead.fill(0)
        w.history.pending.length = w.history.pendingDead.length = 0
      }
      return dead
    }
    const high = lost(4800), low = lost(200)
    expect(high[0]).toBeGreaterThan(high[1] * 1.15)
    expect(high[0] + high[1]).toBeGreaterThan((low[0] + low[1]) * 1.3)
  })

  it('medicine and clean living save infants, and farming brings births closer together', () => {
    const try25 = (medicine: number, sanitation: number, farming: boolean): World => {
      const w = bareWorld({ seed: 'ways', size: 200 })
      live(w, 25, () => {
        for (const s of w.settlements) {
          s.mods[MODS.indexOf('medicine')] = medicine
          s.sanitation = sanitation
          s.mobile = !farming
          s.labor[OCCUPATIONS.indexOf(farming ? 'farmer' : 'forager')] = 50
        }
      })
      return w
    }
    const infantDeaths = (w: World): number => deaths(w, 'infancy') / w.ledger.births
    const foragers = try25(1, 0.5, false)
    expect(infantDeaths(foragers)).toBeGreaterThan(0.12)
    expect(infantDeaths(foragers)).toBeLessThan(0.28)
    expect(infantDeaths(try25(4, 0.95, false))).toBeLessThan(0.04)
    expect(try25(1, 0.5, true).ledger.births).toBeGreaterThan(foragers.ledger.births * 1.08)
  })

  it('hatred can end in murder, which the family of the victim remembers', () => {
    const w = bareWorld({ seed: 'feud', size: 80 })
    const p = w.people
    const [killer, victim] = adults(w, 1) as [number, number]
    const killerId = p.id[killer]!, victimId = p.id[victim]!
    const widow = p.spouse[victim]!
    w.config.rates.conflict = 400
    p.personality[killer * N_PERSONALITY + PERSONALITY.indexOf('aggression')] = 255
    p.relate(killer, victimId, 'enemy', -90)
    for (let year = 0; year < 5 && deaths(w, 'murder') === 0; year++) live(w, 1)
    const event = w.history.pending.find((e) => e.type === 'death' && e.people[1] === killerId)
    expect(event?.people).toEqual([victimId, killerId])
    expect(event?.cause).toContain('killed by')
    const row = p.row(widow)
    if (row >= 0) expect(p.affinity(row, killerId)).toBeLessThan(0)
  })

  it('orphans end up with a grown carer who lives with them', () => {
    const w = bareWorld({ seed: 'orphans', size: 100 })
    const p = w.people
    const small = living(w).filter((r) => p.settlement[r] === 1 && p.ageYears(r, w.tick) < 9 && p.mother[r]! > 0).map((r) => p.id[r]!)
    expect(small.length).toBeGreaterThan(3)
    live(w, 1.5, (ctx) => { if (ctx.tick === 401) for (const id of small) for (const parent of [p.mother[p.row(id)]!, p.father[p.row(id)]!]) if (p.isAlive(parent)) ctx.kill(p.row(parent), 'accident') })
    let checked = 0
    for (const id of small) {
      const r = p.row(id)
      if (r < 0) continue
      const carers = Array.from({ length: N_RELATIONS }, (_, i) => r * N_RELATIONS + i)
        .filter((at) => p.relKind[at] === RELATION_KINDS.indexOf('kin')).map((at) => p.row(p.relId[at]!)).filter((c) => c >= 0 && p.settlement[c] === p.settlement[r])
      expect(carers.length).toBeGreaterThan(0)
      checked++
    }
    expect(checked).toBeGreaterThan(2)
  })
})

describe('eighty years with enough of everything', () => {
  const START = 500
  const run = (seed: string): { w: World; births: Map<number, number[]>; events: number } => {
    const w = bareWorld({ seed, size: START / 2 })
    // Three times the wild food of the richest real country, so that a camp this large is not crowded. Crowded foragers are tested below.
    w.planet.vegetation.fill(3)
    const births = new Map<number, number[]>()
    let events = 0
    live(w, 80, undefined, () => {
      for (const e of w.history.pending) {
        events++
        expect(e.cause).not.toBe('')
        if (e.type !== 'birth') continue
        expect(e.importance).toBe(0)
        const list = births.get(e.people[1]!)
        if (list) list.push(e.tick)
        else births.set(e.people[1]!, [e.tick])
      }
      w.history.pending.length = 0
    })
    return { w, births, events }
  }
  const { w, births } = run('b')
  const p = w.people

  it('keeps the ledger balanced and families consistent, and grows slowly', () => {
    expect(balance(w)).toBe(p.count)
    expect(w.settlements.all().reduce((n, s) => n + s.population, 0)).toBe(p.count)
    expect(p.count).toBeGreaterThan(START * 0.85)
    expect(p.count).toBeLessThan(START * 1.8)
    for (const r of living(w)) {
      const spouse = p.spouse[r]!
      if (spouse) {
        expect(p.isAlive(spouse)).toBe(true)
        expect(p.spouse[p.row(spouse)]).toBe(p.id[r])
        expect(p.sex[p.row(spouse)]).not.toBe(p.sex[r])
        expect(p.ageYears(r, w.tick)).toBeGreaterThanOrEqual(16)
      }
      if (p.bornTick[r]! > 400) {
        expect(p.mother[r]).toBeGreaterThan(0)
        expect(p.father[r]).toBeGreaterThan(0)
      }
      const mother = p.row(p.mother[r]!)
      if (mother >= 0) expect((p.bornTick[r]! - p.bornTick[mother]!) / 4).toBeGreaterThanOrEqual(TUNE.menarche)
      expect(p.health[r]).toBeGreaterThan(0)
      expect(p.health[r]).toBeLessThanOrEqual(1)
      if (p.dueTick[r]! >= 0) expect(p.sex[r]).toBe(0)
    }
  })

  it('has forager fertility, spacing and mortality', () => {
    // Women who lived through their fertile years under this system, dead or alive.
    const finished = (born: number, end: number): boolean => born > 400 - 14 * 4 && end - born >= 43 * 4
    const families = [
      ...w.history.pendingDead.filter((d) => d.sex === 0 && finished(d.born, d.died)).map((d) => d.children),
      ...living(w).filter((r) => p.sex[r] === 0 && finished(p.bornTick[r]!, w.tick)).map((r) => p.children[r]!),
    ]
    const size = families.reduce((n, x) => n + x, 0) / families.length
    expect(families.length).toBeGreaterThan(60)
    expect(size).toBeGreaterThan(3.8)
    expect(size).toBeLessThan(6)
    const gaps = [...births.values()].flatMap((t) => t.slice(1).map((x, i) => (x - t[i]!) / 4)).filter((g) => g > 0).sort((a, b) => a - b)
    expect(gaps[gaps.length >> 1]).toBeGreaterThanOrEqual(2.5)
    expect(gaps[gaps.length >> 1]).toBeLessThanOrEqual(3.75)
    // Everyone born here at least 15 years ago: how many died as children?
    const cohort = (tick: number): boolean => tick > 400 && tick <= w.tick - 60
    const lost = w.history.pendingDead.filter((d) => cohort(d.born) && d.died - d.born < 60).length
    const grown = w.history.pendingDead.filter((d) => cohort(d.born) && d.died - d.born >= 60).length + living(w).filter((r) => cohort(p.bornTick[r]!)).length
    expect(lost / (lost + grown)).toBeGreaterThan(0.25)
    expect(lost / (lost + grown)).toBeLessThan(0.45)
  })

  it('repeats exactly from the same seed', () => {
    const again = run('b').w
    expect(again.people.count).toBe(p.count)
    expect(again.ledger).toEqual(w.ledger)
    expect(Buffer.from(again.people.genome.buffer).equals(Buffer.from(p.genome.buffer))).toBe(true)
  })
})

const farming = (w: World): void => { for (const s of w.settlements) s.labor[OCCUPATIONS.indexOf('farmer')] = 50 }

describe('the choice of partners', () => {
  it('gives the more vigorous of one people more children, men and women alike', () => {
    const traits = (['strength', 'height', 'immunity', 'cognition'] as const).map((t) => TRAITS.indexOf(t))
    const seen: [number, number][][] = [[], []]
    for (const seed of ['vigour a', 'vigour b', 'vigour c']) {
      const w = bareWorld({ seed, size: 400 }), p = w.people, done = new Set<number>()
      w.planet.vegetation.fill(3)
      live(w, 120, undefined, () => {
        w.history.pending.length = w.history.pendingDead.length = 0
        for (let r = 0; r < p.count; r++) {
          // Everyone here lived a whole fertile life under this rule.
          if (p.dead[r] || p.bornTick[r]! < 400 - 80 || p.ageYears(r, w.tick) < 48 || done.has(p.id[r]!)) continue
          done.add(p.id[r]!)
          seen[p.sex[r]!]!.push([traits.reduce((n, t) => n + p.traits[r * N_TRAITS + t]!, 0), p.children[r]!])
        }
      })
    }
    for (const people of seen) {
      expect(people.length).toBeGreaterThan(400)
      const sorted = people.sort((a, b) => a[0] - b[0]), third = Math.floor(people.length / 3)
      const kids = (x: [number, number][]): number => x.reduce((n, y) => n + y[1], 0) / x.length
      expect(kids(sorted.slice(-third))).toBeGreaterThan(kids(sorted.slice(0, third)) * 1.05)
    }
  }, 30_000)
})

describe('what sets the number of children', () => {
  const births = (years: number, before: (w: World) => void, size = 200, seed = 'room'): number => {
    const w = bareWorld({ seed, size })
    live(w, years, () => before(w))
    return w.ledger.births
  }

  it('foragers bear fewer where many people share the same wild land, and farmers do not feel it', () => {
    const rich = (w: World): void => { w.planet.vegetation.fill(1) }, poor = (w: World): void => { w.planet.vegetation.fill(0.15) }
    expect(births(20, poor)).toBeLessThan(births(20, rich) * 0.8)
    expect(births(20, (w) => { poor(w); farming(w) })).toBeGreaterThan(births(20, poor) * 1.4)
  })

  it('people on the move space births more widely than people in camp', () => {
    // The difference is a few percent, so it takes more than one village to see it.
    const all = (arrived: (w: World) => number): number => ['a', 'b', 'c', 'd', 'e'].reduce((n, seed) => n + births(25, (w) => { for (const s of w.settlements) { s.mobile = true; s.arrivedTick = arrived(w) } }, 400, seed), 0)
    expect(all((w) => w.tick)).toBeLessThan(all(() => 0) * 0.985)
  })

  it('schooled, prosperous couples whose children survive have small families', () => {
    const medicine = MODS.indexOf('medicine'), literacy = MODS.indexOf('literacy')
    const modern = (schooled: boolean) => (w: World): void => {
      farming(w)
      for (const s of w.settlements) { s.mods[medicine] = 7; s.mods[literacy] = schooled ? 1 : 0; s.prosperity = schooled ? 0.8 : 0.1 }
      if (schooled) for (let r = 0; r < w.people.count; r++) w.people.flags[r]! |= FLAG.literate
    }
    // Three villages, so that one unusual family does not decide it.
    const three = (what: (w: World) => void): number => ['room', 'house', 'yard'].reduce((n, seed) => n + births(40, what, 200, seed), 0)
    const before = three(farming), poor = three(modern(false)), rich = three(modern(true))
    expect(rich).toBeLessThan(before * 0.65)
    expect(rich).toBeLessThan(poor * 0.85)
  })

  it('a woman left over when men are few can still have children, with a married man of her place', () => {
    const w = bareWorld({ seed: 'few men', size: 60 })
    const p = w.people
    for (const s of [1, 2]) adults(w, 1, s).filter((r) => p.spouse[r] === 0 || r % 3 === 0).forEach((r) => { const wife = p.row(p.spouse[r]!); if (wife >= 0) p.spouse[wife] = 0; p.dead[r] = 1; w.ledger.deaths++ })
    p.sweep()
    recount(w)
    let shared = 0
    live(w, 12, () => { for (const s of w.settlements) s.mods[MODS.indexOf('literacy')] = 0 }, () => {
      for (const e of w.history.pending) if (e.type === 'birth') { const [, mother, father] = e.people as [number, number, number]; const m = p.row(mother), f = p.row(father); if (m >= 0 && f >= 0 && p.spouse[m] === 0 && p.spouse[f] !== 0) shared++ }
      w.history.pending.length = 0
    })
    expect(shared).toBeGreaterThan(0)
  })
})

describe('workload governor', () => {
  it('holds the population near the configured maximum without removing anyone', () => {
    const w = bareWorld({ seed: 'full', size: 200 })
    w.config.maxPopulation = 420
    let peak = 0
    live(w, 100, () => farming(w), () => { peak = Math.max(peak, w.people.count); w.history.pending.length = 0 })
    expect(peak).toBeLessThan(420 * 1.12)
    expect(w.people.count).toBeGreaterThan(420 * 0.7)
    expect(w.ledger.removed).toBe(0)
  })

  it('settles without swinging: births stay level once the world is full', () => {
    const w = bareWorld({ seed: 'level', size: 500 })
    w.config.maxPopulation = 1500
    const decades: number[] = []
    let before = 0
    live(w, 220, () => farming(w), () => {
      w.history.pending.length = 0
      if (w.tick % 40 === 0) { decades.push(w.ledger.births - before); before = w.ledger.births }
    })
    const late = decades.slice(-12), mean = late.reduce((a, b) => a + b, 0) / late.length
    expect(Math.max(...late)).toBeLessThan(mean * 1.25)
    expect(Math.min(...late)).toBeGreaterThan(mean * 0.75)
  })
})
