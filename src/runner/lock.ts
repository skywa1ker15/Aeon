import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

interface LockInfo { pid: number; host: string; startedAt: string; command: string }
const LOCK = '.lock'
/** A lock from another machine cannot be checked, so it counts as abandoned after longer than any run may last there. */
const STALE_MS = 2 * 3600_000
/** A process that still runs here keeps its lock for a day; after that its number has most likely been reused. */
const LOCAL_STALE_MS = 24 * 3600_000

export class LockedError extends Error {}

const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** Takes the exclusive lock of a data directory. Returns how to release it and, when a dead lock was replaced, a note about it. */
export function acquireLock(root: string, command: string, now: Date): { release: () => void; note: string | null } {
  fs.mkdirSync(root, { recursive: true })
  const file = path.join(root, LOCK)
  const mine: LockInfo = { pid: process.pid, host: os.hostname(), startedAt: now.toISOString(), command }
  let note: string | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(mine), { flag: 'wx' })
      return { release: () => fs.rmSync(file, { force: true }), note }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
    let held: LockInfo | null = null
    try { held = JSON.parse(fs.readFileSync(file, 'utf8')) as LockInfo } catch { /* half-written or just released: judged by age below */ }
    const since = held ? Date.parse(held.startedAt) : (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0)
    const local = held?.host === mine.host
    const dead = local && !running(held!.pid)
    if (!dead && now.getTime() - since < (local ? LOCAL_STALE_MS : STALE_MS)) {
      throw new LockedError(`Another process is working on this data (${held ? `${held.command}, pid ${held.pid} on ${held.host}, since ${held.startedAt}` : 'unreadable lock file'})`)
    }
    // Renaming first makes sure only one of two waiting processes removes the old lock.
    const grave = `${file}.${process.pid}`
    try { fs.renameSync(file, grave) } catch { continue }
    fs.rmSync(grave, { force: true })
    note = `Replaced a stale lock left by ${held ? `${held.command} (pid ${held.pid} on ${held.host}, ${held.startedAt})` : 'an unknown process'}`
  }
  throw new LockedError('The data directory is contended: the lock kept changing hands')
}
