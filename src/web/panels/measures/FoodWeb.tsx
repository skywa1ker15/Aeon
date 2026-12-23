import { useMemo } from 'react'
import type { Guild, World } from '../../../sim/types.ts'
import { useWidth } from './useWidth.ts'

export const GUILD_NAMES: Record<Guild, string> = {
  grazer: 'Grazers', browser: 'Browsers', omnivore: 'Omnivores', predator: 'Predators', apex: 'Apex predators', scavenger: 'Scavengers', decomposer: 'Decomposers',
  small_mammal: 'Small mammals', bird: 'Birds', fish: 'Fish', sea_mammal: 'Sea mammals', plankton: 'Plankton', insect: 'Insects',
}
/** Rows of the drawing, hunters on top. Position only; who eats whom comes from the species themselves. */
const LEVELS: Guild[][] = [['apex', 'sea_mammal'], ['predator', 'omnivore', 'scavenger'], ['grazer', 'browser', 'small_mammal', 'bird', 'fish'], ['decomposer', 'insect', 'plankton']]
const ROW = 96

export interface GuildMass { guild: Guild; /** Tonnes alive. */ tonnes: number; species: number; eats: Guild[] }
/** Biomass and diet per guild, summed over living species. */
export function foodWeb(w: World): GuildMass[] {
  const by = new Map<Guild, { tonnes: number; species: number; eats: Set<Guild> }>()
  for (const s of w.species) {
    if (s.extinctTick >= 0) continue
    let pop = 0
    for (const n of s.pop) pop += n
    const g = by.get(s.guild) ?? { tonnes: 0, species: 0, eats: new Set<Guild>() }
    g.tonnes += (pop * s.bodyMassKg) / 1000
    g.species++
    for (const id of s.prey) { const q = w.species.get(id); if (q && q.extinctTick < 0) g.eats.add(q.guild) }
    by.set(s.guild, g)
  }
  return [...by].map(([guild, g]) => ({ guild, tonnes: g.tonnes, species: g.species, eats: [...g.eats] })).sort((a, b) => b.tonnes - a.tonnes)
}

/** Guilds as circles whose area follows their living weight, joined by who eats whom. */
export function FoodWeb({ web, active, onActive, format }: { web: GuildMass[]; active: Guild; onActive: (g: Guild) => void; format: (tonnes: number) => string }) {
  const [box, width] = useWidth<HTMLDivElement>()
  const { spots, height } = useMemo(() => {
    const top = Math.max(1e-9, ...web.map((g) => g.tonnes))
    const rows = LEVELS.map((l) => l.flatMap((g) => web.find((q) => q.guild === g) ?? [])).filter((l) => l.length)
    const max = Math.min(30, width / 14)
    return { height: rows.length * ROW, spots: rows.flatMap((l, r) => l.map((g, i) => ({ ...g, x: ((i + 0.5) / l.length) * width, y: r * ROW + 36, r: Math.max(3, Math.sqrt(g.tonnes / top) * max) }))) }
  }, [web, width])
  const at = new Map(spots.map((s) => [s.guild, s]))
  return (
    <div className="ms-web" ref={box} style={{ height }}>
      {width > 0 && <>
        <svg width={width} height={height} aria-hidden="true">
          {spots.flatMap((s) => s.eats.filter((e) => e !== s.guild).map((e) => {
            const p = at.get(e)
            if (!p) return null
            const near = s.guild === active || e === active
            return <line key={`${s.guild}-${e}`} x1={p.x} y1={p.y} x2={s.x} y2={s.y} stroke={near ? 'var(--text-2)' : 'var(--line-strong)'} strokeWidth={near ? 1.4 : 1} />
          }))}
        </svg>
        {spots.map((s) => (
          <button key={s.guild} type="button" aria-pressed={s.guild === active} style={{ left: s.x, top: s.y }} onClick={() => onActive(s.guild)}
            aria-label={`${GUILD_NAMES[s.guild]}, ${format(s.tonnes)}, ${s.species} species${s.eats.length ? `, eat ${s.eats.map((e) => GUILD_NAMES[e].toLowerCase()).join(', ')}` : ''}`}>
            <i style={{ width: s.r * 2, height: s.r * 2 }} />
            <span style={{ top: 34 + s.r }}>{GUILD_NAMES[s.guild]}<small>{format(s.tonnes)}</small></span>
          </button>
        ))}
      </>}
    </div>
  )
}
