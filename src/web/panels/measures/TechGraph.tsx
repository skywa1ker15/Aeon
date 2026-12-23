import { useLayoutEffect, useMemo } from 'react'
import { TECH_DEFS } from '../../../sim/systems/techdefs.ts'
import { TECH_INDEX } from '../../../sim/constants.ts'
import { useWidth } from './useWidth.ts'
import { placeNeeds } from '../techWords.ts'
import { list } from './lens.tsx'
import { techNoun } from './summary.ts'

const ROW = 46, GAP = 10
interface Node { tech: number; col: number; x: number; y: number }

/** Plain sentence with everything a technology needs: what it always takes, then each choice between alternatives, then the materials the place must have. */
export function needs(tech: number): string {
  const groups = (TECH_DEFS[tech]?.requires.filter((g) => g.length > 0) ?? []).map((g) => g.map((t) => techNoun(TECH_INDEX[t])))
  const place = placeNeeds(tech)
  if (!groups.length) return ['It needs no earlier technology.', place].filter(Boolean).join(' ')
  const always = list(groups.filter((g) => g.length === 1).map((g) => g[0]!))
  const either = groups.filter((g) => g.length > 1).map((g) => `${g.length > 2 ? 'one of' : 'either'} ${g.slice(0, -1).join(', ')} or ${g.at(-1)}`)
  return [`It needs ${[always, ...either].filter(Boolean).join(', and ')}.`, place].filter(Boolean).join(' ')
}
const parents = (tech: number): number[] => [...new Set(TECH_DEFS[tech]!.requires.flat().map((t) => TECH_INDEX[t]))]

/** Below this width the earlier of the two steps back is left out: it would be off screen and only add height. */
const NARROW = 700
/** The chosen technology with two steps of what leads to it and one step of what it opens. */
export function TechGraph({ tech, status, known, onSelect }: { tech: number; status: (tech: number) => string; /** Practised by someone in scope. */ known: (tech: number) => boolean; onSelect: (tech: number) => void }) {
  const [box, width] = useWidth<HTMLDivElement>()
  const { nodes, edges, w, h, card } = useMemo(() => {
    const before = parents(tech)
    const seen = new Set([tech, ...before])
    const earlier = width < NARROW ? [] : [...new Set(before.flatMap(parents))].filter((t) => !seen.has(t))
    const after = TECH_DEFS.map((_, i) => i).filter((i) => i !== tech && parents(i).includes(tech))
    // Order the first column by what it leads to, so lines cross less.
    const rank = (t: number): number => { const at = before.flatMap((b, i) => (parents(b).includes(t) ? [i] : [])); return at.reduce((a, b) => a + b, 0) / Math.max(1, at.length) }
    earlier.sort((a, b) => rank(a) - rank(b))
    const cols = [earlier, before, [tech], after]
    const first = cols.findIndex((c) => c.length > 0), used = after.length ? 4 : 3
    const n = used - first
    const [least, space] = width < NARROW ? [118, 24] : [148, 48]
    const card = Math.max(least, Math.min(230, (width - (n - 1) * space) / n)), gap = n > 1 ? Math.max(space, Math.min(110, (width - n * card) / (n - 1))) : 0
    const h = Math.max(...cols.map((c) => c.length)) * (ROW + GAP) - GAP
    const nodes: Node[] = cols.flatMap((c, k) => c.map((t, i) => ({ tech: t, col: k, x: (k - first) * (card + gap), y: (h - (c.length * (ROW + GAP) - GAP)) / 2 + i * (ROW + GAP) })))
    const at = new Map(nodes.map((q) => [q.tech, q]))
    const edges = nodes.flatMap((q) => (q.col === 0 ? [] : parents(q.tech).flatMap((p) => { const s = at.get(p); return s && s.col === q.col - 1 ? [{ s, t: q }] : [] })))
    return { nodes, edges, w: n * card + (n - 1) * gap, h, card }
  }, [tech, width])
  // On narrow screens the graph is wider than the screen: keep the chosen technology in view.
  useLayoutEffect(() => {
    const el = box.current, me = nodes.find((q) => q.tech === tech)
    if (el && me) el.scrollLeft = me.x + card / 2 - el.clientWidth / 2
  }, [box, nodes, tech, card])
  return (
    <div className="ms-graph" ref={box}>
      {width > 0 && <div style={{ width: w, height: h }}>
        <svg width={w} height={h} aria-hidden="true">
          {edges.map(({ s, t }) => {
            const x1 = s.x + card, y1 = s.y + ROW / 2, x2 = t.x, y2 = t.y + ROW / 2, m = (x1 + x2) / 2
            const near = s.tech === tech || t.tech === tech
            return <path key={`${s.tech}-${t.tech}`} d={`M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}`} fill="none" stroke={near ? 'var(--sun)' : 'var(--line-strong)'} strokeWidth={near ? 1.5 : 1} />
          })}
        </svg>
        {nodes.map((q) => (
          <button key={q.tech} type="button" aria-current={q.tech === tech || undefined} data-unknown={!known(q.tech) || undefined} style={{ left: q.x, top: q.y, width: card, height: ROW }} onClick={() => onSelect(q.tech)}>
            <span>{TECH_DEFS[q.tech]!.name}</span><small>{status(q.tech)}</small>
          </button>
        ))}
      </div>}
    </div>
  )
}
