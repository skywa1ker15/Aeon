import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { DEFAULT_CONFIG, DEFAULT_RULES } from '../../../sim/defaults.ts'
import type { PhysicalRules, SimConfig, World } from '../../../sim/types.ts'
import { deleteSave, exportBundle, importBundle, listSaves, loadSave, MAX_FILE, saveLocal } from '../../state/data.ts'
import type { LocalSave, WorldFile } from '../../state/data.ts'
import { actions, getState, useStore } from '../../state/store.ts'
import { keep } from '../../state/unsaved.ts'
import { createSandboxWorld } from '../../worker/client.ts'
import { Button, Empty, Field, Note, formatYear } from '../../ui/kit.tsx'
import { Confirm, NumberField } from './controls.tsx'
import { download, errorText, formatBytes, formatWhen, slug } from './files.ts'
import { RATE_LABELS, RULES } from './Record.tsx'
import { RATE_KEYS, SIZES } from './recipe.ts'
import type { Recipe } from './recipe.ts'
import { TaskLine, useTask } from './task.tsx'
import { peopleIn } from './ThisWorld.tsx'

const opened = (): World => {
  const s = getState()
  if (s.mode !== 'sandbox' || !s.world) throw new Error('The world did not open.')
  return s.world
}
const sentence = (w: World): string => `${w.meta.name}, ${formatYear(w.tick).toLowerCase()}, ${peopleIn(w).toLocaleString('en')} people`

const cells = (level: number): string => (10 * 4 ** level + 2).toLocaleString('en')
const randomSeed = (): string => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('')
const RATE_MAX = 4
const within = (text: string, min: number, max: number): boolean => text.trim() !== '' && Number(text) >= min && Number(text) <= max

const texts = (o: Record<string, number> = {}): Record<string, string> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))

/** Form for a new private world, or for one that begins as `from` did. Untouched options keep the engine's own defaults. */
function CreateWorld({ from }: { from: Recipe | null }) {
  const id = useId()
  const [name, setName] = useState(from?.name ?? 'Private world')
  const [seed, setSeed] = useState(from?.seed ?? randomSeed)
  // The size of the shared world, so that its seed grows its planet here too.
  const [level, setLevel] = useState(from?.level ?? DEFAULT_CONFIG.gridLevel)
  const [limit, setLimit] = useState(String(from?.limit ?? DEFAULT_CONFIG.maxPopulation))
  const [rules, setRules] = useState(() => texts(from?.rules))
  const [rates, setRates] = useState(() => texts(from?.rates))
  const task = useTask()
  const wrong = [
    ...(name.trim() ? [] : ['a name']), ...(seed.trim() ? [] : ['a seed']), ...(within(limit, 500, 20000) ? [] : ['a population limit in range']),
    ...RULES.filter((r) => rules[r.key] !== undefined && !within(rules[r.key]!, r.min, r.max)).map((r) => `${r.label.toLowerCase()} in range`),
    ...RATE_KEYS.filter((k) => rates[k] !== undefined && !within(rates[k]!, 0, RATE_MAX)).map((k) => `${RATE_LABELS[k].toLowerCase()} in range`),
  ]
  const create = (): Promise<void> => task.run('Creating the world', async () => {
    const numbers = (o: Record<string, string>): Record<string, number> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)]))
    const config: Partial<SimConfig> = { gridLevel: level, maxPopulation: Number(limit), rates: { ...DEFAULT_CONFIG.rates, ...numbers(rates) } }
    if (!(await createSandboxWorld({ name: name.trim(), seed: seed.trim(), config, rules: numbers(rules) as Partial<PhysicalRules> }))) return ''
    return `Created ${sentence(opened())}. It is open now and runs only in this browser.`
  })
  const submit = (e: FormEvent): void => { e.preventDefault(); if (wrong.length === 0 && !task.busy) void create() }
  const touched = (o: Record<string, string>): string => { const n = Object.keys(o).length; return n ? `${n} changed` : 'as usual' }
  return (
    <form className="gw-create" onSubmit={submit} noValidate aria-labelledby={`${id}-h`}>
      <h3 className="gw-title" id={`${id}-h`}>Create a private world</h3>
      {from && <Note>Filled in with the seed and all starting options of {from.name}. Unchanged, they grow the same planet and the same first people.</Note>}
      <Field label="Name"><input type="text" value={name} maxLength={60} autoFocus={from !== null} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="k-field gw-field">
        <label htmlFor={`${id}-seed`}>Seed</label>
        <div className="gw-pair">
          <input id={`${id}-seed`} type="text" className="gw-seed" value={seed} maxLength={80} spellCheck={false} aria-describedby={`${id}-seed-note`} onChange={(e) => setSeed(e.target.value)} />
          <Button onClick={() => setSeed(randomSeed())}>New random seed</Button>
        </div>
        <p className="k-note" id={`${id}-seed-note`}>Any text works. The same seed grows the same world only with the same planet size, rules and rates.</p>
      </div>
      <Field label="Planet size"><select value={level} onChange={(e) => setLevel(Number(e.target.value))}>{(SIZES.some((s) => s.level === level) ? SIZES : [...SIZES, { level, name: 'As the original' }]).map((s) => <option key={s.level} value={s.level}>{s.name} ({cells(s.level)} cells)</option>)}</select></Field>
      <NumberField label="Population limit" value={limit} onChange={setLimit} min={500} max={20000} step={100} unit="people" note="Crowding slows growth near this number. Larger worlds run slower." />
      <details className="gw-more"><summary>Physical rules, {touched(rules)}</summary>
        <div className="gw-sheet">{RULES.map((r) => <NumberField key={r.key} label={r.label} value={rules[r.key] ?? String(DEFAULT_RULES[r.key])} onChange={(v) => setRules({ ...rules, [r.key]: v })} min={r.min} max={r.max} step={r.step} unit={r.unit} note={r.about} />)}</div>
        {Object.keys(rules).length > 0 && <Button onClick={() => setRules({})}>Put all rules back</Button>}
      </details>
      <details className="gw-more"><summary>Simulation rates, {touched(rates)}</summary>
        <div className="gw-sheet">{RATE_KEYS.map((k) => <NumberField key={k} label={RATE_LABELS[k]} value={rates[k] ?? String(DEFAULT_CONFIG.rates[k])} onChange={(v) => setRates({ ...rates, [k]: v })} min={0} max={RATE_MAX} step={0.05} unit="times normal" />)}</div>
        {Object.keys(rates).length > 0 && <Button onClick={() => setRates({})}>Put all rates back</Button>}
      </details>
      <div className="gw-inline"><Button type="submit" tone="main" disabled={!!task.busy || wrong.length > 0}>Create world</Button>{task.done && <Button onClick={() => actions.open('observe')}>See the planet</Button>}</div>
      {wrong.length > 0 && <Note>Still needed: {wrong.join(', ')}.</Note>}
      <TaskLine task={task} />
    </form>
  )
}

/** Saves inside this browser. */
function Saves({ world }: { world: World | null }) {
  const [saves, setSaves] = useState<LocalSave[] | null>(null)
  const [failed, setFailed] = useState('')
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState('')
  const [room, setRoom] = useState('')
  const task = useTask()
  const refresh = async (): Promise<LocalSave[]> => {
    const list = [...(await listSaves())].sort((a, b) => b.savedAt.localeCompare(a.savedAt))
    setSaves(list)
    const e = await navigator.storage?.estimate?.().catch(() => null)
    setRoom(e?.usage !== undefined && e.quota ? `This site uses ${formatBytes(e.usage)} of the ${formatBytes(e.quota)} your browser allows it.` : '')
    return list
  }
  useEffect(() => { refresh().catch((e: unknown) => { setSaves([]); setFailed(errorText(e)) }) }, [])
  const save = (e: FormEvent): void => {
    e.preventDefault()
    const title = name.trim() || (world ? `${world.meta.name}, ${formatYear(world.tick).toLowerCase()}` : '')
    void task.run('Saving', async () => {
      const before = new Set((saves ?? []).map((s) => s.key))
      await saveLocal(title)
      const made = (await refresh()).find((s) => s.name === title && (!before.has(s.key) || s.tick === getState().world?.tick))
      if (!made) throw new Error('The browser did not keep the save.')
      setName('')
      return `Saved "${made.name}", ${formatBytes(made.bytes)}.`
    })
  }
  return (
    <section>
      <h3 className="gw-title">Saves in this browser</h3>
      {world && (
        <form className="gw-pair" onSubmit={save}>
          <input type="text" aria-label="Name of the save" value={name} maxLength={60} placeholder={`${world.meta.name}, ${formatYear(world.tick).toLowerCase()}`} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" disabled={!!task.busy}>Save the open world</Button>
        </form>
      )}
      {failed && <p className="gw-bad">The browser storage could not be read: {failed}</p>}
      {saves?.length === 0 && !failed && <Empty>Nothing is saved here yet. Saves stay on this device and disappear if you clear the site's data.</Empty>}
      {saves && saves.length > 0 && (
        <ul className="gw-saves">{saves.map((s) => (
          <li key={s.key}>
            <div><strong>{s.name}</strong>{s.auto && <p>Kept by itself while this private world was open and unsaved. Save it under a name to keep it for good.</p>}<p>{s.worldName}, {formatYear(s.tick).toLowerCase()}, {s.population.toLocaleString('en')} people</p><p className="gw-quiet">{formatWhen(s.savedAt)}, {formatBytes(s.bytes)}, seed {s.seed}</p></div>
            {deleting === s.key
              ? <Confirm question={`Delete "${s.name}" from this browser? It cannot be brought back.`} action="Delete save" keep="Keep it" onCancel={() => setDeleting('')} onConfirm={() => { setDeleting(''); void task.run('Deleting', async () => { await deleteSave(s.key); if ((await refresh()).some((x) => x.key === s.key)) throw new Error(`"${s.name}" is still there; the browser did not delete it.`); return `Deleted "${s.name}".` }) }} />
              : (
                <div className="gw-inline">
                  <Button disabled={!!task.busy} aria-label={`Load ${s.name}`} onClick={() => void task.run(`Loading "${s.name}"`, async () => ((await loadSave(s.key)) ? `Opened ${sentence(opened())}.` : ''))}>Load</Button>
                  <Button tone="quiet" disabled={!!task.busy} aria-label={`Delete ${s.name}`} onClick={() => setDeleting(s.key)}>Delete</Button>
                </div>
              )}
          </li>
        ))}</ul>
      )}
      <TaskLine task={task} />
      {room && <Note>{room}</Note>}
    </section>
  )
}

/** Says how much of everything that ever happened a file holds. */
function contents(f: WorldFile): string {
  const { history, people } = f.world
  const share = (n: number, all: number, what: string): string => (n >= all ? `all ${n.toLocaleString('en')} ${what}` : `${n.toLocaleString('en')} of ${all.toLocaleString('en')} ${what}`)
  return `${share(f.events, history.nextEventId - 1, 'events')} and ${share(f.people, people.nextId - 1 - people.count, 'records of the dead')}`
}

/** A world as one file, to keep or to pass on. */
function Bundles({ world }: { world: World | null }) {
  const picker = useRef<HTMLInputElement>(null)
  const task = useTask()
  /** A packed file that lacks some of the history, until the visitor decides what to do with it. */
  const [partial, setPartial] = useState<WorldFile | null>(null)
  const open = (file: File): void => void task.run(`Checking ${file.name}, ${formatBytes(file.size)}`, async () => ((await importBundle(file)) ? [`Opened ${sentence(opened())}.`, getState().statusText].filter(Boolean).join(' ') : ''))
  const save = (f: WorldFile): string => {
    if (f.blob.size === 0) throw new Error('The export came out empty, so nothing was downloaded.')
    const name = `${slug(f.world.meta.name)}-year-${Math.floor(f.world.tick / 4)}.aeon.gz`
    download(name, f.blob)
    keep(f.world)
    setPartial(null)
    const gone = [...f.failed, ...f.omitted]
    return [
      `Packed ${name}, ${formatBytes(f.blob.size)}, with ${contents(f)}. Your browser is saving it.`,
      gone.length > 0 ? `Not in the file: ${gone.join('; ')}.` : '',
      f.omitted.length > 0 ? 'They would not fit into one file here. The "export" command of the repository writes all of them.' : '',
      f.lost.length > 0 ? `The shared world itself has lost ${f.lost.join('; ')}.` : '',
      f.blob.size > MAX_FILE ? `This page opens files of up to ${formatBytes(MAX_FILE)}, so use the repository's "import" command for this one.` : '',
    ].filter(Boolean).join(' ')
  }
  const pack = (): void => {
    setPartial(null)
    void task.run('Gathering the history', async () => {
      const file = await exportBundle(task.step)
      if (file.failed.length === 0) return save(file)
      setPartial(file)
      return ''
    })
  }
  return (
    <section>
      <h3 className="gw-title">World files</h3>
      <Note>A file holds the complete world with its whole recorded history and the records of its dead. What this page has not read yet is loaded first. An opened file is checked and becomes a private world.</Note>
      {partial ? (
        <div className="gw-confirm" role="alertdialog" aria-label="Some of the history could not be loaded">
          <p>Some of the history could not be loaded. The file would hold {contents(partial)}, without these:</p>
          <ul className="gw-problems">{partial.failed.map((f) => <li key={f}>{f.charAt(0).toUpperCase() + f.slice(1)}</li>)}</ul>
          <div className="gw-inline">
            <Button tone="main" autoFocus onClick={pack}>Load the missing files again</Button>
            <Button onClick={() => void task.run('Saving', async () => save(partial))}>Download without them</Button>
            <Button tone="quiet" onClick={() => setPartial(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="gw-inline">
          {world && <Button disabled={!!task.busy} onClick={pack}>Export the open world</Button>}
          <Button disabled={!!task.busy} onClick={() => picker.current?.click()}>Open a world file</Button>
          <input ref={picker} type="file" accept=".gz,.aeon,application/gzip" hidden aria-label="World file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) open(f) }} />
        </div>
      )}
      <TaskLine task={task} />
    </section>
  )
}

/** `from` fills the form with the beginnings of a known world. */
export function PrivateWorlds({ from }: { from: Recipe | null }) {
  const world = useStore((s) => s.world)
  const mode = useStore((s) => s.mode)
  const rev = useStore((s) => s.rev)
  const now = useMemo(() => (world ? sentence(world) : ''), [world, rev])
  return (
    <>
      <p className="gw-story">{mode === 'sandbox' && world ? `Open now: ${now}. ` : ''}Private worlds run in this browser and are seen by nobody else. One can be open at a time, so save it before you open another.</p>
      <div className="gw-private">
        <CreateWorld from={from} />
        <div><Saves world={world} /><Bundles world={world} /></div>
      </div>
    </>
  )
}
