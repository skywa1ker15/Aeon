/** What other systems ask about the sky. It imports nothing but types, so that any of them can. */
import type { Settlement, SpaceProgramme, World } from '../../types.ts'

/** True for the crew of a station: on the books of their home town, but out of reach of its work, sickness and disasters. */
export const isAloft = (w: World, personId: number): boolean => w.exploration?.space?.some((x) => x.station?.crew.includes(personId)) ?? false

/** The programmes a place has a share in: its own and those of its realm. */
function programmes(w: World, s: Settlement): SpaceProgramme[] {
  return w.exploration?.space?.filter((x) => x.homeId === s.id || (s.civId !== 0 && w.settlements.get(x.homeId)?.civId === s.civId)) ?? []
}
/** Satellites launched by this people that still work. */
export const satellitesOver = (w: World, s: Settlement): number => programmes(w, s).reduce((n, x) => n + x.satellites.filter((end) => end > w.tick).length, 0)
/** Latest satellite launch of this people, as an event id. */
export const satelliteEvent = (w: World, s: Settlement): number => Math.max(0, ...programmes(w, s).map((x) => x.satelliteEventId))
/** Share of a station's research that reaches a place: all of it at home, a third elsewhere in the realm, 0 without a station. */
export const stationShare = (w: World, s: Settlement): number => programmes(w, s).reduce((most, x) => (x.station ? Math.max(most, x.homeId === s.id ? 1 : 0.33) : most), 0)
