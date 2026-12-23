import { describe, expect, it, beforeAll } from 'vitest'
import { createWorld } from '../../src/sim/world.ts'
import { advance, createContext, stepTick } from '../../src/sim/engine.ts'
import { decodeWorld, encodeWorld } from '../../src/sim/persist/codec.ts'
import { validateWorld } from '../../src/sim/persist/validate.ts'
import type { HistoricalEvent, World } from '../../src/sim/types.ts'

const make = (seed: string): World => createWorld({ id: seed, name: seed, seed, config: { gridLevel: 5 } })

describe('a generated world', () => {
  let w: World
  const events: HistoricalEvent[] = []
  beforeAll(() => {
    w = make('integration')
    advance(w, 150 * 4, { onTick: (x) => { events.push(...x.history.pending.splice(0)); x.history.pendingDead.length = 0 } })
  })
  it('is the same world for the same seed and a different one otherwise', () => {
    const a = encodeWorld(make('same')), b = encodeWorld(make('same')), c = encodeWorld(make('other'))
    expect(Buffer.compare(a, b)).toBe(0)
    expect(Buffer.compare(a, c)).not.toBe(0)
  })
  it('starts from a recorded random scenario', () => {
    const s = make('scenario')
    expect(s.scenario.groups.length).toBeGreaterThan(0)
    expect(s.scenario.summary.length).toBeGreaterThan(40)
    expect(s.people.count).toBe(s.ledger.founders)
    expect(s.species.size).toBeGreaterThan(15)
  })
  it('is internally consistent after 150 years', () => { expect(validateWorld(w)).toEqual([]) })
  it('balances the population ledger', () => {
    const l = w.ledger
    expect(l.founders + l.births + l.created - l.deaths - l.removed).toBe(w.people.count)
    expect(l.births).toBeGreaterThan(50)
    expect(l.deaths).toBeGreaterThan(50)
  })
  it('gives every event an id, a cause and only earlier causes', () => {
    const ids = new Set(events.map((e) => e.id))
    expect(ids.size).toBe(events.length)
    let last = 0
    for (const e of events) {
      expect(e.cause.length).toBeGreaterThan(2)
      expect(e.id).toBeGreaterThan(last)
      last = e.id
      for (const c of e.causes) expect(c).toBeLessThan(e.id)
    }
  })
  it('continues identically after save and restore', () => {
    const a = decodeWorld(encodeWorld(w)), b = decodeWorld(encodeWorld(w))
    for (let i = 0; i < 40; i++) stepTick(a)
    for (let i = 0; i < 20; i++) stepTick(b)
    const c = decodeWorld(encodeWorld(b))
    for (let i = 0; i < 20; i++) stepTick(c)
    expect(Buffer.compare(encodeWorld(a), encodeWorld(c))).toBe(0)
  })
  it('lets genes change through inheritance rather than by decree', () => {
    expect(w.genetics.diversity).toBeGreaterThan(0)
    expect(w.genetics.mtLines).toBeGreaterThan(0)
  })
  it('keeps the scratch context free of side effects', () => { const n = w.tick; createContext(w); expect(w.tick).toBe(n) })
})
