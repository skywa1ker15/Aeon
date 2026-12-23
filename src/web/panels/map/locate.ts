/** Plain descriptions of places and where a selected record lies on the map. */
import { BIOMES } from '../../../sim/constants.ts'
import { altitude, isLand } from '../../../sim/core/geo.ts'
import type { HistoricalEvent, World } from '../../../sim/types.ts'
import type { Selection } from '../../state/store.ts'
import { formatPercent, humanize } from '../../ui/kit.tsx'
import { settlementLine } from './marks.ts'
import { formatHeight } from './layers.ts'
import type { LayerId } from './layers.ts'
import { formatPlace } from './projection.ts'

export interface Located { cell: number; title: string; text: string; settlement: number }

/** Null when the record has no single place on the map. */
export function locate(w: World, s: Selection | null, events: HistoricalEvent[]): Located | null {
  if (!s) return null
  const at = (cell: number | undefined, title: string, text: string, settlement = 0): Located | null =>
    cell !== undefined && cell >= 0 && cell < w.planet.grid.count ? { cell, title, text, settlement } : null
  switch (s.kind) {
    case 'cell': {
      const here = w.planet.settlementAt[s.id] ? w.settlements.get(w.planet.settlementAt[s.id]!) : undefined
      return here ? at(s.id, here.name, settlementLine(w, here), here.id) : at(s.id, cellTitle(w, s.id), '')
    }
    case 'settlement': { const x = w.settlements.get(s.id); return x ? at(x.cell, x.name, settlementLine(w, x), x.endedTick < 0 ? x.id : 0) : null }
    case 'civ': {
      const c = w.civs.get(s.id), x = c && w.settlements.get(c.capitalId)
      return c && x ? at(x.cell, c.name, `Its capital is ${x.name}.`, x.id) : null
    }
    case 'war': {
      const x = w.wars.get(s.id), battle = x?.battles.at(-1)
      const army = battle ? undefined : w.armies.find((a) => a.warId === s.id)
      return x ? at(battle?.cell ?? army?.cell, x.name, battle ? `Last battle: ${battle.name}.` : army ? `${army.name} is ${army.state}.` : '') : null
    }
    case 'person': {
      const r = w.people.row(s.id), x = r >= 0 ? w.settlements.get(w.people.settlement[r]!) : undefined
      return x ? at(x.cell, `${w.people.given[r]} ${w.people.family[r]}`, `Lives in ${x.name}.`, x.id) : null
    }
    case 'event': { const e = events.find((x) => x.id === s.id); return e ? at(e.cell, e.title, '') : null }
    default: return null
  }
}

export const cellTitle = (w: World, cell: number): string => {
  const name = w.planet.features.find((f) => f.cell === cell && f.name !== '')?.name
  return name ?? humanize(BIOMES[w.planet.biome[cell]!]!)
}
/** Height, position and holder of a cell, without what the current layer already says. */
export function cellFacts(w: World, cell: number, layer: LayerId): string {
  const p = w.planet, dry = isLand(p, cell), a = altitude(p, cell)
  const civ = p.owner[cell] ? w.civs.get(p.owner[cell]!) : undefined
  return [layer === 'terrain' || (!dry && a >= 0) ? '' : formatHeight(dry ? Math.max(0, a) : a), formatPlace(p.grid.lat[cell]!, -p.grid.lon[cell]!), civ && layer !== 'political' ? `held by ${civ.name}` : ''].filter(Boolean).join(' · ')
}
export const hazardsAt = (w: World, cell: number): string =>
  w.hazards.filter((h) => h.cells.includes(cell)).map((h) => `${humanize(h.kind)}, severity ${formatPercent(h.severity)}`).join('. ')
