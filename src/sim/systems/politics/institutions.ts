import { BUILDINGS, FLAG, OCCUPATIONS } from '../../constants.ts'
import type { Building, Tech } from '../../constants.ts'
import { clamp01, rateToChance } from '../../core/dmath.ts'
import type { Institution, SimContext, Settlement } from '../../types.ts'
import { FORMS } from './forms.ts'
import { count, topRows } from './polity.ts'
import type { Polity } from './polity.ts'

type Kind = Institution['kind']
interface InstitutionRule {
  kind: Kind
  label: string
  /** All of these must be practised. */
  techs: Tech[]
  /** People whose work carries it, and how many it takes to open. */
  staff(p: Polity): number
  minStaff: number
  staffWord: string
  /** Paid from the treasury when it opens, in wealth units. */
  cost: number
  buildings?: Building[]
  allowed?(p: Polity): boolean
  why(p: Polity): string
}
const forms = (...kinds: string[]) => (p: Polity): boolean => kinds.includes(p.civ.government.kind)
const RULES: readonly InstitutionRule[] = [
  { kind: 'council', label: 'Council', techs: [], staff: (p) => p.settlements, minStaff: 2, staffWord: 'settlements', cost: 0, allowed: (p) => p.population > 120 && p.civ.government.kind !== 'autocracy', why: (p) => `${count(p.settlements, 'settlement')} needed a place to agree on common matters` },
  { kind: 'court', label: 'Court', techs: ['writing', 'law_codes'], staff: (p) => p.officials + p.scholars, minStaff: 3, staffWord: 'officials and scholars', cost: 5, why: (p) => `Written laws had to be judged for ${p.population} people` },
  { kind: 'army', label: 'Standing Army', techs: ['fortification'], staff: (p) => p.soldiers, minStaff: 12, staffWord: 'soldiers', cost: 12, buildings: ['barracks', 'wall', 'palace'], why: (p) => `${p.soldiers} people already served under arms${p.warNames[0] ? ` in the ${p.warNames[0].replace(/^the /i, '')}` : ''}` },
  { kind: 'school', label: 'School', techs: ['schooling'], staff: (p) => p.scholars, minStaff: 2, staffWord: 'scholars', cost: 6, why: (p) => `${p.scholars} scholars were ready to teach` },
  { kind: 'church', label: 'Temple Council', techs: ['burial_rites'], staff: (p) => p.priests, minStaff: 4, staffWord: 'priests', cost: 3, buildings: ['temple', 'shrine'], allowed: (p) => p.civ.religionId > 0 && p.faithShare > 0.5, why: (p) => `${p.priests} priests served ${Math.round(p.faithShare * 100)}% of all adults` },
  { kind: 'guild', label: 'Guild Hall', techs: ['currency'], staff: (p) => p.traders, minStaff: 5, staffWord: 'traders', cost: 6, buildings: ['market', 'workshop'], why: (p) => `${p.traders} traders wanted common rules and fair measures` },
  { kind: 'bureaucracy', label: 'Chancery', techs: ['bureaucracy'], staff: (p) => p.officials, minStaff: 6, staffWord: 'officials', cost: 12, why: (p) => `${p.settlements} settlements could no longer be run by one household` },
  { kind: 'bank', label: 'Bank', techs: ['banking'], staff: (p) => p.traders, minStaff: 6, staffWord: 'traders', cost: 20, why: () => 'Traders and the treasury needed safe deposits and loans' },
  { kind: 'university', label: 'University', techs: ['schooling', 'philosophy', 'libraries'], staff: (p) => p.scholars, minStaff: 8, staffWord: 'scholars', cost: 25, buildings: ['library', 'school'], why: (p) => `${p.scholars} scholars had gathered and wanted to study together` },
  { kind: 'parliament', label: 'Parliament', techs: ['philosophy', 'law_codes'], staff: (p) => p.settlements, minStaff: 2, staffWord: 'settlements', cost: 15, allowed: forms('republic', 'democracy', 'federation'), why: (p) => `The ${FORMS[p.civ.government.kind].label} needed an assembly to debate its laws` },
  { kind: 'hospital', label: 'Hospital', techs: ['surgery'], staff: (p) => p.healers, minStaff: 4, staffWord: 'healers', cost: 20, buildings: ['hospital'], why: (p) => `${p.healers} healers wanted one place to treat the sick` },
  { kind: 'academy', label: 'Academy of Sciences', techs: ['scientific_method'], staff: (p) => p.scholars, minStaff: 12, staffWord: 'scholars', cost: 35, why: (p) => `${p.scholars} scholars wanted to test and publish their work together` },
  { kind: 'space_agency', label: 'Space Agency', techs: ['rocketry', 'computing'], staff: (p) => p.scholars, minStaff: 20, staffWord: 'engineers and scholars', cost: 80, why: (p) => `${p.civ.name} had rockets and computers and ${p.scholars} engineers and scholars to use them` },
]
/** What each kind does for its people, in words. The effects are in politics/rule and laws, civilization/union, warfare, religion, economy/nation and techmods. */
export const INSTITUTION_WORK: Readonly<Record<Kind, string>> = {
  council: 'It makes rule easier to accept and new laws quicker to pass.', parliament: 'It makes rule easier to accept, laws quicker to pass and theft by officials harder.', court: 'It makes theft by officials harder.',
  army: 'It drills, pays and leads soldiers between wars.', school: 'It adds to research.', university: 'It adds to research.', academy: 'It adds to research.', space_agency: 'It adds to research.',
  church: 'It wins support for the government and followers for the state faith.', guild: 'It raises the output of crafts and trade.', bureaucracy: 'It lets the government reach more settlements.', bank: 'It keeps coins from losing their value as fast.',
  hospital: 'It improves the care of the sick.',
}
const BUILDING = Object.fromEntries(BUILDINGS.map((b, i) => [b, i])) as Record<Building, number>
const SCHOLAR = OCCUPATIONS.indexOf('scholar'), PRIEST = OCCUPATIONS.indexOf('priest'), OFFICIAL = OCCUPATIONS.indexOf('official'), HEALER = OCCUPATIONS.indexOf('healer'), TRADER = OCCUPATIONS.indexOf('trader')
const TRADE: Partial<Record<Kind, number>> = { school: SCHOLAR, university: SCHOLAR, academy: SCHOLAR, hospital: HEALER, space_agency: SCHOLAR, church: PRIEST, court: OFFICIAL, bureaucracy: OFFICIAL, bank: TRADER, guild: TRADER }

const NATIONAL: ReadonlySet<Kind> = new Set<Kind>(['council', 'army', 'parliament', 'space_agency', 'bureaucracy'])

/** Founds what technology, money and the right people allow; keeps, weakens or closes what exists. */
export function tendInstitutions(ctx: SimContext, p: Polity, paid: number): void {
  const { civ } = p
  const lost: Institution[] = []
  for (const i of civ.institutions) {
    const rule = RULES.find((r) => r.kind === i.kind)!
    const place = ctx.w.settlements.get(i.settlementId)
    if (!place || place.endedTick >= 0 || place.civId !== civ.id) { lost.push(i); continue }
    const staffed = clamp01(rule.staff(p) / (rule.minStaff * 3))
    const target = clamp01(0.1 + 0.6 * staffed + 0.25 * civ.government.stability + 0.1 * paid - 0.4 * p.crisis - (rule.allowed && !rule.allowed(p) ? 0.6 : 0))
    i.strength += (target - i.strength) * 0.12
    if (i.strength < 0.08) lost.push(i)
  }
  if (lost.length) {
    civ.institutions = civ.institutions.filter((i) => !lost.includes(i))
    for (const i of lost) {
      const place = ctx.w.settlements.get(i.settlementId)
      const gone = !place || place.endedTick >= 0 || place.civId !== civ.id
      const rule = RULES.find((r) => r.kind === i.kind)!
      if (!NATIONAL.has(i.kind) && ctx.tick - i.foundedTick < 200) continue
      ctx.emit({
        type: 'reform', importance: 1, title: `${i.name} closed`, description: `${i.name} closed after ${Math.round((ctx.tick - i.foundedTick) / 4)} years.`,
        cause: gone ? `${civ.name} lost ${place?.name ?? 'its home'}` : `Only ${rule.staff(p)} ${rule.staffWord} were left to keep it going, and the government was unstable`, causes: p.hardship, cell: place?.cell ?? p.capital.cell, settlements: [i.settlementId], civs: [civ.id], data: { kind: i.kind },
      })
    }
  }
  if (civ.government.kind === 'anarchy' || p.crisis > 0.6) return
  const rng = ctx.rng(`politics:institution:${civ.id}`)
  if (!rng.chance(rateToChance(0.18, 1))) return
  for (const r of RULES) {
    if (civ.institutions.some((i) => i.kind === r.kind) || civ.treasury < r.cost * 1.5 || r.staff(p) < r.minStaff || !r.techs.every((t) => p.has(t)) || (r.allowed && !r.allowed(p))) continue
    const site = r.buildings ? p.members.find((s) => r.buildings!.some((b) => s.buildings[BUILDING[b]]! > 0)) : p.capital
    if (site) { found(ctx, p, r, site); return }
  }
}

function found(ctx: SimContext, p: Polity, r: InstitutionRule, site: Settlement): void {
  const { civ } = p
  const people = ctx.w.people
  civ.treasury -= r.cost
  const national = NATIONAL.has(r.kind)
  const name = `${r.label} of ${national ? civ.name : site.name}`
  civ.institutions.push({ kind: r.kind, name, foundedTick: ctx.tick, settlementId: site.id, strength: 0.35 })
  const trade = TRADE[r.kind]
  const head = trade === undefined ? undefined : topRows(p.adults, 1, (row) => (people.occupation[row] === trade && people.settlement[row] === site.id ? 0.1 + people.status[row]! + (people.flags[row]! & FLAG.literate ? 0.3 : 0) : 0))[0]?.row
  if (head !== undefined) { people.fame[head]! += 1.5; people.remember(head, 'honour', 60, ctx.tick) }
  // Schools, courts and guild halls open everywhere sooner or later. History keeps the first of each kind and those a whole state rests on.
  if (!(national && p.population >= 200) && ctx.civs().some((c) => c !== civ && c.institutions.some((i) => i.kind === r.kind))) return
  ctx.emit({
    type: 'reform', importance: p.population > 400 ? 2 : 1, title: `The ${name} was founded`,
    description: `The ${name} opened in ${site.name}${r.cost ? ` at a cost of ${r.cost} from the treasury` : ''}.${head === undefined ? '' : ` ${people.fullName(head)} was put in charge.`}`,
    cause: r.why(p), cell: site.cell, people: [head === undefined ? civ.leaderId : people.id[head]!], settlements: [site.id], civs: [civ.id], data: { kind: r.kind, cost: r.cost },
  })
}
