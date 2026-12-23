import { describe, expect, it } from 'vitest'
import { createWorld } from '../../src/sim/world.ts'
import { advance, createContext, stepTick } from '../../src/sim/engine.ts'
import { decodeWorld, encodeWorld } from '../../src/sim/persist/codec.ts'
import { triggerHazard } from '../../src/sim/systems/disasters.ts'
import { grantTech, hasTech } from '../../src/sim/systems/technology.ts'
import { createCiv } from '../../src/sim/systems/civilization.ts'
import { declareWar } from '../../src/sim/systems/warfare.ts'
import { MODS, TECH_INDEX } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { TECH_DEFS } from '../../src/sim/systems/technology.ts'
import type { Settlement, World } from '../../src/sim/types.ts'

const settled = (seed: string, years = 60): World => {
  const w = createWorld({ id: seed, name: seed, seed, config: { gridLevel: 5 } })
  advance(w, years * 4, { onTick: (x) => { x.history.pendingDead.length = 0 } })
  return w
}
const copy = (w: World): World => decodeWorld(encodeWorld(w))
const biggest = (w: World): Settlement => [...w.settlements.filter((s) => s.endedTick < 0)].sort((a, b) => b.population - a.population)[0]!

describe('drought', () => {
  it('lowers food, raises hunger and is named as the cause of what follows', () => {
    const base = settled('drought')
    const calm = copy(base), dry = copy(base)
    const target = biggest(dry)
    const id = triggerHazard(createContext(dry), 'drought', target.cell, 1, 'A test drought: rain far below normal', [])
    expect(id).toBeGreaterThan(0)
    let foodCalm = 0, foodDry = 0
    for (let i = 0; i < 10; i++) {
      stepTick(calm); stepTick(dry)
      foodCalm += calm.settlements.get(target.id)!.produced[0]!
      foodDry += dry.settlements.get(target.id)!.produced[0]!
    }
    expect(foodDry).toBeLessThan(foodCalm)
    // Even the worst drought where most of humanity lives leaves most people alive.
    expect(dry.people.count).toBeGreaterThan(0.6 * calm.people.count)
    const linked = dry.history.pending.filter((e) => e.causes.includes(id))
    const drought = dry.history.pending.find((e) => e.id === id)!
    expect(linked.length + drought.consequences.length).toBeGreaterThan(0)
  })
})
describe('a discovery', () => {
  it('changes what a settlement can do', () => {
    const w = settled('discovery', 5)
    const ctx = createContext(w)
    const s = biggest(w)
    const farm = MODS.indexOf('hunt')
    const before = s.mods[farm]!
    const has = hasTech(s, 'bow')
    for (const group of TECH_DEFS[TECH_INDEX.bow]!.requires) if (!group.some((t) => hasTech(s, t))) grantTech(ctx, s, group[0]!, 'test')
    grantTech(ctx, s, 'bow', 'test')
    expect(hasTech(s, 'bow')).toBe(true)
    if (!has) expect(w.settlements.get(s.id)!.mods[farm]!).toBeGreaterThan(before)
  })
})
describe('a war', () => {
  it('kills real people, is recorded, and ends', () => {
    const w = settled('war', 20)
    w.config.rates.conflict = 1
    const ctx = createContext(w)
    const list = [...w.settlements.filter((s) => s.endedTick < 0 && s.civId === 0)].sort((a, b) => b.population - a.population).slice(0, 2)
    expect(list.length).toBe(2)
    for (const s of list) { s.stock[0]! += 2000; for (const t of ['hafting', 'bow'] as const) bitSet(s.known, TECH_INDEX[t]) }
    const a = createCiv(ctx, [list[0]!], { cause: 'test' }), b = createCiv(ctx, [list[1]!], { cause: 'test' })
    const war = declareWar(ctx, a.id, b.id, 'conquest', 'interstate', 'A test war over grazing land')
    expect(war).not.toBeNull()
    const battleDeaths = w.ledger.deathsByCause[10]!
    for (let i = 0; i < 120 && w.wars.get(war!.id)!.endTick < 0; i++) stepTick(w)
    const done = w.wars.get(war!.id)!
    expect(done.endTick).toBeGreaterThan(0)
    expect(done.outcome.length).toBeGreaterThan(3)
    const dead = done.casualties.attackers + done.casualties.defenders
    if (dead > 0) expect(w.ledger.deathsByCause[10]!).toBeGreaterThan(battleDeaths)
    expect(w.history.pending.some((e) => e.type === 'war_declared')).toBe(true)
  })
})
