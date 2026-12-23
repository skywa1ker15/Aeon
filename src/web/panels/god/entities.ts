import { BIOMES, FLAG, OCCUPATIONS } from '../../../sim/constants.ts'
import { altitude, distanceKm, isLand } from '../../../sim/core/geo.ts'
import type { CommandSpec, GodCommand, ParamSpec, World } from '../../../sim/types.ts'
import { formatNumber, humanize } from '../../ui/kit.tsx'

export type EntityType = 'person' | 'settlement' | 'civ' | 'species' | 'disease'
export interface Option { id: number; name: string; detail: string }

const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)
const table = (w: World, type: Exclude<EntityType, 'person'>) => ({ settlement: w.settlements, civ: w.civs, species: w.species, disease: w.diseases })[type]
const alive = (x: { endedTick?: number; extinctTick?: number }): boolean => (x.endedTick ?? x.extinctTick ?? -1) < 0

function personOption(w: World, row: number): Option {
  const p = w.people
  const home = w.settlements.get(p.settlement[row]!)
  const age = Math.floor(p.ageYears(row, w.tick))
  const job = lower(humanize(OCCUPATIONS[p.occupation[row]!] ?? 'none'))
  const role = p.flags[row]! & FLAG.leader ? 'leader' : job === 'none' ? '' : job
  return { id: p.id[row]!, name: p.fullName(row), detail: [p.sex[row] ? 'male' : 'female', `aged ${age}`, role, home?.name].filter(Boolean).join(', ') }
}
/** The living entity with this id, or null. */
export function findOption(w: World, type: EntityType, id: number): Option | null {
  if (type === 'person') { const r = w.people.row(id); return r >= 0 && !w.people.dead[r] ? personOption(w, r) : null }
  const e = table(w, type).get(id)
  if (!e || !alive(e)) return null
  return { id, name: e.name, detail: detailOf(w, type, id) }
}
function detailOf(w: World, type: Exclude<EntityType, 'person'>, id: number): string {
  if (type === 'settlement') {
    const s = w.settlements.must(id)
    const civ = w.civs.get(s.civId)?.name
    return `${lower(humanize(s.kind))}, ${formatNumber(s.population)} people${civ ? `, ${civ}` : ''}`
  }
  if (type === 'civ') { const c = w.civs.must(id); return `${lower(humanize(c.kind))}, ${formatNumber(c.population)} people` }
  if (type === 'species') {
    const s = w.species.must(id)
    let n = 0
    for (const v of s.pop) n += v
    return `${lower(humanize(s.guild))}, ${formatNumber(Math.round(n))} alive`
  }
  const d = w.diseases.must(id)
  return `spreads by ${d.transmission}, ${formatNumber(d.cases)} current ${d.cases === 1 ? 'case' : 'cases'}`
}

/** Living entities whose name contains the query, best match first, then the most significant. */
export function searchEntities(w: World, type: EntityType, query: string, limit: number): { options: Option[]; total: number } {
  const q = query.trim().toLowerCase()
  const hits: { key: number; name: string; weight: number }[] = []
  const add = (key: number, name: string, weight: number): void => {
    const at = q ? name.toLowerCase().indexOf(q) : 0
    if (at >= 0) hits.push({ key, name, weight: weight + (at === 0 ? 1e9 : 0) })
  }
  if (type === 'person') {
    const p = w.people
    for (let r = 0; r < p.count; r++) if (!p.dead[r]) add(r, p.fullName(r), p.fame[r]! + (p.flags[r]! & FLAG.leader ? 1000 : 0))
  } else {
    for (const e of table(w, type)) if (alive(e)) add(e.id, e.name, 'population' in e ? e.population : 'cases' in e ? e.cases : 0)
  }
  hits.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name))
  const options = hits.slice(0, limit).map((h) => (type === 'person' ? personOption(w, h.key) : { id: h.key, name: h.name, detail: detailOf(w, type, h.key) }))
  return { options, total: hits.length }
}

/** Places that have a name: living settlements, then mapped features. `id` is the cell. */
export function searchPlaces(w: World, query: string, limit: number): { options: Option[]; total: number } {
  const q = query.trim().toLowerCase()
  const places: Option[] = [
    ...w.settlements.filter((s) => s.endedTick < 0).sort((a, b) => b.population - a.population).map((s) => ({ id: s.cell, name: s.name, detail: detailOf(w, 'settlement', s.id) })),
    ...w.planet.features.filter((f) => f.name !== '').map((f) => ({ id: f.cell, name: f.name, detail: lower(humanize(f.kind)) })),
    ...w.planet.volcanoes.filter((v) => v.name !== '').map((v) => ({ id: v.cell, name: v.name, detail: 'volcano' })),
  ].filter((p) => p.name.toLowerCase().includes(q))
  return { options: places.slice(0, limit), total: places.length }
}

const degrees = (rad: number, pos: string, neg: string): string => `${Math.abs((rad * 180) / Math.PI).toFixed(1)}° ${rad >= 0 ? pos : neg}`
export const isCell = (w: World, cell: number): boolean => Number.isInteger(cell) && cell >= 0 && cell < w.planet.grid.count
/** Position, ground and nearest settlement of a cell. */
export function describeCell(w: World, cell: number): { name: string; detail: string } {
  const p = w.planet
  const name = `${degrees(p.grid.lat[cell]!, 'N', 'S')}, ${degrees(p.grid.lon[cell]!, 'E', 'W')}`
  const height = Math.round(altitude(p, cell))
  const kind = lower(humanize(BIOMES[p.biome[cell]!] ?? (isLand(p, cell) ? 'land' : 'ocean')))
  const ground = `${kind}, ${Math.abs(height).toLocaleString('en')} m ${isLand(p, cell) || height > 0 ? 'high' : 'deep'}`
  let near = '', best = Infinity
  for (const s of w.settlements) {
    if (s.endedTick >= 0) continue
    const d = distanceKm(p, cell, s.cell)
    if (d < best) { best = d; near = s.name }
  }
  return { name, detail: near ? `${ground}, ${best < 1 ? `at ${near}` : `${Math.round(best).toLocaleString('en')} km from ${near}`}` : ground }
}

/** Option codes such as "cultural_drift" and "culturalDrift" in words. */
export const optionText = (code: string): string => humanize(code.replace(/([a-z])([A-Z])/g, (_, a: string, z: string) => `${a} ${z.toLowerCase()}`))
/** Units are plain ASCII in the command list. Includes the space that belongs before the unit. */
export const unitText = (unit = ''): string => (unit === '' ? '' : unit.startsWith('%') ? unit : ` ${unit === 'x' ? 'times' : unit.replace(/^C\b/, '°C').replace('m/s2', 'm/s²')}`)
/** One parameter value as a person would say it. */
export function describeValue(w: World, spec: ParamSpec, value: number | string | boolean | undefined): string {
  switch (spec.type) {
    case 'number': return `${typeof value === 'number' ? value.toLocaleString('en', { maximumFractionDigits: 4 }) : String(value ?? '')}${unitText(spec.unit)}`
    case 'boolean': return value ? 'yes' : 'no'
    case 'select': return optionText(String(value ?? ''))
    case 'text': return String(value ?? '')
    case 'cell': return typeof value === 'number' && isCell(w, value) ? describeCell(w, value).name : ''
    default: {
      if (typeof value !== 'number' || value === 0) return ''
      const now = findOption(w, spec.type, value)?.name
      if (now) return now
      const past = spec.type === 'person' ? null : table(w, spec.type).get(value)?.name
      return past ?? `${spec.label.toLowerCase()} number ${value}, no longer living`
    }
  }
}
/** Label and value of each parameter that says something. Names that were noted with the command come first: ids can mean somebody else in another world. */
export const describeParams = (w: World, spec: CommandSpec | undefined, command: GodCommand): [label: string, value: string][] =>
  spec
    ? spec.params.map((p): [string, string] => [p.label, command.names?.[p.name] ?? describeValue(w, p, command.params[p.name])]).filter(([, v]) => v !== '')
    : Object.entries(command.params).map(([k, v]) => [humanize(k), String(v)])
