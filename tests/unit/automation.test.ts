import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { COMMANDS } from '../../src/sim/god/commands.ts'

/** Stands in for the runner: same commands and files, no simulation. Calls are logged, failures are scripted. */
const RUNNER = `
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const [command, ...rest] = process.argv.slice(2)
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? '' : rest[i + 1] }
const data = opt('data'), world = data + '/worlds/w1'
fs.appendFileSync(process.env.CALLS, JSON.stringify([command, ...rest]) + '\\n')
const read = () => JSON.parse(fs.readFileSync(world + '/manifest.json', 'utf8'))
const save = (m, run) => {
  fs.mkdirSync(world, { recursive: true })
  fs.writeFileSync(world + '/manifest.json', JSON.stringify(m))
  fs.writeFileSync(world + '/runs.json', JSON.stringify([run]))
  fs.writeFileSync(data + '/index.json', JSON.stringify({ schema: 1, active: 'w1', worlds: [] }))
  fs.writeFileSync(data + '/.lock', 'held')
}
const run = (from, to) => ({ fromTick: from, toTick: to, events: 3, births: 2, deaths: 1, simSeconds: 1.2, peakMemoryMb: 90, problems: [] })
const calls = fs.readFileSync(process.env.CALLS, 'utf8').split('\\n').filter((l) => l.startsWith('["' + command + '"')).length
if (command === 'init') save({ name: 'Testland', seed: opt('seed'), tick: 0, population: 200, snapshots: [], storage: { bytes: 2e6, level: 'ok' } }, run(0, 0))
if (command === 'run') {
  if (calls <= Number(process.env.FAIL_RUNS ?? 0)) {
    fs.writeFileSync(world + '/half-written', 'x')
    console.error('Two people share the id 41')
    process.exit(1)
  }
  if (calls === 1 && process.env.MEANWHILE) execSync(process.env.MEANWHILE)
  const m = read()
  save({ ...m, tick: m.tick + 100, population: m.population + 5 }, run(m.tick, m.tick + 100))
}
if (command === 'command') {
  if (!fs.existsSync(world)) { console.error('Refused: There is no world yet'); process.exit(2) }
  try { JSON.parse(fs.readFileSync(opt('file'), 'utf8')) } catch { console.error('Refused: The submission is not valid JSON'); process.exit(2) }
  const m = read(); save({ ...m, applied: fs.readFileSync(opt('file'), 'utf8'), note: opt('note') }, run(m.tick, m.tick))
}
if (command === 'verify' && process.env.DAMAGED) { console.error('ERROR snapshots/a is missing'); process.exit(1) }
if (command === 'init' || command === 'run') fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, 'table of ' + command + '\\n')
if (command === 'publish') fs.cpSync(data, opt('out'), { recursive: true, filter: (f) => !f.includes('/.') })
`
/** Stands in for gh with a single issue kept in a file. */
const GH = `#!/usr/bin/env node
import fs from 'node:fs'
const a = process.argv.slice(2), file = process.env.ISSUE
const opt = (k) => a[a.indexOf('--' + k) + 1]
const issue = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
const put = (x) => fs.writeFileSync(file, JSON.stringify(x))
const call = a[0] + ' ' + a[1]
if (call === 'api repos/owner/aeon') console.log('true')
if (call === 'issue list') console.log(issue?.open ? '7' : '')
if (call === 'issue view') console.log(issue.body)
if (call === 'issue create') put({ open: true, title: opt('title'), label: opt('label'), body: fs.readFileSync(opt('body-file'), 'utf8') })
if (call === 'issue edit') put({ ...issue, title: opt('title'), body: fs.readFileSync(opt('body-file'), 'utf8') })
if (call === 'issue close') put({ ...issue, open: false })
`
const SCRIPTS = path.resolve('scripts/ci')
/** The scripts are written for GitHub's Linux machines. Elsewhere (Windows, the old bash of macOS) their tests are skipped. */
const linux = describe.skipIf(spawnSync('bash', ['-c', 'command -v git jq timeout && ((BASH_VERSINFO[0] >= 4))']).status !== 0)
let dir = '', remote = '', env: NodeJS.ProcessEnv = {}

const git = (...args: string[]): string => {
  const r = spawnSync('git', ['-C', remote, ...args], { encoding: 'utf8', env })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout.trim()
}
const script = (name: string, extra: NodeJS.ProcessEnv = {}, ...args: string[]) => {
  rmSync(path.join(dir, 'data'), { recursive: true, force: true })
  const r = spawnSync('bash', [path.join(SCRIPTS, name), ...args], { encoding: 'utf8', env: { ...env, ...extra } })
  return { status: r.status, out: r.stdout + r.stderr }
}
const show = (file: string): string => git('show', `world-data:${file}`)
const manifest = (): Record<string, unknown> => JSON.parse(show('worlds/w1/manifest.json')) as Record<string, unknown>
const commits = (): number => Number(git('rev-list', '--count', 'world-data'))
const calls = (): string[][] => readFileSync(path.join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aeon-ci-'))
  remote = path.join(dir, 'remote.git')
  for (const [file, text] of [['runner.mjs', RUNNER], ['calls', ''], ['output', ''], ['summary', '']] as const) writeFileSync(path.join(dir, file), text)
  mkdirSync(path.join(dir, 'bin'))
  writeFileSync(path.join(dir, 'bin/package.json'), '{"type":"module"}')
  writeFileSync(path.join(dir, 'bin/gh'), GH, { mode: 0o755 })
  env = {
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    DATA: path.join(dir, 'data'), DATA_REMOTE: remote, AEON_CLI: path.join(dir, 'runner.mjs'), RETRY_SECONDS: '0',
    CALLS: path.join(dir, 'calls'), ISSUE: path.join(dir, 'issue'), GITHUB_OUTPUT: path.join(dir, 'output'), GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
  }
  spawnSync('git', ['init', '--quiet', '--bare', remote], { env })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

linux('simulate.sh', () => {
  it('creates the world once, then advances it on top of what is saved', () => {
    expect(script('simulate.sh', { SEED: 'first light', BURN_IN: '200' }).status).toBe(0)
    expect(calls()[0]).toEqual(expect.arrayContaining(['--seed', 'first light', '--burn-in', '200']))
    expect(script('simulate.sh', { TRIGGER: 'schedule', YEARS: '50' }).status).toBe(0)
    expect(manifest().tick).toBe(100)
    expect(commits()).toBe(2)
    expect(calls().map((c) => c[0])).toEqual(['init', 'verify', 'run', 'verify'])
    expect(calls()[2]).toEqual(expect.arrayContaining(['--trigger', 'schedule', '--years', '50']))
    expect(git('ls-tree', '-r', '--name-only', 'world-data').split('\n')).not.toContain('.lock')
    expect(readFileSync(path.join(dir, 'summary'), 'utf8')).toBe('table of init\ntable of run\n')
  })

  it('starts a second attempt from the last good state, without the leftovers of the first', () => {
    script('simulate.sh')
    expect(script('simulate.sh', { FAIL_RUNS: '2' }).status).toBe(0)
    expect(manifest().tick).toBe(100)
    expect(git('ls-tree', '-r', '--name-only', 'world-data')).not.toContain('half-written')
  })

  it('leaves the branch alone and passes on the reason when every attempt fails', () => {
    script('simulate.sh')
    const before = git('rev-parse', 'world-data')
    expect(script('simulate.sh', { FAIL_RUNS: '9' }).status).toBe(1)
    expect(calls().filter((c) => c[0] === 'run')).toHaveLength(3)
    expect(git('rev-parse', 'world-data')).toBe(before)
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).toMatch(/^reason<<[\s\S]*Two people share the id 41/)
    expect(readFileSync(path.join(dir, 'summary'), 'utf8')).toContain('### The world was not advanced')
  })

  it('never mistakes an unreachable repository for a missing world', () => {
    expect(script('simulate.sh', { DATA_REMOTE: path.join(dir, 'gone.git') }).status).toBe(1)
    expect(calls()).toEqual([])
  })

  it('never replaces a data branch whose index is lost: the runner decides what to do with it', () => {
    script('simulate.sh')
    git('update-ref', 'refs/heads/world-data', git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', git('rev-parse', 'world-data:worlds'), '-m', 'index lost'))
    const before = git('rev-parse', 'world-data')
    expect(script('simulate.sh').status).toBe(1)
    expect(calls().filter((c) => c[0] === 'init')).toHaveLength(1)
    expect(git('rev-parse', 'world-data')).toBe(before)
  })

  it('reports damage in older files without stopping the world', () => {
    script('simulate.sh')
    expect(script('simulate.sh', { DAMAGED: '1' })).toMatchObject({ status: 0, out: expect.stringContaining('::warning::Some saved files are damaged') as string })
    expect(manifest().tick).toBe(100)
    expect(readFileSync(path.join(dir, 'summary'), 'utf8')).toContain('older saved files are damaged')
  })

  it('starts over from the newer version when someone changes the branch during a run', () => {
    script('simulate.sh')
    const base = git('rev-parse', 'world-data')
    const MEANWHILE = `cd '${remote}' && git update-ref refs/heads/world-data $(git -c user.name=t -c user.email=t@t commit-tree world-data^{tree} -p world-data -m 'by hand')`
    expect(script('simulate.sh', { MEANWHILE }).status).toBe(0)
    expect(calls().filter((c) => c[0] === 'run')).toHaveLength(2)
    expect(git('log', '--format=%s', `${base}..world-data`).split('\n')).toEqual(['Advance Testland: year 25, 205 people', 'by hand'])
  })

  it('folds the history of the branch into one commit and keeps every file', () => {
    script('simulate.sh')
    script('simulate.sh', { MAX_DATA_COMMITS: '3' })
    expect(commits()).toBe(2)
    script('simulate.sh', { MAX_DATA_COMMITS: '3' })
    expect(commits()).toBe(1)
    expect(manifest().tick).toBe(200)
    expect(script('simulate.sh', { MAX_DATA_COMMITS: '3' }).status).toBe(0)
    expect(commits()).toBe(2)
  })
})

linux('command.sh and authorise.sh', () => {
  it('hands the typed text to the runner byte for byte, whatever it contains', () => {
    script('simulate.sh')
    const COMMANDS = '{"note":"$(touch hacked) `id` \'; rm -rf / #"}', NOTE = '"; exit 1; $HOME'
    expect(script('command.sh', { COMMANDS, NOTE, ACTOR: 'owner' }).status).toBe(0)
    expect(manifest()).toMatchObject({ applied: COMMANDS, note: NOTE })
    const refused = script('command.sh', { COMMANDS: '{"v":1', ACTOR: 'owner' })
    expect(refused).toMatchObject({ status: 2, out: expect.not.stringContaining('Attempt 2') as string })
    expect(commits()).toBe(2)
  })

  it('accepts the owner and listed admins only, including whoever re-runs a run', () => {
    const may = (ACTOR: string, TRIGGERING_ACTOR = ACTOR): boolean => script('authorise.sh', { ACTOR, TRIGGERING_ACTOR, OWNER: 'Owner', ADMINS: 'Ada, bob-2' }).status === 0
    expect([may('owner'), may('ada'), may('bob-2')]).toEqual([true, true, true])
    expect([may('bob'), may('eve'), may('owner', 'eve'), may('')]).toEqual([false, false, false, false])
  })
})

linux('site-data.sh and incident.sh', () => {
  it('publishes the saved world, and an empty site before the first run', () => {
    const dist = path.join(dir, 'dist')
    mkdirSync(dist)
    expect(script('site-data.sh', {}, dist)).toMatchObject({ status: 0, out: expect.stringContaining('holds no world yet') as string })
    script('simulate.sh')
    expect(script('site-data.sh', {}, dist).status).toBe(0)
    expect(readdirSync(path.join(dist, 'data')).sort()).toEqual(['index.json', 'worlds'])
  })

  it('keeps one issue per outage: opened, counted up, closed by the next good run', () => {
    const issue = (): Record<string, string> => JSON.parse(readFileSync(path.join(dir, 'issue'), 'utf8')) as Record<string, string>
    const report = (WORLD_RESULT: string, SITE_RESULT: string): number | null => script('incident.sh', { WORLD_RESULT, SITE_RESULT, REASON: 'Two people share the id 41\nstopped', RUN_URL: 'https://example.test/run/1', GH_REPO: 'owner/aeon' }).status
    expect(report('success', 'success')).toBe(0)
    expect(report('cancelled', 'skipped')).toBe(0)
    expect(existsSync(path.join(dir, 'issue'))).toBe(false)
    expect(report('failure', 'skipped')).toBe(0)
    expect(issue()).toMatchObject({ open: true, label: 'aeon-failure', title: 'The world could not be advanced' })
    expect(issue().body).toContain('    Two people share the id 41\n    stopped')
    expect(report('success', 'failure')).toBe(0)
    expect(issue().title).toBe('The website could not be updated')
    expect(issue().body).toContain('Failed runs in a row: 2')
    expect(report('success', 'success')).toBe(0)
    expect(issue().open).toBe(false)
  })
})

it('no workflow pastes an expression into a shell command', () => {
  for (const file of readdirSync('.github/workflows')) {
    const commands = readFileSync(`.github/workflows/${file}`, 'utf8').split('\n').filter((l) => /^\s*(- )?run:/.test(l))
    expect(commands.length, file).toBeGreaterThan(0)
    expect(commands.filter((l) => l.includes('${{') || /run:\s*[|>]/.test(l)), file).toEqual([])
  }
})

it('the guide to god mode names every power, and its examples use real commands', () => {
  const guide = readFileSync('docs/GOD_MODE.md', 'utf8')
  const listed = guide.split('\n').filter((l) => /^\| [A-Z]/.test(l) && !l.startsWith('| Group')).flatMap((l) => l.split('|')[2]!.split(',').map((x) => x.trim()))
  expect(listed.sort()).toEqual(COMMANDS.map((c) => c.label).sort())
  const examples = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].flatMap((m) => (JSON.parse(m[1]!) as { commands: { kind: string; params: object }[] }).commands)
  expect(examples).toHaveLength(5)
  for (const { kind, params } of examples) {
    expect(Object.keys(params), kind).toEqual(COMMANDS.find((c) => c.kind === kind)?.params.map((p) => p.name))
  }
})

it('the documents link only to files and headings that exist', () => {
  const headings = (file: string): string[] => readFileSync(file, 'utf8').split('\n').filter((l) => /^#+ /.test(l)).map((l) => l.replace(/^#+ /, '').toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-'))
  for (const file of ['README.md', ...['DEPLOYMENT', 'OPERATIONS', 'GOD_MODE', 'LIMITS'].map((x) => `docs/${x}.md`)]) {
    for (const [, target = ''] of readFileSync(file, 'utf8').matchAll(/\]\((?!https?:)([^)]+)\)/g)) {
      const [name, anchor] = target.split('#')
      const to = name ? path.join(path.dirname(file), name) : file
      expect(existsSync(to), `${file} -> ${target}`).toBe(true)
      if (anchor) expect(headings(to), `${file} -> ${target}`).toContain(anchor)
    }
  }
})
