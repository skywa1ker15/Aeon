/** Inoculation and vaccination: healers protect people before an outbreak reaches them. */
import { OCCUPATIONS } from '../../constants.ts'
import type { Disease, Settlement, SimContext, World } from '../../types.ts'
import { hasTech } from '../technology.ts'
import { hasLaw, immunise, isImmune } from './care.ts'
import { infect, openOutbreak } from './outbreak.ts'
import { called, isSlow } from './strain.ts'

const HEALER = OCCUPATIONS.indexOf('healer')
/** Share of old-style inoculations that turn into a real infection. */
const MISHAP = 0.01

/** Diseases worth protecting against, most threatening first. Four at most, so immune memory is not crowded out. */
export function vaccineTargets(w: World): Disease[] {
  const threat = (d: Disease): number => d.lethality * d.contagion * (d.cases > 0 ? 2 : 1)
  return w.diseases.filter((d) => d.extinctTick < 0 && d.totalDeaths >= 5 && d.immunity >= 16).sort((a, b) => threat(b) - threat(a) || a.id - b.id).slice(0, 4)
}

/** One yearly campaign: healers protect as many healthy residents as they can reach against the worst uncovered threat. */
export function vaccinate(ctx: SimContext, s: Settlement, rows: number[], targets: Disease[]): void {
  const { w } = ctx, p = w.people
  const modern = hasTech(s, 'vaccines')
  if (!modern && !hasTech(s, 'inoculation')) return
  const law = hasLaw(w, s, 'public_health')
  const capacity = Math.floor(s.labor[HEALER]! * (modern ? 90 : 25) * (law ? 2 : 1) + (modern && law ? rows.length * 0.2 : 0))
  if (capacity < 1) return
  for (const d of targets) {
    // Inoculation with live matter only works for one-time infections that pass from person to person.
    if (!modern && (isSlow(d) || d.immunity < 40 || (d.transmission !== 'air' && d.transmission !== 'contact'))) continue
    const open = rows.filter((r) => p.infection[r] === 0 && !p.dead[r] && !isImmune(w, r, d.id))
    if (open.length < Math.max(2, rows.length * 0.12)) continue
    campaign(ctx, s, d, rows.length, open, capacity, modern, law)
    return
  }
}

function campaign(ctx: SimContext, s: Settlement, d: Disease, residents: number, open: number[], capacity: number, modern: boolean, law: boolean): void {
  const { w } = ctx, rng = ctx.rng(`health:vaccinate:${s.id}`)
  let immune = 0, ill = 0
  for (const r of rng.shuffle(open).slice(0, capacity)) {
    if (!modern && rng.chance(MISHAP)) {
      infect(w, r, d, openOutbreak(ctx, d, s, 0, `an inoculation in ${s.name} made ${w.people.fullName(r)} ill`, [d.eventId]))
      ill++
    } else { immunise(w, r, d.id); immune++ }
  }
  const pioneer = !d.vaccinated, civ = w.civs.get(s.civId), who = civ?.name ?? s.name, verb = modern ? 'vaccinates' : 'inoculates'
  d.vaccinated = (d.vaccinated ?? 0) + immune + ill
  // One entry per people and disease; independent settlements that follow a known example only add a line to it.
  if (civ && !d.fought?.includes(civ.id)) d.fought = [...(d.fought ?? []), civ.id].slice(-12)
  if (!civ && !pioneer) { ctx.consequence(d.eventId, `${who} ${verb} its people against it.`, true); return }
  ctx.emit({
    type: 'medicine', importance: pioneer ? 2 : 1, title: `${who} ${verb} against ${called(d)}`,
    description: `Healers in ${s.name} protected ${immune} of ${residents} residents against ${called(d)}, which had killed ${d.totalDeaths} people since year ${Math.floor(d.emergedTick / 4)}.${ill ? ` The inoculation itself made ${ill} ill.` : ''}`,
    cause: `${s.name} knows how to ${modern ? 'make vaccines' : 'inoculate'} and ${called(d)} remains a threat${law ? '; a public health law pays for it' : ''}`,
    causes: [d.eventId], cell: s.cell, settlements: [s.id], civs: [s.civId], consequences: [`${immune} people became immune.`], data: { disease: d.id, protected: immune },
    key: `health:vaccine:${civ ? `c${civ.id}` : `s${s.id}`}:${d.id}:${modern ? 1 : 0}`, keyYears: 50,
  })
}
