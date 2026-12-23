/**
 * Private workbench for PersonPanel on a world that has really been run, so families, deaths and events are true to the engine.
 *   src/web/dev/person.html?years=40&pick=kin&click=Family
 * Options: pick = kin (most relatives), fame, dead, child, ill; or id=12. click = buttons to press in turn, separated by |. width, scroll, seed, level.
 * Not part of the production build.
 */
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { advance } from '../../sim/engine.ts'
import type { World } from '../../sim/types.ts'
import { createWorld } from '../../sim/world.ts'
import { kinIndex } from '../panels/person/model.ts'
import { PersonPanel } from '../panels/PersonPanel.tsx'
import { actions, subscribe, getState } from '../state/store.ts'

const q = new URLSearchParams(location.search)
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)

function choose(w: World, how: string): number {
  const p = w.people, kids = kinIndex(w).children
  const best = (score: (r: number) => number): number => { let b = 0, s = -Infinity; for (let r = 0; r < p.count; r++) { const v = score(r); if (v > s) { s = v; b = r } } return p.id[b]! }
  const count = (id: number): number => kids.get(id)?.length ?? 0
  if (how === 'dead') return [...w.history.pendingDead].sort((a, b) => count(b.id) + b.fame - count(a.id) - a.fame)[0]?.id ?? 1
  if (how === 'fame') return best((r) => p.fame[r]!)
  if (how === 'child') return best((r) => { const a = p.ageYears(r, w.tick); return a > 6 && a < 11 ? count(p.mother[r]!) : -1 })
  if (how === 'ill') return best((r) => 1 - p.health[r]!)
  return best((r) => Math.min(9, count(p.id[r]!)) + Math.min(6, (kids.get(p.id[r]!) ?? []).reduce((n, c) => n + count(c), 0)) + (p.mother[r] ? 6 : 0) + (p.spouse[r] ? 3 : 0))
}

async function main(): Promise<void> {
  // The run blocks the page for a while; let the browser finish loading first.
  if (document.readyState !== 'complete') await new Promise((r) => addEventListener('load', r, { once: true }))
  await new Promise((r) => setTimeout(r, 50))
  const w = createWorld({ id: 'dev', name: 'Workbench', seed: q.get('seed') ?? 'workbench', config: { gridLevel: num('level', 4) } })
  advance(w, num('years', 40) * 4)
  actions.setWorld(w, 'sandbox')
  actions.addEvents([...w.history.pending])
  let id = num('id', 0) || choose(w, q.get('pick') ?? 'kin')
  const root = createRoot(document.getElementById('root')!)
  const draw = (): void => root.render(<div className="k-panel" style={{ width: num('width', 420) - 42, margin: num('width', 420) < 400 ? 0 : 24, padding: 20 }}><PersonPanel id={id} /></div>)
  subscribe(() => { const s = getState().selection; if (s?.kind === 'person' && s.id !== id) { id = s.id; draw() } })
  document.body.style.overflow = 'auto'
  draw()
  await document.fonts.ready
  const rest = (): Promise<void> => new Promise((r) => setTimeout(r, 350))
  await rest()
  for (const label of q.get('click')?.split('|') ?? []) {
    const b = [...document.querySelectorAll<HTMLElement>('button')].find((x) => x.textContent?.trim().startsWith(label))
    if (b) { b.focus(); b.click() } else console.warn(`no button "${label}"`)
    await rest()
  }
  window.scrollTo(0, num('scroll', 0))
  await rest()
  ;(window as unknown as Record<string, unknown>)['__READY__'] = true
}
void main().catch((e: unknown) => { console.error(e); (window as unknown as Record<string, unknown>)['__READY__'] = true })
