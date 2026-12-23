import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_CONFIG, DEFAULT_RULES } from '../../../sim/defaults.ts'
import type { GodCommand, PhysicalRules, SimConfig, World } from '../../../sim/types.ts'
import { loadOwnerLog } from '../../state/data.ts'
import { useStore } from '../../state/store.ts'
import { Button, Empty, EntityLink, Note, formatDate, formatYear, humanize } from '../../ui/kit.tsx'
import { specOf } from './desk.ts'
import { describeParams } from './entities.ts'
import { errorText, formatWhen } from './files.ts'
import { loggedActs, rememberedActs } from './ownerLog.ts'
import type { OwnerAct } from './ownerLog.ts'

type RuleKey = Exclude<keyof PhysicalRules, 'version' | 'overrides'>
export interface RuleInfo { key: RuleKey; label: string; unit: string; min: number; max: number; step: number; about: string }
/** The physical constants a world is generated with, in reading order. Ranges match the owner commands. */
export const RULES: RuleInfo[] = [
  { key: 'gravity', label: 'Gravity', unit: 'm/s²', min: 1, max: 30, step: 0.01, about: 'Shapes body height, building, flight and accidents.' },
  { key: 'solarConstant', label: 'Sunlight', unit: 'of Earth\'s', min: 0.7, max: 1.3, step: 0.005, about: 'Energy from the star, 1 being what Earth receives.' },
  { key: 'axialTilt', label: 'Axial tilt', unit: 'degrees', min: 0, max: 80, step: 0.5, about: 'Drives the strength of the seasons.' },
  { key: 'temperatureOffset', label: 'Temperature offset', unit: '°C', min: -15, max: 15, step: 0.1, about: 'Added to every temperature on the planet.' },
  { key: 'rainfall', label: 'Rainfall', unit: 'times normal', min: 0.1, max: 3, step: 0.05, about: 'Multiplies all rain and snow.' },
  { key: 'photosynthesis', label: 'Plant growth', unit: 'times normal', min: 0, max: 3, step: 0.05, about: 'Multiplies the growth of plants and crops.' },
  { key: 'climateSensitivity', label: 'Climate sensitivity', unit: '°C', min: 0, max: 10, step: 0.1, about: 'Warming each time carbon dioxide doubles.' },
  { key: 'geologicalActivity', label: 'Geological activity', unit: 'times normal', min: 0, max: 10, step: 0.1, about: 'Multiplies eruptions and earthquakes.' },
]
export const RATE_LABELS: Record<keyof SimConfig['rates'], string> = {
  discovery: 'Discovery', mutation: 'Mutation', fertility: 'Fertility', mortality: 'Mortality', hazards: 'Natural hazards', disease: 'Disease', conflict: 'Conflict', migration: 'Migration', culturalDrift: 'Cultural drift', ecology: 'Wildlife growth',
}
const figure = (n: number): string => n.toLocaleString('en', { maximumFractionDigits: 3 })

const PAGE = 30
type Log = Awaited<ReturnType<typeof loadOwnerLog>>
/** Every intervention, newest first: from the permanent log of the shared world, or from the memory of a private one. */
export function Interventions({ world, rev }: { world: World; rev: number }) {
  const [shown, setShown] = useState(PAGE)
  const shared = useStore((s) => s.mode !== 'sandbox' && s.manifest?.worldId === s.world?.meta.id)
  const published = useStore((s) => `${s.manifest?.worldId} ${s.manifest?.sequence}`)
  const [log, setLog] = useState<Log | string | null>(null)
  useEffect(() => {
    if (!shared) return
    let gone = false
    loadOwnerLog().then((x) => { if (!gone) setLog(x) }, (e: unknown) => { if (!gone) setLog(errorText(e)) })
    return () => { gone = true }
  }, [shared, published])
  // Another world may have been opened while the log of the last one was still here.
  const read = shared && log !== null && typeof log === 'object' && log.world.meta.id === world.meta.id ? log : null
  const list = useMemo(() => (read ? loggedActs(read.world, read.lines, read.savedAt) : rememberedActs(world)), [read, world, rev])
  if (shared && !read && typeof log !== 'string') return <Note>Reading the permanent log.</Note>
  const missing = shared && !read && <Note>The permanent log could not be read, so this is only what the world itself remembers. Acts that were undone by going back to a snapshot are missing. {log as string}</Note>
  if (list.length === 0) return missing || <Empty>Nobody has intervened in {world.meta.name}. Everything that has happened here followed from its own past.</Empty>
  const failed = list.filter((i) => !i.ok).length, undone = list.filter((i) => i.undone).length
  return (
    <div className="gw-record">
      <Note>
        {list.length.toLocaleString('en')} {list.length === 1 ? 'intervention' : 'interventions'} recorded in {world.meta.name}
        {failed ? `, ${failed.toLocaleString('en')} of them refused by the engine` : ''}{undone ? `, ${undone.toLocaleString('en')} undone by going back to a snapshot` : ''}.
        {read && ' This log is permanent: nothing is ever removed from it.'}
      </Note>
      {missing}
      <ol>{list.slice(0, shown).map((i) => <InterventionRow key={i.key} world={read?.world ?? world} latest={world.history.nextEventId} item={i} />)}</ol>
      {list.length > shown && <Button onClick={() => setShown(shown + PAGE)}>Show older ones</Button>}
    </div>
  )
}
/** After a return to a snapshot an id can belong to somebody else, so without a noted name it is left out. */
function certain(command: GodCommand): GodCommand {
  const spec = specOf(command.kind)
  const unsure = spec?.params.filter((p) => ['person', 'settlement', 'civ', 'species', 'disease'].includes(p.type) && !command.names?.[p.name]).map((p) => p.name) ?? []
  return { ...command, params: Object.fromEntries(Object.entries(command.params).filter(([k]) => !unsure.includes(k))) }
}
function InterventionRow({ world, latest, item }: { world: World; latest: number; item: OwnerAct }) {
  const spec = specOf(item.command.kind)
  const facts = describeParams(world, spec, item.undone ? certain(item.command) : item.command).map(([k, v]) => `${k}: ${v}`)
  return (
    <li data-undone={item.undone || undefined}>
      <span className="gw-when">{formatDate(item.tick)}{item.at && <small>{formatWhen(item.at)}</small>}</span>
      <div>
        <strong>{spec?.label ?? humanize(item.command.kind)}</strong>
        {item.undone && <p className="gw-warn">Undone when the world went back to an earlier moment.</p>}
        <p className={item.ok ? undefined : 'gw-bad'}>{!item.ok && 'Refused: '}{item.result}</p>
        {item.note && <p>Reason given: {item.note}</p>}
        <p className="gw-quiet">{[...facts, item.by && `by ${item.by}`].filter(Boolean).join(' · ')}</p>
        {item.eventId > 0 && item.eventId < latest && <EntityLink to={{ kind: 'event', id: item.eventId }}>Open its event</EntityLink>}
      </div>
    </li>
  )
}

interface Change { rule: string; label: string; unit: string; about: string; from: number; now: number; steps: PhysicalRules['overrides'] }
const SETTING_LABELS: Record<string, string> = { yearsPerCycle: 'Years per scheduled run', maxPopulation: 'Population limit' }
/** Everything the owner ever changed, one entry per rule. */
function changesOf(world: World): Change[] {
  const { overrides } = world.rules
  return [...new Set(overrides.map((o) => o.rule))].map((rule) => {
    const steps = overrides.filter((o) => o.rule === rule)
    const info = RULES.find((r) => r.key === rule)
    const rate = rule.startsWith('rates.') ? RATE_LABELS[rule.slice(6) as keyof SimConfig['rates']] : undefined
    return { rule, label: info?.label ?? rate ?? SETTING_LABELS[rule] ?? humanize(rule), unit: info?.unit ?? (rate ? 'times normal' : ''), about: info?.about ?? '', from: steps[0]!.from, now: steps.at(-1)!.to, steps }
  })
}
const Changes = ({ list }: { list: Change[] }) => (
  <ul className="gw-changed">{list.map((c) => (
    <li key={c.rule} data-back={c.now === c.from || undefined}>
      <strong>{c.label}</strong>
      <span className="gw-now">{figure(c.now)} <small>{c.unit}</small></span>
      <p>{c.now === c.from ? 'Put back to the value it began with.' : `This world began with ${figure(c.from)}.`} {c.about}</p>
      <ul>{c.steps.map((s, i) => <li key={i}>{formatYear(s.tick)}: from {figure(s.from)} to {figure(s.to)}, by intervention {s.interventionId}{s.version !== undefined && `, rules version ${s.version}`}</li>)}</ul>
    </li>
  ))}</ul>
)

/** Changed physics first and apart, then the rules nobody touched, then the simulation's own settings. */
export function Rules({ world, rev }: { world: World; rev: number }) {
  const changes = useMemo(() => changesOf(world), [world, rev])
  const physics = changes.filter((c) => RULES.some((r) => r.key === c.rule))
  const settings = changes.filter((c) => !physics.includes(c))
  const natural = RULES.filter((r) => !physics.some((c) => c.rule === r.key))
  const rates = Object.entries(world.config.rates) as [keyof SimConfig['rates'], number][]
  return (
    <div className="gw-rules">
      <Note>Rules version {world.rules.version}. {world.rules.version === 1 ? 'Every command that changes a rule or setting makes a new version.' : 'Version 1 is what the world began with; every command that changes a rule or setting makes a new version.'}</Note>
      <section>
        <h3 className="gw-title">Changed by the owner</h3>
        {physics.length === 0 ? <Note>None. {world.meta.name} still runs on the physics it began with.</Note> : <Changes list={physics} />}
      </section>
      <section>
        <h3 className="gw-title">Natural rules</h3>
        <Note>Set when the world was generated and never touched since.</Note>
        <dl className="gw-natural">{natural.map((r) => (
          <div key={r.key}><dt>{r.label}</dt><dd>{figure(world.rules[r.key])} <small>{r.unit}</small></dd><p>{r.about}{world.rules[r.key] !== DEFAULT_RULES[r.key] && ` Most worlds start at ${figure(DEFAULT_RULES[r.key])}.`}</p></div>
        ))}</dl>
      </section>
      <section>
        <h3 className="gw-title">Simulation settings</h3>
        <Note>Not physics: how often things happen, 1 being normal, and how the simulation is run.</Note>
        {settings.length > 0 && <Changes list={settings} />}
        <dl className="gw-rates">
          {rates.map(([k, v]) => <div key={k} data-off={v !== DEFAULT_CONFIG.rates[k] || undefined}><dt>{RATE_LABELS[k] ?? humanize(k)}</dt><dd>{figure(v)}</dd></div>)}
          <div><dt>{SETTING_LABELS['yearsPerCycle']}</dt><dd>{figure(world.config.yearsPerCycle)}</dd></div>
          <div><dt>{SETTING_LABELS['maxPopulation']}</dt><dd>{figure(world.config.maxPopulation)}</dd></div>
        </dl>
      </section>
    </div>
  )
}
