import { useEffect, useId, useRef, useState } from 'react'
import { abandoned, deleteSave, loadSave, saveLocal } from '../state/data.ts'
import type { LocalSave } from '../state/data.ts'
import { getState, setState, useStore } from '../state/store.ts'
import { getQuestion, useQuestion } from '../state/unsaved.ts'
import type { Question } from '../state/unsaved.ts'
import { Button, formatYear } from '../ui/kit.tsx'
import { settle } from '../worker/client.ts'
import { readPref, writePref } from './prefs.ts'
import './private.css'

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The one question before an unsaved private world is closed, wherever that began. */
export function LeaveQuestion() {
  const question = useQuestion()
  return question && <Ask question={question} />
}
function Ask({ question }: { question: Question }) {
  const world = useStore((s) => s.world)
  const box = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    const el = box.current!
    el.showModal()
    return () => el.close()
  }, [])
  if (!world) return null
  const save = async (): Promise<void> => {
    setSaving(true)
    setProblem('')
    try {
      await settle()
      const now = getState().world!
      await saveLocal(`${now.meta.name}, ${formatYear(now.tick).toLowerCase()}`)
      // The question may have been withdrawn while the browser was writing.
      if (getQuestion() === question) question.answer(true)
    } catch (e) {
      setProblem(`The world was not saved, so it stays open. ${errorText(e)}`)
      setSaving(false)
    }
  }
  return (
    <dialog ref={box} className="sh-ask" aria-labelledby={`${id}-h`} aria-describedby={`${id}-p`} onCancel={(e) => { e.preventDefault(); if (!saving) question.answer(false) }}
      /* A second Escape closes it whatever the page says. */
      onClose={() => { if (!box.current?.open && !saving && getQuestion() === question) question.answer(false) }}>
      <h2 id={`${id}-h`}>Keep this private world?</h2>
      <p id={`${id}-p`}>{world.meta.name} has reached {formatYear(world.tick).toLowerCase()} in this browser and has changes you have not saved. {question.what} closes it.</p>
      {problem && <p className="sh-ask-bad" role="alert">{problem}</p>}
      <div className="sh-row">
        <Button tone="main" disabled={saving} onClick={() => void save()}>{saving ? 'Saving' : 'Save it and continue'}</Button>
        <Button tone="danger" disabled={saving} onClick={() => question.answer(true)}>Continue without saving</Button>
        <Button tone="quiet" disabled={saving} autoFocus onClick={() => question.answer(false)}>Go back</Button>
      </div>
    </dialog>
  )
}

/** A private world that was open and unsaved when its page was closed. Offered until it is opened, deleted or put off. */
export function LeftOver({ className }: { className: string }) {
  // Over a world an error has the strip to itself; without one there is nothing else to look at.
  const free = useStore((s) => s.mode === 'live' && s.status !== 'loading' && (s.status === 'ready' || s.world === null))
  const [list, setList] = useState<LocalSave[]>([])
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    // Without storage there is nothing to offer; saving says so itself.
    abandoned().then((all) => { if (readPref('left-over') !== all[0]?.key) setList(all) }).catch(() => {})
  }, [])
  const [first] = list
  if (!first || !free) return null
  const run = (work: () => Promise<unknown>) => (): void => {
    setBusy(true)
    work().then(() => setList([]), (e: unknown) => setState({ statusText: `The private world from your last visit could not be opened. ${errorText(e)}` })).finally(() => { setBusy(false); setAsking(false) })
  }
  const later = (): void => { writePref('left-over', first.key); setList([]) }
  return (
    <div className={className} role="status">
      <p>{first.worldName} was still open as a private world, unsaved, when you last left. This browser kept it at {formatYear(first.tick).toLowerCase()}, with {first.population.toLocaleString('en')} people.{list.length > 1 && ` ${list.length - 1} more ${list.length === 2 ? 'is' : 'are'} listed under Worlds.`}</p>
      <button type="button" className="k-link" disabled={busy} onClick={run(() => loadSave(first.key))}>{busy ? 'Opening it' : 'Open it'}</button>
      {asking
        ? <button type="button" className="k-link" disabled={busy} onClick={run(() => deleteSave(first.key))}>Delete it for good</button>
        : <button type="button" className="k-link" disabled={busy} onClick={() => setAsking(true)}>Delete</button>}
      <button type="button" className="k-link" disabled={busy} onClick={later}>Not now</button>
    </div>
  )
}
