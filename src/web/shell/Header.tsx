import { useEffect } from 'react'
import { actions, useStore } from '../state/store.ts'
import type { View } from '../state/store.ts'
import { formatDate, formatYear } from '../ui/kit.tsx'
import { LayerControls, SettingControls } from './Menus.tsx'
import { Popover } from './Popover.tsx'
import { modeLine } from './entity.ts'
import { useNow } from './hooks.ts'

export const VIEWS: { id: View; label: string; /** Reached through More on phones. */ more?: boolean }[] = [
  { id: 'observe', label: 'Observe' }, { id: 'map', label: 'Map' }, { id: 'peoples', label: 'Peoples' }, { id: 'history', label: 'History' },
  { id: 'measures', label: 'Measures', more: true }, { id: 'god', label: 'God mode', more: true }, { id: 'worlds', label: 'Worlds', more: true },
]

export function Nav({ moreOpen, onMore, onView }: { moreOpen: boolean; onMore: () => void; onView: () => void }) {
  const view = useStore((s) => s.view)
  const inMore = VIEWS.find((v) => v.id === view)?.more
  return (
    <nav className="sh-nav" aria-label="Main">
      {VIEWS.map((v) => (
        <button key={v.id} type="button" data-more={v.more} aria-current={v.id === view ? 'page' : undefined} onClick={() => { actions.open(v.id); onView() }}>{v.label}</button>
      ))}
      <button type="button" className="sh-nav-more" aria-expanded={moreOpen} data-current={inMore || undefined} onClick={onMore}>More</button>
    </nav>
  )
}

/** Name plate (which world, which moment) and the tools. */
export function Header({ onSearch }: { onSearch: () => void }) {
  const name = useStore((s) => s.world?.meta.name ?? '')
  const tick = useStore((s) => s.world?.tick ?? 0)
  const mode = useStore((s) => s.mode)
  const manifest = useStore((s) => s.manifest)
  useEffect(() => { if (name) document.title = `${name}, ${formatYear(tick).toLowerCase()} | AEON` }, [name, tick])
  const { state, short, next } = modeLine(mode, manifest, useNow())
  return (
    <header className="sh-head sh-glass">
      <div className="sh-plate">
        <h1><span className="sh-mark">AEON</span><span className="sh-world-name" title={name}>{name}</span></h1>
        <p><time>{formatDate(tick)}</time><span className="sh-fresh"><span className="sh-not-phone">{state}</span><span className="sh-phone">{short}</span>{next && <span className="sh-not-phone">, {next}</span>}</span></p>
      </div>
      <div className="sh-tools">
        <button type="button" className="sh-tool" aria-keyshortcuts="/ Control+K" onClick={onSearch}>Search<kbd className="sh-wide-only">/</kbd></button>
        <Popover label="Layers" title="Layers"><LayerControls /></Popover>
        <div className="sh-not-phone"><Popover label="Settings" title="Settings"><SettingControls /></Popover></div>
      </div>
    </header>
  )
}
