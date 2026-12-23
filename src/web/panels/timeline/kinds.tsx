import type { EventType } from '../../../sim/constants.ts'

/** The seven families of events used by the timeline marks and the feed filters. */
export type EventFamily = 'life' | 'discovery' | 'conflict' | 'nature' | 'society' | 'belief' | 'economy'
export const FAMILIES: { id: EventFamily; label: string }[] = [
  { id: 'life', label: 'Births and deaths' },
  { id: 'discovery', label: 'Discoveries' },
  { id: 'conflict', label: 'Conflict' },
  { id: 'nature', label: 'Nature' },
  { id: 'society', label: 'Society' },
  { id: 'belief', label: 'Belief and culture' },
  { id: 'economy', label: 'Economy' },
]
export const FAMILY_OF: Readonly<Record<EventType, EventFamily>> = {
  birth: 'life', death: 'life', marriage: 'life',
  discovery: 'discovery', invention: 'discovery', knowledge_lost: 'discovery', knowledge_spread: 'discovery', exploration: 'discovery', contact: 'discovery', medicine: 'discovery', writing: 'discovery', domestication: 'discovery', space: 'discovery',
  war_declared: 'conflict', battle: 'conflict', siege: 'conflict', raid: 'conflict', occupation: 'conflict', resistance: 'conflict', espionage: 'conflict', peace: 'conflict', blockade: 'conflict', revolution: 'conflict', rebellion: 'conflict', coup: 'conflict', assassination: 'conflict',
  drought: 'nature', flood: 'nature', wildfire: 'nature', storm: 'nature', hurricane: 'nature', eruption: 'nature', earthquake: 'nature', temperature_extreme: 'nature', tsunami: 'nature', blight: 'nature', climate_shift: 'nature',
  species_extinct: 'nature', species_emerged: 'nature', species_migrated: 'nature', habitat_loss: 'nature', ecosystem_recovery: 'nature', evolution: 'nature', bottleneck: 'nature',
  epidemic: 'nature', pandemic: 'nature', disease_emerged: 'nature', disease_ended: 'nature',
  genesis: 'society', era: 'society', intervention: 'society', migration: 'society', settlement_founded: 'society', settlement_grew: 'society', settlement_abandoned: 'society', settlement_destroyed: 'society', building: 'society', monument: 'society',
  civ_founded: 'society', civ_split: 'society', civ_merged: 'society', civ_collapsed: 'society', civ_transformed: 'society', territory: 'society', leader_change: 'society', government_change: 'society', law: 'society', reform: 'society', faction: 'society', corruption: 'society', treaty: 'society', alliance: 'society',
  religion_founded: 'belief', religion_spread: 'belief', religion_schism: 'belief', religion_ended: 'belief', religious_movement: 'belief', conversion: 'belief', sacred_site: 'belief',
  language_split: 'belief', language_merged: 'belief', language_ended: 'belief', culture_split: 'belief', culture_merged: 'belief', culture_shift: 'belief', art: 'belief', festival: 'belief', philosophy: 'belief', ideology: 'belief',
  famine: 'economy', resource_depleted: 'economy', economic_boom: 'economy', economic_crisis: 'economy', trade_route: 'economy', currency: 'economy', market: 'economy', embargo: 'economy',
}
/** Events loaded from a newer engine may carry a type this build does not know. */
export const familyOf = (type: EventType): EventFamily => FAMILY_OF[type] ?? 'society'
export const familyLabel = (f: EventFamily): string => FAMILIES.find((x) => x.id === f)!.label
/** Index = importance 0..5. */
export const IMPORTANCE = ['Routine', 'Local', 'Notable', 'Major', 'Civilizational', 'World-changing'] as const

/** Shape carries the family; colour only sets violence and nature apart from human affairs. */
export const familyColor = (f: EventFamily): string => (f === 'conflict' ? 'var(--bad)' : f === 'nature' ? 'var(--water)' : f === 'life' ? 'var(--text-3)' : 'var(--text)')

const n = (v: number): string => v.toFixed(1)
/** SVG path of a family's mark centred on (x, y); draw with fill-rule evenodd. */
export function markPath(f: EventFamily, x: number, y: number, r: number): string {
  const disc = (q: number): string => `M${n(x - q)} ${n(y)}a${n(q)} ${n(q)} 0 1 0 ${n(2 * q)} 0a${n(q)} ${n(q)} 0 1 0 ${n(-2 * q)} 0Z`
  switch (f) {
    case 'life': return disc(r * 0.55)
    case 'discovery': return disc(r)
    case 'belief': return disc(r * 1.05) + disc(r * 0.5)
    case 'nature': return `M${n(x)} ${n(y - r * 1.1)}L${n(x + r * 1.1)} ${n(y + r * 0.85)}H${n(x - r * 1.1)}Z`
    case 'society': return `M${n(x - r * 0.88)} ${n(y - r * 0.88)}h${n(r * 1.76)}v${n(r * 1.76)}h${n(-r * 1.76)}Z`
    case 'economy': return `M${n(x)} ${n(y - r * 1.2)}L${n(x + r * 1.2)} ${n(y)}L${n(x)} ${n(y + r * 1.2)}L${n(x - r * 1.2)} ${n(y)}Z`
    case 'conflict': { // saltire
      const a = r * 1.05, b = r * 0.36
      return `M${n(x)} ${n(y - b)}L${n(x + a - b)} ${n(y - a)}L${n(x + a)} ${n(y - a + b)}L${n(x + b)} ${n(y)}L${n(x + a)} ${n(y + a - b)}L${n(x + a - b)} ${n(y + a)}L${n(x)} ${n(y + b)}L${n(x - a + b)} ${n(y + a)}L${n(x - a)} ${n(y + a - b)}L${n(x - b)} ${n(y)}L${n(x - a)} ${n(y - a + b)}L${n(x - a + b)} ${n(y - a)}Z`
    }
  }
}
export const FamilyMark = ({ family, size = 12 }: { family: EventFamily; size?: number }) => (
  <svg width={size} height={size} viewBox="-6 -6 12 12" aria-hidden="true" focusable="false"><path d={markPath(family, 0, 0, 4)} fill={familyColor(family)} fillRule="evenodd" /></svg>
)
