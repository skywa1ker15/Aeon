import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** gzip whose header carries no time and no platform, so equal content always gives equal files (and no new git blob). */
export function pack(bytes: Uint8Array): Buffer {
  const out = gzipSync(bytes)
  out.fill(0, 4, 8)
  out[9] = 255
  return out
}
export const unpack = (bytes: Uint8Array): Buffer => gunzipSync(bytes)
export const packJson = (value: unknown): Buffer => pack(Buffer.from(JSON.stringify(value)))
export const unpackJson = <T>(bytes: Uint8Array): T => JSON.parse(unpack(bytes).toString('utf8')) as T
export const plainJson = (value: unknown): Buffer => Buffer.from(JSON.stringify(value) + '\n')
export const prettyJson = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 1) + '\n')

const STAGING = '.staging'
const JOURNAL = 'journal.json'
interface Journal { files: { path: string; sha256: string }[]; removes: string[] }

export function writeDurable(file: string, bytes: Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const fd = fs.openSync(file, 'w')
  try { fs.writeSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
/** Replaces one small file in a single step. */
export function replaceFile(file: string, bytes: Uint8Array): void {
  writeDurable(`${file}.new`, bytes)
  fs.renameSync(`${file}.new`, file)
}
const readIfThere = (file: string): Buffer | null => {
  try { return fs.readFileSync(file) } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}
/** Every file below `dir` as a path relative to it, with its size, in name order. Dot entries (lock, staging, git) are not data. */
export function walk(dir: string, prefix = ''): { path: string; bytes: number }[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => !d.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((d) => {
    const rel = prefix + d.name
    return d.isDirectory() ? walk(path.join(dir, d.name), `${rel}/`) : [{ path: rel, bytes: fs.statSync(path.join(dir, d.name)).size }]
  })
}

/**
 * All changes of one command, seen through an overlay: reads return staged content first, nothing on disk changes
 * until `commit`. The commit stages every file, checks it by reading it back, writes a journal, and only then renames
 * the files into place in order. A crash before the journal leaves the old state; a crash after it is completed by
 * `recoverStaging` on the next start.
 */
export class Transaction {
  readonly root: string
  /** Called with a history file that cannot be read. It keeps the evidence and returns what may stand in for the content. While it is not set, such a file is an error. */
  onDamage: ((rel: string, bytes: Buffer, reason: string) => unknown[]) | null = null
  private staged = new Map<string, Buffer>()
  private removed = new Set<string>()
  /** Sizes on disk, read once: nothing there changes before the commit. */
  private onDisk: Map<string, number> | null = null

  constructor(root: string) { this.root = root }

  read(rel: string): Buffer | null {
    if (this.removed.has(rel)) return null
    return this.staged.get(rel) ?? readIfThere(path.join(this.root, rel))
  }
  exists(rel: string): boolean {
    return !this.removed.has(rel) && (this.staged.has(rel) || fs.existsSync(path.join(this.root, rel)))
  }
  write(rel: string, bytes: Buffer): void {
    this.removed.delete(rel)
    this.staged.set(rel, bytes)
  }
  remove(rel: string): void {
    this.staged.delete(rel)
    if (fs.existsSync(path.join(this.root, rel))) this.removed.add(rel)
  }
  private disk(): Map<string, number> {
    this.onDisk ??= new Map(walk(this.root).map((f) => [f.path, f.bytes]))
    return this.onDisk
  }
  /** Data files whose path starts with `prefix`, in name order, as they will be after the commit. */
  list(prefix: string): string[] {
    return [...new Set([...this.disk().keys(), ...this.staged.keys()])].filter((f) => f.startsWith(prefix) && !this.removed.has(f)).sort()
  }
  /** Size of all data files together as it will be after the commit. */
  totalBytes(): number {
    let sum = this.stagedBytes()
    for (const [rel, bytes] of this.disk()) if (!this.removed.has(rel) && !this.staged.has(rel)) sum += bytes
    return sum
  }
  stagedBytes(): number {
    let sum = 0
    for (const bytes of this.staged.values()) sum += bytes.length
    return sum
  }
  /** `last` is renamed after everything else: its appearance is what publishes the new state. */
  commit(last: string, check?: (read: (rel: string) => Buffer) => void): void {
    const dir = path.join(this.root, STAGING)
    fs.rmSync(dir, { recursive: true, force: true })
    const order = [...this.staged.keys()].filter((f) => f !== last)
    if (this.staged.has(last)) order.push(last)
    const files = order.map((rel) => ({ path: rel, sha256: sha256(this.staged.get(rel)!) }))
    for (const f of files) writeDurable(path.join(dir, f.path), this.staged.get(f.path)!)
    const readBack = (rel: string): Buffer => fs.readFileSync(path.join(dir, rel))
    for (const f of files) {
      if (sha256(readBack(f.path)) !== f.sha256) throw new Error(`Staged file ${f.path} does not read back as written; the saved state was left alone`)
    }
    check?.(readBack)
    const journal: Journal = { files, removes: [...this.removed] }
    replaceFile(path.join(dir, JOURNAL), plainJson(journal))
    applyJournal(this.root, journal)
    this.staged.clear()
    this.removed.clear()
    this.onDisk = null
  }
}

function applyJournal(root: string, journal: Journal): void {
  const dir = path.join(root, STAGING)
  for (const f of journal.files) {
    const from = path.join(dir, f.path), to = path.join(root, f.path)
    if (!fs.existsSync(from)) continue // already moved before an interruption
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.renameSync(from, to)
  }
  for (const rel of journal.removes) fs.rmSync(path.join(root, rel), { force: true })
  fs.rmSync(dir, { recursive: true, force: true })
}

/** Finishes a commit that was interrupted after its journal was written, or clears an unfinished staging area. */
export function recoverStaging(root: string): string | null {
  const dir = path.join(root, STAGING)
  if (!fs.existsSync(dir)) return null
  let journal: Journal | null = null
  try { journal = JSON.parse(fs.readFileSync(path.join(dir, JOURNAL), 'utf8')) as Journal } catch { /* no journal: the save never completed */ }
  if (journal) {
    const intact = journal.files.every((f) => {
      const bytes = readIfThere(path.join(dir, f.path)) ?? readIfThere(path.join(root, f.path))
      return bytes !== null && sha256(bytes) === f.sha256
    })
    if (intact) {
      applyJournal(root, journal)
      return `An earlier run was interrupted while saving; its ${journal.files.length} checked files were moved into place`
    }
  }
  fs.rmSync(dir, { recursive: true, force: true })
  return 'An earlier run was interrupted before it finished saving; its partial files were discarded'
}
