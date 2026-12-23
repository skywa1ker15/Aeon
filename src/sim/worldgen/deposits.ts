import { DEPOSIT_KINDS, ROCKS, type DepositKind } from '../constants.ts'
import { clamp, exp, gaussian, log, smoothstep } from '../core/dmath.ts'
import { MAX_NEIGHBORS } from '../core/grid.ts'
import type { Rng } from '../core/rng.ts'
import type { Planet } from '../types.ts'
import { chord } from './fields.ts'
import type { Geology } from './terrain.ts'

/**
 * How common and how rich each resource is. `per` = land area in km2 per deposit. `median` is in "one person's typical
 * need per season" units; `tail` is the log-normal spread, so a few finds hold most of the world's supply.
 */
const ABUNDANCE: Record<DepositKind, { per: number; median: number; tail: number }> = {
  stone: { per: 8000, median: 120_000, tail: 0.7 },
  clay: { per: 9000, median: 80_000, tail: 0.7 },
  flint: { per: 22_000, median: 15_000, tail: 0.8 },
  copper: { per: 75_000, median: 40_000, tail: 1.2 },
  tin: { per: 420_000, median: 30_000, tail: 1.1 },
  iron: { per: 42_000, median: 110_000, tail: 1.1 },
  gold: { per: 190_000, median: 6000, tail: 1.4 },
  salt: { per: 95_000, median: 100_000, tail: 1 },
  coal: { per: 100_000, median: 350_000, tail: 1.2 },
  oil: { per: 170_000, median: 400_000, tail: 1.4 },
  uranium: { per: 650_000, median: 20_000, tail: 1.2 },
  rare_earth: { per: 800_000, median: 18_000, tail: 1.2 },
}
/** Offshore ground shallow enough to drill. */
const SHELF_DEPTH = -300
/** Below this a site is not worth considering. */
const TRACE = 0.02

const [SEDIMENTARY, IGNEOUS, METAMORPHIC, VOLCANIC, LIMESTONE, OCEANIC] = ROCKS.map((_, i) => i) as [number, number, number, number, number, number]

/**
 * Buries every resource where its geology would put it. Nothing is `discovered` yet: people have to find it. Even the
 * least suitable planet gets at least one deposit of each kind.
 */
export function placeDeposits(p: Planet, geo: Geology, rng: Rng): void {
  const n = p.grid.count
  const cellKm2 = (12.566370614359172 * p.radiusKm * p.radiusKm) / n
  const land: number[] = [], ground: number[] = []
  for (let c = 0; c < n; c++) {
    if (p.elevation[c]! > SHELF_DEPTH && p.rock[c] !== OCEANIC) ground.push(c)
    if (p.elevation[c]! > 0) land.push(c)
  }
  const relief = localRelief(p, ground)
  const score = new Float32Array(n)
  for (const kind of DEPOSIT_KINDS) {
    const { per, median, tail } = ABUNDANCE[kind]
    const r = rng.fork(kind)
    const reach = kind === 'oil' ? ground : land
    for (const c of reach) score[c] = suitability(kind, p, geo, c, relief[c]!)
    if (kind === 'tin') clusterAround(p, land, score, r)
    let sites = reach.filter((c) => score[c]! > TRACE)
    if (sites.length === 0) { sites = reach.slice(); for (const c of sites) score[c] = TRACE }
    const wanted = Math.max(1, Math.round((land.length * cellKm2) / per))
    for (const cell of draw(sites, score, Math.min(wanted, Math.ceil(sites.length / 2)), r)) {
      const size = median * (0.5 + score[cell]!) * exp(clamp(r.normal(0, tail), -2.5 * tail, 3 * tail))
      const initial = Math.max(100, Math.round(size / 10) * 10)
      p.deposits.create((id) => ({ id, cell, kind, initial, remaining: initial, discovered: false }))
    }
  }
}

/** Geological odds, 0 to about 1, of finding a resource in a cell. */
function suitability(kind: DepositKind, p: Planet, geo: Geology, c: number, relief: number): number {
  const rock = p.rock[c]!, high = p.elevation[c]!
  const arc = geo.arc[c]!, fold = geo.fold[c]!, rift = geo.rift[c]!, hot = geo.hot[c]!, basin = geo.basin[c]!
  const hard = rock === IGNEOUS || rock === METAMORPHIC
  /** Old, quiet crystalline crust: hard rock far from any young mountain belt. */
  const shield = hard ? (1 - fold) * (1 - arc) : 0
  const layered = rock === SEDIMENTARY ? 1 : rock === LIMESTONE ? 0.6 : 0
  switch (kind) {
    case 'stone': return (layered === 1 ? 0.35 : 0.7) + 0.3 * smoothstep(100, 900, relief)
    case 'clay': return (0.15 + 0.55 * layered + 0.3 * basin) * (1 - smoothstep(400, 1400, high)) * (1 - 0.9 * smoothstep(150, 900, relief))
    // Chalk and limestone hold flint; volcanoes give obsidian, which serves the same purpose.
    case 'flint': return (rock === LIMESTONE ? 1 : rock === VOLCANIC ? 0.2 : 0) * (1 - smoothstep(1800, 3200, high))
    case 'copper': return arc * (hard || rock === VOLCANIC ? 1 : 0.4) + 0.3 * rift + 0.12 * fold + 0.06 * basin * layered
    // Granite squeezed out of collision belts.
    case 'tin': return rock === IGNEOUS ? 0.15 + 0.85 * Math.max(fold, 0.5 * arc) : 0.1 * fold
    case 'iron': return 0.8 * shield + 0.25 * fold + 0.12 * layered * (1 - smoothstep(300, 1200, high))
    case 'gold': return arc * arc + (hard ? 0.45 * fold : 0) + 0.08 * shield
    // Seas and lakes that dried up: enclosed basins, best in the dry belts either side of the tropics.
    case 'salt': return basin * layered * (0.2 + 0.8 * gaussian(Math.abs(p.grid.lat[c]!), 0.44, 0.17)) * (1 - smoothstep(900, 2200, high))
    case 'coal': return basin * basin * layered * (1 - fold) * (1 - arc) * (1 - smoothstep(1200, 2600, high))
    case 'oil': return basin * basin * layered * (1 - fold) * (1 - hot) * (1 - arc) * (high < 0 ? 0.7 : 1 - smoothstep(700, 1800, high))
    case 'uranium': return (rock === IGNEOUS ? 0.6 * shield + 0.4 * fold : 0) + 0.25 * basin * (rock === SEDIMENTARY ? 1 : 0)
    // Carbonatite magma from deep rifts and plumes under continents.
    case 'rare_earth': return (rift + 0.5 * hot) * smoothstep(0.5, 0.9, geo.crust[c]!) + (rock === IGNEOUS ? 0.05 : 0)
  }
}

/** Greatest height difference to a neighbour, in metres. */
function localRelief(p: Planet, cells: readonly number[]): Float32Array {
  const g = p.grid
  const out = new Float32Array(g.count)
  for (const c of cells) {
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (o >= 0) out[c] = Math.max(out[c]!, Math.abs(p.elevation[c]! - Math.max(0, p.elevation[o]!)))
    }
  }
  return out
}

/** Confines a resource to two to four provinces, so most of the world has to trade for it. */
function clusterAround(p: Planet, cells: readonly number[], score: Float32Array, rng: Rng): void {
  const centres = draw(cells.filter((c) => score[c]! > TRACE), score, rng.int(2, 4), rng)
  for (const c of cells) {
    let near = 0
    for (const o of centres) near = Math.max(near, gaussian(chord(p.grid, c, o), 0, 0.09))
    score[c]! *= near
  }
}

/** Draws `count` different cells with odds in proportion to their score (exponential race). */
function draw(cells: readonly number[], score: Float32Array, count: number, rng: Rng): number[] {
  const arrival = cells.map((cell) => ({ cell, at: -log(1 - rng.next()) / score[cell]! }))
  return arrival.sort((a, b) => a.at - b.at || a.cell - b.cell).slice(0, count).map((x) => x.cell)
}
