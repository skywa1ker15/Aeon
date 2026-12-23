import { describe, expect, it } from 'vitest'
import { FLAG, MEMORY_KINDS, TECH_INDEX, TECH_WORDS } from '../../src/sim/constants.ts'
import { bitHas, bitSet } from '../../src/sim/core/bitset.ts'
import { createContext } from '../../src/sim/engine.ts'
import { personRecord } from '../../src/sim/history/log.ts'
import { chronicle, eventsFor, familyOf as blood } from '../../src/sim/history/query.ts'
import type { PersonRecord, World } from '../../src/sim/types.ts'
import { heirOf, readFamily } from '../../src/web/state/family.ts'
import { familyOf } from '../../src/web/panels/person/kin.ts'
import type { Reader } from '../../src/web/panels/person/kin.ts'
import { fromRecord, fromRow } from '../../src/web/panels/person/model.ts'
import type { Subject } from '../../src/web/panels/person/model.ts'
import { silhouetteUrl } from '../../src/web/panels/person/portrait.ts'
import * as say from '../../src/web/panels/person/words.ts'
import { bareWorld } from '../helpers.ts'

const record = (o: Partial<PersonRecord> & { id: number }): PersonRecord => ({
  given: `P${o.id}`, family: 'Test', sex: 0, born: 0, died: 100, cause: 'old age', mother: 0, father: 0, spouse: 0, children: 0, birthSettlement: 1, settlement: 1, civ: 0, culture: 1, language: 1, religion: 1,
  occupation: 0, fame: 0, flags: 0, traits: [], personality: [], skills: [], memories: [], deathEvent: 0, ...o,
})
const reader = (all: Subject[]): Reader => ({
  subject: (id) => all.find((s) => s.id === id) ?? null, records: () => [], pending: false,
  children: (id) => all.filter((s) => s.mother === id || s.father === id).map((s) => s.id),
})

describe('records of the dead', () => {
  it('claims no looks, character, skills or memories for someone of whom only the outline was kept', () => {
    const w = bareWorld()
    const whole = personRecord(w, 0, 'illness', 1)
    expect(fromRecord(whole).detail).toBe(true)
    const outline = fromRecord({ ...whole, traits: [], personality: [], skills: [], memories: [] })
    expect(outline.detail).toBe(false)
    expect(outline.name).toBe(w.people.fullName(0))
    expect(say.unkept(outline, 'looks or body')).toMatch(/only the outline was kept.*Nothing is on record about h(er|is) looks or body\.$/)
    expect(silhouetteUrl('bust')).not.toBe(silhouetteUrl('face'))
  })
  it('keeps bonds, ideas, standing and learning of people with a name, and only of them', () => {
    const w = bareWorld(), p = w.people
    for (const row of [0, 1]) {
      for (const [i, value] of [10, -90, 40, 60].entries()) { p.relId[row * 8 + i] = p.id[row + 2 + i]!; p.relKind[row * 8 + i] = 1; p.relAffinity[row * 8 + i] = value }
      p.flags[row] = 0; p.fame[row] = 0; p.status[row] = 0.61; p.ideology[row] = 3
      bitSet(p.knowledge, TECH_INDEX.pottery, row * TECH_WORDS)
    }
    p.flags[0] = FLAG.leader
    const known = personRecord(w, 0, 'illness', 1), plain = personRecord(w, 1, 'illness', 2)
    expect(plain.ties).toBeUndefined()
    expect(fromRecord(plain).inner).toBeNull()
    expect(known.ties!.map((t) => t[2])).toEqual([-90, 60, 40])
    const s = fromRecord(known)
    expect(s.inner!.ideology).toBe(3)
    expect(s.inner!.status).toBeCloseTo(0.61)
    expect(bitHas(s.inner!.knowledge, TECH_INDEX.pottery)).toBe(true)
    expect(say.affinity(s, -90)).toMatch(/hated \{p\}\.$/)
    expect(say.affinity(fromRow(w, 0), -90)).toMatch(/hates \{p\}\.$/)
  })
})

describe('family tree', () => {
  it('shows a marriage that death or parting ended, with or without children', () => {
    const memory = (kind: 'marriage' | 'death_of_spouse' | 'parting', tick: number, ref: number): [number, number, number, number] => [MEMORY_KINDS.indexOf(kind), 0, tick, ref]
    const her = fromRecord(record({ id: 1, children: 2, memories: [memory('marriage', 10, 2), memory('parting', 20, 2), memory('marriage', 30, 3), memory('death_of_spouse', 40, 3), memory('marriage', 50, 4)], spouse: 4 }))
    const others = [record({ id: 2, sex: 1 }), record({ id: 3, sex: 1, died: 40, spouse: 1 }), record({ id: 4, sex: 1, died: 200 }), record({ id: 5, sex: 1, died: 60, spouse: 1 }), record({ id: 6, sex: 1 }), record({ id: 7, mother: 1, father: 5 }), record({ id: 8, mother: 1, father: 6 })].map(fromRecord)
    expect(familyOf(reader([her, ...others]), 1)!.partners).toEqual([{ id: 4, bond: 'spouse' }, { id: 3, bond: 'late' }, { id: 2, bond: 'former' }, { id: 5, bond: 'late' }, { id: 6, bond: 'parent' }])
  })
})

/** A line of dead people: 1 -> 2 -> 3 -> ..., the last one the parent of someone alive. */
function line(w: World, length: number): PersonRecord[] {
  const base = w.people.nextId
  w.people.nextId += length
  const all = Array.from({ length }, (_, i) => record({ id: base + i, mother: i > 0 ? base + i - 1 : 0, born: i * 40, died: i * 40 + 80, children: 1 }))
  w.people.mother[0] = base + length - 1
  return all
}
const archive = (w: World, dead: PersonRecord[], calls = { n: 0 }): Parameters<typeof readFamily>[2] => ({
  person: async (id) => dead.find((d) => d.id === id) ?? null,
  children: async (id) => { calls.n++; const p = w.people, out = dead.filter((d) => d.mother === id || d.father === id).map((d) => d.id); for (let r = 0; r < p.count; r++) if (p.mother[r] === id || p.father[r] === id) out.push(p.id[r]!); return out },
})

describe('family chronicle', () => {
  it('reaches living descendants through generations of the dead', async () => {
    const w = bareWorld(), dead = line(w, 5), first = dead[0]!.id
    const alive = w.people.id[0]!
    expect(blood(w, first).size).toBe(1)
    const found = await readFamily(w, first, archive(w, dead))
    expect(found).toMatchObject({ since: 0, capped: false, gaps: false })
    expect(found.records.map((r) => r.id)).toEqual(dead.map((d) => d.id))
    expect(blood(w, first, found.records).get(alive)).toBe(5)
    const ctx = createContext(w)
    ctx.emit({ type: 'art', importance: 1, title: 'A feast', description: 'A feast was held.', cause: 'Plenty', people: [alive], settlements: [1] })
    expect(eventsFor(w, w.history.pending, { kind: 'family', id: first }, found.records).length).toBe(1)
    expect(chronicle(w, w.history.pending, { kind: 'family', id: first }, found.records).length).toBe(1)
    // From the living end the same line is found upwards.
    expect((await readFamily(w, alive, archive(w, dead))).records.length).toBe(5)
  })
  it('names the eldest living child as heir, or the nearest living descendant', async () => {
    const w = bareWorld(), p = w.people, dead = line(w, 4)
    expect(await heirOf(w, dead[0]!.id, archive(w, dead))).toEqual({ id: p.id[0], generation: 4 })
    p.mother[1] = dead[3]!.id; p.mother[2] = dead[3]!.id
    p.bornTick[0] = 300; p.bornTick[1] = 250; p.bornTick[2] = 280
    expect(await heirOf(w, dead[3]!.id, archive(w, dead))).toEqual({ id: p.id[1], generation: 1 })
    for (const r of [0, 1, 2]) p.mother[r] = 0
    expect(await heirOf(w, dead[0]!.id, archive(w, dead))).toBeNull()
  })
  it('says when a family is too large and when records are missing', async () => {
    const w = bareWorld(), dead = line(w, 30)
    expect(await readFamily(w, dead[0]!.id, archive(w, dead), 10)).toMatchObject({ capped: true, gaps: false })
    const holed = dead.filter((_, i) => i !== 3)
    expect(await readFamily(w, dead[0]!.id, archive(w, holed))).toMatchObject({ capped: false, gaps: true })
  })
})
