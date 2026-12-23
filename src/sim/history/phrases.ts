import { TECHS } from '../constants.ts'
import type { EventType } from '../constants.ts'
import type { HistoricalEvent, PersonRecord, World } from '../types.ts'

/** Small, engine-independent wording helpers shared by the chronicle, the biographies and the era names. */

export const yearOf = (tick: number): number => Math.floor(tick / 4)
/** "years 120 to 180", or "year 120". */
export const span = (from: number, to: number): string => (yearOf(from) === yearOf(to) ? `year ${yearOf(from)}` : `years ${yearOf(from)} to ${yearOf(to)}`)
/** 12345 -> "12,345", 0.734 -> "0.73". No locale functions: they differ between machines. */
export function num(n: number): string {
  const abs = Math.abs(n)
  if (abs < 10 && !Number.isInteger(n)) return String(Math.round(n * 100) / 100)
  return (n < 0 ? '-' : '') + String(Math.round(abs)).replace(/\B(?=(\d{3})+$)/g, ',')
}
const SMALL = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
export const small = (n: number): string => SMALL[n] ?? num(n)
const ORDINALS = ['', 'First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth']
export function ordinal(n: number): string {
  if (ORDINALS[n]) return ORDINALS[n]
  const tail = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
  return `${n}${tail}`
}
export const count = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`
export const share = (x: number): string => `${Math.round(x * 100)} percent`
export function list(xs: string[]): string {
  return xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
}
export const article = (word: string): string => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`)
export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
export const spaced = (code: string): string => code.replaceAll('_', ' ')
export const techName = (index: number): string => spaced(TECHS[index] ?? 'an unknown craft')

/** First words that are never names, so they may lose their capital inside a sentence. */
const PLAIN_START = new Set(('a an the after all another as at because before both by during each early eight eighteen eighty eleven every few fifteen fifty five for forty four fourteen from half heavy hunger ' +
  'in its it late less little many more most near nine no none nobody of on one only over people people\'s rain rainfall rising falling seven several she he six sixteen sixty some soon ten the their there these they thirteen thirty this those three twelve ' +
  'twenty two under until villagers warriors water when while with without years settlers families farmers hunters refugees among humanity global land dry wet sea ice summer winter spring autumn crops harvest harvests herds game fish ' +
  'soil rivers trade traders soldiers raiders healers officials leaders children women men natural new old fear smoke ash lava waves wind winds snow frost heat cold disease sickness survivors everyone coal oil volcanic cleared stores food grain chance selection disputes').split(' '))
/** Text made ready to follow a lead-in such as "In year 412, ". */
export function embed(text: string): string {
  const first = /^[A-Za-z']+/.exec(text)?.[0]
  return first && PLAIN_START.has(first.toLowerCase()) ? text.charAt(0).toLowerCase() + text.slice(1) : text
}
export const unstop = (s: string): string => s.trim().replace(/[.;,\s]+$/, '')
export const sentences = (text: string): string[] => text.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"'])/).filter((s) => s.length > 0)
export const sentence = (text: string): string => { const t = capital(text.trim()); return /[.!?]$/.test(t) ? t : `${t}.` }

/** What one event of each type is called. The second slot is the counted plural and the third the counted singular, where they differ from it. */
const NOUNS: Record<EventType, string | [name: string, many: string, one?: string]> = {
  genesis: ['beginning', 'beginnings'], birth: 'birth', death: 'death', marriage: 'marriage', discovery: ['discovery', 'discoveries'], invention: 'invention', knowledge_lost: ['loss of a craft', 'losses of a craft'],
  knowledge_spread: ['spread of a craft', 'crafts passed on', 'craft passed on'], migration: 'migration', exploration: ['exploration', 'explorations'], contact: ['first contact', 'first contacts'],
  settlement_founded: ['founding of a settlement', 'settlements founded', 'settlement founded'], settlement_grew: ['growth of a settlement', 'settlements that grew in rank', 'settlement that grew in rank'], settlement_abandoned: ['abandonment of a settlement', 'settlements abandoned', 'settlement abandoned'], settlement_destroyed: ['destruction of a settlement', 'settlements destroyed', 'settlement destroyed'],
  building: ['building work', 'building works', 'building work'], monument: ['raising of a monument', 'monuments raised', 'monument raised'],
  civ_founded: ['founding of a new people', 'new peoples founded', 'new people founded'], civ_split: ['split', 'splits'], civ_merged: ['union', 'unions'], civ_collapsed: ['collapse', 'collapses'], civ_transformed: ['change of state', 'changes of state'], territory: ['change of borders', 'changes of borders'],
  leader_change: ['change of leader', 'changes of leader'], government_change: ['change of government', 'changes of government'], law: ['new law', 'new laws'], reform: 'reform', revolution: 'revolution', rebellion: 'rebellion', coup: 'coup', faction: ['faction dispute', 'faction disputes'], corruption: ['corruption', 'cases of corruption'], assassination: 'assassination',
  war_declared: ['outbreak of war', 'outbreaks of war'], battle: 'battle', siege: 'siege', raid: 'raid', occupation: 'occupation', resistance: ['resistance', 'acts of resistance'], espionage: ['spying', 'acts of spying'], peace: ['peace', 'peace settlements'], treaty: ['treaty', 'treaties'], alliance: 'alliance', embargo: ['embargo', 'embargoes'], blockade: 'blockade',
  epidemic: 'epidemic', pandemic: 'pandemic', disease_emerged: ['appearance of a new disease', 'new diseases', 'new disease'], disease_ended: ['end of a disease', 'diseases that died out', 'disease that died out'], medicine: ['advance in medicine', 'advances in medicine'],
  famine: 'famine', resource_depleted: ['exhaustion of a deposit', 'deposits exhausted', 'deposit exhausted'], economic_boom: ['boom', 'booms'], economic_crisis: ['economic crisis', 'economic crises'], trade_route: ['change in a trade route', 'changes in trade routes'], currency: ['change in the currency', 'changes in currency'], market: ['food shortage at a market', 'food shortages at markets'],
  drought: 'drought', flood: 'flood', wildfire: 'wildfire', storm: 'storm', hurricane: 'hurricane', eruption: 'eruption', earthquake: 'earthquake', temperature_extreme: ['extreme temperatures', 'spells of extreme temperature'], tsunami: 'tsunami', blight: 'blight', climate_shift: ['shift in the climate', 'shifts in the climate'],
  species_extinct: ['extinction', 'extinctions'], species_emerged: ['appearance of a new species', 'new species', 'new species'], species_migrated: ['movement of a species', 'movements of species'], domestication: ['taming of a species', 'species tamed', 'species tamed'], habitat_loss: ['loss of habitat', 'losses of habitat'], ecosystem_recovery: ['recovery of the land', 'recoveries of the land'],
  religion_founded: ['founding of a faith', 'faiths founded', 'faith founded'], religion_spread: ['spread of a faith', 'advances of a faith', 'advance of a faith'], religion_schism: ['schism', 'schisms'], religion_ended: ['end of a faith', 'faiths that ended', 'faith that ended'], religious_movement: ['religious movement', 'religious movements'], conversion: 'conversion', sacred_site: ['naming of a sacred site', 'sacred sites named', 'sacred site named'],
  language_split: ['parting of a language', 'languages that split', 'language that split'], language_merged: ['merging of languages', 'languages that merged'], language_ended: ['end of a language', 'languages that fell silent', 'language that fell silent'], writing: ['new script', 'new scripts'], culture_split: ['parting of a culture', 'cultures that split', 'culture that split'], culture_merged: ['merging of cultures', 'cultures that merged'], culture_shift: ['change of customs', 'changes of customs'],
  art: ['work of art', 'works of art'], festival: 'festival', philosophy: ['new philosophy', 'new philosophies'], ideology: ['new ideology', 'new ideologies'], evolution: ['change in inherited traits', 'changes in inherited traits'], bottleneck: 'population bottleneck',
  era: ['start of a new age', 'new ages begun', 'new age begun'], intervention: ['divine act', 'divine acts'], space: ['space mission', 'space missions'],
}
type Noun = (typeof NOUNS)[EventType]
/** Separations are filed under marriage, so the title decides. */
const nounOf = (e: Pick<HistoricalEvent, 'type' | 'title'>): Noun => (e.type === 'marriage' && / parted$/.test(e.title) ? 'separation' : NOUNS[e.type])
/** The commonest kinds among some events: "12 raids, 3 famines and one flood". */
export function tally(events: readonly HistoricalEvent[], most = 6): string {
  const counts = new Map<Noun, number>()
  for (const e of events) { const noun = nounOf(e); counts.set(noun, (counts.get(noun) ?? 0) + 1) }
  const parts = [...counts].sort((a, b) => b[1] - a[1]).slice(0, most).map(([noun, n]) => {
    if (typeof noun === 'string') return n === 1 ? `one ${noun}` : `${num(n)} ${noun}s`
    return n === 1 ? `one ${noun[2] ?? noun[0]}` : `${num(n)} ${noun[1]}`
  })
  return `${list(parts)}${counts.size > most ? ', with other small matters' : ''}`
}

/** Types better named after their settlement or people: "the founding of Orun". */
const OF_PLACE: Partial<Record<EventType, string>> = { settlement_founded: 'founding', settlement_grew: 'growth', settlement_abandoned: 'abandonment', settlement_destroyed: 'destruction' }
const OF_CIV: Partial<Record<EventType, string>> = { civ_founded: 'founding', civ_split: 'split', civ_collapsed: 'collapse', civ_transformed: 'transformation' }
/** "the drought at Orun in year 412", built from the type, place, people and date of the event. */
export function refer(w: World, e: HistoricalEvent, now = -1): string {
  const noun = nounOf(e)
  let what = typeof noun === 'string' ? noun : noun[0]
  const civs = e.civs.map((id) => w.civs.get(id)?.name).filter((x) => x !== undefined)
  // A founding event also names the mother settlement, so the new one is told apart by its age.
  const sites = e.settlements.map((id) => w.settlements.get(id)).filter((x) => x !== undefined)
  const place = (sites.length === 1 ? sites[0] : e.type === 'settlement_founded' ? sites.find((x) => Math.abs(x.foundedTick - e.tick) <= 1) : undefined)?.name
  const who = /^(.+) (?:died|was born|married|parted)$/.exec(e.title)?.[1]
  if (who && (e.type === 'death' || e.type === 'birth' || e.type === 'marriage')) what += ` of ${who}`
  else if (e.type === 'war_declared' && civs.length === 2) what += ` between ${list(civs)}`
  else if (place && OF_PLACE[e.type]) what = `${OF_PLACE[e.type]} of ${place}`
  else if (civs.length > 0 && OF_CIV[e.type]) what = `${OF_CIV[e.type]} of ${civs[0]}`
  else if (place) what += ` at ${place}`
  return `the ${what} ${yearOf(e.tick) === yearOf(now) ? 'that year' : `in year ${yearOf(e.tick)}`}`
}

/** Finds names of the living in the world and of the dead in whatever records were loaded. */
export type NameOf = (personId: number) => string
export function names(w: World, records: readonly PersonRecord[] = []): NameOf {
  const dead = new Map<number, string>()
  for (const r of [...w.history.pendingDead, ...records]) dead.set(r.id, r.family ? `${r.given} ${r.family}` : r.given)
  return (id) => { const row = w.people.row(id); return row >= 0 ? w.people.fullName(row) : (dead.get(id) ?? '') }
}
