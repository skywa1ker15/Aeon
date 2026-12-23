/** What believers do beyond their own shrine: yearly visits to holy places, dues to a governing body, and food sent to hungry places of the same faith. */
import { FLAG, MODS } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import { distanceKm } from '../../core/geo.ts'
import type { Religion, Settlement, SimContext, World } from '../../types.ts'
import { adjustOpinion, relationOf } from '../diplomacy.ts'
import { sendStock } from '../economy.ts'
import { cap, faith } from './lore.ts'
import { people } from './movements.ts'

const LAND = MODS.indexOf('land_travel')
const atWar = (w: World, a: number, b: number): boolean => a > 0 && b > 0 && a !== b && !!relationOf(w, a, b)?.atWar

// ───────────────────────── holy places
/** A visit has to fit between sowing and harvest: about a week's walk each way, further with animals to ride. */
const PILGRIM_KM = 150
export const pilgrimReach = (s: Settlement): number => PILGRIM_KM * Math.sqrt(clamp(s.mods[LAND]!, 1, 4))

export interface Pilgrimage { site: Religion['sacredCells'][number]; /** Share of followers who go in a year. */ share: number; host: Settlement | undefined }
/** The nearest holy place of the faith that people from here can visit this year, and the settlement beside it that feeds them. */
export function pilgrimage(ctx: SimContext, s: Settlement, r: Religion): Pilgrimage | null {
  const { w } = ctx, reach = pilgrimReach(s)
  // Nobody leaves home when food is short or enemies stand outside.
  if (s.foodSecurity < 0.85 || s.besiegedBy) return null
  let site: Pilgrimage['site'] | undefined, km = reach
  for (const x of r.sacredCells) {
    const d = distanceKm(w.planet, s.cell, x.cell)
    if (d < km && !atWar(w, s.civId, w.planet.owner[x.cell]!)) { site = x; km = d }
  }
  if (!site) return null
  let host: Settlement | undefined, near = 40
  for (const o of ctx.settlements()) {
    const d = distanceKm(w.planet, o.cell, site.cell)
    if (d < near && o.population > 0) { host = o; near = d }
  }
  return { site, share: (0.2 + 0.6 * r.zeal) * (1 - (0.7 * km) / reach), host: host === s ? undefined : host }
}
/** Closes the year's count of visitors, and records the first year in which a holy place drew a crowd. */
export function countPilgrims(ctx: SimContext, r: Religion): void {
  for (const x of r.sacredCells) {
    x.visitors = x.arriving ?? 0
    x.arriving = 0
    if (x.visitors < 60) continue
    ctx.emit({
      type: 'sacred_site', importance: 1, cell: x.cell, civs: [ctx.w.planet.owner[x.cell]!], key: `faith:pilgrims:${r.id}`, keyYears: 200,
      title: `${cap(people(x.visitors))} visited ${x.name} in one year`, description: `Followers of ${faith(r)} walked to ${x.name} to pray and left gifts of food with those who live beside it.`,
      cause: `${cap(faith(r))} holds the place sacred, and its followers live close enough to go`, causes: [r.eventId ?? 0], data: { religionId: r.id, visitors: x.visitors },
    })
  }
}

// ───────────────────────── a governing body
/** Share of what followers own above the average that the body asks for in a year, and the part of it that keeps its priests. */
const DUES = 0.04, KEEP = 0.3
/** Where the body has a house of worship and a priest, the better-off pay dues; the priests live on part of them and the poorest followers get the rest. */
export function collectDues(ctx: SimContext, r: Religion, rows: readonly number[]): void {
  const p = ctx.w.people
  const members: number[] = [], priests: number[] = []
  let sum = 0
  for (const row of rows) {
    if (p.religion[row] !== r.id || p.ageYears(row, ctx.tick) < 14) continue
    members.push(row)
    sum += p.wealth[row]!
    if (p.flags[row]! & FLAG.clergy) priests.push(row)
  }
  if (!priests.length || !(sum > 0)) return
  const mean = sum / members.length
  const poor = members.filter((row) => p.wealth[row]! < 0.4 * mean)
  // Without poor to feed only the priests' keep is due.
  const rate = DUES * (poor.length ? 1 : KEEP)
  let pot = 0
  for (const row of members) if (p.wealth[row]! > mean) { const due = rate * (p.wealth[row]! - mean); p.wealth[row] = p.wealth[row]! - due; pot += due }
  const keep = poor.length ? pot * KEEP : pot
  for (const row of priests) p.wealth[row] = p.wealth[row]! + keep / priests.length
  for (const row of poor) p.wealth[row] = p.wealth[row]! + (pot - keep) / poor.length
}

/** Food one person eats in a season, and how far carriers go with it. */
const RATION = 0.86, RELIEF_KM = 400
/** Every season the body asks its places with more than a year of food for a tenth of the surplus, as far as hungry places of the faith need it. */
export function sendRelief(ctx: SimContext, r: Religion, own: readonly Settlement[]): void {
  const { w } = ctx
  const hungry = own.filter((s) => s.foodSecurity < 0.8 && s.population > 0 && !s.besiegedBy).sort((a, b) => a.foodSecurity - b.foodSecurity || a.id - b.id)
  if (!hungry.length) return
  const givers = own.flatMap((s) => { const spare = 0.1 * (s.stock[0]! - 4 * RATION * s.population); return spare > 1 && s.foodSecurity > 1 && !s.besiegedBy ? [{ s, spare }] : [] })
  for (const to of hungry) {
    const need = (1 - to.foodSecurity) * RATION * to.population
    let got = 0, giver: Settlement | undefined
    for (const g of givers.map((x) => ({ x, km: distanceKm(w.planet, x.s.cell, to.cell) })).sort((a, b) => a.km - b.km || a.x.s.id - b.x.s.id)) {
      if (got >= need || g.km > RELIEF_KM * Math.sqrt(clamp(g.x.s.mods[LAND]!, 1, 6))) break
      if (g.x.spare <= 0 || atWar(w, g.x.s.civId, to.civId)) continue
      const sent = Math.min(g.x.spare, need - got)
      g.x.spare -= sent
      // Carriers eat on the way.
      got += sendStock(ctx, g.x.s, to, 'food', sent, Math.min(0.5, g.km / 800))
      giver ??= g.x.s
    }
    if (!giver || got < 0.1 * need) continue
    const id = ctx.emit({
      type: 'religious_movement', importance: 1, cell: to.cell, settlements: [to.id, giver.id], civs: [to.civId, giver.civId], key: `faith:relief:${r.id}`, keyYears: 40,
      title: `The ${r.institution} sent food to ${to.name}`, description: `Food for about ${people(Math.max(1, Math.round(got / RATION)))} reached ${to.name} from ${giver.name}, where ${faith(r)} is also kept.`,
      cause: `${to.name} had ${Math.round(to.foodSecurity * 100)}% of the food it needed, and the ${r.institution} claims a tenth of every surplus for hungry places of the faith`, causes: [ctx.signals.hardship.get(to.id) ?? 0, r.eventId ?? 0],
      data: { religionId: r.id, food: Math.round(got) },
    })
    if (id && to.civId && giver.civId && to.civId !== giver.civId) adjustOpinion(ctx, to.civId, giver.civId, 4, -3, `${giver.name} sent food when ${to.name} was hungry`, id)
  }
}
