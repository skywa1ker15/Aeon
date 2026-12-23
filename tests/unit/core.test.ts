import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as d from '../../src/sim/core/dmath.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { EventQueue } from '../../src/sim/core/queue.ts'
import { cellAngle, eachNeighbor, findPath, getGrid, nearestCell } from '../../src/sim/core/grid.ts'
import { PeopleStore } from '../../src/sim/core/people.ts'
import { bareWorld } from '../helpers.ts'

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p] })

describe('engine purity', () => {
  it('uses no uncontrolled randomness, clocks or engine-dependent math', () => {
    const banned = /Math\.(random|sin|cos|tan|asin|acos|atan2?|exp|expm1|log|log2|log10|log1p|pow|cbrt|hypot|sinh|cosh|tanh)\b|\bDate\b|performance\.now|toLocale|from 'node:/
    const bad = files('src/sim').flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((l, i) => (banned.test(l.replace(/\/\/.*$|^\s*\*.*$|\/\*.*?\*\//g, '')) ? [`${f}:${i + 1} ${l.trim()}`] : [])))
    expect(bad).toEqual([])
  })
})
describe('dmath', () => {
  it('matches the platform to 1e-12', () => {
    for (let x = -30; x < 30; x += 0.173) {
      expect(d.sin(x)).toBeCloseTo(Math.sin(x), 12); expect(d.cos(x)).toBeCloseTo(Math.cos(x), 12)
      expect(d.exp(x) / Math.exp(x)).toBeCloseTo(1, 12); expect(d.atan(x)).toBeCloseTo(Math.atan(x), 12)
      if (x > 0) { expect(d.log(x)).toBeCloseTo(Math.log(x), 12); expect(d.pow(x, 0.37) / x ** 0.37).toBeCloseTo(1, 11) }
    }
  })
})
describe('rng', () => {
  it('is reproducible and forks independently', () => {
    const a = new Rng(7), b = new Rng(7)
    a.fork('x').next()
    for (let i = 0; i < 50; i++) expect(a.next()).toBe(b.next())
    expect(new Rng(7).fork('x').next()).not.toBe(new Rng(7).fork('y').next())
  })
})
describe('event queue', () => {
  it('pops in chronological order, then priority, then insertion', () => {
    const q = new EventQueue()
    q.push(5, 'c'); q.push(3, 'b', {}, 200); q.push(3, 'a', {}, 1); q.push(3, 'b2', {}, 200)
    const loaded = EventQueue.load(q.dump())
    const out: string[] = []
    for (let e = loaded.popDue(4); e; e = loaded.popDue(4)) out.push(e.kind)
    expect(out).toEqual(['a', 'b', 'b2'])
    expect(loaded.size).toBe(1)
  })
})
describe('grid', () => {
  it('is closed, symmetric and searchable', () => {
    const g = getGrid(4)
    expect(g.count).toBe(2562)
    for (let c = 0; c < g.count; c++) eachNeighbor(g, c, (n) => { let back = false; eachNeighbor(g, n, (m) => { if (m === c) back = true }); expect(back).toBe(true) })
    expect(nearestCell(g, g.pos[300]!, g.pos[301]!, g.pos[302]!)).toBe(100)
    const path = findPath(g, 0, 900, () => 1)!
    expect(path.path.at(-1)).toBe(900)
    expect(cellAngle(g, 5, 5)).toBe(0)
  })
})
describe('people store', () => {
  it('keeps ids stable through sweeps and dumps', () => {
    const p = new PeopleStore(2)
    for (let i = 0; i < 5; i++) { const r = p.add(); p.given[r] = `n${i}`; p.wealth[r] = i }
    p.dead[1] = 1
    expect(p.sweep()).toBe(1)
    expect(p.row(2)).toBe(-1)
    expect(p.given[p.row(5)]).toBe('n4')
    const q = PeopleStore.load(p.dump())
    expect(q.wealth[q.row(4)]).toBe(3)
    expect(q.nextId).toBe(6)
  })
})
describe('test world', () => { it('builds', () => { const w = bareWorld(); expect(w.people.count).toBe(120); expect(w.settlements.get(1)!.population).toBe(60) }) })
