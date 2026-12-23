#!/usr/bin/env node
/** Command line of the AEON runner: `node src/runner/cli.ts <command> [options]`. No dependencies beyond Node. */
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { loadEngine } from './engine.ts'
import { LockedError } from './lock.ts'
import { command, compact, exportWorld, importWorld, init, logLostRun, publish, restore, runCycle, snapshot, status, verify, type Env, type Outcome } from './operations.ts'
import { runText, statusText, writeFailure, writeSummary } from './report.ts'
import { count, RefusedError, yearOf } from './session.ts'
import type { Level } from './storage.ts'
import { PLANET_SIZES } from '../sim/god/worlds.ts'

const HELP = `node src/runner/cli.ts <command> [--data DIR] [--world ID]

  init      Create a world.              --seed TEXT --name TEXT --size full|medium|small --burn-in YEARS --activate
  run       Bring it up to the present.  --trigger schedule|manual --years N --max-seconds N
  command   Apply an owner submission.   --file FILE (or the variable AEON_COMMANDS) --by NAME --note TEXT
  snapshot  Keep the present state.      --name TEXT
  restore   Return to a snapshot.        --snapshot FILE|LABEL|YEAR
  verify    Check every saved file.      --deep opens old snapshots and blocks too
  compact   Condense old history now.    --level ok|watch|critical
  export    Write world and history.     --out FILE
  import    Add a world from a file.     --file FILE --name TEXT --activate
  publish   Copy the data for the site.  --out DIR
  status    Show what is saved.          --json
  log-failure  Add a run to the run log whose every attempt failed.  --reason TEXT --trigger schedule|manual|command --started TIME

"run" and "command" also take --request ID, which keeps the same submission from being applied twice, and
--after-failure TEXT, the reason an earlier attempt failed, for the run log.
The data folder is .data unless --data says otherwise. --budget-mb changes the storage limit (700).
Exit status: 0 done, 1 failed (saved state unchanged) or damage found by "verify" or "export", 2 refused (the request itself is at fault).`

const text = { type: 'string' } as const, flag = { type: 'boolean' } as const
const OPTIONS = {
  data: text, world: text, seed: text, name: text, size: text, 'burn-in': text, trigger: text, years: text, 'max-seconds': text, file: text, by: text, note: text, snapshot: text, level: text, out: text, 'budget-mb': text,
  request: text, 'after-failure': text, reason: text, started: text,
  activate: flag, deep: flag, json: flag, help: flag,
} as const

async function main(argv: string[]): Promise<number> {
  let parsed
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }) } catch (e) { throw new RefusedError((e as Error).message) }
  const { values: v, positionals } = parsed
  const [verb, ...extra] = positionals
  if (v.help || !verb) { console.log(HELP); return verb || v.help ? 0 : 2 }
  if (extra.length > 0) throw new RefusedError(`Unexpected "${extra.join(' ')}". Values with spaces need quotes`)

  const number = (name: 'years' | 'burn-in' | 'max-seconds' | 'budget-mb', min: number, max: number): number | undefined => {
    const raw = v[name]
    if (raw === undefined || raw === '') return undefined
    const n = Number(raw)
    if (!Number.isFinite(n) || n < min || n > max) throw new RefusedError(`--${name} must be a number from ${min} to ${max}, not "${raw}"`)
    return n
  }
  const need = (name: 'file' | 'snapshot' | 'out'): string => {
    const value = v[name]
    if (!value) throw new RefusedError(`"${verb}" needs --${name}`)
    return value
  }
  const root = v.data || '.data'
  const budget = number('budget-mb', 1, 100_000), seconds = number('max-seconds', 1, 86_400)
  const env: Env = {
    root, engine: loadEngine, log: (line) => console.log(line), by: v.by || process.env['GITHUB_ACTOR'] || 'owner',
    ...(v.world ? { world: v.world } : {}), ...(budget ? { budget: budget * 1048576 } : {}),
    ...(v.request ? { request: v.request } : {}), ...(v['after-failure'] ? { afterFailure: v['after-failure'] } : {}),
  }
  const report = (title: string, done: Outcome): number => {
    if (!done.saved) return 0
    console.log(runText(done))
    writeSummary(title, done.run, done.manifest)
    return 0
  }

  switch (verb) {
    case 'init': {
      const years = number('burn-in', 0, 20_000), gridLevel = PLANET_SIZES[v.size || 'full']
      if (!gridLevel) throw new RefusedError(`--size must be ${Object.keys(PLANET_SIZES).join(', ')}, not "${v.size}"`)
      return report('A world begins', await init(env, { config: { gridLevel }, ...(v.seed ? { seed: v.seed } : {}), ...(v.name ? { name: v.name } : {}), ...(years ? { burnInYears: years } : {}), activate: v.activate ?? false, seconds: seconds ?? 1200 }))
    }
    case 'run': {
      const trigger = v.trigger || (process.env['GITHUB_EVENT_NAME'] === 'schedule' ? 'schedule' : 'manual')
      if (trigger !== 'schedule' && trigger !== 'manual') throw new RefusedError(`--trigger must be schedule or manual, not "${trigger}"`)
      const years = number('years', 0.25, 100_000)
      return report('The world moved on', await runCycle(env, { trigger, ...(years ? { years } : {}), ...(seconds ? { maxSeconds: seconds } : {}) }))
    }
    case 'command': {
      const json = v.file ? readText(v.file) : process.env['AEON_COMMANDS']
      if (!json?.trim()) throw new RefusedError('"command" needs --file or the variable AEON_COMMANDS')
      return report('Owner commands', await command(env, { json, ...(v.note ? { note: v.note } : {}), ...(seconds ? { seconds } : {}) }))
    }
    case 'snapshot': return report('Snapshot', await snapshot(env, v.name))
    case 'restore': return report('Return to a snapshot', await restore(env, need('snapshot')))
    case 'compact': {
      if (v.level && !['ok', 'watch', 'critical'].includes(v.level)) throw new RefusedError(`--level must be ok, watch or critical, not "${v.level}"`)
      return report('Storage upkeep', await compact(env, v.level as Level | undefined))
    }
    case 'import': return report('World imported', await importWorld(env, need('file'), { ...(v.name ? { name: v.name } : {}), activate: v.activate ?? false }))
    case 'export': {
      const out = need('out')
      const done = await exportWorld(env, out)
      console.log(`Wrote ${done.name}, year ${count(yearOf(done.tick))}, to ${out} (${(done.bytes / 1048576).toFixed(1)} MB)`)
      for (const p of done.problems) console.error(`  - ${p}`)
      for (const p of done.lost) console.log(`  - ${p}`)
      if (done.complete) return 0
      console.error(done.tick < done.expectedTick
        ? `This file is not a full backup: the saved data is damaged, and the file holds year ${count(yearOf(done.tick))} instead of year ${count(yearOf(done.expectedTick))}`
        : 'This file is not a full backup: some of the saved data is damaged, see above')
      return 1
    }
    case 'verify': {
      const r = await verify(env, v.deep)
      for (const w of r.worlds) console.log(`${w.name} (${w.id}): year ${count(yearOf(w.tick))}, ${count(w.files)} files`)
      for (const p of r.warnings) console.log(`  note: ${p}`)
      for (const p of r.errors) console.error(`  ERROR ${p}`)
      for (const p of r.lost) console.log(`  lost: ${p}`)
      console.log(r.errors.length > 0 ? `${r.errors.length} error(s) found` : r.lost.length > 0 ? `No new damage. Earlier damage has cost this data ${r.lost.length} part(s) of its history` : 'All saved data is intact')
      return r.errors.length > 0 ? 1 : 0
    }
    case 'publish': {
      const out = need('out')
      const done = publish(root, out, env.log)
      console.log(`Published ${count(done.files)} files, ${(done.bytes / 1048576).toFixed(1)} MB, to ${out}`)
      if (done.bytes > 900 * 1048576) console.log('::warning::The published data is close to the 1 GB limit of GitHub Pages')
      return 0
    }
    case 'status': {
      const s = status(root)
      console.log(v.json ? JSON.stringify(s) : statusText(s))
      return 0
    }
    case 'log-failure': {
      const trigger = v.trigger || 'manual', started = v.started ? new Date(v.started) : undefined
      if (trigger !== 'schedule' && trigger !== 'manual' && trigger !== 'command') throw new RefusedError(`--trigger must be schedule, manual or command, not "${trigger}"`)
      if (started && Number.isNaN(started.getTime())) throw new RefusedError(`--started must be a date and time, not "${v.started}"`)
      logLostRun(env, { trigger, reason: v.reason?.trim() || 'No reason was given', ...(started ? { startedAt: started } : {}) })
      console.log('The failed run was added to the run log')
      return 0
    }
    default: throw new RefusedError(`Unknown command "${verb}". Use --help for the list`)
  }
}
function readText(file: string): string {
  try { return fs.readFileSync(file, 'utf8') } catch (e) { throw new RefusedError(`${file} cannot be read: ${(e as Error).message}`) }
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (e: Error) => {
  const refused = e instanceof RefusedError
  console.error(`${refused ? 'Refused' : 'Failed'}: ${e.message}`)
  writeFailure(refused ? 'The request was refused' : 'The run failed', e.message)
  if (!refused && !(e instanceof LockedError) && e.stack) console.error(e.stack.split('\n').slice(1, 8).join('\n'))
  process.exitCode = refused ? 2 : 1
})
