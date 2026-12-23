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
const opt = (k) => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] : rest.find((x) => x.startsWith('--' + k + '='))?.slice(k.length + 3) ?? '' }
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
  if (process.env.REFUSE) { console.error('Refused: This engine reads schemas up to 1'); process.exit(2) }
  if (process.env.HANG) await new Promise((done) => setTimeout(done, 60_000))
  if (calls <= Number(process.env.FAIL_RUNS ?? 0)) {
    fs.writeFileSync(world + '/half-written', 'x')
    console.error('Failed: Two people share the id 41\\n    at step (engine.ts:1)')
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
if (command === 'log-failure') fs.writeFileSync(world + '/runs.json', JSON.stringify([...JSON.parse(fs.readFileSync(world + '/runs.json', 'utf8')), { status: 'failed', error: opt('reason') }]))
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
if (call === 'api repos/owner/aeon') console.log(opt('jq') === '.size' ? process.env.REPO_KB : 'true')
if (call === 'issue list') console.log(issue?.open ? '7' : '')
if (call === 'issue view') console.log(issue.body)
if (call === 'issue create') put({ open: true, title: opt('title'), label: opt('label'), body: fs.readFileSync(opt('body-file'), 'utf8') })
if (call === 'issue edit') put({ ...issue, title: a.includes('--title') ? opt('title') : issue.title, body: fs.readFileSync(opt('body-file'), 'utf8') })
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
    expect(calls()[0]).toEqual(expect.arrayContaining(['--seed=first light', '--burn-in=200']))
    expect(script('simulate.sh', { TRIGGER: 'schedule' }).status).toBe(0)
    expect(manifest().tick).toBe(100)
    expect(commits()).toBe(2)
    expect(calls().map((c) => c[0])).toEqual(['init', 'verify', 'run', 'verify'])
    expect(calls()[2]).toContain('--trigger=schedule')
    expect(git('ls-tree', '-r', '--name-only', 'world-data').split('\n')).not.toContain('.lock')
    expect(readFileSync(path.join(dir, 'summary'), 'utf8')).toBe('table of init\ntable of run\n')
  })

  it('starts a second attempt from the last good state, without the leftovers of the first', () => {
    script('simulate.sh')
    expect(script('simulate.sh', { FAIL_RUNS: '2' }).status).toBe(0)
    expect(manifest().tick).toBe(100)
    expect(git('ls-tree', '-r', '--name-only', 'world-data')).not.toContain('half-written')
    expect(calls().filter((c) => c[0] === 'run').map((c) => c.find((x) => x.startsWith('--after-failure')))).toEqual([undefined, ...Array.from({ length: 2 }, () => '--after-failure=Two people share the id 41')])
  })

  it('leaves the world alone, passes on the reason and notes the failure in the run log when every attempt fails', () => {
    script('simulate.sh')
    const before = git('rev-parse', 'world-data')
    expect(script('simulate.sh', { FAIL_RUNS: '9', TRIGGER: 'schedule' }).status).toBe(1)
    expect(calls().filter((c) => c[0] === 'run')).toHaveLength(3)
    expect(git('diff', '--name-only', before, 'world-data')).toBe('worlds/w1/runs.json')
    expect(calls().at(-1)).toEqual(expect.arrayContaining(['log-failure', '--trigger=schedule', '--reason=Two people share the id 41']))
    expect(JSON.parse(show('worlds/w1/runs.json'))).toMatchObject([{ fromTick: 0 }, { status: 'failed', error: 'Two people share the id 41' }])
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).toMatch(/^reason<<[\s\S]*Two people share the id 41/)
    expect(readFileSync(path.join(dir, 'summary'), 'utf8')).toContain('### The world was not advanced')
  })

  it('stops a runner that hangs, says so, and starts no attempt that could outlast the job', () => {
    script('simulate.sh')
    const { status, out } = script('simulate.sh', { HANG: '1', RUN_TIMEOUT: '1s', RETRY_UNTIL: '0' })
    expect(status).toBe(1)
    expect(out).toContain('There is no time left for another attempt')
    expect(JSON.parse(show('worlds/w1/runs.json'))).toMatchObject([{}, { error: '"run" was stopped because it did not finish within 1s' }])
  })

  it('notes a schedule that is refused, but leaves a refused form to the person who filled it in', () => {
    script('simulate.sh')
    expect(script('simulate.sh', { REFUSE: '1', YEARS: '-5', ACTOR: 'owner', GITHUB_RUN_ID: '77' })).toMatchObject({ status: 2, out: expect.not.stringContaining('Attempt 2') as string })
    expect(calls().at(-1)).toEqual(expect.arrayContaining(['--years=-5', '--by=owner', '--request=77']))
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).toMatch(/refused<<(.*)\nyes\n\1/)
    expect(commits()).toBe(1)
    writeFileSync(path.join(dir, 'output'), '')
    expect(script('simulate.sh', { REFUSE: '1', TRIGGER: 'schedule' }).status).toBe(2)
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).not.toContain('refused<<')
    expect(JSON.parse(show('worlds/w1/runs.json'))).toMatchObject([{}, { error: 'This engine reads schemas up to 1' }])
  })

  it('creates the world after the first push to a new repository, and does nothing after later ones', () => {
    expect(script('simulate.sh', { TRIGGER: 'push', SEED: '-5' }).status).toBe(0)
    expect(calls()[0]).toEqual(expect.arrayContaining(['init', '--seed=-5']))
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).toBe('')
    expect(script('simulate.sh', { TRIGGER: 'push' }).status).toBe(0)
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).toMatch(/^idle<<(.*)\nyes\n\1/)
    expect(calls().map((c) => c[0])).toEqual(['init', 'verify'])
    expect(commits()).toBe(1)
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
    const COMMANDS = '{"note":"$(touch hacked) `id` \'; rm -rf / #"}', NOTE = '-just "; exit 1; $HOME'
    expect(script('command.sh', { COMMANDS, NOTE, ACTOR: 'owner', GITHUB_RUN_ID: '123' }).status).toBe(0)
    expect(manifest()).toMatchObject({ applied: COMMANDS, note: NOTE })
    expect(calls().find((c) => c[0] === 'command')).toContain('--request=123')
    const refused = script('command.sh', { COMMANDS: '{"v":1', ACTOR: 'owner' })
    expect(refused).toMatchObject({ status: 2, out: expect.not.stringContaining('Attempt 2') as string })
    expect(commits()).toBe(2)
  })

  it('accepts the owner and listed admins only, including whoever re-runs a run', () => {
    const may = (ACTOR: string, TRIGGERING_ACTOR = ACTOR): boolean => script('authorise.sh', { ACTOR, TRIGGERING_ACTOR, OWNER: 'Owner', ADMINS: 'Ada, bob-2' }).status === 0
    expect([may('owner'), may('ada'), may('bob-2')]).toEqual([true, true, true])
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).toBe('')
    expect([may('bob'), may('eve'), may('owner', 'eve'), may('')]).toEqual([false, false, false, false])
    expect(readFileSync(path.join(dir, 'output'), 'utf8')).toContain('refused=yes')
  })
})

linux('calibrate.sh', () => {
  it('hands the list of seeds to the jobs as the workflow expects it', () => {
    expect(script('calibrate.sh', {}, 'plan').status).toBe(0)
    const wanted = JSON.parse(readFileSync('scripts/calibration.json', 'utf8')) as { seeds: string[]; years: number }
    const given = Object.fromEntries(readFileSync(path.join(dir, 'output'), 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), JSON.parse(l.slice(l.indexOf('=') + 1)) as unknown]))
    expect(given).toEqual({ seeds: wanted.seeds, years: wanted.years })
  })
})

linux('site-data.sh, incident.sh and repo-size.sh', () => {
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

  it('warns when the repository itself grows large, with one issue that closes when there is room again', () => {
    const issue = (): Record<string, string> => JSON.parse(readFileSync(path.join(dir, 'issue'), 'utf8')) as Record<string, string>
    const measure = (mb: number): string => script('repo-size.sh', { REPO_KB: String(mb * 1000), GH_REPO: 'owner/aeon' }).out
    expect(measure(400)).toBe('The repository takes 400 MB on GitHub, which recommends staying below 10000 MB.\n')
    expect(measure(5200)).toContain('::warning::The repository takes 5200 MB')
    expect(existsSync(path.join(dir, 'issue'))).toBe(false)
    measure(8100)
    expect(issue()).toMatchObject({ open: true, label: 'aeon-storage', title: 'The repository is getting too large' })
    measure(8300)
    expect(issue()).toMatchObject({ open: true, title: 'The repository is getting too large', body: expect.stringContaining('8300 MB') as string })
    measure(900)
    expect(issue().open).toBe(false)
  })
})

describe('the workflows', () => {
  const read = (file: string): string => readFileSync(`.github/workflows/${file}.yml`, 'utf8')
  /** The text of one job, up to the next one. */
  const job = (file: string, name: string): string => new RegExp(`^  ${name}:\\n(?:(?:    .*|  #.*)?\\n)*`, 'm').exec(read(file))![0]
  const minutes = (text: string): number[] => [...text.matchAll(/^( +)timeout-minutes: (\d+)$/gm)].map((m) => Number(m[2]))

  it('check who asks before anyone can add years or give commands', () => {
    expect(job('owner-command', 'command')).toMatch(/authorise\.sh[\s\S]*command\.sh/)
    expect(job('simulate', 'world')).toMatch(/if: github\.event_name == 'workflow_dispatch'\n +run: bash scripts\/ci\/authorise\.sh[\s\S]*simulate\.sh/)
  })
  it('always build and run the newest source, however long a run has waited', () => {
    for (const text of [job('deploy', 'build'), job('simulate', 'world'), job('owner-command', 'command')]) expect(text).toContain('ref: ${{ github.event.repository.default_branch || github.ref_name }}')
  })
  it('end what hangs as a failure, before the job runs out of time and only counts as cancelled', () => {
    for (const [file, name] of [['deploy', 'build'], ['simulate', 'world'], ['owner-command', 'command']] as const) {
      const [whole = 0, ...steps] = minutes(job(file, name))
      expect(steps.length, file).toBeGreaterThan(0)
      expect(steps.reduce((a, b) => a + b), file).toBeLessThan(whole)
    }
  })
  it('never calibrate because of a push to main', () => {
    expect(read('calibrate')).toMatch(/push:\n +branches: \['claude\/\*\*'\]\n +paths: \[scripts\/calibration\.json\]/)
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
