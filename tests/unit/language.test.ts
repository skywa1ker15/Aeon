import { describe, expect, it } from 'vitest'
import { TECH_INDEX } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { createContext } from '../../src/sim/engine.ts'
import { ancestry, BASIC, borrowWord, CORE, createLanguage, describeName, familyName, INTELLIGIBLE, languageDistance, languageSystem, personName, placeName, secondSpeakers, speechBarrier, word } from '../../src/sim/systems/language.ts'
import { crowKm } from '../../src/sim/systems/language/contact.ts'
import { adaptLoan, segments, syllableCount } from '../../src/sim/systems/language/phonology.ts'
import { isUnfit, isUnfitName } from '../../src/sim/systems/language/taboo.ts'
import { newSettlement } from '../../src/sim/systems/settlements.ts'
import type { Civ, HistoricalEvent, Settlement, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** Runs only the language system. Each year about one person in 45 is replaced by a baby who speaks like some resident adult. */
function live(w: World, years: number, each?: (ctx: SimContext) => void): HistoricalEvent[] {
  const p = w.people
  const from = w.history.nextEventId
  for (let y = 0; y < years; y++) {
    const rng = new Rng(9000 + w.tick)
    const homes = new Map<number, number[]>()
    for (let r = 0; r < p.count; r++) if (!p.dead[r]) (homes.get(p.settlement[r]!) ?? homes.set(p.settlement[r]!, []).get(p.settlement[r]!)!).push(r)
    for (const rows of homes.values()) for (const r of rows) if (rng.chance(1 / 45)) { p.bornTick[r] = w.tick; p.language[r] = p.language[rng.pick(rows)]! }
    for (let q = 0; q < 4; q++) { w.tick++; const ctx = createContext(w); each?.(ctx); languageSystem.run!(ctx) }
  }
  return w.history.pending.filter((e) => e.id >= from)
}
/** A further settlement speaking the same language, about `km` away. */
function outpost(w: World, from: Settlement, km: number, size = 40, at = -1): Settlement {
  let cell = at, miss = Infinity
  for (let c = 0; at < 0 && c < w.planet.grid.count; c++) {
    if (w.planet.water[c] !== 0 || w.planet.settlementAt[c]) continue
    const d = Math.abs(crowKm(w, from.cell, c) - km)
    if (d < miss) { miss = d; cell = c }
  }
  const s = newSettlement(w, { name: placeName(w, from.languageId, new Rng(cell), 'settlement'), cell, mobile: false, cultureId: from.cultureId, languageId: from.languageId, religionId: from.religionId, mapId: from.mapId, parentId: from.id })
  for (let i = 0; i < size; i++) {
    const r = w.people.add()
    w.people.settlement[r] = s.id; w.people.language[r] = from.languageId; w.people.sex[r] = i % 2; w.people.bornTick[r] = w.tick - i * 6
    w.people.given[r] = 'Tor'
  }
  s.population = size
  return s
}
const checkSpeakers = (w: World): void => {
  const p = w.people
  for (const l of w.languages) {
    let n = 0
    for (let r = 0; r < p.count; r++) if (!p.dead[r] && p.language[r] === l.id) n++
    expect(l.speakers).toBe(n)
    expect(l.endedTick >= 0).toBe(n === 0)
  }
  for (const s of w.settlements) if (s.population > 0) expect(w.languages.must(s.languageId).endedTick).toBe(-1)
}

describe('words', () => {
  it('coins stable, distinct, pronounceable words whatever the order of asking', () => {
    const make = (concepts: readonly string[]): World => {
      const w = bareWorld()
      const l = createLanguage(w, new Rng(3))
      for (const c of concepts) word(w, l.id, c)
      return w
    }
    const w = make(CORE)
    const l = w.languages.must(3)
    const words = CORE.map((c) => l.lexicon[c]!)
    expect(CORE.length).toBeGreaterThanOrEqual(90)
    expect(new Set(words).size).toBe(CORE.length)
    for (const x of words) {
      expect(syllableCount(x)).toBeGreaterThan(0)
      expect(isUnfit(x)).toBe(false)
      for (const s of segments(x)) expect([...l.consonants, ...l.vowels]).toContain(s)
    }
    expect(make(CORE).languages.must(3).lexicon).toEqual(l.lexicon)
    const reordered = make([...CORE].reverse()).languages.must(3).lexicon
    expect(CORE.filter((c) => reordered[c] === l.lexicon[c]).length).toBeGreaterThan(CORE.length * 0.9)
    // Newer ideas are compounds of older words and keep their form.
    const iron = word(w, 3, 'iron_smelting')
    expect(word(w, 3, 'iron smelting')).toBe(iron)
    expect(word(w, 99, 'sun')).toBe('sun')
  })

  it('gives every language its own sounds within realistic limits', () => {
    const w = bareWorld()
    const shapes = new Set<string>()
    for (let i = 0; i < 40; i++) {
      const l = createLanguage(w, new Rng(i))
      expect(l.consonants.length).toBeGreaterThanOrEqual(6)
      expect(l.vowels.length).toBeGreaterThanOrEqual(3)
      for (const s of ['t', 'k', 'n', 'm', 'a']) expect([...l.consonants, ...l.vowels]).toContain(s)
      if (l.consonants.includes('g')) expect(l.consonants).toContain('d')
      shapes.add([...l.consonants].sort().join('') + l.vowels.join(''))
    }
    expect(shapes.size).toBeGreaterThan(35)
    expect(new Set(w.languages.all().map((l) => l.name)).size).toBe(w.languages.size)
  })
})

describe('names', () => {
  it('composes places from words and remembers what they mean', () => {
    const w = bareWorld()
    const l = createLanguage(w, new Rng(11))
    const rng = new Rng(4)
    const used = new Set<string>()
    for (let i = 0; i < 150; i++) {
      const name = placeName(w, l.id, rng, i % 5 === 0 ? 'river' : 'settlement')
      expect(used.has(name)).toBe(false)
      expect(isUnfitName(name)).toBe(false)
      expect(name[0]).toBe(name[0]!.toUpperCase())
      used.add(name)
      if (i % 5) newSettlement(w, { name, cell: i, mobile: false, cultureId: 1, languageId: l.id, religionId: 1, mapId: 1 })
      else w.planet.features.push({ kind: 'river', name, cell: i, size: 1, namedByCulture: 1 })
    }
    const river = placeName(w, l.id, new Rng(5), 'river')
    const meaning = describeName(w, l.id, river)!
    expect(meaning).toMatch(/river|water/)
    // The meaning survives in daughter languages, and unknown names stay unknown.
    const child = createLanguage(w, new Rng(12), { parentId: l.id })
    expect(describeName(w, child.id, river)).toBe(meaning)
    expect(describeName(w, l.id, 'Zzyx')).toBeNull()
  })

  it('separates women\'s and men\'s names and builds second names', () => {
    const w = bareWorld()
    const rng = new Rng(8)
    for (let i = 0; i < 12; i++) {
      const l = createLanguage(w, new Rng(100 + i))
      const names = ([0, 1] as const).map((sex) => Array.from({ length: 60 }, () => personName(w, l.id, rng, sex)))
      const endings = names.map((xs) => new Set(xs.map((x) => segments(x.toLowerCase()).at(-1)!)))
      // One shared ending for women, which men seldom have.
      expect(endings[0]!.size).toBe(1)
      const [f] = [...endings[0]!]
      expect(names[1]!.filter((x) => segments(x.toLowerCase()).at(-1) === f).length).toBeLessThan(20)
      expect(new Set(names.flat()).size).toBeGreaterThan(40)
      for (const n of [...names.flat(), familyName(w, l.id, rng), familyName(w, l.id, rng, names[1]![0])]) { expect(n.length).toBeGreaterThan(1); expect(isUnfitName(n)).toBe(false) }
    }
  })
})

describe('descent', () => {
  it('derives daughters by recorded sound changes, close to the mother and far from strangers', () => {
    const w = bareWorld()
    for (let i = 0; i < 8; i++) {
      const mother = createLanguage(w, new Rng(i))
      const a = createLanguage(w, new Rng(50 + i), { parentId: mother.id }), b = createLanguage(w, new Rng(70 + i), { parentId: a.id })
      expect(b.familyId).toBe(mother.id)
      expect(ancestry(w, b.id)).toEqual([b.id, a.id, mother.id])
      expect(a.changes.length).toBeGreaterThan(0)
      // Every note quotes a real word: the first change starts from the mother's own form.
      const [, concept, before] = /\((.+): (\S+) > (\S+)\)$/.exec(a.changes[0]!)!
      expect(mother.lexicon[concept!.replaceAll(' ', '_')]).toBe(before)
      const near = languageDistance(w, mother.id, a.id), far = languageDistance(w, mother.id, b.id)
      expect(near).toBeGreaterThan(INTELLIGIBLE)
      expect(near).toBeLessThan(0.7)
      expect(far).toBeGreaterThan(near * 0.8)
      expect(languageDistance(w, a.id, mother.id)).toBe(near)
      expect(languageDistance(w, 1, a.id)).toBe(1)
    }
    expect(languageDistance(w, 1, 1)).toBe(0)
  })

  it('reshapes loans to native sounds, which brings languages closer', () => {
    const w = bareWorld()
    const from = createLanguage(w, new Rng(21)), to = w.languages.must(1)
    for (const c of BASIC) { word(w, from.id, c); word(w, to.id, c) }
    const before = languageDistance(w, to.id, from.id)
    for (const c of BASIC.slice(0, 20)) borrowWord(w, to, from, c)
    expect(to.loans!['person']).toBe(from.id)
    for (const s of segments(adaptLoan(to, from.lexicon['stone']!))) expect([...to.consonants, ...to.vowels]).toContain(s)
    expect(languageDistance(w, to.id, from.id)).toBeLessThan(before)
  })
})

describe('language system', () => {
  it('splits a remote settlement off while near neighbours stay together', () => {
    const w = bareWorld({ size: 60 })
    const home = w.settlements.must(1)
    const near = outpost(w, home, 90), remote = outpost(w, home, 1300)
    const events = live(w, 1100)
    const split = events.find((e) => e.type === 'language_split')!
    expect(split).toBeDefined()
    expect(split.settlements).toEqual([remote.id])
    expect(split.cause).toContain(`${split.data['distanceKm']} km from`)
    expect(near.languageId).toBe(home.languageId)
    expect(w.languages.must(remote.languageId).parentId).toBe(home.languageId)
    expect(languageDistance(w, remote.languageId, home.languageId)).toBeGreaterThan(INTELLIGIBLE)
    expect(split.tick).toBeGreaterThan(400 + 300 * 4)
    checkSpeakers(w)
  })

  it('splits along a border on the kind of crowded map that worlds grow, and says so', () => {
    const w = bareWorld({ size: 60, level: 5 })
    const [home, other] = [w.settlements.must(1), w.settlements.must(2)]
    // One people and language, 32 settlements within 700 km, two states side by side.
    other.languageId = home.languageId
    for (let r = 0; r < w.people.count; r++) w.people.language[r] = home.languageId
    const from = w.planet.grid.pos, across = (cell: number): number => from[cell * 3 + 2]! - from[home.cell * 3 + 2]!
    const cells = Array.from({ length: w.planet.grid.count }, (_, c) => c).filter((c) => w.planet.water[c] === 0 && !w.planet.settlementAt[c] && crowKm(w, c, home.cell) < 350)
    const step = Math.max(1, Math.floor(cells.length / 30))
    const civs = ['Tevar', 'Orun'].map((name, i) => w.civs.create((id) => ({ id, name, languageId: 1, capitalId: i ? other.id : home.id, endedTick: -1, laws: [] }) as unknown as Civ))
    home.civId = civs[0]!.id
    other.civId = civs[1]!.id
    for (let i = 0; i < 30; i++) {
      const s = outpost(w, home, 0, 45, cells[i * step])
      s.civId = civs[across(s.cell) > 0.04 ? 1 : 0]!.id
    }
    expect(w.settlements.filter((s) => s.civId === civs[1]!.id).length).toBeGreaterThan(5)
    const splits = live(w, 1500).filter((e) => e.type === 'language_split')
    expect(splits.length).toBeGreaterThan(0)
    // Regions part ways, not every hamlet by itself.
    const spoken = w.languages.filter((l) => l.endedTick < 0).length
    expect(spoken).toBeGreaterThan(1)
    expect(spoken).toBeLessThanOrEqual(8)
    expect(splits[0]!.tick).toBeGreaterThan(400 + 250 * 4)
    expect(splits.some((e) => e.cause.includes('a border between'))).toBe(true)
    checkSpeakers(w)
  }, 30_000)

  it('needs contact to be missing: with drift switched off nothing splits', () => {
    const w = bareWorld({ size: 60 })
    w.config.rates.culturalDrift = 0
    outpost(w, w.settlements.must(1), 1300)
    expect(live(w, 1100)).toEqual([])
    expect(w.languages.size).toBe(2)
  })

  it('shifts a conquered people to the language of its rulers over generations, and ends the old language', () => {
    const w = bareWorld({ size: 60 })
    const [subject, capital] = [w.settlements.must(1), w.settlements.must(2)]
    for (const km of [60, 120, 180]) outpost(w, capital, km, 80)
    const civ = w.civs.create((id) => ({ id, name: 'Tevar', languageId: 2, capitalId: capital.id, endedTick: -1, laws: [] }) as unknown as Civ)
    for (const s of w.settlements) s.civId = civ.id
    subject.occupierId = civ.id
    const barrier = speechBarrier(w, subject, capital)
    const early = live(w, 40)
    expect(early.filter((e) => e.type === 'culture_shift')).toEqual([])
    expect(subject.languageId).toBe(1)
    expect(secondSpeakers(w, 2)).toBeGreaterThan(5)
    expect(speechBarrier(w, subject, capital)).toBeLessThan(barrier)
    const events = live(w, 700)
    const shift = events.find((e) => e.type === 'culture_shift')!
    expect(shift.cause).toContain('language of its rulers')
    expect(subject.languageId).toBe(2)
    const end = events.find((e) => e.type === 'language_ended')!
    expect(end.data['languageId']).toBe(1)
    expect(end.tick).toBeGreaterThan(shift.tick)
    expect(Object.keys(w.languages.must(1).loans ?? {}).length).toBeGreaterThan(0)
    checkSpeakers(w)
  })

  it('names the last speaker when a language dies with its people', () => {
    const w = bareWorld({ size: 12 })
    live(w, 1)
    w.tick++
    const ctx = createContext(w)
    const rows = ctx.residents(1)
    for (const r of rows) ctx.kill(r, 'illness')
    languageSystem.run!(ctx)
    const end = w.history.pending.find((e) => e.type === 'language_ended')!
    const last = rows.at(-1)!
    expect(end.cause).toContain(`${w.people.fullName(last)}, died in Orun (illness)`)
    expect(w.history.pending.find((e) => e.id === end.causes[0])!.people).toContain(w.people.id[last])
    expect(w.languages.must(1).endedTick).toBe(w.tick)
  })

  it('gains a script where writing is known, and the alphabet replaces older signs', () => {
    const w = bareWorld()
    expect(live(w, 60).filter((e) => e.type === 'writing')).toEqual([])
    bitSet(w.settlements.must(1).known, TECH_INDEX.writing)
    const first = live(w, 60).filter((e) => e.type === 'writing')
    expect(first).toHaveLength(1)
    expect(w.languages.must(1).script!.kind).toBe('logographic')
    expect(w.languages.must(2).script).toBeNull()
    bitSet(w.settlements.must(1).known, TECH_INDEX.alphabet)
    const next = live(w, 250).filter((e) => e.type === 'writing')
    const l = w.languages.must(1)
    expect(['alphabet', 'abjad']).toContain(l.script!.kind)
    expect(next.at(-1)!.data['signs']).toBe(l.script!.kind === 'abjad' ? l.consonants.length : l.consonants.length + l.vowels.length)
  })

  it('is deterministic', () => {
    const run = (): string => {
      const w = bareWorld({ size: 40 })
      outpost(w, w.settlements.must(1), 900)
      live(w, 900)
      return JSON.stringify([w.languages.all(), w.history.pending, [...w.people.language.subarray(0, w.people.count)]])
    }
    expect(run()).toBe(run())
  })
})
