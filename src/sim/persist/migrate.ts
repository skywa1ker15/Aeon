import {
  CULTURE_AXES, DEATH_CAUSES, IDEOLOGY_AXES, N_BUILDINGS, N_GOODS, N_MODS, N_OCCUPATIONS, N_TECHS, N_TRAITS, SCHEMA_VERSION, TECH_WORDS,
} from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { columnStride, PEOPLE_COLUMNS } from '../core/people.ts'
import type { PeopleStore } from '../core/people.ts'
import { DEFAULT_CONFIG, DEFAULT_RULES } from '../defaults.ts'
import type { World } from '../types.ts'
import { SaveError } from './error.ts'

/** One step from schema `from` to `from + 1`. It edits the loaded world in place. */
export interface Migration { from: number; note: string; apply(w: World): void }

/**
 * Needed only when the meaning or shape of saved state changes. New optional fields need nothing,
 * and longer vocabularies, new tuning rates and new people columns are handled by `fillDefaults`
 * and `fitPeople`. Schema 1 is the first, so the list starts empty.
 */
export const MIGRATIONS: readonly Migration[] = []

export function migrate(w: World, registry: readonly Migration[] = MIGRATIONS, target = SCHEMA_VERSION): World {
  let v = w.meta.schemaVersion
  if (!Number.isInteger(v) || v < 1) throw new SaveError(`The save has no usable schema version (found ${String(v)}).`)
  if (v > target) throw new SaveError(`This world was saved with schema ${v}, but this engine reads schemas up to ${target}. Update AEON to open it.`)
  for (; v < target; v++) {
    const step = registry.find((m) => m.from === v)
    if (!step) throw new SaveError(`No migration leads from schema ${v} to ${v + 1}, so this world cannot be opened.`)
    step.apply(w)
    w.meta.schemaVersion = v + 1
  }
  return w
}

type Numeric = Float32Array | Float64Array | Uint8Array | Uint16Array | Uint32Array
/** Extends an array written with a shorter vocabulary. Vocabularies are append-only, so old codes keep their index. */
const grown = <A extends Numeric>(a: A, length: number, value = 0): A => {
  if (a.length >= length) return a
  const next = new (a.constructor as new (n: number) => A)(length)
  next.fill(value, a.length)
  next.set(a)
  return next
}
const grownList = <T>(list: T[], length: number, value: T): void => { while (list.length < length) list.push(value) }
const fillMissing = (target: Record<string, unknown>, defaults: object): void => {
  for (const [k, v] of Object.entries(defaults)) {
    if (target[k] === undefined) target[k] = structuredClone(v)
    else if (typeof v === 'object' && v !== null && !Array.isArray(v)) fillMissing(target[k] as Record<string, unknown>, v)
  }
}

/** Rule changes were not numbered at first: count them up from version 1, one step for each command. */
function numberRules(rules: World['rules']): void {
  let version = 1, by = 0
  for (const o of rules.overrides) {
    version = o.version ??= version + (o.interventionId === by ? 0 : 1)
    by = o.interventionId
  }
  rules.version = Math.max(rules.version, version)
}

/** Gives a world from an older engine of the same schema everything the current one expects. A no-op for current saves. */
export function fillDefaults(w: World): World {
  fillMissing(w.config as unknown as Record<string, unknown>, DEFAULT_CONFIG)
  fillMissing(w.rules as unknown as Record<string, unknown>, DEFAULT_RULES)
  numberRules(w.rules)
  for (const s of w.settlements) {
    s.known = grown(s.known, TECH_WORDS); s.recorded = grown(s.recorded, TECH_WORDS)
    s.mods = grown(s.mods, N_MODS, 1); s.buildings = grown(s.buildings, N_BUILDINGS)
    s.stock = grown(s.stock, N_GOODS); s.price = grown(s.price, N_GOODS, 1); s.produced = grown(s.produced, N_GOODS); s.consumed = grown(s.consumed, N_GOODS)
    s.labor = grown(s.labor, N_OCCUPATIONS)
  }
  for (const c of w.civs) c.known = grown(c.known, TECH_WORDS)
  // Deposits were once known to everybody who had the place on their map.
  for (const m of w.maps) m.ores ??= w.planet.deposits.filter((d) => d.discovered && bitHas(m.cells, d.cell)).map((d) => d.id)
  for (const c of w.cultures) c.axes = grown(c.axes, CULTURE_AXES.length, 0.5)
  for (const i of w.ideologies) i.axes = grown(i.axes, IDEOLOGY_AXES.length)
  const { tech, economy: e, genetics: g } = w
  grownList(tech.first, N_TECHS, null)
  tech.holders = grown(tech.holders, N_TECHS)
  e.prices = grown(e.prices, N_GOODS, 1)
  e.extracted = grown(e.extracted, N_GOODS); e.consumed = grown(e.consumed, N_GOODS); e.spoiled = grown(e.spoiled, N_GOODS)
  g.traitMeans = grown(g.traitMeans, N_TRAITS); g.traitVariance = grown(g.traitVariance, N_TRAITS); g.founderTraitMeans = grown(g.founderTraitMeans, N_TRAITS)
  grownList(w.ledger.deathsByCause, DEATH_CAUSES.length, 0)
  return w
}

type PeopleDump = ReturnType<PeopleStore['dump']>
/** Checks saved people columns and widens the ones whose vocabulary has grown. Columns that did not exist yet stay zero. */
export function fitPeople(dump: PeopleDump): PeopleDump {
  const { count, given, family, columns } = dump
  if (given.length !== count || family.length !== count) throw new SaveError(`The save lists ${count} people but ${given.length} given names and ${family.length} family names.`)
  for (const name of PEOPLE_COLUMNS) {
    const old = columns[name] as Uint8Array | undefined
    if (!old || count === 0) continue
    const stride = columnStride(name), saved = old.length / count
    if (saved === stride) continue
    if (!Number.isInteger(saved) || saved > stride) throw new SaveError(`The people column "${name}" holds ${old.length} values for ${count} people; expected ${stride} each.`)
    const next = new (old.constructor as Uint8ArrayConstructor)(count * stride)
    for (let r = 0; r < count; r++) next.set(old.subarray(r * saved, (r + 1) * saved), r * stride)
    columns[name] = next
  }
  return dump
}
