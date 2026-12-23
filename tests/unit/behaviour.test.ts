import { describe, expect, it } from 'vitest'
import { FLAG, N_MEMORIES, N_NEEDS, N_PERSONALITY, N_RELATIONS, N_SKILLS, TECH_INDEX } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { createContext } from '../../src/sim/engine.ts'
import { behaviourSystem } from '../../src/sim/systems/behaviour.ts'
import { ACT, FOOD_JOBS, GOAL, GOOD, NEED, OCC, PERS, REL, SKILL } from '../../src/sim/systems/behaviour/tables.ts'
import { lookAround, survey } from '../../src/sim/systems/behaviour/survey.ts'
import { noteDeposit } from '../../src/sim/systems/exploration/maps.ts'
import type { Settlement, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** Runs only this system for a number of seasons; `before` may change the world first each time. */
function live(w: World, seasons: number, before?: (ctx: SimContext) => void): SimContext {
  let ctx = createContext(w)
  for (let i = 0; i < seasons; i++) {
    w.tick++
    ctx = createContext(w)
    before?.(ctx)
    behaviourSystem.run!(ctx)
  }
  return ctx
}
const first = (w: World): Settlement => w.settlements.all()[0]
const total = (xs: ArrayLike<number>): number => Array.from(xs).reduce((a, b) => a + b, 0)
const foodLabor = (s: Settlement): number => FOOD_JOBS.reduce((n, k) => n + s.labor[k], 0)
const rowsOf = (w: World, s: Settlement): number[] => createContext(w).residents(s.id)
const mean = (xs: number[]): number => total(xs) / xs.length

describe('labour', () => {
  it('is rebuilt every season from the people who do the work', () => {
    const w = bareWorld()
    for (const s of w.settlements) s.labor.fill(999)
    live(w, 1)
    for (const s of w.settlements) {
      const rows = rowsOf(w, s), adults = rows.filter((r) => w.people.ageYears(r, w.tick) >= 14).length
      expect(s.labor.every((x) => x >= 0 && Number.isFinite(x))).toBe(true)
      expect(total(s.labor)).toBeGreaterThan(adults * 0.4)
      expect(total(s.labor)).toBeLessThan(adults * 1.5)
    }
  })
  it('moves into food work when stores run short and into crafts when they are full', () => {
    const hungry = bareWorld({ size: 100 }), full = bareWorld({ size: 100 })
    first(hungry).foodSecurity = 0.4
    first(full).foodSecurity = 2.5
    live(hungry, 32); live(full, 32)
    const a = first(hungry), b = first(full)
    expect(foodLabor(a) / total(a.labor)).toBeGreaterThan(foodLabor(b) / total(b.labor) + 0.2)
    expect(b.labor[OCC.crafter] + b.labor[OCC.builder]).toBeGreaterThan(a.labor[OCC.crafter] + a.labor[OCC.builder])
  })
  it('sends more miners after a mineral that has run out than after one there is plenty of', () => {
    const miners = (price: number, found = true): number => {
      const w = bareWorld({ size: 100 }), s = first(w), salt = GOOD.salt
      const d = w.planet.deposits.create((id) => ({ id, cell: s.cell, kind: 'salt', initial: 5000, remaining: 5000, discovered: found }))
      if (found) noteDeposit(w, s.mapId, d)
      s.price[salt] = price
      s.consumed[salt] = 0
      const ctx = createContext(w)
      return survey(lookAround(ctx), s, ctx.residents(s.id)).target[OCC.miner]
    }
    expect(miners(6)).toBeGreaterThan(2 * miners(1))
    // Without a known deposit in reach the price is no reason to dig.
    expect(miners(6, false)).toBeCloseTo(miners(1, false))
  })
  it('opens farming only to people who know agriculture', () => {
    const techs = ['fire', 'stone_tools', 'hafting', 'shelter'] as const
    const without = bareWorld({ size: 80, techs: [...techs] }), knowing = bareWorld({ size: 80, techs: [...techs, 'agriculture'] })
    live(without, 40); live(knowing, 40)
    expect(first(without).labor[OCC.farmer]).toBe(0)
    expect(first(knowing).labor[OCC.farmer]).toBeGreaterThan(1)
  })
  it('gets less from a mother of an infant than from the same woman without one', () => {
    const labourWith = (infant: boolean): number => {
      const w = bareWorld({ size: 40 }), p = w.people, s = first(w)
      const mother = rowsOf(w, s).find((r) => p.sex[r] === 0 && p.ageYears(r, w.tick) >= 18 && p.ageYears(r, w.tick) < 40)!
      for (let r = 0; r < p.count; r++) if (r !== mother) p.dead[r] = p.settlement[r] === s.id ? 1 : 0
      if (infant) { const c = p.add(); p.bornTick[c] = w.tick; p.settlement[c] = s.id; p.mother[c] = p.id[mother]; p.culture[c] = p.culture[mother] }
      let sum = 0
      for (let i = 0; i < 6; i++) { live(w, 1); sum += total(s.labor) }
      return sum
    }
    expect(labourWith(true)).toBeLessThan(labourWith(false) * 0.85)
  })
})

describe('duties and ages', () => {
  it('keeps leaders, soldiers in armies and clergy at their posts and children out of adult work', () => {
    const w = bareWorld(), p = w.people
    const adults = rowsOf(w, first(w)).filter((r) => p.ageYears(r, w.tick) >= 18)
    p.flags[adults[0]] |= FLAG.leader
    p.flags[adults[1]] |= FLAG.clergy
    p.army[adults[2]] = 7
    live(w, 6)
    expect(p.occupation[adults[0]]).toBe(OCC.ruler)
    expect(p.action[adults[0]]).toBe(ACT.govern)
    expect(p.occupation[adults[1]]).toBe(OCC.priest)
    expect(p.occupation[adults[2]]).toBe(OCC.soldier)
    for (let r = 0; r < p.count; r++) if (p.ageYears(r, w.tick) < 14) expect(p.occupation[r]).toBe(OCC.child)
    for (let r = 0; r < p.count; r++) if (p.ageYears(r, w.tick) < 5) expect([ACT.rest, ACT.play]).toContain(p.action[r])
  })
})

describe('needs and stress', () => {
  it('turns a killing cold into lack of warmth and strain', () => {
    const mild = bareWorld(), cold = bareWorld()
    cold.planet.temp.fill(-3500)
    live(mild, 4); live(cold, 4)
    const warmth = (w: World): number => mean(rowsOf(w, first(w)).map((r) => w.people.needs[r * N_NEEDS + NEED.warmth]))
    const stress = (w: World): number => mean(rowsOf(w, first(w)).map((r) => w.people.stress[r]))
    expect(warmth(cold)).toBeLessThan(80)
    expect(warmth(mild)).toBeGreaterThan(180)
    expect(stress(cold)).toBeGreaterThan(stress(mild) + 0.05)
  })
  it('makes hungry people want to leave and names the event behind it', () => {
    const w = bareWorld(), p = w.people, s = first(w)
    const drought = createContext(w).emit({ type: 'drought', importance: 2, title: 'Drought', description: 'No rain.', cause: 'Test' })
    const ctx = live(w, 3, (c) => {
      c.signals.hardship.set(s.id, drought)
      for (const r of c.residents(s.id)) p.needs[r * N_NEEDS + NEED.food] = 20
    })
    const push = ctx.signals.pushFactors.get(s.id)!
    expect(push.hunger).toBeGreaterThan(0.5)
    expect(push.eventId).toBe(drought)
    expect(ctx.signals.pushFactors.get(w.settlements.all()[1].id)?.hunger ?? 0).toBeLessThan(0.1)
    expect(rowsOf(w, s).some((r) => p.goal[r] === GOAL.survive && p.ageYears(r, w.tick) > 14)).toBe(true)
  })
})

describe('character, skill and ties', () => {
  it('builds skill through practice, within limits', () => {
    const w = bareWorld(), p = w.people
    const rows = rowsOf(w, first(w)).filter((r) => p.occupation[r] === OCC.forager && p.ageYears(r, w.tick) < 30)
    for (const r of rows) p.skills[r * N_SKILLS + SKILL.foraging] = 20
    live(w, 40)
    const stayed = rows.filter((r) => p.occupation[r] === OCC.forager)
    expect(stayed.length).toBeGreaterThan(3)
    expect(mean(stayed.map((r) => p.skills[r * N_SKILLS + SKILL.foraging]))).toBeGreaterThan(45)
    expect(Math.max(...p.stress.subarray(0, p.count))).toBeLessThanOrEqual(1)
    expect(Math.max(...p.status.subarray(0, p.count))).toBeLessThanOrEqual(1)
  })
  it('is changed by experience: trauma makes cautious, victory makes ambitious', () => {
    const w = bareWorld(), p = w.people
    const [hurt, winner] = rowsOf(w, first(w)).filter((r) => p.ageYears(r, w.tick) >= 18)
    const caution = p.person(hurt, PERS.caution), ambition = p.person(winner, PERS.ambition)
    p.personality[hurt * N_PERSONALITY + PERS.caution] = Math.min(240, caution)
    p.personality[winner * N_PERSONALITY + PERS.ambition] = Math.min(240, ambition)
    p.remember(hurt, 'disaster', -90, w.tick, 0)
    p.remember(winner, 'victory', 90, w.tick, 0)
    live(w, 4)
    expect(p.person(hurt, PERS.caution)).toBeGreaterThan(Math.min(240, caution))
    expect(p.person(winner, PERS.ambition)).toBeGreaterThan(Math.min(240, ambition))
    const once = p.person(hurt, PERS.caution)
    p.memKind.fill(0, hurt * N_MEMORIES + 1, (hurt + 1) * N_MEMORIES)
    live(w, 4)
    expect(p.person(hurt, PERS.caution)).toBeLessThanOrEqual(once + 3)
  })
  it('makes friends among the kind and rivals among the aggressive', () => {
    const ties = (aggression: number, cooperation: number): { friends: number; foes: number } => {
      const w = bareWorld({ size: 50 }), p = w.people
      for (let r = 0; r < p.count; r++) { p.personality[r * N_PERSONALITY + PERS.aggression] = aggression; p.personality[r * N_PERSONALITY + PERS.cooperation] = cooperation }
      live(w, 40)
      const n = { friends: 0, foes: 0 }
      for (let i = 0; i < p.count * N_RELATIONS; i++) {
        if (p.relKind[i] === REL.friend) n.friends++
        if (p.relKind[i] === REL.rival || p.relKind[i] === REL.enemy) n.foes++
      }
      return n
    }
    const kind = ties(60, 200), harsh = ties(220, 60)
    expect(kind.friends).toBeGreaterThan(harsh.friends)
    expect(harsh.foes).toBeGreaterThan(kind.foes + 10)
  })
})

describe('the record', () => {
  it('is identical for identical worlds', () => {
    const a = bareWorld(), b = bareWorld()
    live(a, 24); live(b, 24)
    for (const c of ['occupation', 'action', 'goal', 'skills', 'needs', 'personality', 'relId', 'relAffinity', 'memKind', 'stress', 'status'] as const) expect(Array.from(a.people[c])).toEqual(Array.from(b.people[c]))
    expect(a.history.pending).toEqual(b.history.pending)
  })
  it('holds few personal events, each with a cause and a real person', () => {
    const w = bareWorld({ size: 100 }), p = w.people
    for (const s of w.settlements) bitSet(s.known, TECH_INDEX.cave_art)
    for (let r = 0; r < p.count; r += 2) p.personality[r * N_PERSONALITY + PERS.aggression] = 230
    live(w, 160)
    const events = w.history.pending
    expect(events.length).toBeGreaterThan(0)
    expect(events.length).toBeLessThanOrEqual(12)
    for (const e of events) {
      expect(e.cause.length).toBeGreaterThan(20)
      expect(e.importance).toBe(1)
      expect(e.people.length).toBeGreaterThan(0)
      for (const id of e.people) expect(p.row(id)).toBeGreaterThanOrEqual(0)
    }
  })
})
