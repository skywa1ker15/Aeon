import { CULTURE_AXES, GOVERNMENTS, IDEOLOGY_AXES } from '../../constants.ts'
import type { CultureAxis, GovernmentKind, IdeologyAxis, Tech } from '../../constants.ts'
import { clamp, clamp01, log10 } from '../../core/dmath.ts'
import type { Civ, Government, World } from '../../types.ts'

export interface GovernmentForm {
  label: string
  /** Title of the leader: [woman, man]. */
  title: readonly [string, string]
  succession: Government['succession']
  /** Years between contests, 0 = for life. */
  termYears: number
  /** 0 power shared .. 1 one person decides everything. */
  authority: number
  /** Usual tax on incomes once taxation is law. */
  tax: number
}
export const FORMS: Readonly<Record<GovernmentKind, GovernmentForm>> = {
  tribal_council: { label: 'tribal council', title: ['head of the council', 'head of the council'], succession: 'elder', termYears: 0, authority: 0.2, tax: 0.03 },
  chiefdom: { label: 'chiefdom', title: ['chief', 'chief'], succession: 'heir', termYears: 0, authority: 0.5, tax: 0.06 },
  monarchy: { label: 'monarchy', title: ['queen', 'king'], succession: 'heir', termYears: 0, authority: 0.75, tax: 0.12 },
  republic: { label: 'republic', title: ['consul', 'consul'], succession: 'election', termYears: 4, authority: 0.3, tax: 0.1 },
  democracy: { label: 'democracy', title: ['president', 'president'], succession: 'election', termYears: 5, authority: 0.15, tax: 0.18 },
  oligarchy: { label: 'oligarchy', title: ['first magistrate', 'first magistrate'], succession: 'council', termYears: 8, authority: 0.55, tax: 0.08 },
  theocracy: { label: 'theocracy', title: ['high priestess', 'high priest'], succession: 'clergy', termYears: 0, authority: 0.7, tax: 0.1 },
  autocracy: { label: 'autocracy', title: ['autocrat', 'autocrat'], succession: 'strength', termYears: 0, authority: 0.95, tax: 0.16 },
  military_rule: { label: 'military government', title: ['general', 'general'], succession: 'strength', termYears: 0, authority: 0.9, tax: 0.16 },
  federation: { label: 'federation', title: ['chair of the federation', 'chair of the federation'], succession: 'council', termYears: 5, authority: 0.25, tax: 0.1 },
  technocracy: { label: 'technocracy', title: ['director', 'director'], succession: 'merit', termYears: 10, authority: 0.5, tax: 0.2 },
  anarchy: { label: 'state without a government', title: ['leader', 'leader'], succession: 'strength', termYears: 0, authority: 0, tax: 0 },
}
export const formOf = (civ: Civ): GovernmentForm => FORMS[civ.government.kind]
export const an = (noun: string): string => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`

const CU = Object.fromEntries(CULTURE_AXES.map((a, i) => [a, i])) as Record<CultureAxis, number>
export const AX = Object.fromEntries(IDEOLOGY_AXES.map((a, i) => [a, i])) as Record<IdeologyAxis, number>
/** Culture axis 0..1, neutral when the culture is unknown. */
export const cultureAxis = (w: World, cultureId: number, axis: CultureAxis): number => w.cultures.get(cultureId)?.axes[CU[axis]] ?? 0.5

/** The facts about a society that decide which form of rule suits it. */
export interface Society {
  population: number
  settlements: number
  culture(axis: CultureAxis): number
  /** Mean political opinion of adults, -1..1 per ideology axis, near 0 when few hold any. */
  creed: ArrayLike<number>
  literacy: number
  inequality: number
  /** 0..1 */
  war: number
  crisis: number
  soldierShare: number
  traderShare: number
  /** 0..1: how united and organised the state faith is. */
  faith: number
  /** 0..1: share of people whose culture differs from the ruling one. */
  diversity: number
  has(tech: Tech): boolean
}

/** How well each form of government suits a society, about -0.5..1.3, in GOVERNMENTS order. */
export function governmentFit(s: Society): Float64Array {
  const size = clamp01((log10(Math.max(1, s.population)) - 1.7) / 2)
  const H = s.culture('hierarchy'), O = s.culture('openness'), K = s.culture('kinship'), M = s.culture('martial'), S = s.culture('spirituality')
  const c = (a: IdeologyAxis): number => s.creed[AX[a]]!
  const L = s.literacy
  const statecraft = s.has('law_codes') || s.has('philosophy') ? 1 : 0
  const fit: Record<GovernmentKind, number> = {
    tribal_council: 0.8 - 1.5 * size + 0.25 * K + 0.25 * (1 - H) + 0.1 * c('tradition') - 0.3 * L,
    chiefdom: 0.5 + 0.4 * H + 0.15 * K - 1.3 * Math.abs(size - 0.28) - 0.35 * L,
    // One family's right to rule rests on rank, kinship and custom.
    monarchy: s.population < 200 ? -1 : 0.1 + 0.5 * H + 0.35 * size + 0.25 * K + 0.1 * S + 0.25 * c('tradition') + 0.1 * c('authority') - 0.25 * c('equality') - 0.55 * L,
    // Offices held in turn need people who can read the rules they are held by.
    republic: !statecraft ? -1 : 0.15 + 0.3 * O + 0.3 * (1 - H) + 0.12 * size + 0.18 * Math.min(1, L / 0.25) + 0.4 * s.traderShare - 0.25 * c('authority') - 0.25 * s.crisis,
    democracy: !s.has('philosophy') || L < 0.2 ? -1 : -0.08 + 0.3 * O + 0.35 * (1 - H) + 0.75 * L + 0.3 * c('equality') - 0.4 * c('authority') - 0.3 * s.crisis,
    // Where wealth is in few hands and trade makes more of it, those hands take the government too.
    oligarchy: s.population < 150 ? -1 : 0.05 + 0.75 * s.inequality + 0.3 * c('market') + 1.3 * Math.min(0.2, s.traderShare) + 0.1 * H + 0.12 * size - 0.35 * c('equality') - 0.1 * L,
    theocracy: s.faith === 0 || s.population < 120 ? -1 : 0.6 * S + 0.6 * s.faith + 0.4 * c('faith') + 0.1 * H - (s.has('scientific_method') ? 0.6 : 0.2) * L,
    // Fear, disorder and the wish for one firm hand; old families stand in the way.
    autocracy: s.population < 200 ? -1 : 0.2 + 0.35 * H + 0.7 * s.crisis + 0.5 * c('authority') + 0.2 * size - 0.3 * L - 0.25 * K,
    military_rule: s.population < 150 ? -1 : 0.45 * M + 0.45 * s.war + 2.5 * Math.min(0.12, s.soldierShare) + 0.25 * c('expansion') + 0.2 * s.crisis - 0.25 * L - 0.2 * O,
    federation: s.settlements < 4 || !statecraft ? -1 : 0.03 + 0.4 * (1 - H) + 0.6 * s.diversity + 0.2 * O + 0.025 * Math.min(12, s.settlements) - 0.2 * c('authority'),
    technocracy: !s.has('scientific_method') || !s.has('electricity') ? -1 : 0.02 + 0.4 * s.culture('learning') + 0.6 * L - 0.25 * c('tradition') - 0.25 * c('faith'),
    anarchy: -1,
  }
  return Float64Array.from(GOVERNMENTS, (k) => fit[k])
}
/** Best form other than the excluded ones, with its fit. */
export function bestForm(fit: ArrayLike<number>, allow: (k: GovernmentKind) => boolean = () => true): { kind: GovernmentKind; fit: number } {
  let kind: GovernmentKind = 'tribal_council', best = -Infinity
  GOVERNMENTS.forEach((k, i) => { if (k !== 'anarchy' && fit[i]! > best && allow(k)) { best = fit[i]!; kind = k } })
  return { kind, fit: best }
}

/** Government as it stands on the first day; contest dates are set when a leader takes office. */
export function newGovernment(kind: GovernmentKind, tick: number, legitimacy: number, taxation: boolean): Government {
  const f = FORMS[kind]
  return {
    kind, sinceTick: tick, legitimacy: clamp(legitimacy, 0, 1), corruption: 0.05 + 0.1 * f.authority, stability: clamp(0.45 + legitimacy * 0.3, 0, 1),
    taxRate: taxation ? f.tax : Math.min(f.tax, 0.04), term: f.termYears * 4, nextContestTick: -1, succession: f.succession,
  }
}
