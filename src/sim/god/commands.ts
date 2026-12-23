/**
 * Owner commands. Each one makes a real change through the systems that own the state, and is
 * recorded twice: in w.interventions and as an 'intervention' event that later events point back to.
 */
import type { CommandEnvelope, CommandSpec, GodCommand, HistoricalEvent, Intervention, SimContext, World } from '../types.ts'
import { createContext, recount } from '../engine.ts'
import { NATURE_POWERS } from './nature.ts'
import { PEOPLE_POWERS } from './people.ts'
import { OWNER, Refusal, type Act, type Outcome, type Power } from './power.ts'
import { REALM_POWERS } from './realms.ts'
import { checkpoint } from './rollback.ts'
import { RULE_POWERS } from './rules.ts'
import { TERRAIN_POWERS } from './terrain.ts'
import { KNOWLEDGE_POWERS } from './knowledge.ts'
import { parseWith, validateWith, type Validation } from './validate.ts'
import { WORLD_POWERS } from './worlds.ts'

export type { Validation } from './validate.ts'
export { MAX_COMMANDS, MAX_ENVELOPE_BYTES, namesIn } from './validate.ts'

const ALL: readonly Power[] = [...PEOPLE_POWERS, ...REALM_POWERS, ...KNOWLEDGE_POWERS, ...NATURE_POWERS, ...TERRAIN_POWERS, ...RULE_POWERS, ...WORLD_POWERS]
const POWERS: ReadonlyMap<string, Power> = new Map(ALL.map((x) => [x.spec.kind, x]))

/** Every intervention AEON supports. The UI builds its forms from this list. */
export const COMMANDS: CommandSpec[] = ALL.map((x) => x.spec)
/** Kinds that the runner carries out itself: time, snapshots and whole worlds. applyCommand refuses them. */
export const RUNNER_COMMANDS: ReadonlySet<string> = new Set(COMMANDS.filter((c) => c.runner).map((c) => c.kind))

/** Checks kind, types, ranges, that referenced entities exist and bear the names given, and that the command fits the world as it is. Unknown params are rejected. */
export const validateCommand = (w: World, input: unknown): Validation => validateWith(POWERS, w, input)
/** Parses and validates a whole submission: size, format, target world, number of commands, and every command. Only the first must fit the world as it is; applyCommand asks that of the others in their turn. */
export const parseEnvelope = (w: World, json: string): { ok: true; envelope: CommandEnvelope } | { ok: false; errors: string[] } => parseWith(POWERS, w, json)

/** Appends to the permanent log of interventions. The runner uses it for the commands it carries out itself. */
export function recordIntervention(w: World, command: GodCommand, by: string, result: string, ok: boolean, eventId = 0): Intervention {
  const entry: Intervention = { id: nextIntervention(w), tick: w.tick, command, by, result, ok, eventId }
  w.interventions.push(entry)
  return entry
}
const nextIntervention = (w: World): number => (w.interventions.at(-1)?.id ?? 0) + 1

const signature = (by: string): string => by.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, 80) || 'owner'

/** Applies a validated engine command, records an Intervention and an 'intervention' event. A command that fails leaves the world as it was. */
export function applyCommand(ctx: SimContext, command: GodCommand, by: string): Intervention {
  const { w } = ctx
  const owner = signature(by)
  const checked = validateCommand(w, command)
  // A malformed command is logged by kind only: its parameters were never accepted.
  if (!checked.ok) return recordIntervention(w, checked.command ?? { kind: String((command as GodCommand | null)?.kind).slice(0, 60), params: {} }, owner, checked.error, false)
  const power = POWERS.get(checked.command.kind)!
  if (!power.run) return recordIntervention(w, checked.command, owner, `${power.spec.label} is carried out by the runner, not by the simulation`, false)

  const undo = checkpoint(w)
  try {
    const { result, eventId } = carryOut(ctx, power as Power & Required<Pick<Power, 'run'>>, checked.command, owner)
    return recordIntervention(w, checked.command, owner, result, true, eventId)
  } catch (e) {
    undo()
    const reason = e instanceof Refusal ? `${power.spec.label}: ${e.message}` : `${power.spec.label} failed and was undone: ${e instanceof Error ? e.message : String(e)}`
    return recordIntervention(w, checked.command, owner, reason, false)
  }
}

function carryOut(ctx: SimContext, power: Power & Required<Pick<Power, 'run'>>, command: GodCommand, by: string): { result: string; eventId: number } {
  const { w } = ctx
  const id = nextIntervention(w)
  // The event comes first, so that everything the command sets off can name it as a cause. Its words are filled in afterwards.
  const eventId = ctx.emit({ type: 'intervention', importance: 2, title: power.spec.label, description: power.spec.description, cause: `Imposed by ${OWNER}`, data: { imposedBy: by, command: command.kind, interventionId: id } })
  const act: Act = {
    ctx: fresh(ctx), w, params: command.params, interventionId: id, causes: [eventId],
    num: (name) => command.params[name] as number,
    text: (name) => command.params[name] as string,
    flag: (name) => command.params[name] as boolean,
    rng: (key) => ctx.rng(`god:${id}:${key}`),
    refresh() { act.ctx = fresh(ctx) },
  }
  const event = w.history.recent.at(-1)!
  const outcome = power.run(act)
  disbandTheDead(w)
  recount(w)
  linkFollowers(w, eventId)
  describe(w, event, outcome)
  return { result: outcome.result, eventId }
}

/** Resident lists are built once per context, so each command starts from its own. */
const fresh = (ctx: SimContext): SimContext => ({ ...createContext(ctx.w), signals: ctx.signals })

/** Armies must not count soldiers whom a command killed. */
function disbandTheDead(w: World): void {
  for (const army of w.armies) if (army.soldiers.some((id) => !w.people.isAlive(id))) army.soldiers = army.soldiers.filter((id) => w.people.isAlive(id))
}

/** Systems do not always pass a cause on. Whatever happened during the command goes back to it. */
function linkFollowers(w: World, eventId: number): void {
  const { pending } = w.history
  for (let i = pending.length - 1; i >= 0 && pending[i]!.id > eventId; i--) if (!pending[i]!.causes.some((c) => c >= eventId)) pending[i]!.causes.push(eventId)
}

/** Writes what really happened into the event announced at the start. */
function describe(w: World, e: HistoricalEvent, o: Outcome): void {
  const known = (ids: number[] | undefined): number[] => [...new Set(ids ?? [])].filter((x) => x > 0)
  e.title = o.title
  e.description = `${o.result} The owner of the world imposed this; nothing in the simulation led to it.`
  e.importance = o.importance ?? 2
  e.cell = o.cell ?? -1
  e.people = known(o.people)
  e.settlements = known(o.settlements)
  e.civs = known(o.civs)
  Object.assign(e.data, o.data)
  if (e.importance < 4) return
  // Landmarks stay in order of their ids, and some may have followed from this event already.
  const { landmarks } = w.history, at = landmarks.findIndex((x) => x.id > e.id)
  landmarks.splice(at < 0 ? landmarks.length : at, 0, { id: e.id, tick: e.tick, type: e.type, importance: e.importance, title: e.title, cell: e.cell, civs: e.civs })
}
