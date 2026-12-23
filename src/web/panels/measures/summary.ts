import type { Selection } from '../../state/store.ts'
import { TECHS } from '../../../sim/constants.ts'
import { nounOf, TECH_DEFS } from '../../../sim/systems/techdefs.ts'
import { capital, count, INDEPENDENT, sampleAt, share, whole, WORLD, yearOf } from './lens.tsx'
import type { Lens } from './lens.tsx'

/** Text, or text that opens a record. */
export type Part = string | { text: string; to: Selection }
export interface Summary { headline: string; body: Part[] }
export const techName = (i: number): string => TECH_DEFS[i]?.name ?? capital((TECHS[i] ?? 'unknown').replaceAll('_', ' '))
/** Name as it reads inside a sentence. */
export const techNoun = (i: number): string => (TECH_DEFS[i] ? nounOf(TECH_DEFS[i]) : techName(i).toLowerCase())

/** "has grown by 12% in the last 50 years", or null when there is no sample that old. */
export function change(ticks: ArrayLike<number>, values: ArrayLike<number>, now: number, tick: number, years: number): string | null {
  const i = sampleAt(ticks, tick - years * 4)
  if (i < 0 || !values[i]) return null
  const d = now / values[i]! - 1
  const span = `${whole((tick - ticks[i]!) / 4)} years`
  return Math.abs(d) < 0.01 ? `is about the same as ${span} ago` : `has ${d > 0 ? 'grown' : 'fallen'} by ${share(Math.abs(d), 1)} in ${span}`
}

/** The state of the world, or of one civilization, in a few sentences. Every number is counted from the state. */
export function summarise(l: Lens): Summary {
  const { w, places, rows, civs, civ, scope, peopleOf } = l
  const people = rows.length
  const year = yearOf(w.tick)
  const who = civ ? civ.name : scope === INDEPENDENT ? 'No civilization' : ''
  if (people === 0) return { headline: scope === WORLD ? `Nobody is alive in year ${year}` : `${who}: nobody in year ${year}`, body: [w.ledger.founders + w.ledger.births > 0 && scope === WORLD ? `${whole(w.ledger.founders + w.ledger.births + w.ledger.created)} people have lived here since the beginning.` : ''] }
  const say: Part[][] = []

  if (scope === WORLD) {
    if (civs.length) {
      const free = peopleOf.get(INDEPENDENT) ?? 0
      const top = civs[0]!
      say.push([`${capital(count(civs.length, 'civilization stands', 'civilizations stand'))}. `, civs.length > 1 ? 'The largest is ' : 'It is ', { text: top.name, to: { kind: 'civ', id: top.id } }, `, with ${whole(peopleOf.get(top.id) ?? 0)} people${free ? `; ${whole(free)} people belong to none` : ''}.`])
    } else say.push([w.civs.size ? `No civilization is standing; ${count(w.civs.size, 'has', 'have')} ended.` : 'No civilization has formed yet.'])
  } else if (civ) {
    const top = places[0]
    say.push([`It has lasted ${whole((w.tick - civ.foundedTick) / 4)} years and holds ${share(people, l.alive)} of everyone alive.`])
    if (top && places.length > 1) say.push(['Its largest settlement is ', { text: top.name, to: { kind: 'settlement', id: top.id } }, `, with ${whole(top.population)} people.`])
  }

  const series = scope === WORLD ? { t: w.stats.tick, v: w.stats.population } : civ ? { t: civ.series.tick, v: civ.series.population } : null
  const trend = series && change(series.t, series.v, people, w.tick, 50)
  if (trend) say.push([`The population ${trend}.`])

  const wars = w.wars.filter((x) => x.endTick < 0 && (!civ || x.attackers.includes(civ.id) || x.defenders.includes(civ.id)))
  if (wars.length && scope !== INDEPENDENT) say.push([{ text: wars[0]!.name, to: { kind: 'war', id: wars[0]!.id } }, wars.length > 1 ? ` and ${count(wars.length - 1, 'other war is', 'other wars are')} being fought.` : ' is being fought.'])

  const hungry = places.filter((s) => s.foodSecurity < 0.9 && s.population > 0).sort((a, b) => a.foodSecurity - b.foodSecurity)
  if (hungry.length) say.push([`Food runs short in ${count(hungry.length, 'settlement', 'settlements')}, worst in `, { text: hungry[0]!.name, to: { kind: 'settlement', id: hungry[0]!.id } }, '.'])

  const sick = new Map<number, number>()
  for (const r of rows) { const d = w.people.infection[r]!; if (d) sick.set(d, (sick.get(d) ?? 0) + 1) }
  const [worst] = [...sick].sort((a, b) => b[1] - a[1])
  const disease = worst && w.diseases.get(worst[0])
  if (disease && worst[1] >= people * 0.005) say.push([{ text: capital(disease.name), to: { kind: 'disease', id: disease.id } }, ` has made ${whole(worst[1])} people ill.`])

  let newest = -1
  w.tech.first.forEach((f, i) => { if (f && (scope === WORLD || f.civId === scope) && (newest < 0 || f.tick > w.tech.first[newest]!.tick)) newest = i })
  const f = w.tech.first[newest]
  if (f && f.tick > 0) {
    const place = w.settlements.get(f.settlementId)
    say.push([`The latest discovery is ${techNoun(newest)}, `, ...(place ? ['made in ', { text: place.name, to: { kind: 'settlement', id: place.id } } as Part, ', '] : []), `year ${yearOf(f.tick)}.`])
  }
  return {
    headline: `${who ? `${who}: ` : ''}${whole(people)} people live in ${count(places.length, 'settlement', 'settlements')} in year ${year}`,
    body: say.slice(0, 5).flatMap((s, i) => (i ? [' ', ...s] : s)),
  }
}
