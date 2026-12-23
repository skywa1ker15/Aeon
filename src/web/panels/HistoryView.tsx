import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { chronicle, eventsFor } from '../../sim/history/query.ts'
import type { HistoryScope } from '../../sim/history/query.ts'
import { sentences } from '../../sim/history/phrases.ts'
import type { HistoricalEvent, World } from '../../sim/types.ts'
import { findChildren, findPerson } from '../state/data.ts'
import { FAMILY_LIMIT, readFamily } from '../state/family.ts'
import type { FamilyRecords } from '../state/family.ts'
import { actions, useStore } from '../state/store.ts'
import { cellOf } from '../shell/entity.ts'
import { Button, Empty, Field, Tabs } from '../ui/kit.tsx'
import './history.css'
import { Compare } from './historyCompare.tsx'
import { Descent } from './historyDescent.tsx'
import { choices, EntityPicker, PeriodSlider, scopeId, SCOPES, spanText, StoredStatus, useScopeFacts, useStoredEvents, yearNumber } from './historyParts.tsx'
import type { Curve, ScopeKind } from './historyParts.tsx'
import { DETAIL, page, setReading, useReading } from './historyReading.ts'
import type { Mode, Reading } from './historyReading.ts'

type Chapter = ReturnType<typeof chronicle>[number]
const LEVELS: { value: number; label: string }[] = [
  { value: 0, label: 'Everything, with births and deaths' }, { value: 1, label: 'Local events and up' }, { value: 2, label: 'Notable events and up' }, { value: 3, label: 'Major events and up' }, { value: 4, label: 'Turning points only' },
]
/** Written history of the world, comparison of two parts of it, and the rise and end of civilizations. */
export function HistoryView() {
  const world = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  const reading = useReading(), set = setReading
  const scroller = useRef<HTMLDivElement>(null)
  // A record beside this view can open another chronicle while it is on screen.
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = page.scroll }, [reading.scope])
  if (!world) return <div className="hist-root"><div className="hist-scroll"><div className="hist-top"><h1>History</h1><Empty>No world is open.</Empty></div></div></div>
  return (
    <div className="hist-root">
      <div className="hist-scroll" ref={scroller} onScroll={(e) => { page.scroll = e.currentTarget.scrollTop }}>
        <nav className="hist-modes" aria-label="Ways to read history">
          <Tabs<Mode> label="Ways to read history" value={reading.mode} onChange={(mode) => { set({ mode }); scroller.current?.scrollTo(0, 0) }}
            tabs={[{ id: 'chronicle', label: 'Chronicle' }, { id: 'compare', label: 'Compare' }, { id: 'descent', label: 'Splits and mergers' }]} />
        </nav>
        {reading.mode === 'chronicle' && <Chronicle world={world} rev={rev} reading={reading} set={set} />}
        {reading.mode === 'compare' && <><header className="hist-top"><h1>Compare</h1></header><Compare world={world} rev={rev} /></>}
        {reading.mode === 'descent' && <><header className="hist-top"><h1>Splits and mergers</h1></header><Descent world={world} rev={rev} /></>}
      </div>
    </div>
  )
}

interface Kin extends FamilyRecords { id: number; /** The archive of the dead is being read for this family. */ busy: boolean }
const NO_KIN: Kin = { id: 0, records: [], since: -1, capped: false, gaps: false, busy: false }
/** Dead relatives of a person, up and down the line, so a family's story reaches beyond the living. Read again as a private copy runs on. */
function useFamilyRecords(w: World, scope: HistoryScope): Kin {
  const [kin, setKin] = useState(NO_KIN)
  const mode = useStore((s) => s.mode)
  const id = scope.kind === 'family' && scope.id > 0 ? scope.id : 0
  const latest = useRef(w)
  latest.current = w
  useEffect(() => {
    setKin(id ? { ...NO_KIN, id, busy: true } : NO_KIN)
    if (!id) return
    let live = true, timer: ReturnType<typeof setTimeout> | undefined
    const read = async (): Promise<void> => {
      const at = latest.current
      const found = await readFamily(at, id, { person: findPerson, children: findChildren })
      if (!live) return
      setKin({ ...found, id, busy: false })
      const watch = (): void => { timer = setTimeout(() => { if (latest.current.tick === at.tick) watch(); else void read() }, 2000) }
      watch()
    }
    void read()
    return () => { live = false; clearTimeout(timer) }
  }, [id, w.meta.id, mode])
  return kin.id === id ? kin : NO_KIN
}

function Chronicle({ world: w, rev, reading, set }: { world: World; rev: number; reading: Reading; set: (r: Partial<Reading>) => void }) {
  const { scope, least } = reading
  const loaded = useDeferredValue(useStore((s) => s.events))
  const version = useDeferredValue(rev)
  const selection = useStore((s) => s.selection)
  const { records, since, capped, gaps, busy: tracing } = useFamilyRecords(w, scope)
  const about = useScopeFacts(w, scope, rev)
  // A family's story starts with its earliest known member.
  const facts = since < 0 ? about : { ...about, from: since }
  const from = Math.max(facts.from, reading.period?.from ?? facts.from), to = Math.max(from + 1, Math.min(facts.to, reading.period?.to ?? facts.to))
  const stored = useStoredEvents(from, to, least < 3)

  const own = useMemo(() => eventsFor(w, loaded, scope, records), [w, version, loaded, scope, records])
  // A period ends where the next one starts, so its last moment counts only when nothing follows.
  const last = to >= facts.to ? to : to - 1
  const told = useMemo(() => own.filter((e) => e.tick >= from && e.tick <= last && e.importance >= least), [own, from, last, least])
  const chapters = useMemo(() => chronicle(w, told, scope, records), [w, told, scope, records])
  const byId = useMemo(() => new Map(told.map((e) => [e.id, e])), [told])

  const curve = useMemo((): Curve | null => {
    if (scope.kind === 'civ' || scope.kind === 'settlement') {
      const s = (scope.kind === 'civ' ? w.civs : w.settlements).get(scope.id)?.series
      return s ? { label: 'Population', tick: s.tick, value: s.population } : null
    }
    if (scope.kind === 'person') return null
    return { label: 'World population', tick: w.stats.tick, value: w.stats.population }
  }, [w, rev, scope])
  const eras = w.history.eras.filter((e) => e.fromTick < facts.to && (e.toTick < 0 || e.toTick > facts.from))
  const era = reading.period ? eras.findIndex((e) => e.fromTick === reading.period!.from && (e.toTick < 0 ? w.tick : e.toTick) === reading.period!.to) : -1

  const choose = (kind: ScopeKind): void => {
    if (kind === 'planet') { set({ scope: { kind }, period: null, least: DETAIL.planet }); return }
    // Starts with what is selected, or with the most important one of its kind.
    const here = kind === 'region' && selection ? cellOf(w, loaded, selection) : -1
    const same = selection && (selection.kind === kind || (kind === 'family' && selection.kind === 'person')) ? selection.id : 0
    const id = here >= 0 ? w.planet.region[here]! : same || scopeSwap(scope, kind) || (choices(w, kind, '', { events: loaded })[0]?.id ?? -1)
    set({ scope: { kind, id }, period: null, least: DETAIL[kind] })
  }
  const nobody = scope.kind !== 'planet' && scope.id < 0
  const person = facts.name.replace(/^The family of /, '')
  const title = scope.kind === 'planet' ? `The history of ${facts.name}` : facts.name

  return (
    <>
      <header className="hist-top">
        <h1>{nobody ? 'Nothing to tell yet' : title}</h1>
        {!nobody && <p>{told.length > 0 ? `${told.length === 1 ? 'One recorded event' : `${told.length.toLocaleString('en')} recorded events`}, ${spanText(from, to, w.tick)}. Select any sentence to open its event.` : `${sentenceStart(spanText(from, to, w.tick))}.`}</p>}
        <div className="hist-controls">
          <Field label="Chronicle of"><select value={scope.kind} onChange={(e) => choose(e.target.value as ScopeKind)}>{SCOPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field>
          {scope.kind !== 'planet' && <EntityPicker world={w} kind={scope.kind} value={scopeId(scope)} name={nobody ? '' : person} label="Name" onPick={(id) => set({ scope: { kind: scope.kind as 'civ', id }, period: null })} />}
          <Field label="Tell"><select value={least} onChange={(e) => set({ least: +e.target.value })}>{LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></Field>
          {eras.length > 0 && scope.kind !== 'person' && (
            <Field label="Years"><select value={!reading.period ? 'all' : era < 0 ? 'own' : era} onChange={(e) => { const x = eras[+e.target.value]; set({ period: x ? { from: x.fromTick, to: x.toTick < 0 ? w.tick : x.toTick } : null }) }}>
              <option value="all">All of them</option>{reading.period && era < 0 && <option value="own" disabled>Chosen below</option>}{eras.map((x, i) => <option key={x.fromTick} value={i}>{x.name}</option>)}
            </select></Field>
          )}
          <Button disabled={!chapters.length} onClick={() => download(`${facts.name} chronicle.txt`, asText(w, title, from, to, told.length, chapters))}>Save as text</Button>
        </div>
        {!nobody && facts.to - facts.from > 8 && <PeriodSlider start={facts.from} end={facts.to} from={from} to={to} curve={curve} marks={eras.slice(1).map((e) => e.fromTick)} onChange={(a, b) => set({ period: a <= facts.from && b >= facts.to - 4 ? null : { from: a, to: b } })} />}
        <div className="hist-status" aria-live="polite">
          {tracing && <p>Reading the archive of the dead for the relatives of {person}.</p>}
          {capped && <p>This family is very large. Its story covers the ancestors on record and the first {FAMILY_LIMIT} descendants found.</p>}
          {!capped && gaps && <p>The records of some relatives were not found, so their part of the story may be missing.</p>}
          <StoredStatus stored={stored} />
        </div>
      </header>
      {chapters.length > 0
        ? <Book chapters={chapters} events={byId} selected={selection?.kind === 'event' ? selection.id : 0} />
        : !stored.busy && (
          <div className="hist-blank">
            <Empty>{nobody ? `This world has no ${scope.kind === 'civ' ? 'civilization' : scope.kind} to write about yet.` : own.length > 0 ? 'Nothing this important happened in these years.' : 'No recorded event concerns this yet.'}</Empty>
            {own.length > 0 && <Button onClick={() => set({ least: 0, period: null })}>Tell everything</Button>}
          </div>
        )}
    </>
  )
}
const sentenceStart = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
/** Person and family scopes share their id. */
const scopeSwap = (was: HistoryScope, kind: ScopeKind): number => ((was.kind === 'person' && kind === 'family') || (was.kind === 'family' && kind === 'person') ? was.id : 0)

/** Contents beside the text. Chapters far from the screen keep their height but not their text. */
function Book({ chapters, events, selected }: { chapters: Chapter[]; events: Map<number, HistoricalEvent>; selected: number }) {
  const text = useRef<HTMLDivElement>(null)
  const contents = useRef<HTMLElement>(null)
  const [near, setNear] = useState<ReadonlySet<number>>(new Set([0, 1]))
  const [at, setAt] = useState(0)
  useEffect(() => {
    const root = text.current?.closest('.hist-scroll') ?? null
    const parts = [...(text.current?.children ?? [])]
    const seen = new IntersectionObserver((entries) => setNear((was) => {
      const now = new Set(was)
      for (const e of entries) { const i = parts.indexOf(e.target); if (e.isIntersecting) now.add(i); else now.delete(i) }
      return now
    }), { root, rootMargin: '1200px 0px' })
    // The chapter under the upper third of the screen is the one being read.
    const read = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) setAt(parts.indexOf(e.target)) }, { root, rootMargin: '-30% 0px -65% 0px' })
    parts.forEach((p) => { seen.observe(p); read.observe(p) })
    return () => { seen.disconnect(); read.disconnect() }
  }, [chapters.length])
  // Long lists of chapters follow the reader. Only the list scrolls, never the page.
  useEffect(() => {
    const nav = contents.current, on = nav?.querySelector<HTMLElement>('[aria-current]')
    if (nav && on) { const top = on.offsetTop - nav.offsetTop; if (top < nav.scrollTop + 40 || top + on.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = top - nav.clientHeight / 3 }
  }, [at])
  const go = (i: number): void => {
    const part = text.current?.children[i] as HTMLElement | undefined
    part?.scrollIntoView({ block: 'start' })
    part?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
  }
  return (
    <div className="hist-book">
      <nav className="hist-contents" aria-label="Chapters" ref={contents}>
        <h2>Chapters</h2>
        <ol>{chapters.map((c, i) => (
          <li key={i}><button type="button" aria-current={i === at ? 'true' : undefined} onClick={() => go(i)}>{c.title}<small>{years(c)}</small></button></li>
        ))}</ol>
      </nav>
      <details className="hist-jump"><summary>{chapters.length === 1 ? 'One chapter' : `${chapters.length} chapters`}</summary>
        <ol>{chapters.map((c, i) => <li key={i}><button type="button" onClick={(e) => { e.currentTarget.closest('details')!.open = false; go(i) }}>{c.title}<small>{years(c)}</small></button></li>)}</ol>
      </details>
      <article className="hist-text" ref={text}>
        {chapters.map((c, i) => <ChapterText key={i} chapter={c} events={events} shown={near.has(i)} selected={selected} />)}
      </article>
    </div>
  )
}
const years = (c: Chapter): string => (c.toTick < 0 ? `Since year ${yearNumber(c.fromTick)}` : yearNumber(c.fromTick) === yearNumber(c.toTick) ? `Year ${yearNumber(c.fromTick)}` : `Years ${yearNumber(c.fromTick)} to ${yearNumber(c.toTick)}`)

const ChapterText = memo(function ChapterText({ chapter, events, shown, selected }: { chapter: Chapter; events: Map<number, HistoricalEvent>; shown: boolean; selected: number }) {
  const letters = chapter.paragraphs.reduce((n, p) => n + p.text.length, 0)
  const text = useMemo(() => (shown ? chapter.paragraphs.map((p) => ({ runs: linkSentences(p.text, p.eventIds, events), rest: p.eventIds })) : null), [chapter, events, shown])
  return (
    <section style={text ? undefined : { minHeight: 90 + (letters / 66) * 30 + chapter.paragraphs.length * 22 }}>
      <h2 tabIndex={-1}>{chapter.title}</h2>
      <p className="hist-when">{years(chapter)}</p>
      {text?.map((p, i) => {
        const first = events.get(p.runs.find((r) => r.event)?.event ?? 0)
        // A line that only counts what else happened lists those events on request.
        if (!first) return <Tally key={i} text={p.runs.map((r) => r.text).join(' ')} events={p.rest.map((id) => events.get(id)).filter((e) => e !== undefined)} />
        return (
          <div className="hist-par" key={i}>
            <span className="hist-at" aria-hidden="true">{yearNumber(first.tick)}</span>
            <p>{p.runs.map((r, k) => [k > 0 && ' ', r.event
              ? <a key={k} href={`#event-${r.event}`} aria-current={r.event === selected || undefined} onClick={(e) => { e.preventDefault(); actions.select({ kind: 'event', id: r.event }) }}>{r.text}</a>
              : r.text])}</p>
          </div>
        )
      })}
    </section>
  )
})

function Tally({ text, events }: { text: string; events: HistoricalEvent[] }) {
  const [open, setOpen] = useState(false)
  if (!events.length) return <div className="hist-par"><p>{text}</p></div>
  return (
    <div className="hist-par hist-tally">
      <p>{text}</p>
      <button type="button" className="k-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide the list' : events.length === 1 ? 'Show this event' : `Show ${events.length} of these events`}</button>
      {open && <ul>{events.map((e) => <li key={e.id}><span>{yearNumber(e.tick)}</span><button type="button" className="k-link" onClick={() => actions.select({ kind: 'event', id: e.id })}>{e.title}</button></li>)}</ul>}
    </div>
  )
}

interface Run { text: string; event: number }
const plain = (s: string): string => s.trim().replace(/[.;,!?\s]+$/, '').toLowerCase()
/**
 * Ties each sentence to the event it was written from. The chronicle quotes descriptions, causes and
 * consequences word for word, so a sentence belongs to the event whose words it contains; short
 * follow-ups ("The count was ...") belong to the event before them.
 */
export function linkSentences(text: string, eventIds: readonly number[], events: ReadonlyMap<number, HistoricalEvent>): Run[] {
  const sources = eventIds.map((id) => events.get(id)).filter((e) => e !== undefined).map((e) => ({
    id: e.id, quotes: [...sentences(e.description || e.title), e.title, e.cause, ...e.consequences].map(plain).filter((q) => q.length > 7),
  }))
  const out: Run[] = []
  let current = 0
  for (const s of sentences(text)) {
    const low = s.toLowerCase()
    let best = 0, length = 0
    for (const x of sources) for (const q of x.quotes) if (q.length > length && low.includes(q)) { best = x.id; length = q.length }
    current = best || current || (sources.length === 1 ? sources[0]!.id : 0)
    const last = out.at(-1)
    if (last && last.event === current) last.text += ` ${s}`
    else out.push({ text: s, event: current })
  }
  return out
}

function asText(w: World, title: string, from: number, to: number, events: number, chapters: Chapter[]): string {
  const wrap = (s: string): string => s.split(' ').reduce((lines, word) => { const l = lines.at(-1)!; if (l.length + word.length < 78) lines[lines.length - 1] = l ? `${l} ${word}` : word; else lines.push(word); return lines }, ['']).join('\n')
  return [
    title, '='.repeat(title.length), '', wrap(`World ${w.meta.name}, seed "${w.meta.seed}". ${sentenceStart(spanText(from, to, w.tick))}, written in year ${yearNumber(w.tick)} from ${events.toLocaleString('en')} recorded events.`), '',
    ...chapters.flatMap((c) => ['', c.title, `${years(c)}`, '-'.repeat(Math.max(c.title.length, years(c).length)), '', ...c.paragraphs.flatMap((p) => [wrap(p.text), ''])]),
  ].join('\n')
}
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name.replace(/[\\/:*?"<>|]/g, '') })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
