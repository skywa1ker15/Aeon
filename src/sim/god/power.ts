/** Building blocks for owner commands: parameter helpers, the handler contract, and small shared lookups. */
import type { Rng } from '../core/rng.ts'
import type { Civ, CommandSpec, Disease, HistoricalEvent, ParamSpec, Settlement, SimContext, Species, World } from '../types.ts'

export type ParamValue = number | string | boolean
export type Params = Readonly<Record<string, ParamValue>>

/** What an owner command did, in words and in links. Becomes the 'intervention' event and the saved result. */
export interface Outcome {
  title: string
  result: string
  /** 1 local .. 5 world-changing; 2 when omitted. */
  importance?: HistoricalEvent['importance']
  cell?: number
  people?: number[]
  settlements?: number[]
  civs?: number[]
  data?: Record<string, number | string>
}

/** Everything a handler needs while one command is being applied. */
export interface Act {
  ctx: SimContext
  w: World
  params: Params
  interventionId: number
  /** The 'intervention' event. Every event a command brings about lists it as a cause. */
  causes: number[]
  num(name: string): number
  text(name: string): string
  flag(name: string): boolean
  /** Stream unique to this intervention, so two equal commands in one season still differ. */
  rng(key: string): Rng
  /** Rebuilds the context after people were added, so that resident lists include them. */
  refresh(): void
}

/** One owner power: its form, its checks against the current world, and its effect. */
export interface Power {
  spec: CommandSpec
  /** Reason the command cannot apply to this world right now, or null. Must not change anything. */
  check?(w: World, p: Params): string | null
  /** Absent for runner-level commands. */
  run?(a: Act): Outcome
}

/** Thrown when a command turns out to be impossible. The world is restored and the message is shown to the owner. */
export class Refusal extends Error {}

/** Who is behind it, for use inside a sentence. */
export const OWNER = "the will of the world's owner, from outside the simulation"
/** Cause of every event that an owner command brings about. */
export const CAUSE = "The will of the world's owner, from outside the simulation"

// ───────── parameters
export const number = (name: string, label: string, min: number, max: number, dflt: number, step?: number, unit?: string): ParamSpec =>
  ({ name, label, type: 'number', min, max, default: dflt, ...(step === undefined ? {} : { step }), ...(unit === undefined ? {} : { unit }) })
export const select = (name: string, label: string, options: readonly string[], dflt = options[0]!): ParamSpec => ({ name, label, type: 'select', options, default: dflt })
export const text = (name: string, label: string, maxLength: number, optional = false, dflt = ''): ParamSpec =>
  ({ name, label, type: 'text', maxLength, default: dflt, ...(optional ? { optional } : {}) })
export const toggle = (name: string, label: string, dflt: boolean): ParamSpec => ({ name, label, type: 'boolean', default: dflt })
export const pick = (type: 'person' | 'settlement' | 'civ' | 'species' | 'disease' | 'cell', label: string, name: string = type, optional = false): ParamSpec =>
  ({ name, label, type, ...(optional ? { optional } : {}) })

// ───────── lookups. Validation has already checked that the ids are alive.
export const settlementOf = (w: World, p: Params, name = 'settlement'): Settlement => w.settlements.must(p[name] as number)
export const civOf = (w: World, p: Params, name = 'civ'): Civ => w.civs.must(p[name] as number)
export const speciesOf = (w: World, p: Params): Species => w.species.must(p['species'] as number)
export const diseaseOf = (w: World, p: Params): Disease => w.diseases.must(p['disease'] as number)
export const rowOf = (w: World, p: Params, name = 'person'): number => w.people.row(p[name] as number)
export const membersOf = (w: World, civId: number): Settlement[] => w.settlements.filter((s) => s.endedTick < 0 && s.civId === civId)

export function livingCount(w: World): number {
  let n = 0
  for (let r = 0; r < w.people.count; r++) if (!w.people.dead[r]) n++
  return n
}
/** Whole years lived. */
export const ageOf = (w: World, row: number): number => Math.floor(w.people.ageYears(row, w.tick))
export const plural = (n: number, one: string, many = `${one}s`): string => `${group(n)} ${n === 1 ? one : many}`
export const words = (key: string): string => key.replaceAll('_', ' ')
export const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
/** 12345 -> "12,345" without locale functions. */
export function group(n: number): string {
  const s = String(Math.abs(Math.round(n)))
  let out = ''
  for (let i = 0; i < s.length; i++) out += (i > 0 && (s.length - i) % 3 === 0 ? ',' : '') + s[i]
  return (n < 0 ? '-' : '') + out
}
export const article = (noun: string): string => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`
/** "12.5 N, 40.1 E", for places that have no name. */
export function coordinates(w: World, cell: number): string {
  const g = w.planet.grid
  const deg = (rad: number): string => (Math.abs(rad) * 57.29577951308232).toFixed(1)
  return `${deg(g.lat[cell]!)} ${g.lat[cell]! >= 0 ? 'N' : 'S'}, ${deg(g.lon[cell]!)} ${g.lon[cell]! >= 0 ? 'E' : 'W'}`
}
/** "at Orun", "near Orun" or the coordinates of a cell. */
export function placeOf(w: World, cell: number, rings = 6): string {
  const here = w.settlements.get(w.planet.settlementAt[cell]!)
  if (here && here.endedTick < 0) return `at ${here.name}`
  const p = w.planet.grid.pos
  let best: Settlement | undefined, bd = Infinity
  for (const s of w.settlements) {
    if (s.endedTick >= 0) continue
    const dx = p[s.cell * 3]! - p[cell * 3]!, dy = p[s.cell * 3 + 1]! - p[cell * 3 + 1]!, dz = p[s.cell * 3 + 2]! - p[cell * 3 + 2]!
    const d = dx * dx + dy * dy + dz * dz
    if (d < bd) { bd = d; best = s }
  }
  const spacing = 3.5449 / Math.sqrt(w.planet.grid.count)
  return best && Math.sqrt(bd) < rings * spacing ? `near ${best.name}` : `at ${coordinates(w, cell)}`
}
