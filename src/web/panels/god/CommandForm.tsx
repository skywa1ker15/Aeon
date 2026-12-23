import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { namesIn, validateCommand } from '../../../sim/god/commands.ts'
import type { CommandSpec, World } from '../../../sim/types.ts'
import { getState } from '../../state/store.ts'
import { Button, Note, formatDate } from '../../ui/kit.tsx'
import { Confirm, ParamField } from './controls.tsx'
import { commandOf, keepCommand, LATER, missingFields, newDraft, patchDesk, plainError, useDesk } from './desk.ts'

/** Settings of one power, checked against the shown world as they change. */
export function CommandForm({ world, rev, desk, spec }: { world: World; rev: number; desk: string; spec: CommandSpec }) {
  const d = useDesk(desk)
  const [asking, setAsking] = useState(false)
  const [said, setSaid] = useState('')
  const fresh = useMemo(() => newDraft(spec, getState().selection), [spec])
  const draft = d.drafts[spec.kind] ?? fresh
  const command = useMemo(() => commandOf(spec, draft), [spec, draft])
  const missing = missingFields(spec, draft)
  const check = useMemo(() => (missing.length ? null : validateCommand(world, command)), [world, rev, command, missing.length])
  const place = d.list.findIndex((q) => q.key === d.editing) + 1
  // What an earlier command in the list may still change is a warning, not an obstacle.
  const later = place > 1 || (place === 0 && d.list.length > 0)
  const doubt = later && check?.ok === false && check.command !== undefined
  const ready = check?.ok === true || doubt

  const keep = (): void => {
    if (!ready || !check?.command) return
    const names = namesIn(world, spec.params, check.command)
    const at = keepCommand(desk, { ...check.command, ...(Object.keys(names).length > 0 && { names }) })
    setAsking(false)
    setSaid(place ? `Command ${at} is updated.` : `Added as command ${at}.`)
    // Keep the settings: the next command is often a small variation.
  }
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (!ready) return
    setSaid('')
    if (spec.destructive) setAsking(true)
    else keep()
  }
  return (
    <form className="gw-form" onSubmit={submit} noValidate aria-label={spec.label}>
      <h3 className="gw-title">{spec.label}</h3>
      <p className="gw-about">{spec.description}</p>
      {spec.params.map((p) => (
        <ParamField key={p.name} world={world} spec={p} value={draft[p.name] ?? ''}
          onChange={(v) => { patchDesk(desk, { drafts: { ...d.drafts, [spec.kind]: { ...draft, [p.name]: v } } }); setAsking(false); setSaid('') }} />
      ))}
      {spec.params.length === 0 && <Note>This power has no settings.</Note>}
      {spec.runner && <Note>Only the owner workflow can run this one. You can add it to the list and export it, but the private copy skips it.</Note>}
      <p className="gw-check-line" data-bad={(!said && check?.ok === false && !doubt) || undefined} data-doubt={(!said && doubt) || undefined} aria-live="polite">
        {said || (missing.length ? `Still needed: ${missing.join(', ').toLowerCase()}.` : check?.ok === false ? `${plainError(spec.label, check.error)}${doubt ? ` ${LATER}` : ''}` : `Valid for ${world.meta.name}, ${formatDate(world.tick).toLowerCase()}.`)}
      </p>
      {asking
        ? <Confirm question={`"${spec.label}" removes things the world cannot bring back on its own. Add it to the list?`} action={place ? 'Update command' : 'Add command'} keep="Keep editing" onConfirm={keep} onCancel={() => setAsking(false)} />
        : (
          <div className="gw-inline">
            <Button type="submit" tone={d.list.length === 0 || place ? 'main' : undefined} disabled={!ready}>{place ? `Update command ${place}` : 'Add to the list'}</Button>
            {place > 0 && <Button tone="quiet" onClick={() => patchDesk(desk, { editing: 0 })}>Stop editing</Button>}
          </div>
        )}
    </form>
  )
}
