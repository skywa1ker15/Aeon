/** Storing worlds: saves in this browser, named or automatic, and files. Opening them again is the data client's part. */
import { packBundle } from '../../sim/persist/bundle.ts'
import type { World } from '../../sim/types.ts'
import { currentHistory, historyForExport, wholeHistory } from './archive.ts'
import { claimKey, createAutosaver } from './autosave.ts'
import { errorText } from './blocks.ts'
import { removeSave, writeSave } from './idb.ts'
import type { SaveRecord } from './idb.ts'
import { getState, setState } from './store.ts'
import { keep, privateWorld } from './unsaved.ts'

export const newId = (kind: string): string => `${kind}-${Date.now().toString(36)}${crypto.getRandomValues(new Uint16Array(1))[0]!.toString(36)}`
const openWorld = (): World => {
  const { world } = getState()
  if (!world) throw new Error('No world is open')
  return world
}

/** Stores the open world with the history held here. What the site has published of its past is only referred to. */
async function store(key: string, name: string, auto: boolean): Promise<World> {
  const world = openWorld()
  const { published, endId } = currentHistory()
  const history = await historyForExport(world)
  const bytes = await packBundle({ world, ...history, exportedAt: new Date().toISOString() })
  const info: SaveRecord = {
    key, name: name.trim() || world.meta.name, worldName: world.meta.name, seed: world.meta.seed, tick: world.tick, population: world.people.count,
    bytes: bytes.length, savedAt: new Date().toISOString(), origin: published && { worldId: published.manifest.worldId, endId }, ...(auto && { auto }),
  }
  await writeSave(info, bytes)
  return world
}

let told = false
export const autosaver = createAutosaver({
  write: (key) => store(key, 'Automatic save', true),
  remove: removeSave,
  newKey: () => newId('auto'),
  claim: claimKey,
  failed: (e) => {
    console.warn('Automatic save', e)
    if (!told) setState({ statusText: `Your private world is not being saved automatically. ${errorText(e)}` })
    told = true
  },
})

export async function saveLocal(name: string): Promise<void> {
  const { session } = privateWorld()
  const world = await store(newId('save'), name, false)
  if (privateWorld().session !== session) return
  keep(world)
  // While it runs on, the next automatic save covers what happened since.
  await autosaver.drop()
}

export interface WorldFile {
  blob: Blob
  world: World
  events: number
  people: number
  /** Parts of the history that are not in the file: those that could not be read, those that did not fit, and those the shared world itself has lost. */
  failed: string[]
  omitted: string[]
  lost: string[]
}
/** The open world as a .aeon.gz bundle with its complete history. Files of the past that this page has not loaded yet are fetched first. */
export async function exportBundle(say: (text: string) => void): Promise<WorldFile> {
  const world = openWorld()
  const { events, people, failed, omitted, lost } = await wholeHistory(world, say)
  say(`Packing ${events.length.toLocaleString('en')} events and ${people.length.toLocaleString('en')} records of the dead`)
  const bytes = await packBundle({ world, events, people, exportedAt: new Date().toISOString() })
  return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/gzip' }), world, events: events.length, people: people.length, failed, omitted, lost }
}
