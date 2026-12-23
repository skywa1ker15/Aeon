import { useMemo, useState } from 'react'
import { useWidth } from './useWidth.ts'

export interface Dot { key: number; label: string; x: number; y: number; /** Drives the area of the mark. */ size: number; /** Shown under the chart while the mark is pointed at or focused. */ detail: string }
const HEIGHT = 300, PAD = 26
/** Two measures from 0 to 1 against each other. Each mark is a button; names are placed where they fit, largest first. */
export function Scatter({ dots, x, y, corners, focus, onSelect }: { dots: Dot[]; x: string; y: string; /** What the top-left and bottom-right corners mean. */ corners?: [string, string]; /** Mark to stand out; the others are dimmed. */ focus?: number; onSelect: (key: number) => void }) {
  const [box, width] = useWidth<HTMLDivElement>()
  const [at, setAt] = useState<number | null>(null)
  const marks = useMemo(() => {
    if (!width) return []
    const w = width - PAD * 2, h = HEIGHT - PAD * 2
    const top = Math.max(1, ...dots.map((d) => d.size))
    const taken: [number, number, number, number][] = []
    const placed = [...dots].sort((a, b) => b.size - a.size).map((d) => ({ ...d, px: PAD + d.x * w, py: PAD + (1 - d.y) * h, r: 5 + Math.sqrt(d.size / top) * 9 }))
    for (const m of placed) taken.push([m.px - m.r, m.py - m.r, m.px + m.r, m.py + m.r])
    return placed.map((m) => {
      const lw = m.label.length * 7.2 + 4
      // Right, left, above, below; the first spot that is inside the plot and free.
      const spots: [number, number][] = [[m.px + m.r + 5, m.py - 9], [m.px - m.r - 5 - lw, m.py - 9], [m.px - lw / 2, m.py - m.r - 20], [m.px - lw / 2, m.py + m.r + 2]]
      const spot = spots.find(([sx, sy]) => sx >= 0 && sx + lw <= width && sy >= 0 && sy + 18 <= HEIGHT && !taken.some(([a, b, c, d]) => sx < c && sx + lw > a && sy < d && sy + 18 > b))
      if (spot) taken.push([spot[0], spot[1], spot[0] + lw, spot[1] + 18])
      return { ...m, spot }
    })
  }, [dots, width])
  const now = dots.find((d) => d.key === at)
  return (
    <div className="ms-scatter">
      <p className="ms-axis">{y}, top is highest</p>
      <div ref={box} className="ms-plot" style={{ height: HEIGHT }} onPointerLeave={() => setAt(null)}>
        <svg width="100%" height={HEIGHT} aria-hidden="true">
          {[0, 0.5, 1].map((t) => <line key={`x${t}`} x1={PAD + t * (width - PAD * 2)} x2={PAD + t * (width - PAD * 2)} y1={PAD} y2={HEIGHT - PAD} stroke="var(--line)" />)}
          {[0, 0.5, 1].map((t) => <line key={`y${t}`} x1={PAD} x2={width - PAD} y1={PAD + t * (HEIGHT - PAD * 2)} y2={PAD + t * (HEIGHT - PAD * 2)} stroke="var(--line)" />)}
        </svg>
        {corners && <><span className="ms-corner" style={{ left: PAD + 6, top: PAD + 4 }}>{corners[0]}</span><span className="ms-corner" style={{ right: PAD + 6, bottom: PAD + 4 }}>{corners[1]}</span></>}
        {marks.map((m) => (
          <button key={m.key} type="button" className="ms-dot" style={{ left: m.px, top: m.py, zIndex: at === m.key ? 2 : 1 }} aria-label={`${m.label}. ${m.detail}`} data-on={at === m.key || undefined} data-dim={(focus !== undefined && focus !== m.key) || undefined}
            onClick={() => onSelect(m.key)} onFocus={() => setAt(m.key)} onBlur={() => setAt(null)} onPointerEnter={() => setAt(m.key)}>
            <i style={{ width: m.r * 2, height: m.r * 2 }} />
          </button>
        ))}
        {marks.map((m) => m.spot && <span key={m.key} className="ms-dot-name" aria-hidden="true" style={{ left: m.spot[0], top: m.spot[1] }}>{m.label}</span>)}
      </div>
      <p className="ms-axis ms-axis-x"><span>0</span><span>{x}</span><span>100</span></p>
      <p className="ms-readout" aria-live="polite">{now ? <><b>{now.label}</b> {now.detail}</> : 'Point at a mark for its values. Select it to open the record.'}</p>
    </div>
  )
}
