import { describe, expect, it } from 'vitest'
import { createWorld } from '../../src/sim/world.ts'
import { advance } from '../../src/sim/engine.ts'
import { decodeWorld, encodeWorld } from '../../src/sim/persist/codec.ts'
import { validateWorld } from '../../src/sim/persist/validate.ts'
import { MAX_ENDED, MAX_LEADERS, MAX_TECH_LOG } from '../../src/sim/systems/chronicle-retention.ts'

const YEARS = Number(process.env['AEON_LONG_YEARS'] ?? 2000)
const SEEDS = (process.env['AEON_LONG_SEEDS'] ?? 'long-a,long-b,long-c').split(',')

describe(`${YEARS} years`, () => {
  for (const seed of SEEDS) it(`stays sound for seed ${seed}`, () => {
    let w = createWorld({ id: seed, name: seed, seed })
    const ids = new Set<number>()
    const born = new Map<number, number>()
    let lastTick = 0
    const speeds: number[] = [], struggles: Record<string, number> = {}
    let civYears = 0
    for (let y = 0; y < YEARS; y += 100) {
      const t = performance.now()
      advance(w, 400, {
        onTick: (x) => {
          for (const e of x.history.pending) {
            if (ids.has(e.id)) throw new Error(`duplicate event ${e.id}`)
            ids.add(e.id)
            if (['coup', 'revolution', 'rebellion'].includes(e.type) || (e.type === 'government_change' && e.data['to'] === 'anarchy')) struggles[e.type] = (struggles[e.type] ?? 0) + 1
            if (e.tick < lastTick) throw new Error(`event ${e.id} is out of order`)
            lastTick = e.tick
          }
          for (const d of x.history.pendingDead) {
            if (d.died < d.born) throw new Error(`person ${d.id} died before birth`)
            const m = born.get(d.mother)
            if (m !== undefined && m >= d.born) throw new Error(`person ${d.id} is older than their mother`)
            born.set(d.id, d.born)
          }
          civYears += x.civs.filter((c) => c.endedTick < 0).length / 4
          x.history.pending.length = 0
          x.history.pendingDead.length = 0
        },
      })
      speeds.push((performance.now() - t) / 400)
      expect(validateWorld(w), `year ${y + 100}`).toEqual([])
      expect(w.people.count).toBeLessThan(w.config.maxPopulation * 1.25)
      expect(w.queue.size).toBeLessThan(20_000)
      expect(w.history.recent.length).toBeLessThan(600)
      // What ended long ago may not pile up for as long as the world runs.
      const long = (tick: number): boolean => tick >= 0 && w.tick - tick > 204 * 4
      const ended = { settlements: w.settlements, civs: w.civs, religions: w.religions, cultures: w.cultures, languages: w.languages, ideologies: w.ideologies }
      for (const [name, table] of Object.entries(ended)) {
        const spare = name === 'civs' ? w.treaties.size + MAX_ENDED.wars : 0
        expect(table.filter((x: { endedTick: number }) => long(x.endedTick)).length, `${name} remembered in year ${y + 100}`).toBeLessThanOrEqual(MAX_ENDED[name as keyof typeof ended] + spare)
      }
      expect(w.wars.filter((x) => long(x.endTick)).length).toBeLessThanOrEqual(MAX_ENDED.wars * 1.2)
      expect(w.tech.log.length).toBeLessThanOrEqual(MAX_TECH_LOG * 1.2)
      for (const s of w.settlements) if (long(s.endedTick)) expect(s.series.tick.length).toBeLessThan(25)
      for (const c of w.civs) expect(c.leaders.length).toBeLessThanOrEqual(MAX_LEADERS + 4)
      if (y % 500 === 400) w = decodeWorld(encodeWorld(w))
      if (w.people.count === 0) break
    }
    // Nobody has to interfere for governments to be challenged and to fall.
    const deeds = Object.values(struggles).reduce((n, x) => n + x, 0), per1000 = (1000 * deeds) / civYears
    if (civYears > 4000) {
      expect(per1000, `struggles for power per 1,000 civ-years: ${JSON.stringify(struggles)}`).toBeGreaterThan(0.4)
      expect(per1000).toBeLessThan(15)
      expect(Object.keys(struggles).length).toBeGreaterThan(1)
    }
    console.log(seed, 'struggles', JSON.stringify(struggles), 'per 1,000 civ-years', per1000.toFixed(1), 'population', w.people.count, 'civs ever', w.civs.size, 'techs', w.tech.first.filter(Boolean).length, 'ms per tick', speeds.map((s) => s.toFixed(1)).join(' '))
    expect(w.people.count).toBeGreaterThan(0)
  })
})
