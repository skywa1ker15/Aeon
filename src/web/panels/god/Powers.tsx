import { useMemo, useState } from 'react'
import { COMMANDS } from '../../../sim/god/commands.ts'
import type { CommandSpec } from '../../../sim/types.ts'
import { Button } from '../../ui/kit.tsx'

const GROUPS: [CommandSpec['group'], string][] = [
  ['people', 'People'], ['civilizations', 'Civilizations'], ['technology', 'Technology'], ['disease', 'Disease'], ['disasters', 'Disasters'], ['climate', 'Climate'], ['terrain', 'Terrain'],
  ['resources', 'Resources'], ['life', 'Wildlife'], ['rules', 'Physical rules'], ['time', 'Time'], ['worlds', 'Worlds'],
]
/** Powers by group with a search over names and descriptions. On phones the list folds away once one is chosen. */
export function Powers({ chosen, onChoose }: { chosen: CommandSpec | undefined; onChoose: (spec: CommandSpec) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(true)
  const [group, setGroup] = useState<CommandSpec['group'] | ''>(chosen?.group ?? '')
  const searching = query.trim() !== ''
  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const hit = (c: CommandSpec, name: string): boolean => { const text = `${c.label} ${c.description} ${name}`.toLowerCase(); return words.every((w) => text.includes(w)) }
    return GROUPS.map(([id, name]) => ({ id, name, items: COMMANDS.filter((c) => c.group === id && hit(c, name)) })).filter((g) => g.items.length > 0)
  }, [query])
  return (
    <section className="gw-powers" data-open={open || undefined} aria-label="Powers">
      <div className="gw-reopen"><Button onClick={() => setOpen(true)}>Choose another power</Button></div>
      <input className="gw-search" type="search" placeholder={`Search ${COMMANDS.length} powers`} aria-label="Search powers" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="gw-groups">
        {groups.map((g) => {
          const shown = searching || g.id === group
          return (
            <div key={g.id} data-shown={shown || undefined}>
              <h3>{searching ? g.name : <button type="button" aria-expanded={shown} onClick={() => setGroup(shown ? '' : g.id)}>{g.name}</button>}</h3>
              {shown && g.items.map((c) => <button key={c.kind} type="button" className="gw-power" aria-current={c.kind === chosen?.kind || undefined} onClick={() => { onChoose(c); setGroup(c.group); setQuery(''); setOpen(false) }}>{c.label}</button>)}
            </div>
          )
        })}
        {groups.length === 0 && <p className="k-note">No power matches "{query}".</p>}
      </div>
    </section>
  )
}
