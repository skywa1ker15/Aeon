import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { actions, getState, useStore } from '../state/store.ts'
import { cellOf } from './entity.ts'
import { useDead } from '../state/dead.ts'
import { buildIndex, pastPeople, search } from './searchIndex.ts'
import type { Hit } from './searchIndex.ts'

/** Finds anything with a name in the shown world. Choosing a result opens its record and turns the planet to it. */
export function Search({ onClose, onPick }: { onClose: () => void; onPick: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [text, setText] = useState('')
  const [at, setAt] = useState(0)
  const world = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  const query = useDeferredValue(text)
  const named = useMemo(() => (world ? buildIndex(world) : []), [world, rev])
  const typed = query.trim() !== ''
  const past = useDead(typed)
  const index = useMemo(() => (world && past.list.length > 0 ? [...named, ...pastPeople(world, past.list)] : named), [world, named, past.list])
  const { hits, total } = useMemo(() => search(index, query), [index, query])
  const current = Math.min(at, hits.length - 1)

  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [current])

  const pick = (hit: Hit | undefined): void => {
    const { world: w, events } = getState()
    if (!hit || !w) return
    const cell = cellOf(w, events, hit.to)
    actions.select(hit.to)
    if (cell >= 0) actions.flyTo(cell, 'globe')
    onPick()
  }
  return (
    <dialog ref={dialog} className="sh-search" aria-label="Search this world" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close() }}>
      <div className="sh-search-in">
        <div className="sh-search-bar">
          <input type="text" role="combobox" autoFocus autoComplete="off" spellCheck={false} aria-label="Search people, places, civilizations and species" placeholder="Search people, places, civilizations, species"
            aria-expanded={hits.length > 0} aria-controls="sh-hits" aria-activedescendant={hits[current] ? `sh-hit-${current}` : undefined} value={text}
            onChange={(e) => { setText(e.target.value); setAt(0) }}
            onKeyDown={(e) => {
              const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
              if (step && hits.length) { e.preventDefault(); setAt((current + step + hits.length) % hits.length) }
              if (e.key === 'Enter') { e.preventDefault(); pick(hits[current]) }
            }} />
          <button type="button" className="sh-tool" onClick={() => dialog.current?.close()}>Close</button>
        </div>
        <ul id="sh-hits" ref={list} role="listbox" aria-label="Results">
          {hits.map((hit, i) => [
            hit.group !== hits[i - 1]?.group && <li key={hit.group} role="presentation" className="sh-hit-group">{hit.group}</li>,
            <li key={`${hit.to.kind}${hit.to.id}`} id={`sh-hit-${i}`} role="option" aria-selected={i === current} onPointerMove={() => { if (i !== current) setAt(i) }} onClick={() => pick(hit)}>
              <span>{hit.name}</span><span>{hit.about}</span>
            </li>,
          ])}
        </ul>
        <p className="sh-search-foot" role="status">
          {typed ? (hits.length ? (total > hits.length ? `The best ${hits.length} of ${total.toLocaleString('en')} matches. Type more to narrow them.` : `${total} ${total === 1 ? 'match' : 'matches'}`) : past.busy ? '' : `Nothing here is called “${query.trim()}”.`) : 'Everyone and everything that has a name, past or present.'}
          {past.busy && ' Reading the names of the dead.'}
          {past.error && ` The names of the dead could not be read. ${past.error}`}
          {!past.busy && past.unread > 0 && <> Names of the dead are in {past.unread} more files. <button type="button" className="k-link" onClick={past.read}>Search them too</button></>}
        </p>
      </div>
    </dialog>
  )
}
