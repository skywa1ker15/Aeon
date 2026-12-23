import { useMemo, useState } from 'react'
import { MAX_COMMANDS, parseEnvelope, validateCommand } from '../../../sim/god/commands.ts'
import type { World } from '../../../sim/types.ts'
import { publishedWorld } from '../../state/data.ts'
import { actions, useStore } from '../../state/store.ts'
import { Button, EntityLink, Field, Note, formatDate } from '../../ui/kit.tsx'
import { draftOf, dropCommand, envelopeOf, LATER, moveCommand, patchDesk, plainError, runOn, sharedTarget, specOf, tryCommands, useDesk } from './desk.ts'
import type { Desk, Queued, TrialLine } from './desk.ts'
import { describeParams } from './entities.ts'
import { copyText, download, repository, slug, workflowUrl } from './files.ts'

/** The commands collected so far, in the order they will run. */
export function CommandList({ world, rev, desk }: { world: World; rev: number; desk: string }) {
  const d = useDesk(desk)
  const own = useStore((s) => s.mode === 'sandbox')
  // A command that already worked on the copy may be pointless there now, yet still right for the shared world.
  const tried = new Set(own ? d.trial?.lines.filter((l) => l.status === 'done').map((l) => l.key) : [])
  const problems = useMemo(() => new Map(d.list.flatMap((q, i) => {
    const v = validateCommand(world, q.command)
    return v.ok ? [] : [[q.key, { text: plainError(specOf(q.command.kind)?.label ?? '', v.error), open: i > 0 && v.command !== undefined }] as const]
  })), [world, rev, d.list])
  const edit = (q: Queued): void => {
    const spec = specOf(q.command.kind)
    if (spec) patchDesk(desk, { kind: spec.kind, editing: q.key, drafts: { ...d.drafts, [spec.kind]: draftOf(spec, q.command) } })
  }
  return (
    <section aria-label="Command list">
      <h3 className="gw-title">Command list</h3>
      {d.list.length === 0 ? <Note>Nothing here yet. Set up a power and add it; commands run in the order of this list.</Note> : (
        <ol className="gw-list">
          {d.list.map((q, i) => {
            const spec = specOf(q.command.kind)
            const name = spec?.label ?? q.command.kind, problem = tried.has(q.key) ? undefined : problems.get(q.key)
            return (
              <li key={q.key} data-editing={q.key === d.editing || undefined}>
                <strong>{name}</strong>
                <p>{describeParams(world, spec, q.command).map(([k, v]) => `${k}: ${v}`).join(' · ')}</p>
                {spec?.destructive && <p className="gw-warn">Destructive</p>}
                {problem && <p className={problem.open ? 'gw-doubt' : 'gw-bad'}>Not valid as things stand. {problem.text}{problem.open && ` ${LATER}`}</p>}
                <div className="gw-tools">
                  <button type="button" onClick={() => edit(q)} aria-label={`Edit command ${i + 1}, ${name}`}>Edit</button>
                  <button type="button" disabled={i === 0} onClick={() => moveCommand(desk, i, i - 1)} aria-label={`Move command ${i + 1}, ${name}, earlier`}>Move up</button>
                  <button type="button" disabled={i === d.list.length - 1} onClick={() => moveCommand(desk, i, i + 1)} aria-label={`Move command ${i + 1}, ${name}, later`}>Move down</button>
                  <button type="button" onClick={() => dropCommand(desk, q.key)} aria-label={`Remove command ${i + 1}, ${name}`}>Remove</button>
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

function Outcome({ line }: { line: TrialLine }) {
  const events = useStore((s) => s.events)
  const after = useMemo(() => (line.eventId ? events.filter((e) => e.causes.includes(line.eventId)).sort((a, b) => b.importance - a.importance || a.id - b.id) : []), [events, line.eventId])
  return (
    <li data-status={line.status}>
      <strong>{specOf(line.command.kind)?.label ?? line.command.kind}</strong>
      <p className={line.status === 'refused' || line.status === 'error' ? 'gw-bad' : undefined}>{line.status === 'refused' && 'Refused: '}{line.status === 'error' && 'Failed: '}{line.text}</p>
      {line.eventId > 0 && <p><EntityLink to={{ kind: 'event', id: line.eventId }}>Open its event</EntityLink></p>}
      {after.length > 0 && (
        <div className="gw-after">
          <span>What followed</span>
          <ul>{after.slice(0, 5).map((e) => <li key={e.id}><EntityLink to={{ kind: 'event', id: e.id }}>{e.title}</EntityLink></li>)}</ul>
          {after.length > 5 && <span>and {after.length - 5} more events</span>}
        </div>
      )}
    </li>
  )
}

/** Runs the list on a copy in this browser and shows what the engine recorded. */
export function Trial({ world, desk }: { world: World; desk: string }) {
  const d = useDesk(desk)
  const mode = useStore((s) => s.mode)
  const shared = useStore(sharedTarget)
  const t = d.trial
  const busy = !!t?.busy
  const own = mode === 'sandbox'
  return (
    <section aria-label="Try the commands">
      <h3 className="gw-title">Try it</h3>
      <Note>{own ? `You are looking at a private ${shared ? 'copy' : 'world'}. Commands change it and nothing else.` : 'This makes a private copy of the world in this browser and applies the list to it. The shared world stays as it is.'}</Note>
      <div className="gw-inline">
        <Button tone={d.list.length ? 'main' : undefined} disabled={busy || d.list.length === 0} onClick={() => void tryCommands(desk, false)}>{own ? `Apply to this private ${shared ? 'copy' : 'world'}` : 'Try on a private copy'}</Button>
        {own && shared && <Button disabled={busy || d.list.length === 0} onClick={() => void tryCommands(desk, true)}>Try on a fresh copy</Button>}
      </div>
      <div aria-live="polite">
        {busy && <Note>{t.busy}.</Note>}
        {t?.error && <p className="gw-bad">The trial stopped: {t.error}</p>}
        {t && t.lines.length > 0 && <ol className="gw-results">{t.lines.map((l) => <Outcome key={l.key} line={l} />)}</ol>}
      </div>
      {own && t && t.lines.some((l) => l.status === 'done') && (
        <div className="gw-on">
          <span>{t.ranTo >= 0 ? `The copy has lived on to ${formatDate(t.ranTo).toLowerCase()}.` : `The copy is in ${formatDate(world.tick).toLowerCase()}. Let it live on to see the consequences.`}</span>
          <div className="gw-inline">
            {[1, 10, 50].map((y) => <Button key={y} disabled={busy} onClick={() => void runOn(desk, y)}>{y === 1 ? '1 year' : `${y} years`}</Button>)}
            <Button tone="quiet" onClick={() => actions.open('observe')}>See the planet</Button>
          </div>
        </div>
      )}
    </section>
  )
}

/** Turns the list into the file the owner workflow reads. */
export function Submit({ world, rev, desk }: { world: World; rev: number; desk: string }) {
  const d = useDesk(desk)
  const target = useStore(sharedTarget)
  const [said, setSaid] = useState('')
  const [shown, setShown] = useState(false)
  const repo = useMemo(() => repository(), [])
  const envelope = useMemo(() => (target ? envelopeOf(target, d) : null), [target, d])
  const mode = useStore((s) => s.mode), own = mode === 'sandbox'
  const manifest = useStore((s) => s.manifest)
  // A snapshot lies in the past, and a private copy has moved on and gives its newborn ids that belong to others in the shared world, so only the newest state of that world can judge the list.
  const errors = useMemo(() => {
    if (!envelope || d.list.length === 0) return []
    const judge = mode === 'live' ? world : publishedWorld()
    if (judge?.meta.id !== envelope.worldId) return d.list.length > MAX_COMMANDS ? [`One submission holds at most ${MAX_COMMANDS} commands; this list has ${d.list.length}.`] : []
    const r = parseEnvelope(judge, JSON.stringify(envelope))
    return r.ok ? [] : r.errors
  }, [envelope, world, rev, mode, manifest, d.list.length])
  if (!envelope) return (
    <section aria-label="Submit"><h3 className="gw-title">Submit to the shared world</h3><Note>This private world is not a copy of the shared one, so its commands work only here.</Note></section>
  )
  const compact = JSON.stringify(envelope)
  const destructive = destructiveIn(d)
  const off = d.list.length === 0
  return (
    <section aria-label="Submit">
      <h3 className="gw-title">Submit to the shared world</h3>
      <Note>Copy the commands, open the owner workflow, choose "Run workflow" and paste them into the first field. It refuses everyone but the owner and people the owner has named, and it checks every command again against the newest state of the world.</Note>
      <Field label="Reason, kept with the record"><input type="text" maxLength={500} value={d.note} onChange={(e) => patchDesk(desk, { note: e.target.value })} /></Field>
      {destructive && !off && <p className="gw-warn">Includes destructive commands: {destructive}.</p>}
      {errors.length > 0 && <p className="gw-bad">As things stand, the shared world would refuse this list and change nothing.{own && ' Whoever and whatever came into being on the private copy does not exist there.'}</p>}
      {errors.length > 0 && <ul className="gw-bad">{errors.slice(0, 6).map((e) => <li key={e}>{e}</li>)}</ul>}
      <div className="gw-inline">
        <Button disabled={off} onClick={() => void copyText(compact).then((ok) => { setSaid(ok ? `Copied ${countCommands(d)}.` : 'The browser refused to copy. Select the text below instead.'); if (!ok) setShown(true) })}>Copy commands</Button>
        <Button disabled={off} onClick={() => { const name = `${slug(world.meta.name)}-commands.json`; download(name, new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' })); setSaid(`Saving ${name} with ${countCommands(d)}.`) }}>Download file</Button>
        {repo && <a className="k-button" href={workflowUrl(repo)} target="_blank" rel="noreferrer">Open owner workflow</a>}
      </div>
      {!repo && <Note>This build does not know its repository. On GitHub, open the repository that publishes this page, then Actions, then the workflow file owner-command.yml.</Note>}
      <p className="k-note" aria-live="polite">{said}</p>
      {!off && <details className="gw-json" open={shown} onToggle={(e) => setShown(e.currentTarget.open)}><summary>Show the text</summary><pre tabIndex={0}>{JSON.stringify(envelope, null, 2)}</pre></details>}
    </section>
  )
}
const countCommands = (d: Desk): string => `${d.list.length} ${d.list.length === 1 ? 'command' : 'commands'}`
const destructiveIn = (d: Desk): string => [...new Set(d.list.map((q) => specOf(q.command.kind)).filter((s) => s?.destructive).map((s) => s!.label))].join(', ')
