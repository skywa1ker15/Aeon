import { useEffect, useRef, useState } from 'react'
import { WorldView } from './WorldView.ts'

const LABEL = 'The planet. Drag or use the arrow keys to move, scroll or press plus and minus to zoom, press Enter to go down to the ground, V to stand at street level, Home to rise.'

/** Mounts the 3D view, fills its parent and frees everything on unmount. `paused` stops drawing while another page covers it. */
export function WorldCanvas({ paused = false }: { paused?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<WorldView | null>(null)
  const [problem, setProblem] = useState(false)
  useEffect(() => {
    // A fresh canvas each time: a disposed one cannot get a second context.
    const canvas = document.createElement('canvas')
    canvas.tabIndex = 0
    canvas.setAttribute('role', 'application')
    canvas.setAttribute('aria-label', LABEL)
    canvas.style.cssText = 'display:block;width:100%;height:100%;opacity:0;transition:opacity 1.2s ease-out;outline:none;outline-offset:-2px;cursor:grab'
    // A full-window ring is only useful to someone arriving with the Tab key.
    canvas.addEventListener('focus', () => { if (canvas.matches(':focus-visible')) canvas.style.outline = '2px solid rgb(236 233 226 / 0.45)' })
    for (const type of ['blur', 'pointerdown', 'keydown'] as const) canvas.addEventListener(type, () => { canvas.style.outline = 'none' })
    canvas.addEventListener('sceneready', () => { canvas.style.opacity = '1' }, { once: true })
    host.current!.append(canvas)
    try {
      view.current = new WorldView(canvas)
    } catch (e) {
      console.error('[view] start', e)
      setProblem(true)
    }
    return () => {
      view.current?.dispose()
      view.current = null
      canvas.remove()
    }
  }, [])
  useEffect(() => { if (view.current) view.current.paused = paused }, [paused])
  return (
    <div ref={host} style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: '#020305' }}>
      {problem && <p style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', margin: 0, padding: 24, textAlign: 'center' }}>This browser could not start 3D graphics, so the planet cannot be drawn. The other pages still work.</p>}
    </div>
  )
}
