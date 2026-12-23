/** Applies an owner's submission: engine powers through god/commands, world and time management here. */
import { createHash, randomBytes } from 'node:crypto'
import { TICKS_PER_YEAR } from '../sim/constants.ts'
import type { RunRecord } from '../sim/persist/layout.ts'
import type { CreateWorldOptions } from '../sim/world.ts'
import type { GodCommand } from '../sim/types.ts'
import { MAX_NOTE, textProblem } from '../sim/god/validate.ts'
import { PLANET_SIZES } from '../sim/god/worlds.ts'
import { plainJson } from './files.ts'
import { blockPath, wasApplied, type BlockKind } from './history.ts'
import {
  adoptWorld, count, CYCLE_MS, findSnapshot, flushHistory, indexEntry, logAction, logLine, newWorldId, openWorld, owe, readManifest, RefusedError, restoreSnapshot, shiftClock, span, takeSnapshot, watch, yearOf,
  type ActionResult, type OpenWorld, type Session,
} from './session.ts'
import { advanceWorld, autoSnapshot, checkWorld, tallier } from './simulate.ts'

/** Pronounceable name drawn from the seed, for owners who leave it open. */
function nameFromSeed(seed: string): string {
  const h = createHash('sha256').update(`name:${seed}`).digest()
  const pick = (i: number, from: string): string => from.split(' ')[h[i]! % from.split(' ').length]!
  return pick(0, 'Ael Bar Cal Dor Er Hal Ish Kor Lun Mer Nar Or Pel Sar Tor Ul Var Yer Zan') + pick(1, 'a e i o u ae ia') + pick(2, 'dra l lis mon n nor r ra ris s than th va ven')
}

export interface NewWorld { name?: string; seed: string; config?: CreateWorldOptions['config']; burnInYears?: number; activate?: boolean; seconds?: number }
/** Creates a world, keeps its first moment as a permanent snapshot, and optionally lets the first years pass before it is shown. */
export function createWorldIn(s: Session, o: NewWorld, run: RunRecord): OpenWorld {
  const twin = s.index.worlds.find((x) => x.seed === o.seed)
  if (twin) throw new RefusedError(`${twin.name} (${twin.id}) already has the seed "${o.seed}", and the same seed grows the same planet and the same first people. Choose another seed, or copy that world with "duplicate_world"`)
  const name = o.name?.trim() || nameFromSeed(o.seed)
  const w = s.engine.create({ id: newWorldId(s, name, o.seed), name, seed: o.seed, ...(o.config ? { config: o.config } : {}), onProgress: (stage) => s.log(stage) })
  const open = adoptWorld(s, w, o.activate ?? false)
  run.fromTick = run.toTick = w.tick
  takeSnapshot(s, open, 'named', 'Genesis')
  const ticks = Math.round((o.burnInYears ?? 0) * TICKS_PER_YEAR)
  if (ticks > 0) {
    const done = advanceWorld(s, open, ticks, o.seconds ?? Infinity, run)
    if (done < ticks) {
      owe(open, ticks - done)
      s.problems.push(`Only ${span(done)} of the ${span(ticks)} before the opening fit into the time limit; the next runs add the rest`)
    }
    autoSnapshot(s, open)
  }
  checkWorld(s, open)
  return open
}

/** A second world with the same past. It keeps the full history but starts its own list of snapshots. */
function duplicateWorldIn(s: Session, o: OpenWorld, name: string): OpenWorld {
  flushHistory(s, o)
  const copy = adoptWorld(s, s.engine.duplicate(o.w, newWorldId(s, name, o.w.meta.seed), name), false)
  for (const kind of ['events', 'people'] as BlockKind[]) {
    for (const block of o.manifest[kind].blocks) s.tx.write(blockPath(copy.dir, kind, block), s.tx.read(blockPath(o.dir, kind, block))!)
  }
  for (const file of ['highlights.json.gz', 'interventions.jsonl']) {
    const bytes = s.tx.read(`${o.dir}/${file}`)
    if (bytes) s.tx.write(`${copy.dir}/${file}`, bytes)
  }
  copy.manifest.events = structuredClone(o.manifest.events)
  copy.manifest.people = structuredClone(o.manifest.people)
  if (o.manifest.lost) copy.manifest.lost = structuredClone(o.manifest.lost)
  copy.state.compaction = { ...o.state.compaction }
  takeSnapshot(s, copy, 'named', `Copied from ${o.w.meta.name}`)
  return copy
}

/** Makes another world the one that advances. Time it spent waiting is not owed: only the active world ages. */
function activateWorld(s: Session, id: string): string {
  const entry = indexEntry(s, id)
  if (s.index.active === id) return `${entry.name} was already the active world`
  s.index.active = id
  entry.archived = false
  const manifest = readManifest(s, id)
  manifest.clockAt = s.now.toISOString()
  manifest.nextRunExpectedAt = new Date(s.now.getTime() + CYCLE_MS).toISOString()
  s.tx.write(`worlds/${id}/manifest.json`, plainJson(manifest))
  return `${entry.name} is now the active world`
}

/** The outcome of asking for `due` ticks of which `ran` were simulated. */
export const advanced = (o: OpenWorld, ran: number, due: number): string =>
  `Simulated ${span(ran)}, up to year ${count(yearOf(o.w.tick))}${due > ran ? `; the other ${span(due - ran)} are left for the next runs` : ''}`

export interface Envelope { json: string; note?: string; seconds?: number }
/** Checks a whole submission first, then applies it in order. Returns every world that must be saved, the addressed one last. */
export function applyEnvelope(s: Session, e: Envelope, run: RunRecord): OpenWorld[] {
  const began = performance.now()
  const badNote = textProblem(e.note ?? '', MAX_NOTE)
  if (badNote) throw new RefusedError(`The submission was refused and nothing was changed. The note of the workflow ${badNote}`)
  const o = openWorld(s, addressedWorld(s, e.json))
  if (s.request && wasApplied(s.tx, o.dir, s.request)) {
    s.log('This submission has been applied before, so nothing is done now. To repeat it, send it as a new one')
    return []
  }
  // One limit for the whole submission: a run that takes too long is stopped from outside, and then nothing is saved.
  const limit = e.seconds ?? o.w.config.maxRunSeconds
  const secondsLeft = (): number => Math.max(0, limit - (performance.now() - began) / 1000)
  run.fromTick = run.toTick = o.w.tick
  const parsed = s.engine.parseEnvelope(o.w, e.json)
  if (!parsed.ok) throw new RefusedError(`The submission was refused and nothing was changed. ${parsed.errors.join('. ')}`)
  const { commands, note } = parsed.envelope
  const remark = e.note?.trim() || note
  const touched = new Map<string, OpenWorld>()
  let backedUp = false
  for (const command of commands) {
    const spec = s.engine.commands.find((x) => x.kind === command.kind)
    // Later runs overwrite `previous`, so an irreversible act leaves a longer-lived way back. Restoring makes its own.
    if (spec?.destructive && !spec.runner && !backedUp) {
      takeSnapshot(s, o, 'backup', `Before "${spec.label}"`)
      backedUp = true
    }
    let result: ActionResult & { about?: { id: string; tick: number } }
    if (spec?.runner) result = runnerCommand(s, o, command, secondsLeft(), run, touched)
    else {
      flushHistory(s, o)
      o.packed = null
      const tally = tallier(o.w, run)
      const done = s.engine.apply(o.w, command, s.by)
      tally()
      if (!done.ok) watch(o) // an undone command puts copies in place of the events seen before it
      result = { ok: done.ok, text: done.result, eventId: done.eventId }
    }
    logAction(s, o, command, result, remark, !spec?.runner)
    if (result.about && result.about.id !== o.id) logLine(s, result.about.id, result.about.tick, command, result, remark)
    run.commands++
    s.log(`${result.ok ? 'Done' : 'Not done'}: ${spec?.label ?? command.kind}. ${result.text}`)
    if (result.ok) continue
    run.status = 'partial'
    s.problems.push(`"${spec?.label ?? command.kind}" could not be carried out: ${result.text}`)
  }
  checkWorld(s, o)
  flushHistory(s, o)
  run.toTick = o.w.tick
  touched.delete(o.id)
  return [...touched.values(), o]
}

/** Which world a submission is for. Anything malformed goes to the active world, whose parser then explains what is wrong. */
function addressedWorld(s: Session, json: string): string {
  try {
    const id = (JSON.parse(json) as { worldId?: unknown } | null)?.worldId
    if (typeof id === 'string' && s.index.worlds.some((x) => x.id === id)) return id
  } catch { /* reported by parseEnvelope */ }
  return s.index.active
}

/** Time travel, snapshots and worlds. A refusal is reported like any failed command, so the rest of the submission still counts. */
function runnerCommand(s: Session, o: OpenWorld, c: GodCommand, seconds: number, run: RunRecord, touched: Map<string, OpenWorld>): ActionResult & { about?: { id: string; tick: number } } {
  const text = (name: string): string => String(c.params[name] ?? '').trim()
  /** World named by the command, or the addressed one. */
  const target = (): string => text('world') || o.id
  /** `about` is the world it was done to; when that is not the addressed one, its log gets the line as well. */
  const done = (result: string, about?: { id: string; tick: number }): ReturnType<typeof runnerCommand> => ({ ok: true, text: result, ...(about && { about }) })
  try {
    switch (c.kind) {
      case 'advance_years': {
        const due = Math.round(Number(c.params['years']) * TICKS_PER_YEAR)
        const planned = Math.min(due, o.w.config.maxYearsPerRun * TICKS_PER_YEAR)
        owe(o, due)
        const ran = advanceWorld(s, o, planned, seconds, run)
        shiftClock(o, ran)
        if (ran > 0) autoSnapshot(s, o)
        const text = advanced(o, ran, due)
        if (ran < due) { run.status = 'partial'; s.problems.push(text) }
        return done(text)
      }
      case 'save_snapshot': {
        const info = takeSnapshot(s, o, 'named', text('label') || `Year ${count(yearOf(o.w.tick))}`)
        return done(`Saved "${info.label}" at year ${count(yearOf(info.tick))}`)
      }
      case 'delete_snapshot': {
        const info = findSnapshot(o, text('snapshot'), true)
        s.tx.remove(`${o.dir}/${info.file}`)
        o.manifest.snapshots = o.manifest.snapshots.filter((x) => x !== info)
        return done(`Deleted "${info.label}" from year ${count(yearOf(info.tick))}`)
      }
      case 'restore_snapshot': {
        const result = restoreSnapshot(s, o, findSnapshot(o, text('snapshot')))
        run.toTick = o.w.tick
        return result
      }
      case 'create_world': {
        const scratch: RunRecord = { ...run }
        const gridLevel = PLANET_SIZES[text('size') || 'full']
        const made = createWorldIn(s, { name: text('name'), seed: text('seed') || randomSeed(), ...(gridLevel && { config: { gridLevel } }), activate: c.params['activate'] === true }, scratch)
        touched.set(made.id, made)
        return done(`Created ${made.w.meta.name} (${made.id}) from seed "${made.w.meta.seed}" with ${count(made.w.people.count)} people${s.index.active === made.id ? '. It is now the active world' : '. Time passes there once it is made active'}`, { id: made.id, tick: made.w.tick })
      }
      case 'duplicate_world': {
        const source = target() === o.id ? o : openWorld(s, target())
        const copy = duplicateWorldIn(s, source, text('name') || `${source.w.meta.name} copy`)
        touched.set(copy.id, copy)
        return done(`Copied ${source.w.meta.name} at year ${count(yearOf(source.w.tick))} to ${copy.w.meta.name} (${copy.id})`, { id: copy.id, tick: copy.w.tick })
      }
      case 'set_active_world': {
        const id = target(), { tick } = indexEntry(s, id)
        const made = touched.get(id) ?? (id === o.id ? o : undefined)
        if (!made) return done(activateWorld(s, id), { id, tick })
        // Not saved yet or about to be saved again: the open copy is the one to change.
        s.index.active = id
        indexEntry(s, id).archived = false
        made.manifest.clockAt = s.now.toISOString()
        return done(`${made.w.meta.name} is now the active world`, { id, tick: made.w.tick })
      }
      case 'archive_world': {
        const entry = indexEntry(s, target())
        if (c.params['archived'] === false) {
          entry.archived = false
          return done(`${entry.name} is no longer archived. Time passes there once it is made active`, entry)
        }
        if (entry.id === s.index.active) throw new RefusedError(`${entry.name} is the active world. Make another world active first`)
        entry.archived = true
        return done(`${entry.name} is archived. Its data stays, and it can be made active again`, entry)
      }
      case 'rename_world': {
        const id = target(), name = text('name')
        const world = id === o.id ? o : touched.get(id) ?? openWorld(s, id)
        const old = world.w.meta.name
        world.w.meta.name = name
        world.packed = null
        indexEntry(s, id).name = name
        touched.set(id, world)
        return done(`${old} is now called ${name}`, { id, tick: world.w.tick })
      }
      default: return { ok: false, text: `This runner does not know the command "${c.kind}"` }
    }
  } catch (e) {
    if (e instanceof RefusedError) return { ok: false, text: e.message }
    throw e
  }
}

export const randomSeed = (): string => randomBytes(8).toString('hex')
