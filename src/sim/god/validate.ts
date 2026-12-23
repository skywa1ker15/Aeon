/** Strict checks on untrusted input: a command that passes here is well-formed, in range, and refers to things that exist. */
import type { CommandEnvelope, GodCommand, ParamSpec, World } from '../types.ts'
import type { ParamValue, Power } from './power.ts'

export const MAX_ENVELOPE_BYTES = 64 * 1024
export const MAX_COMMANDS = 50
export const MAX_NOTE = 500
const MAX_NAME = 200

/** A refusal with a `command` means that the command is well-formed and only the present state of the world stands in its way, which an earlier command may change. */
export type Validation = { ok: true; command: GodCommand } | { ok: false; error: string; command?: GodCommand }

type Checked = { ok: true; value: ParamValue } | { ok: false; error: string }
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error })

/** Control and invisible formatting characters, lone surrogates, private-use characters and line separators. */
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u
/** World ids, which name a folder. Snapshots are only ever compared with the list in the manifest, so they may be given by any label. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9 _./-]*$/
const REFERENCES = new Set(['world'])

export function isPlainObject(x: unknown): x is Record<string, unknown> {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false
  const proto: unknown = Object.getPrototypeOf(x)
  return proto === Object.prototype || proto === null
}
const quote = (s: string): string => JSON.stringify(s.length > 40 ? `${s.slice(0, 40)}...` : s)

/** Null when the text is acceptable, otherwise what is wrong with it. */
export function textProblem(x: unknown, maxLength: number): string | null {
  if (typeof x !== 'string') return 'must be text'
  if (x.length > maxLength) return `is longer than ${maxLength} characters`
  if (UNSAFE_TEXT.test(x)) return 'contains control or invisible characters'
  return null
}

type EntityType = 'person' | 'settlement' | 'civ' | 'species' | 'disease'
const isEntity = (type: ParamSpec['type']): type is EntityType => type === 'person' || type === 'settlement' || type === 'civ' || type === 'species' || type === 'disease'
/** What a living person, place, people, species or disease is called, or '' when there is none with this id. */
export function entityName(w: World, type: EntityType, id: number): string {
  if (type === 'person') { const row = w.people.row(id); return row >= 0 ? w.people.fullName(row) : '' }
  return ({ settlement: w.settlements, civ: w.civs, species: w.species, disease: w.diseases })[type].get(id)?.name ?? ''
}
/** The names behind the ids of a command, to travel with it. */
export function namesIn(w: World, params: readonly ParamSpec[], command: GodCommand): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of params) {
    const id = command.params[p.name], name = isEntity(p.type) && typeof id === 'number' ? entityName(w, p.type, id) : ''
    if (name) out[p.name] = name
  }
  return out
}
/** Ids repeat between copies of a world. When the sender says who was meant, somebody else with the same id must not be hit. */
function checkNames(w: World, specs: readonly ParamSpec[], params: Readonly<Record<string, ParamValue>>, names: unknown): string | null {
  if (!isPlainObject(names)) return '"names" must be an object'
  for (const [key, name] of Object.entries(names)) {
    const spec = specs.find((s) => s.name === key)
    if (!spec || !isEntity(spec.type)) return `"names" may only name people and places the command refers to, not ${quote(key)}`
    const problem = textProblem(name, MAX_NAME)
    if (problem) return `the name for "${spec.label}" ${problem}`
    const id = params[key] as number, found = id > 0 ? entityName(w, spec.type, id) : ''
    if (found !== name) return `"${spec.label}" refers to ${spec.type} ${id}, which is ${found || 'nobody'} in this world and not ${name as string}. Choose again from this world`
  }
  return null
}

function checkId(w: World, spec: ParamSpec & { type: EntityType | 'cell' }, x: unknown): Checked {
  if (typeof x !== 'number' || !Number.isSafeInteger(x)) return bad('must be a whole number')
  if (spec.type === 'cell') return x >= 0 && x < w.planet.grid.count ? { ok: true, value: x } : bad(`must be a cell between 0 and ${w.planet.grid.count - 1}`)
  if (x === 0 && spec.optional) return { ok: true, value: 0 }
  const alive = spec.type === 'person' ? w.people.isAlive(x)
    : spec.type === 'settlement' ? (w.settlements.get(x)?.endedTick ?? 0) < 0
    : spec.type === 'civ' ? (w.civs.get(x)?.endedTick ?? 0) < 0
    : spec.type === 'species' ? (w.species.get(x)?.extinctTick ?? 0) < 0
    : (w.diseases.get(x)?.extinctTick ?? 0) < 0
  return alive ? { ok: true, value: x } : bad(x === 0 ? 'must be chosen' : `refers to ${spec.type} ${x}, which does not exist or is no longer alive`)
}

function checkValue(w: World, spec: ParamSpec, x: unknown): Checked {
  switch (spec.type) {
    case 'number': {
      if (typeof x !== 'number' || !Number.isFinite(x)) return bad('must be a finite number')
      if (x < spec.min || x > spec.max) return bad(`must be between ${spec.min} and ${spec.max}`)
      if (spec.step !== undefined) {
        const steps = (x - spec.min) / spec.step
        if (Math.abs(steps - Math.round(steps)) > 1e-6) return bad(`must go in steps of ${spec.step}`)
      }
      return { ok: true, value: x === 0 ? 0 : x }
    }
    case 'select': return typeof x === 'string' && spec.options.includes(x) ? { ok: true, value: x } : bad('must be one of the listed options')
    case 'boolean': return typeof x === 'boolean' ? { ok: true, value: x } : bad('must be true or false')
    case 'text': {
      const problem = textProblem(x, spec.maxLength)
      if (problem) return bad(problem)
      const value = (x as string).trim()
      if (value === '') return spec.optional ? { ok: true, value } : bad('must not be empty')
      if (REFERENCES.has(spec.name) && (!REFERENCE.test(value) || value.includes('..') || value.includes('//'))) return bad('may only use letters, digits, spaces, dots, dashes, underscores and slashes')
      return { ok: true, value }
    }
    default: return checkId(w, spec, x)
  }
}

/** Value used when an optional parameter is left out, or undefined when the parameter is required. */
function omitted(spec: ParamSpec): ParamValue | undefined {
  if (spec.type === 'text') return spec.optional ? '' : undefined
  if (spec.type === 'number' || spec.type === 'select' || spec.type === 'boolean' || spec.type === 'cell') return undefined
  return spec.optional ? 0 : undefined
}

export function validateWith(powers: ReadonlyMap<string, Power>, w: World, input: unknown): Validation {
  if (!isPlainObject(input)) return bad('A command must be an object with "kind" and "params"')
  for (const key of Object.keys(input)) if (key !== 'kind' && key !== 'params' && key !== 'names') return bad(`Unknown command field ${quote(key)}`)
  if (!Object.hasOwn(input, 'kind') || typeof input['kind'] !== 'string') return bad('A command needs a "kind"')
  const kind = input['kind']
  const power = powers.get(kind)
  if (!power) return bad(`Unknown command ${quote(kind)}`)
  const { spec } = power
  const given = Object.hasOwn(input, 'params') ? input['params'] : {}
  if (!isPlainObject(given)) return bad(`${spec.label}: "params" must be an object`)
  for (const key of Object.keys(given)) if (!spec.params.some((s) => s.name === key)) return bad(`${spec.label}: unknown parameter ${quote(key)}`)
  const params: Record<string, ParamValue> = {}
  for (const s of spec.params) {
    if (!Object.hasOwn(given, s.name)) {
      const value = omitted(s)
      if (value === undefined) return bad(`${spec.label}: "${s.label}" is missing`)
      params[s.name] = value
      continue
    }
    const checked = checkValue(w, s, given[s.name])
    if (!checked.ok) return bad(`${spec.label}: "${s.label}" ${checked.error}`)
    params[s.name] = checked.value
  }
  const command: GodCommand = { kind, params }
  if (Object.hasOwn(input, 'names')) {
    const stranger = checkNames(w, spec.params, params, input['names'])
    if (stranger) return bad(`${spec.label}: ${stranger}`)
    command.names = { ...(input['names'] as Record<string, string>) }
  }
  const problem = power.check?.(w, params)
  return problem ? { ...bad(`${spec.label}: ${problem}`), command } : { ok: true, command }
}

/** Length in UTF-8 bytes, giving up once `limit` is passed. */
function utf8Length(s: string, limit: number): number {
  if (s.length > limit) return s.length
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdfff ? 2 : 3
  }
  return n
}

export function parseWith(powers: ReadonlyMap<string, Power>, w: World, json: string): { ok: true; envelope: CommandEnvelope } | { ok: false; errors: string[] } {
  const fail = (...errors: string[]): { ok: false; errors: string[] } => ({ ok: false, errors })
  if (typeof json !== 'string') return fail('The submission must be text')
  if (utf8Length(json, MAX_ENVELOPE_BYTES) > MAX_ENVELOPE_BYTES) return fail('The submission is larger than 64 KB')
  let raw: unknown
  try { raw = JSON.parse(json) } catch { return fail('The submission is not valid JSON') }
  if (!isPlainObject(raw)) return fail('The submission must be a JSON object')
  const errors: string[] = []
  for (const key of Object.keys(raw)) if (!['v', 'worldId', 'commands', 'note'].includes(key)) errors.push(`Unknown field ${quote(key)}`)
  const own = (key: string): unknown => (Object.hasOwn(raw, key) ? raw[key] : undefined)
  if (own('v') !== 1) errors.push('This submission format is not supported: "v" must be 1')
  if (own('worldId') !== w.meta.id) errors.push(`The submission is not for this world (${w.meta.id})`)
  const note = own('note') ?? ''
  const noteProblem = textProblem(note, MAX_NOTE)
  if (noteProblem) errors.push(`The note ${noteProblem}`)
  const list = own('commands')
  if (!Array.isArray(list) || list.length === 0) errors.push('"commands" must list at least one command')
  else if (list.length > MAX_COMMANDS) errors.push(`At most ${MAX_COMMANDS} commands fit in one submission; this one has ${list.length}`)
  if (errors.length > 0) return fail(...errors)
  const commands: GodCommand[] = []
  ;(list as unknown[]).forEach((x, i) => {
    const r = validateWith(powers, w, x)
    // Whether a later command fits depends on what the ones before it do, so its state is judged when its turn comes.
    if (r.ok || (i > 0 && r.command)) commands.push(r.command!)
    else errors.push(`Command ${i + 1}: ${r.error}`)
  })
  if (errors.length > 0) return fail(...errors)
  return { ok: true, envelope: { v: 1, worldId: w.meta.id, commands, note: (note as string).trim() } }
}
