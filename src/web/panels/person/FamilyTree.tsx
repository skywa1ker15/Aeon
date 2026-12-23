import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { World } from '../../../sim/types.ts'
import { Button } from '../../ui/kit.tsx'
import { actions } from '../../state/store.ts'
import { familyOf } from './kin.ts'
import type { Family, Reader } from './kin.ts'
import type { Subject } from './model.ts'
import { Portrait } from './Portrait.tsx'
import { dates, plural } from './words.ts'

/** Heights of the three upper generations, in pixels. The connecting lines are drawn from these. */
const ROW = { elders: 0, parents: 106, self: 222 }
const FACE = { elders: 40, parents: 46, self: 72 }
const SIBLINGS = 6, GRANDCHILDREN = 8, CHILDREN = 14

const word = (s: Subject, female: string, male: string): string => (s.sex ? male : female)

/** Three generations up and two down around one person. Choosing a relative moves the tree to them. */
export function FamilyTree({ w, kin, home }: { w: World; kin: Reader; home: Subject }) {
  const [centre, setCentre] = useState(home.id)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const box = useRef<HTMLDivElement>(null)
  const moved = useRef(false)
  const fam = useMemo<Family | null>(() => familyOf(kin, centre) ?? familyOf(kin, home.id), [kin, centre, home.id])
  // After a move the focus follows, so the keyboard stays in the tree.
  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    box.current?.querySelector<HTMLElement>('[data-self]')?.focus({ preventScroll: true })
  }, [fam?.centre.id])
  if (!fam) return null
  const c = fam.centre
  const go = (id: number): void => { moved.current = true; setOpen(new Set()); setCentre(id) }
  const toggle = (key: string): void => setOpen((o) => { const n = new Set(o); if (!n.delete(key)) n.add(key); return n })

  /** Arrow keys move to the nearest person in that direction, whatever the layout. */
  const onKeyDown = (e: KeyboardEvent): void => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    const from = (e.target as HTMLElement).closest<HTMLElement>('[data-kin]')
    if (!dir || !from) return
    e.preventDefault()
    const mid = (n: HTMLElement): [number, number] => { const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] }
    const [x, y] = mid(from)
    // People ahead within a wide cone; those straight ahead count as nearer.
    let best: HTMLElement | null = null, score = Infinity
    for (const n of box.current!.querySelectorAll<HTMLElement>('[data-kin]')) {
      if (n === from) continue
      const [nx, ny] = mid(n), along = (nx - x) * dir[0]! + (ny - y) * dir[1]!, off = Math.abs((nx - x) * dir[1]!) + Math.abs((ny - y) * dir[0]!)
      if (along > 6 && off < along * 1.6 && along + off < score) { score = along + off; best = n }
    }
    best?.focus()
  }

  /** `note` stands before the dates, for a bond that the place in the tree does not show. */
  const node = (id: number, role: (s: Subject) => string, kind: 'face' | 'line', size = 0, note = '') => {
    const s = kin.subject(id)
    if (!s) return <span className="pt-blank">{s === undefined ? 'Reading the record' : 'No record found'}</span>
    const self = id === c.id
    return (
      <button type="button" data-kin={id} data-self={self || undefined} data-gone={s.died >= 0 || undefined} className={`pt-node pt-${kind}`} tabIndex={self ? 0 : -1} aria-current={self || undefined}
        aria-label={`${s.name}, ${role(s)}, ${dates(s, w.tick)}`} title={s.name} onClick={() => { if (!self) go(id) }}>
        {size > 0 && <span className="pt-frame" style={{ width: size, height: size }}><Portrait w={w} s={s} crop="face" /></span>}
        <span className="pt-name">{s.given || s.name}</span><small>{note && `${role(s)}, `}{dates(s, w.tick)}</small>
      </button>
    )
  }

  const place = (x: number, top: number, width: string) => ({ left: `${x}%`, top, width })
  const elders = fam.grandparents.some((g) => g > 0)
  const parents = fam.mother > 0 || fam.father > 0
  const lift = elders ? 0 : parents ? ROW.parents : ROW.self
  const y = (row: keyof typeof ROW): number => ROW[row] - lift
  const siblings = open.has('siblings') ? fam.siblings : fam.siblings.slice(0, SIBLINGS)
  const kids = open.has('children') ? fam.children : fam.children.slice(0, CHILDREN)
  const siblingTop = y('self') + 24
  const upper = Math.max(y('self') + 130, siblings.length ? siblingTop + siblings.length * 36 + (fam.siblings.length > SIBLINGS ? 34 : 6) : 0, y('self') + 12 + fam.partners.length * 88)
  // Connecting lines: x in percent of the width, y in pixels.
  const lines: string[] = []
  const joint = (x0: number, x1: number, top: number, face: number, x: number, bottom: number): void => { lines.push(`M${x0} ${top + face / 2}H${x1}M${x} ${top + face / 2}V${bottom}`) }
  const [mm, mf, fm, ff] = fam.grandparents
  if (elders) {
    if (mm || mf) joint(mm ? 12.5 : 25, mf ? 37.5 : 25, y('elders'), FACE.elders, 25, y('parents'))
    if (fm || ff) joint(fm ? 62.5 : 75, ff ? 87.5 : 75, y('elders'), FACE.elders, 75, y('parents'))
  }
  if (parents) joint(fam.mother ? 25 : 50, fam.father ? 75 : 50, y('parents'), FACE.parents, 50, y('self'))
  if (siblings.length > 0) lines.push(`M50 ${y('self') - 12}H36V${siblingTop + (siblings.length - 1) * 36 + 12}`, ...siblings.map((_, i) => `M36 ${siblingTop + i * 36 + 12}H34`))
  if (fam.partners.length > 0) lines.push(`M50 ${y('self') + FACE.self / 2}H${82}`, ...(fam.partners.length > 1 ? [`M66 ${y('self') + FACE.self / 2}V${y('self') + FACE.self / 2 + (fam.partners.length - 1) * 88}`] : []), ...fam.partners.slice(1).map((_, i) => `M66 ${y('self') + FACE.self / 2 + (i + 1) * 88}H82`))
  if (kids.length > 0) lines.push(`M50 ${y('self') + FACE.self + 48}V${upper}`)

  return (
    <div className="pt">
      <div className="pt-tree" ref={box} role="group" aria-label={`Family of ${c.name}`} onKeyDown={onKeyDown}>
        <div className="pt-upper" style={{ height: upper }} key={c.id}>
          <svg viewBox={`0 0 100 ${upper}`} preserveAspectRatio="none" aria-hidden="true"><path d={lines.join('')} vectorEffect="non-scaling-stroke" /></svg>
          {elders && fam.grandparents.map((g, i) => g > 0 && <div key={i} className="pt-spot" style={place(12.5 + i * 25, y('elders'), '25%')}>{node(g, (s) => word(s, 'grandmother', 'grandfather'), 'face', FACE.elders)}</div>)}
          {fam.mother > 0 && <div className="pt-spot" style={place(25, y('parents'), '40%')}>{node(fam.mother, () => 'mother', 'face', FACE.parents)}</div>}
          {fam.father > 0 && <div className="pt-spot" style={place(75, y('parents'), '40%')}>{node(fam.father, () => 'father', 'face', FACE.parents)}</div>}
          {siblings.length > 0 && <div className="pt-siblings" style={{ top: siblingTop }}>
            {siblings.map((s) => <div key={s.id}>{node(s.id, (x) => (s.half ? 'half ' : '') + word(x, 'sister', 'brother'), 'line')}</div>)}
            {fam.siblings.length > SIBLINGS && <button type="button" className="k-link pt-more" onClick={() => toggle('siblings')}>{open.has('siblings') ? 'Show fewer' : `${fam.siblings.length - SIBLINGS} more`}</button>}
          </div>}
          <div className="pt-spot pt-self" style={place(50, y('self'), '32%')}>{node(c.id, () => 'centre of the tree', 'face', FACE.self)}</div>
          {fam.partners.map((q, i) => <div key={q.id} className="pt-spot" style={place(82, y('self') + (FACE.self - FACE.parents) / 2 + i * 88, '32%')}>{node(q.id, (x) => (q.bond === 'parent' ? word(x, 'mother of a child', 'father of a child') : `${q.bond === 'spouse' ? '' : `${q.bond} `}${word(x, 'wife', 'husband')}`), 'face', FACE.parents, q.bond === 'late' || q.bond === 'former' ? q.bond : '')}</div>)}
        </div>
        {kids.length > 0 && <ul className="pt-kids">
          {kids.map((k) => {
            const all = open.has(`c${k.id}`)
            return (
              <li key={k.id}>
                <div className="pt-kid">{node(k.id, (s) => word(s, 'daughter', 'son'), 'line', 32)}</div>
                {k.children.length > 0 && <div className="pt-grand">
                  {(all ? k.children : k.children.slice(0, GRANDCHILDREN)).map((g) => <span key={g}>{node(g, (s) => word(s, 'granddaughter', 'grandson'), 'line')}</span>)}
                  {k.children.length > GRANDCHILDREN && <button type="button" className="k-link pt-more" onClick={() => toggle(`c${k.id}`)}>{all ? 'Show fewer' : `${k.children.length - GRANDCHILDREN} more`}</button>}
                </div>}
              </li>
            )
          })}
        </ul>}
        {fam.children.length > CHILDREN && <button type="button" className="k-link pt-more" onClick={() => toggle('children')}>{open.has('children') ? 'Show fewer children' : `Show all ${fam.children.length} children`}</button>}
      </div>
      <p className="k-note" aria-live="polite">{summary(fam, kin)}</p>
      {c.id !== home.id && <div className="pt-actions">
        <Button onClick={() => actions.select({ kind: 'person', id: c.id })}>Open {c.given}’s record</Button>
        <Button tone="quiet" onClick={() => go(home.id)}>Back to {home.given}</Button>
      </div>}
    </div>
  )
}

/** Says what the diagram shows and what is not on record. */
function summary(f: Family, kin: Reader): string {
  const c = f.centre
  const parts: string[] = []
  if (f.mother === 0 && f.father === 0) parts.push(`No parents are recorded for ${c.given}.`)
  else if (f.siblings.length === 0 && !kin.pending) parts.push(`${c.given} has no recorded brothers or sisters.`)
  if (c.children > f.children.length && !kin.pending) parts.push(`${c.given} had ${plural(c.children, 'child', 'children')}; records were found for ${f.children.length}.`)
  else if (f.children.length === 0 && !kin.pending) parts.push(`${c.given} has no children${c.died < 0 ? ' yet' : ''}.`)
  if (kin.pending) parts.push('Reading the archive of the dead.')
  parts.push('Choose a relative to move the tree to them. Arrow keys go from person to person.')
  return parts.join(' ')
}
