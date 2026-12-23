/** Owner powers over the shape of the planet. */
import { WATER_LAKE, WATER_NONE } from '../constants.ts'
import { PI, smoothstep } from '../core/dmath.ts'
import { cellSizeKm } from '../core/geo.ts'
import { MAX_NEIGHBORS, cellsWithin, findPath } from '../core/grid.ts'
import type { Planet } from '../types.ts'
import { afterwords, cellsInRadius, feedRiver, forgetLakes, lowestRim, setElevation, settleLand } from './land.ts'
import { number, pick, placeOf, plural, Refusal, select, type Act, type Power } from './power.ts'

/** Compass bearings a mountain range can follow, as (east, north) shares. */
const BEARINGS = { 'north to south': [0, 1], 'west to east': [1, 0], 'southwest to northeast': [0.7071, 0.7071], 'northwest to southeast': [0.7071, -0.7071] } as const
const DIRECTIONS = Object.keys(BEARINGS) as (keyof typeof BEARINGS)[]
/** Drop from one cell of a carved valley to the next, m. */
const RIVER_FALL = 2

const seaIn = (p: Planet, c: number): boolean => p.water[c] !== WATER_NONE && p.water[c] !== WATER_LAKE
const importanceOf = (cells: number, p: Planet): 2 | 3 | 4 => (cells > p.grid.count * 0.01 ? 4 : cells > 12 ? 3 : 2)

/** Position of a cell relative to a centre in km: how far east and how far north on the plane that touches the planet there. */
function offsetFrom(p: Planet, centre: number): (c: number) => [number, number] {
  const pos = p.grid.pos
  const x = pos[centre * 3]!, y = pos[centre * 3 + 1]!, z = pos[centre * 3 + 2]!
  const r = Math.sqrt(x * x + z * z)
  // Same east as the climate model: to the right with north up. Any direction will do at a pole.
  const east = r > 1e-6 ? [z / r, 0, -x / r] as const : [1, 0, 0] as const
  const north = [y * east[2] - z * east[1], z * east[0] - x * east[2], x * east[1] - y * east[0]] as const
  return (c) => {
    const dx = pos[c * 3]! - x, dy = pos[c * 3 + 1]! - y, dz = pos[c * 3 + 2]! - z
    return [(dx * east[0] + dy * east[1] + dz * east[2]) * p.radiusKm, (dx * north[0] + dy * north[1] + dz * north[2]) * p.radiusKm]
  }
}

function raiseLand(a: Act): { cells: number; reached: number } {
  const p = a.w.planet, metres = a.num('metres'), km = a.num('radius')
  const area = cellsInRadius(p, a.num('cell'), km)
  for (const { cell, km: d } of area) {
    // Full height in the middle half, then a smooth slope to the old ground.
    setElevation(p, cell, p.elevation[cell]! + metres * (1 - smoothstep(0.5, 1.05, d / km)))
  }
  if (metres > 0) forgetLakes(p, area.map((x) => x.cell))
  return { cells: area.length, reached: p.elevation[a.num('cell')]! }
}

export const TERRAIN_POWERS: Power[] = [
  {
    spec: {
      kind: 'change_elevation', label: 'Raise or lower land', group: 'terrain', description: 'Lifts or sinks the ground around a place; land that sinks below the sea floods and its people have to leave.',
      params: [pick('cell', 'Centre'), number('metres', 'Change in height', -5000, 5000, 300, 10, 'm'), number('radius', 'Radius', 10, 600, 80, 5, 'km')], destructive: true,
    },
    check: (_w, p) => (p['metres'] === 0 ? 'choose a height other than 0' : null),
    run(a) {
      const { w } = a, cell = a.num('cell'), metres = a.num('metres'), where = placeOf(w, cell), before = w.planet.elevation[cell]!
      const { cells, reached } = raiseLand(a)
      const after = settleLand(a)
      return {
        title: `The land ${where} ${metres > 0 ? 'rose' : 'sank'}`, cell, importance: importanceOf(cells, w.planet), data: { from: before, to: reached, cells },
        result: `The ground ${where} went from ${before} to ${reached} m, and ${plural(cells, 'cell')} within ${a.num('radius')} km changed with it.${afterwords(after)}`,
      }
    },
  },
  {
    spec: {
      kind: 'create_mountains', label: 'Create mountains', group: 'terrain', description: 'Pushes up a mountain range through a place; it catches rain on one side and leaves the other side drier.',
      params: [
        pick('cell', 'Middle of the range'), number('height', 'Height added', 500, 8000, 3000, 100, 'm'), number('length', 'Length', 30, 2000, 400, 10, 'km'), number('width', 'Width', 20, 400, 100, 10, 'km'),
        select('direction', 'Direction', DIRECTIONS),
      ],
      destructive: true,
    },
    run(a) {
      const { w } = a, p = w.planet, cell = a.num('cell'), height = a.num('height'), half = a.num('length') / 2, wide = a.num('width') / 2, where = placeOf(w, cell)
      const [e, n] = BEARINGS[a.text('direction') as keyof typeof BEARINGS]
      const rng = a.rng('peaks'), at = offsetFrom(p, cell)
      const range: number[] = []
      let peak = p.elevation[cell]!
      for (const { cell: c } of cellsInRadius(p, cell, half + wide)) {
        const [x, y] = at(c)
        const along = Math.abs(x * e + y * n), across = Math.abs(x * n - y * e)
        const profile = (1 - smoothstep(0.1, 1.1, across / wide)) * (1 - smoothstep(0.75, 1.05, along / (half + wide * 0.5)))
        if (c !== cell && profile <= 0.02) continue
        const ridge = c === cell ? 1 : profile * rng.range(0.7, 1)
        setElevation(p, c, p.elevation[c]! + height * ridge)
        peak = Math.max(peak, p.elevation[c]!)
        range.push(c)
      }
      forgetLakes(p, range)
      const after = settleLand(a)
      return {
        title: `Mountains rose ${where}`, cell, importance: 4, data: { cells: range.length, peak },
        result: `A range of ${plural(range.length, 'cell')} from ${a.text('direction')} rose ${where}; its highest point stands at ${Math.round(peak - p.seaLevel)} m above the sea.${afterwords(after)}`,
      }
    },
  },
  {
    spec: {
      kind: 'carve_river', label: 'Create a river', group: 'terrain', description: 'Opens a spring and cuts a valley from it to the nearest sea or lake, and the water follows.',
      params: [pick('cell', 'Spring'), number('flow', 'Water at the spring (1 = stream, 100 = great river)', 1, 200, 20, 1)],
    },
    check: (w, p) => (w.planet.water[p['cell'] as number] === WATER_NONE ? null : 'a river has to start on dry land'),
    run(a) {
      const { w } = a, p = w.planet, g = p.grid, source = a.num('cell'), flow = a.num('flow'), where = placeOf(w, source)
      const mouth = nearestWater(p, source)
      if (mouth < 0) throw new Refusal('this planet has no sea or lake for a river to reach')
      const way = findPath(g, source, mouth, (from, to) => (p.water[to] !== WATER_NONE && to !== mouth ? Infinity : 1 + Math.max(0, p.elevation[to]! - p.elevation[from]!) / 60), g.count)
      if (!way) throw new Refusal('no way to the sea or a lake was found')
      const bed = [source, ...way.path.slice(0, -1)]
      const end = Math.max(p.elevation[mouth]!, seaIn(p, mouth) ? Math.ceil(p.seaLevel) : p.elevation[mouth]!)
      let above = Infinity, deepest = 0
      bed.forEach((c, i) => {
        // Each cell lies lower than the one before and still high enough to reach the mouth.
        const lowest = end + RIVER_FALL * (bed.length - i), old = p.elevation[c]!
        setElevation(p, c, Math.max(lowest, Math.min(old, above - RIVER_FALL)))
        above = p.elevation[c]!
        deepest = Math.max(deepest, old - above)
      })
      ;(p.imposed ??= { springs: [], lakes: [] }).springs.push({ cell: source, flow })
      const after = settleLand(a)
      const course = followRiver(p, source)
      if (course.length === 0) throw new Refusal('the water of the spring did not run off')
      const last = course.at(-1)!, km = Math.round(course.length * cellSizeKm(p))
      const towns = w.settlements.filter((s) => s.endedTick < 0 && course.includes(s.cell))
      return {
        title: `A river began to flow ${where}`, cell: source, importance: 3, settlements: towns.map((s) => s.id), data: { lengthKm: km, dischargeAtSpring: Math.round(p.river[source]!), dischargeAtMouth: Math.round(p.river[last]!) },
        result: `A river now runs about ${km} km from its spring ${where} to its mouth ${placeOf(w, last)}, carrying ${Math.round(p.river[last]!)} times the water of a stream where it ends${deepest > 20 ? `, through a valley cut up to ${Math.round(deepest)} m deep` : ''}.${afterwords(after)}`,
      }
    },
  },
  {
    spec: {
      kind: 'create_lake', label: 'Create a lake', group: 'terrain', description: 'Digs a basin on dry land and fills it with fresh water; anyone living there has to move.',
      params: [pick('cell', 'Centre'), number('radius', 'Radius', 5, 150, 40, 5, 'km'), number('depth', 'Depth', 20, 1000, 80, 10, 'm')], destructive: true,
    },
    check: (w, p) => (w.planet.water[p['cell'] as number] === WATER_NONE ? null : 'that place is already under water'),
    run(a) {
      const { w } = a, p = w.planet, cell = a.num('cell'), where = placeOf(w, cell)
      const touchesSea = (c: number): boolean => { for (let k = 0; k < MAX_NEIGHBORS; k++) { const n = p.grid.neighbors[c * MAX_NEIGHBORS + k]!; if (n >= 0 && seaIn(p, n)) return true } return false }
      const bed = cellsInRadius(p, cell, a.num('radius')).map((x) => x.cell).filter((c) => p.water[c] === WATER_NONE && !touchesSea(c))
      if (!bed.includes(cell)) throw new Refusal('this place lies on the shore of the sea. Lower the land instead to make a bay')
      const rim = lowestRim(p, bed)
      if (rim === undefined) throw new Refusal('there is no land around to hold the water')
      for (const c of bed) setElevation(p, c, rim - a.num('depth') * (c === cell ? 1 : 0.7))
      const made = (p.imposed ??= { springs: [], lakes: [] })
      made.lakes = [...new Set([...made.lakes, ...bed])]
      const after = settleLand(a)
      const area = Math.round((bed.length * 4 * PI * p.radiusKm * p.radiusKm) / p.grid.count)
      return {
        title: `A lake filled ${where}`, cell, importance: 3, data: { cells: bed.length, areaKm2: area },
        result: `A lake of about ${area} square km and up to ${a.num('depth')} m deep now lies ${where}.${afterwords(after)}`,
      }
    },
  },
  {
    spec: {
      kind: 'change_sea_level', label: 'Raise or lower the sea', group: 'terrain', description: 'Moves the level of all seas at once, drowning low coasts or laying the sea bed bare.',
      params: [number('metres', 'Change', -200, 200, 10, 1, 'm')], destructive: true,
    },
    check: (_w, p) => (p['metres'] === 0 ? 'choose a change other than 0' : null),
    run(a) {
      const p = a.w.planet, metres = a.num('metres'), before = p.seaLevel
      p.seaLevel = before + metres
      const after = settleLand(a)
      return {
        title: `The sea ${metres > 0 ? 'rose' : 'fell'} by ${Math.abs(metres)} m`, importance: Math.abs(metres) >= 20 ? 5 : 4, data: { from: Math.round(before * 10) / 10, to: Math.round(p.seaLevel * 10) / 10 },
        result: `The level of the sea went from ${before.toFixed(1)} to ${p.seaLevel.toFixed(1)} m.${afterwords(after)}`,
      }
    },
  },
]

/** Closest sea or lake cell, or -1. */
function nearestWater(p: Planet, from: number): number {
  return cellsWithin(p.grid, from, 3 * 2 ** p.grid.level).find((c) => p.water[c] !== WATER_NONE) ?? -1
}
/** Cells a river passes from its source to the water it ends in. */
const followRiver = (p: Planet, source: number): number[] => feedRiver(p, source, 0)
