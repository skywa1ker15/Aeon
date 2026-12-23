import { memo, useMemo, useRef } from 'react'
import type { Civ, World } from '../../../sim/types.ts'
import { actions } from '../../state/store.ts'
import { cssColor, formatYear, humanize } from '../../ui/kit.tsx'
import { packCivs } from './model.ts'
import type { Scale } from './model.ts'

const LANE = 24
/** Lifespan of every civilization, on the same time axis as the plot above. */
export const CivBars = memo(function CivBars({ civs, here, end, scale, selected }: { civs: readonly Civ[]; /** Civilizations of the moment on screen; later ones cannot be opened. */ here: World['civs']; end: number; scale: Scale; selected: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const spans = useMemo(() => packCivs(civs, end), [civs, end])
  if (!spans.length) return <p className="tl-civs-empty">No civilization has formed in this world yet.</p>
  const lanes = Math.max(...spans.map((s) => s.lane)) + 1
  const shown = spans.filter((s) => s.to >= scale.from && s.from <= scale.to)
  const stop = shown.some((s) => s.civ.id === selected) ? selected : shown[0]?.civ.id
  return (
    <div className="tl-civs" role="group" aria-label="Lifespans of civilizations" ref={ref} onKeyDown={(e) => {
      const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
      if (!dir) return
      const all = [...ref.current!.querySelectorAll('button')]
      all[all.indexOf(document.activeElement as HTMLButtonElement) + dir]?.focus()
      e.preventDefault()
    }}>
      <div style={{ height: lanes * LANE + 8 }}>
        {shown.map(({ civ, lane, from, to }) => {
          const a = Math.max(0, scale.x(from)), b = Math.min(scale.width, scale.x(to))
          const life = `${civ.name}, ${humanize(civ.kind).toLowerCase()}, ${formatYear(civ.foundedTick).toLowerCase()} to ${civ.endedTick >= 0 ? formatYear(civ.endedTick).toLowerCase() : 'today'}`
          return (
            <button key={civ.id} type="button" className="tl-civ" title={life} aria-label={life} aria-pressed={civ.id === selected} tabIndex={civ.id === stop ? 0 : -1} disabled={!here.has(civ.id)}
              style={{ left: a, width: Math.max(4, b - a), top: lane * LANE + 4 }} onClick={() => actions.select({ kind: 'civ', id: civ.id })}>
              <span style={{ marginLeft: Math.max(0, 20 - a) }}>{b - a > 46 ? civ.name : ''}</span>
              <i style={{ background: cssColor(civ.color) }} />
            </button>
          )
        })}
      </div>
    </div>
  )
})
