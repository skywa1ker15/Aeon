import { COMMANDS } from '../../../sim/god/commands.ts'
import type { InterventionLine } from '../../../sim/persist/layout.ts'
import type { GodCommand, Intervention, World } from '../../../sim/types.ts'

/** One act of the owner, as the record shows it. */
export interface OwnerAct {
  key: string
  tick: number
  command: GodCommand
  by: string
  result: string
  ok: boolean
  /** Its event in the present history, 0 when there is none. */
  eventId: number
  /** Real date, '' when only the world itself remembers the act. */
  at: string
  note: string
  /** What it did is no longer so, because the world went back to a moment before it. */
  undone: boolean
}

const fromWorld = (i: Intervention): OwnerAct => ({ key: `w${i.id}`, tick: i.tick, command: i.command, by: i.by, result: i.result, ok: i.ok, eventId: i.eventId, at: '', note: '', undone: false })
/** What a world remembers of its owner, newest first. */
export const rememberedActs = (w: World): OwnerAct[] => w.interventions.map(fromWorld).reverse()

/** Snapshots, names and other worlds are not part of a timeline: going back in time leaves them as they are. */
const inTimeline = (kind: string): boolean => kind === 'advance_years' || COMMANDS.some((c) => c.kind === kind && !c.runner)
const signature = (tick: number, kind: string, ok: boolean, result: string): string => JSON.stringify([tick, kind, ok, result])

/**
 * The permanent log of the shared world, newest first. An act that the world itself no longer remembers was undone by a
 * return to a snapshot. Lines later than `savedAt`, when this state of the world was saved, cannot be judged yet.
 */
export function loggedActs(w: World, lines: readonly InterventionLine[], savedAt: string): OwnerAct[] {
  const known = new Map<string, Intervention[]>()
  for (const i of w.interventions) {
    const key = signature(i.tick, i.command.kind, i.ok, i.result), list = known.get(key)
    if (list) list.push(i)
    else known.set(key, [i])
  }
  let newest = 0
  // Newest first, so that of two equal acts the later one is taken for the one that still holds.
  const acts = lines.map((line, n) => ({ line, n })).reverse().map(({ line, n }): OwnerAct => {
    const own = known.get(signature(line.tick, line.kind, line.ok, line.result))?.pop()
    newest = Math.max(newest, own?.id ?? 0)
    const command: GodCommand = own?.command ?? { kind: line.kind, params: line.params, ...(line.names && { names: line.names }) }
    return { key: `l${n}`, tick: line.tick, command, by: line.by, result: line.result, ok: line.ok, eventId: own?.eventId ?? 0, at: line.at, note: line.note, undone: !own && line.ok && inTimeline(line.kind) && line.at <= savedAt }
  })
  // A world that came from a file brings acts along that its log here never saw.
  const rest = [...known.values()].flat().sort((a, b) => b.id - a.id)
  return [...rest.filter((i) => i.id > newest).map(fromWorld), ...acts, ...rest.filter((i) => i.id <= newest).map(fromWorld)]
}
