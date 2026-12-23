/**
 * Reads published data from `./data/` and browser storage, and keeps the store and the page address in step with it.
 * The published world is only ever replaced by a newer published one; private copies live in the worker.
 */
import { TICKS_PER_YEAR } from '../../sim/constants.ts'
import type { HistoricalEvent, PersonRecord, World } from '../../sim/types.ts'
import { openBundle } from '../../sim/persist/bundle.ts'
import { decodeWorld } from '../../sim/persist/codec.ts'
import { gunzip } from '../../sim/persist/compress.ts'
import type { InterventionLine, RunRecord, SnapshotInfo, WorldIndex, WorldManifest } from '../../sim/persist/layout.ts'
import { openSandbox, stopSandbox } from '../worker/client.ts'
import { childrenOf, findDead, loadNewest, loadPeriod, periodCoverage, readAbandoned, showHistory } from './archive.ts'
import { createLru, errorText, megabytes, reasonText } from './blocks.ts'
import { listRecords, readSave, removeSave } from './idb.ts'
import type { LocalSave, SaveOrigin } from './idb.ts'
import { recallFollow } from './follow.ts'
import { formatHash, parseHash } from './link.ts'
import type { Link } from './link.ts'
import { createLocalArchive } from './localArchive.ts'
import { BROKEN, fetchBytes, fetchJson, isGzip, matchesSha256, MissingFile, unpackFile } from './net.ts'
import { autosaver, newId } from './saves.ts'
import { actions, getState, setState, subscribe } from './store.ts'
import type { Selection } from './store.ts'
import { leave, unsaved } from './unsaved.ts'

export type { LocalSave } from './idb.ts'
export { abandoned } from './autosave.ts'
export { exportBundle, saveLocal } from './saves.ts'
export type { WorldFile } from './saves.ts'

const POLL_MS = 5 * 60_000
/** Newest event blocks fetched together with a world. */
const FIRST_BLOCKS = 2
/** Largest world file this page opens. */
export const MAX_FILE = 256e6
const MAX_UNPACKED = 1e9

// ───────────────────────── reading published files
interface Live { manifest: WorldManifest; world: World; highlights: HistoricalEvent[]; runs: RunRecord[]; /** Said once it is shown; '' when all went well. */ note: string; /** The newest state was damaged and this is an earlier one. */ fallback: boolean }
/** The newest published state loaded so far, kept while something else is on screen. */
let live: Live | null = null
/** Rises with every request to show another world, so an overtaken one ends quietly. */
let turn = 0
const snapshots = createLru<string, World>(3)

type Say = (text: string) => void
const breathe = (): Promise<void> => new Promise((done) => setTimeout(done, 16))
/** A tag that is new on every request: index and manifest must never come from a cache. */
const fresh = (): string => Date.now().toString(36)

/** Null when nothing has been published at this address. */
async function readIndex(): Promise<WorldIndex | null> {
  try {
    const index = await fetchJson<WorldIndex>('index.json', fresh())
    if (!Array.isArray(index?.worlds)) throw new Error('The list of worlds is malformed')
    return index.worlds.length > 0 ? index : null
  } catch (e) {
    if (e instanceof MissingFile) return null
    throw e
  }
}
const readManifest = (worldId: string): Promise<WorldManifest> => fetchJson<WorldManifest>(`worlds/${worldId}/manifest.json`, fresh())

async function readWorld(worldId: string, file: { file: string; bytes: number; sha256: string }, version: string | number, say: Say): Promise<World> {
  say(`Downloading the world, ${megabytes(file.bytes)}`)
  const packed = await fetchBytes(`worlds/${worldId}/${file.file}`, { version, onProgress: (n) => say(`Downloading the world, ${megabytes(Math.min(n, file.bytes))} of ${megabytes(file.bytes)}`) })
  say('Checking the download')
  // Some servers unpack .gz files on the way; then only the checksum inside the world can speak for it.
  if (isGzip(packed) && !(await matchesSha256(packed, file.sha256))) throw new Error('The downloaded world does not match its published checksum')
  say('Unpacking the world')
  const bytes = await gunzip(packed)
  say('Reading the world')
  await breathe()
  return decodeWorld(bytes)
}

/** Snapshots tried when the newest state is damaged. Each one is a download of its own. */
const FALLBACKS = 4
/** Snapshots on the way to the present state, newest first. */
const fallbacks = (m: WorldManifest): SnapshotInfo[] => m.snapshots.filter((s) => !s.past && s.tick <= m.tick).sort((a, b) => b.tick - a.tick || b.savedAt.localeCompare(a.savedAt))
/** Reads one published world. A publication that lands in between is retried once, then the newest readable snapshot is used. */
async function readLive(worldId: string, say: Say): Promise<Live> {
  let manifest = await readManifest(worldId)
  const notes: string[] = []
  const newest = async (): Promise<World> => {
    try { return await readWorld(worldId, manifest.current, manifest.sequence, say) } catch (first) {
      const again = await readManifest(worldId)
      if (again.sequence === manifest.sequence) throw first
      manifest = again
      return readWorld(worldId, manifest.current, manifest.sequence, say)
    }
  }
  let fallback = false
  const world = await newest().catch(async (reason: unknown) => {
    for (const s of fallbacks(manifest).slice(0, FALLBACKS)) {
      try {
        const older = await readWorld(worldId, s, s.sha256.slice(0, 16), say)
        fallback = true
        notes.push(`The newest published state, from year ${yearOf(manifest.tick)}, could not be read, so this is a snapshot from year ${yearOf(s.tick)}. ${reasonText(reason)}`)
        return older
      } catch { /* the first reason is the one to report */ }
    }
    throw reason
  })
  // The world is complete without these; a failure costs only depth of history, never the view.
  const extra = <T>(file: string, what: string): Promise<T[]> => fetchJson<T[]>(`worlds/${worldId}/${file}`, manifest.sequence).catch((e: unknown) => { notes.push(`${what} could not be read. ${reasonText(e)}`); return [] })
  const [highlights, runs] = await Promise.all([extra<HistoricalEvent>('highlights.json.gz', 'The list of the most important events'), extra<RunRecord>('runs.json', 'The run log')])
  return { manifest, world, highlights, runs, note: notes.join(' '), fallback }
}
const yearOf = (tick: number): string => Math.floor(tick / TICKS_PER_YEAR).toLocaleString('en')

function showLive(next: Live, restored = false): void {
  live = next
  showHistory(next.world, { published: next, local: null, endId: next.world.history.nextEventId }, restored)
  if (getState().world?.meta.id !== next.world.meta.id) setState({ selection: null, follow: null })
  setState({ manifest: next.manifest, runs: next.runs, replayOf: null, statusText: next.note, follow: recallFollow(next.world) })
  actions.setWorld(next.world, 'live')
}
/** Older history follows after the world is already on screen. */
const deepen = (): Promise<void> => loadNewest(FIRST_BLOCKS).catch((e: unknown) => setState({ statusText: `Part of the history could not be loaded. ${errorText(e)}` }))

/**
 * Loads index, manifest, current world, highlights and the newest event blocks into the store. Sets status 'empty' when
 * nothing is published. Resolves false when the visitor keeps the private world that is open, as every call here that would replace one.
 */
export async function loadLive(worldId?: string): Promise<boolean> {
  watch()
  const what = 'Opening the shared world'
  const pass = await leave(what)
  if (pass === null) return false
  const mine = ++turn
  const say: Say = (statusText) => { if (mine === turn) setState({ status: 'loading', statusText }) }
  say('Looking for published worlds')
  try {
    const index = await readIndex()
    if (mine !== turn) return true
    setState({ index })
    if (!index) {
      if (worldId) throw new Error(`No world named ${worldId} is published here`)
      setState({ status: getState().world ? 'ready' : 'empty', statusText: 'Nothing has been published at this address so far.' })
      return true
    }
    const listed = (id: string | undefined): string | undefined => index.worlds.find((w) => w.id === id)?.id
    if (worldId && !listed(worldId)) throw new Error(`No world named ${worldId} is published here`)
    const next = await readLive(worldId ?? listed(arrival?.world) ?? listed(index.active) ?? index.worlds[0]!.id, say)
    if (!(await mayReplace(what, pass, mine))) return false
    if (mine !== turn) return true
    stopSandbox()
    showLive(next)
    const link = arrival
    arrival = null
    // A link to another world than the one that opened would point at strangers.
    if (link && (!link.world || link.world === next.manifest.worldId)) await visit(link)
    if (getState().mode === 'live') await deepen()
  } catch (e) {
    if (mine === turn) setState({ status: 'error', statusText: errorText(e) })
  }
  return true
}
/** Asks again when a private world was begun or changed while another world was loading. False = the visitor stays with it. */
async function mayReplace(what: string, pass: number, mine: number): Promise<boolean> {
  if ((await leave(what, pass)) !== null) return true
  if (mine === turn) setState({ status: 'ready', statusText: '' })
  return false
}

let checking: Promise<boolean> | null = null
/** Re-checks the manifest; reloads when a newer sequence was published. Resolves true when there was news. */
export function refreshLive(): Promise<boolean> {
  checking ??= check().catch((e: unknown) => {
    if (getState().status === 'ready') setState({ statusText: `The last check for news failed. ${errorText(e)}` })
    return false
  }).finally(() => { checking = null })
  return checking
}
async function check(): Promise<boolean> {
  const at = live
  if (getState().status === 'loading') return false
  const index = await readIndex()
  if (!at) {
    if (!index || getState().mode !== 'live' || getState().status === 'loading') return false
    await loadLive()
    return live !== null
  }
  if (index) setState({ index })
  const id = at.manifest.worldId
  const latest = await readManifest(id)
  if (live !== at || latest.sequence === at.manifest.sequence) return false
  if (getState().mode !== 'live') {
    // Someone watching the past or a private copy only learns that the shared world has moved on.
    const news = latest.sequence !== getState().manifest?.sequence
    if (news) setState({ manifest: latest, runs: await fetchJson<RunRecord[]>(`worlds/${id}/runs.json`, latest.sequence).catch(() => getState().runs) })
    return news
  }
  const mine = turn
  const next = await readLive(id, () => {})
  if (live !== at) return false
  // What is on screen is newer than anything that could be read.
  if (next.fallback && next.world.tick <= at.world.tick) throw new Error(next.note)
  if (mine !== turn || getState().mode !== 'live') { live = next; setState({ manifest: next.manifest, runs: next.runs }); return true }
  showLive(next, next.runs.some((r) => r.trigger === 'restore' && r.finishedAt > at.manifest.lastSuccessAt))
  await deepen()
  return true
}

const readSnapshot = (worldId: string, info: SnapshotInfo, say: Say): Promise<World> => readWorld(worldId, info, info.sha256.slice(0, 16), say)
/** Reads a snapshot before its turn, so that a replay need not wait for it. A failure is left for openSnapshot to report. */
export async function prepareSnapshot(info: SnapshotInfo): Promise<void> {
  const { manifest } = getState()
  if (!manifest || snapshots.has(info.sha256)) return
  try { snapshots.set(info.sha256, await readSnapshot(manifest.worldId, info, () => {})) } catch { /* openSnapshot tries again and says why */ }
}
/** Shows a historical snapshot in replay mode. The live world is untouched. */
export async function openSnapshot(info: SnapshotInfo): Promise<boolean> {
  const { manifest } = getState()
  if (!manifest) throw new Error('No published world is open')
  const what = `Opening the snapshot of year ${yearOf(info.tick)}`
  const pass = await leave(what)
  if (pass === null) return false
  const mine = ++turn
  try {
    const world = snapshots.get(info.sha256) ?? await readSnapshot(manifest.worldId, info, (statusText) => { if (mine === turn) setState({ status: 'loading', statusText }) })
    snapshots.set(info.sha256, world)
    const past = info.past && await readAbandoned(manifest, info.past, world)
    if (!(await mayReplace(what, pass, mine))) return false
    if (mine !== turn) return true
    stopSandbox()
    showHistory(world, { published: { manifest, highlights: live?.highlights ?? [] }, local: past?.local ?? null, endId: info.past?.fromEventId ?? world.history.nextEventId })
    if (getState().world?.meta.id !== world.meta.id) setState({ selection: null, follow: null })
    setState({ replayOf: info, statusText: past?.note ?? '' })
    actions.setWorld(world, 'replay')
  } catch (e) {
    if (mine === turn) setState({ status: getState().world ? 'ready' : 'error', statusText: errorText(e) })
    throw e
  }
  await deepen()
  return true
}
/** Returns from replay or sandbox to the published world. */
export async function returnToLive(): Promise<boolean> {
  if ((await leave('Returning to the shared world')) === null) return false
  stopSandbox()
  if (!live) {
    // Only a private world was open here.
    setState({ world: null, mode: 'live', replayOf: null, selection: null, follow: null, events: [] })
    return loadLive()
  }
  turn++
  const behind = getState().manifest?.sequence !== live.manifest.sequence
  showLive(live)
  await deepen()
  if (behind) await refreshLive()
  return true
}

// ───────────────────────── history
/**
 * Events of a tick range, loaded on demand and added to the store. Rejects when the range holds more than fits in
 * memory; the newest part is in the store then and eventCoverage tells how much.
 */
export const loadEvents = (fromTick: number, toTick: number): Promise<HistoricalEvent[]> => loadPeriod(fromTick, toTick)
/** How many of the files that can hold events of a tick range are in memory. Equal numbers mean the range is complete. */
export const eventCoverage = (fromTick: number, toTick: number): { loaded: number; needed: number } => periodCoverage(fromTick, toTick)
/** A dead person's permanent record, or null. */
export const findPerson = (id: number): Promise<PersonRecord | null> => findDead(id)
/** The newest published state read so far, also while a snapshot or a private copy of it is on screen. */
export const publishedWorld = (): World | null => live?.world ?? null
/** The permanent log of what the owner did to the published world, oldest first, and when the state it is read with was saved. Unlike the world itself it keeps what a return to a snapshot undid. */
export async function loadOwnerLog(): Promise<{ world: World; lines: InterventionLine[]; savedAt: string }> {
  if (!live) throw new Error('No published world is open')
  const { world, manifest } = live
  const text = await fetchBytes(`worlds/${manifest.worldId}/interventions.jsonl`, { version: manifest.sequence }).then((b) => new TextDecoder().decode(b), (e: unknown) => {
    if (e instanceof MissingFile) return '' // written with the first intervention
    throw e
  })
  return { world, lines: text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as InterventionLine), savedAt: manifest.lastSuccessAt }
}
/** Children of a person among living and dead (searches loaded and needed blocks). */
export const findChildren = (id: number): Promise<number[]> => childrenOf(id)

// ───────────────────────── browser saves and files
export const listSaves = (): Promise<LocalSave[]> => listRecords()
/** Opens a save as a private copy. Its checksum proves that it is what this browser stored, so it is not judged again. */
export async function loadSave(key: string): Promise<boolean> {
  const what = 'Loading a save'
  const pass = await leave(what)
  if (pass === null) return false
  const { info, data } = await readSave(key)
  const { world, events, people } = await openBundle(data)
  return openPrivate(what, pass, world, events, people, info.origin, info.auto ? key : '')
}
export const deleteSave = (key: string): Promise<void> => removeSave(key)

/** Opens a bundle or .aeon.gz as a sandbox after full validation. */
export async function importBundle(file: File): Promise<boolean> {
  if (file.size === 0) throw new Error('This file is empty')
  if (file.size > MAX_FILE) throw new Error(`This file is too large: ${megabytes(file.size)}, the limit is ${megabytes(MAX_FILE)}`)
  const { world, events, people, problems } = await openBundle(await unpackFile(file, MAX_UNPACKED))
  const broken = problems.filter((p) => BROKEN.test(p))
  if (broken.length > 0) throw new Error(`This world contradicts itself and was not opened. ${broken.slice(0, 3).join(' ')}${broken.length > 3 ? ` There are ${broken.length - 3} more problems like these.` : ''}`)
  Object.assign(world.meta, { parentWorldId: world.meta.id, id: newId('import') })
  if (!(await openPrivate('Opening a file', 0, world, events, people, null))) return false
  if (problems.length > 0) setState({ statusText: `The file is open. Its check found small inconsistencies: ${problems.slice(0, 3).join(' ')}` })
  return true
}
async function openPrivate(what: string, pass: number, world: World, events: HistoricalEvent[], people: PersonRecord[], origin: SaveOrigin | null, autosave = ''): Promise<boolean> {
  const mine = ++turn
  const local = createLocalArchive()
  // A copy of the shared world can still read the shared past, provided that past has not been rewritten since.
  const past = origin && (live?.manifest.worldId === origin.worldId ? live : await readPast(origin.worldId))
  const known = new Map(past?.highlights.map((e) => [e.id, e]))
  const joined = !!past && events.every((e) => e.id >= origin!.endId || !known.has(e.id) || known.get(e.id)!.title === e.title)
  const endId = joined ? origin!.endId : 1
  local.add(events.filter((e) => e.id >= endId), people.filter((p) => p.deathEvent >= endId).sort((a, b) => a.deathEvent - b.deathEvent))
  if (!(await mayReplace(what, pass, mine))) return false
  await openSandbox(world, { published: joined ? past : null, local, endId }, autosave)
  if (mine === turn) await deepen()
  if (mine === turn && origin && !joined) setState({ statusText: 'The published past of this copy could not be read or has changed since, so only the history stored with the save is shown.' })
  return true
}
/** The past of a published world that is not the one loaded here, or null. */
const readPast = async (id: string): Promise<{ manifest: WorldManifest; highlights: HistoricalEvent[] } | null> => {
  try { return { manifest: await readManifest(id), highlights: await fetchJson(`worlds/${id}/highlights.json.gz`, fresh()) } } catch { return null }
}

// ───────────────────────── the page address
/** The link the visitor arrived with, until the first world is open. */
let arrival: Link | null = null

function exists(w: World, s: Selection): boolean {
  switch (s.kind) {
    case 'person': return s.id < w.people.nextId
    case 'event': return s.id < w.history.nextEventId
    case 'cell': return s.id < w.planet.grid.count
    case 'settlement': return w.settlements.has(s.id)
    case 'civ': return w.civs.has(s.id)
    case 'species': return w.species.has(s.id)
    case 'religion': return w.religions.has(s.id)
    case 'language': return w.languages.has(s.id)
    case 'culture': return w.cultures.has(s.id)
    case 'war': return w.wars.has(s.id)
    case 'disease': return w.diseases.has(s.id)
    case 'ideology': return w.ideologies.has(s.id)
  }
}
/** Goes where a link points inside the open world. Targets this world does not have are left out. */
async function visit(link: Link): Promise<void> {
  if (link.view) actions.open(link.view)
  const snapshot = link.tick === undefined ? undefined : getState().manifest?.snapshots.find((s) => s.tick === link.tick)
  if (snapshot && !(await openSnapshot(snapshot))) return
  const { world } = getState()
  if (!world) return
  if (link.selection && exists(world, link.selection)) actions.select(link.selection)
  if (link.cell !== undefined && link.cell < world.planet.grid.count) actions.flyTo(link.cell)
}
/** A private copy has no address of its own, so its people and places are never written into a link. */
function currentLink(): Link {
  const { mode, view, world, selection, camera, replayOf } = getState()
  if (mode === 'sandbox') return { view, ...(live && { world: live.manifest.worldId }) }
  return {
    view, ...(world && { world: world.meta.id }), ...(selection && { selection }), ...(camera.level === 'surface' && { cell: camera.cell }),
    ...(replayOf && { tick: replayOf.tick }),
  }
}

let watching = false
/** Starts the regular checks for news and the link between store and address. Runs once per page. */
function watch(): void {
  if (watching) return
  watching = true
  arrival = parseHash(location.hash)
  if (arrival.view) actions.open(arrival.view)

  let checkedAt = Date.now()
  const news = (): void => { checkedAt = Date.now(); void refreshLive() }
  setInterval(() => { if (!document.hidden) news() }, POLL_MS)
  const back = (): void => { if (!document.hidden && Date.now() - checkedAt > 30_000) news() }
  addEventListener('focus', back)
  // A closed page cannot be asked again: the browser asks for us, and what there is gets written when the page is hidden.
  addEventListener('beforeunload', (e) => { if (unsaved()) e.preventDefault() })
  document.addEventListener('visibilitychange', () => { if (document.hidden) void autosaver.flush() })
  document.addEventListener('visibilitychange', back)

  // Browsers limit how often the address may change, so a burst of changes is written once.
  let timer: ReturnType<typeof setTimeout> | undefined
  subscribe(() => {
    timer ??= setTimeout(() => {
      timer = undefined
      if (arrival || !getState().world) return
      const hash = formatHash(currentLink())
      if (hash !== location.hash) history.replaceState(history.state, '', hash || location.pathname + location.search)
    }, 400)
  })
  // Fires for pasted links and history steps, not for replaceState.
  addEventListener('hashchange', () => {
    const link = parseHash(location.hash)
    if (Object.keys(link).length === 0) return
    const go = async (): Promise<void> => {
      if (link.world && link.world !== live?.manifest.worldId) { if (!(await loadLive(link.world))) return }
      else if (link.world && getState().mode !== 'live' && !(await returnToLive())) return
      await visit(link)
    }
    void go().catch((e: unknown) => setState({ statusText: errorText(e) }))
  })
}
