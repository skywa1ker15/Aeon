import { humanize } from '../ui/kit.tsx'
import type { AppState, Selection } from '../state/store.ts'
import { BIOMES } from '../../sim/constants.ts'
import type { HistoricalEvent, Settlement, World } from '../../sim/types.ts'

export const sameEntity = (a: Selection | null, b: Selection | null): boolean => a === b || (!!a && !!b && a.kind === b.kind && a.id === b.id)

/** A living person, an inhabited settlement or a standing civilization can be followed: the camera stays with them and the event list can be limited to them. */
export function canFollow(w: World, s: Selection): boolean {
  if (s.kind === 'person') return w.people.isAlive(s.id)
  return s.kind === 'settlement' ? w.settlements.get(s.id)?.endedTick === -1 : s.kind === 'civ' && w.civs.get(s.id)?.endedTick === -1
}

const TABLE = {
  settlement: 'settlements', civ: 'civs', species: 'species', religion: 'religions', language: 'languages', culture: 'cultures', war: 'wars', disease: 'diseases', ideology: 'ideologies',
} as const

/** Name of an entity as far as the loaded state knows it, or null. */
export function nameOf(w: World, events: HistoricalEvent[], s: Selection): string | null {
  if (s.kind === 'person') {
    const row = w.people.row(s.id)
    if (row >= 0) return w.people.fullName(row)
    const dead = w.history.pendingDead.find((p) => p.id === s.id)
    return dead ? `${dead.given} ${dead.family}`.trim() : null
  }
  if (s.kind === 'event') return events.find((e) => e.id === s.id)?.title ?? w.history.landmarks.find((e) => e.id === s.id)?.title ?? null
  if (s.kind === 'cell') return placeName(w, s.id)
  return w[TABLE[s.kind]].get(s.id)?.name || null
}

/** When a followed settlement or civilization came to an end, and the event that tells of it if it is loaded. Null while it lasts. */
export function endOf(w: World, events: HistoricalEvent[], s: Selection): { tick: number; event: number } | null {
  const x = s.kind === 'settlement' ? w.settlements.get(s.id) : s.kind === 'civ' ? w.civs.get(s.id) : undefined
  if (!x || x.endedTick < 0) return null
  // The one that ended is named first, before those who inherit from it.
  const tells = (e: HistoricalEvent): boolean => (s.kind === 'civ' ? /^civ_(collapsed|merged)$/.test(e.type) && e.civs[0] === s.id : /^settlement_(abandoned|destroyed)$/.test(e.type) && e.settlements[0] === s.id)
  return { tick: x.endedTick, event: (events.findLast(tells) ?? w.history.recent.findLast(tells))?.id ?? 0 }
}

/** A settlement's name, or the kind of land. */
export function placeName(w: World, cell: number): string {
  const home = w.settlements.get(w.planet.settlementAt[cell] ?? 0)
  if (home) return home.name
  const feature = w.planet.features.find((f) => f.cell === cell && f.name)
  return feature ? feature.name : humanize(BIOMES[w.planet.biome[cell] ?? 0] ?? 'land')
}

/** The largest living settlement that matches, as the place that stands for a people, faith or language. */
function heartland(w: World, belongs: (s: Settlement) => boolean): number {
  let cell = -1, most = -1
  for (const s of w.settlements) if (s.endedTick < 0 && s.population > most && belongs(s)) { most = s.population; cell = s.cell }
  return cell
}

/** Where to look for an entity on the planet, or -1 when it has no known place. */
export function cellOf(w: World, events: HistoricalEvent[], s: Selection): number {
  switch (s.kind) {
    case 'cell': return s.id
    case 'person': {
      const row = w.people.row(s.id)
      return w.settlements.get(row >= 0 ? w.people.settlement[row]! : w.history.pendingDead.find((p) => p.id === s.id)?.settlement ?? 0)?.cell ?? -1
    }
    case 'settlement': return w.settlements.get(s.id)?.cell ?? -1
    case 'civ': {
      const civ = w.civs.get(s.id)
      return w.settlements.get(civ?.capitalId ?? 0)?.cell ?? heartland(w, (x) => x.civId === s.id)
    }
    case 'religion': return w.religions.get(s.id)?.sacredCells[0]?.cell ?? heartland(w, (x) => x.religionId === s.id)
    case 'language': return heartland(w, (x) => x.languageId === s.id)
    case 'culture': return heartland(w, (x) => x.cultureId === s.id)
    case 'event': return (events.find((e) => e.id === s.id) ?? w.history.landmarks.find((e) => e.id === s.id))?.cell ?? -1
    case 'war': {
      const war = w.wars.get(s.id)
      return war?.battles.at(-1)?.cell ?? w.settlements.get(w.civs.get(war?.defenders[0] ?? 0)?.capitalId ?? 0)?.cell ?? -1
    }
    case 'species': {
      const pop = w.species.get(s.id)?.pop
      if (!pop) return -1
      let best = -1, most = 0
      pop.forEach((n, i) => { if (n > most) { most = n; best = i } })
      const cells = w.planet.regions[best]?.cells
      return cells?.[cells.length >> 1] ?? -1
    }
    default: return -1
  }
}
/** Single places are seen from the ground, everything wider from orbit. */
export const levelOf = (s: Selection): 'globe' | 'surface' => (s.kind === 'person' || s.kind === 'settlement' || s.kind === 'cell' ? 'surface' : 'globe')

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dayClock = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
/** Local wall-clock time, with the day when it is not today. Null for an unreadable date. */
export function wallTime(iso: string | undefined, now: number): string | null {
  const t = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(t)) return null
  return (new Date(t).toDateString() === new Date(now).toDateString() ? clock : dayClock).format(t)
}

/** Which world is on screen and how fresh it is. `next` is dropped where there is no room; phones show `short`. */
export function modeLine(mode: AppState['mode'], manifest: AppState['manifest'], now: number): { state: string; short: string; next: string } {
  if (mode === 'sandbox') return { state: 'Private copy in this browser', short: 'Private copy', next: '' }
  if (mode === 'replay') return { state: 'Saved moment, read only', short: 'Saved moment', next: '' }
  const updated = wallTime(manifest?.lastSuccessAt, now)
  if (!updated) return { state: 'Shared world', short: 'Shared world', next: '' }
  const next = wallTime(manifest?.nextRunExpectedAt, now)
  return { state: `Live, updated ${updated}`, short: `Updated ${updated}`, next: next ? `${Date.parse(manifest!.nextRunExpectedAt) < now ? 'next was due' : 'next about'} ${next}` : '' }
}

/** Where this world started and what to try, in one sentence built from its scenario record. */
export function orientation(w: World): string {
  const { title, groups } = w.scenario
  const people = groups.reduce((n, g) => n + g.population, 0)
  const start = people ? ` began with ${people.toLocaleString('en')} people in ${groups.length === 1 ? 'one group' : `${groups.length} groups`}` : ' has begun'
  const lead = title || people ? `${title ? `“${title}”` : w.meta.name}${start}: turn` : 'Turn'
  return `${lead} the planet, zoom in until you stand among its people, and select anyone to read their life.`
}
