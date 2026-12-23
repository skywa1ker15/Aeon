import { useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'

/**
 * A docked column on wide screens and a bottom sheet on narrow ones. The sheet has two heights;
 * its handle can be dragged, or pressed to switch, and dragging it down closes the sheet.
 */
export function Side({ side, label, bar, onClose, away, bodyRef, children }: { side: 'left' | 'right'; label: string; bar: ReactNode; onClose: () => void; /** Kept as it is but out of reach while a full view covers it. */ away?: boolean; bodyRef?: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const box = useRef<HTMLElement>(null)
  const drag = useRef<{ y: number; h: number; moved: boolean } | null>(null)
  const [tall, setTall] = useState(false)
  return (
    <aside ref={box} className="sh-side sh-glass" data-side={side} data-tall={tall || undefined} data-away={away || undefined} aria-label={label}>
      <button type="button" className="sh-handle" aria-expanded={tall} aria-label={tall ? 'Make this panel smaller' : 'Make this panel larger'}
        onClick={() => { if (!drag.current?.moved) setTall(!tall); drag.current = null }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, h: box.current!.offsetHeight, moved: false } }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          if (Math.abs(e.clientY - d.y) > 6) d.moved = true
          if (d.moved) box.current!.style.height = `${Math.max(80, d.h + d.y - e.clientY)}px`
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (!d?.moved) return
          const h = box.current!.offsetHeight, room = innerHeight
          box.current!.style.height = ''
          if (h < room * 0.3 && e.clientY > d.y) onClose()
          else setTall(h > room * 0.62)
        }}
        onPointerCancel={() => { box.current!.style.height = ''; drag.current = null }} />
      <div className="sh-bar">{bar}</div>
      <div className="sh-side-body" ref={bodyRef} tabIndex={-1}>{children}</div>
    </aside>
  )
}
