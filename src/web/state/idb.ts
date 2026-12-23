/** Saved worlds in this browser (IndexedDB): a small record for the list, the packed world beside it. */
export interface LocalSave { /** Written by the page itself while an unsaved private world was open. */ auto?: boolean; key: string; name: string; worldName: string; seed: string; tick: number; population: number; bytes: number; savedAt: string }
/** Where a private copy left the published history: everything before `endId` can still be read from the site. */
export interface SaveOrigin { worldId: string; endId: number }
export interface SaveRecord extends LocalSave { origin: SaveOrigin | null }

const INFO = 'saves'
const DATA = 'worlds'
let opened: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') throw new Error('This browser offers no storage for saves')
    const req = indexedDB.open('aeon', 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(INFO, { keyPath: 'key' })
      req.result.createObjectStore(DATA)
    }
    req.onsuccess = () => {
      const db = req.result
      // Another tab may upgrade or the browser may drop the connection: reopen on next use.
      db.onversionchange = () => { db.close(); opened = null }
      db.onclose = () => { opened = null }
      resolve(db)
    }
    req.onerror = () => reject(new Error(`This browser refused to open its storage (${req.error?.message ?? 'no reason given'})`))
  }).catch((e: unknown) => { opened = null; throw e })
  return opened
}

/** Runs one transaction and resolves after it is durably committed. */
async function transact<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | null): Promise<T | undefined> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction([INFO, DATA], mode)
    const req = work(tx)
    tx.oncomplete = () => resolve(req?.result)
    tx.onabort = () => reject(tx.error?.name === 'QuotaExceededError' ? new Error('This browser has no room left for the save. Delete an older one or download the world instead.') : (tx.error ?? new Error('The save was interrupted')))
  })
}

export const listRecords = async (): Promise<SaveRecord[]> =>
  ((await transact<SaveRecord[]>('readonly', (tx) => tx.objectStore(INFO).getAll())) ?? []).sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1))
export async function writeSave(info: SaveRecord, data: Uint8Array): Promise<void> {
  await transact('readwrite', (tx) => { tx.objectStore(INFO).put(info); tx.objectStore(DATA).put(data, info.key); return null })
}
export async function readSave(key: string): Promise<{ info: SaveRecord; data: Uint8Array }> {
  const info = await transact<SaveRecord | undefined>('readonly', (tx) => tx.objectStore(INFO).get(key))
  const data = await transact<Uint8Array | undefined>('readonly', (tx) => tx.objectStore(DATA).get(key))
  if (!info || !data) throw new Error('This save no longer exists')
  return { info, data }
}
export async function removeSave(key: string): Promise<void> {
  await transact('readwrite', (tx) => { tx.objectStore(INFO).delete(key); tx.objectStore(DATA).delete(key); return null })
}
