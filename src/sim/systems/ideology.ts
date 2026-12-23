import { CULTURE_AXES, FLAG, IDEOLOGY_AXES, MODS, N_PERSONALITY, N_RELATIONS, N_SKILLS, PERSONALITY, SKILLS } from '../constants.ts'
import type { CultureAxis, IdeologyAxis, PersonalityTrait } from '../constants.ts'
import { clamp, clamp01, rateToChance } from '../core/dmath.ts'
import type { Rng } from '../core/rng.ts'
import type { Civ, Ideology, Settlement, SimContext, System, World } from '../types.ts'
import { isUnfitName, word } from './language.ts'
import { hasTech } from './technology.ts'

const N_AXES = IDEOLOGY_AXES.length
const AX = Object.fromEntries(IDEOLOGY_AXES.map((a, i) => [a, i])) as Record<IdeologyAxis, number>
const CU = Object.fromEntries(CULTURE_AXES.map((a, i) => [a, i])) as Record<CultureAxis, number>
const PE = Object.fromEntries(PERSONALITY.map((a, i) => [a, i])) as Record<PersonalityTrait, number>
const SCHOLARSHIP = SKILLS.indexOf('scholarship'), LEADERSHIP = SKILLS.indexOf('leadership')
const COMMUNICATION = MODS.indexOf('communication')
/** Ideas are taken up from about this age. */
const AGE_OF_REASON = 14 * 4

/** Per axis: [concept naming the negative pole, its claim, concept naming the positive pole, its claim]. */
const TENETS: readonly (readonly [string, string, string, string])[] = [
  ['free', 'no ruler may stand above the people', 'order', 'one firm authority must rule'],
  ['noble', 'rank and property are earned and must be respected', 'equal', 'land and wealth should be shared'],
  ['new', 'inherited customs must give way to better ones', 'ancestor', 'the customs of the ancestors must be kept'],
  ['peace', 'a people should live within its own borders', 'conquest', 'the nation must grow in land and power'],
  ['reason', 'laws should rest on reason and not on the gods', 'faith', 'law must follow the faith'],
  ['common', 'goods should be held and divided in common', 'trade', 'everyone should be free to buy, sell and own'],
  ['work', 'forests, rivers and ore exist to be used', 'forest', 'forests and waters must be protected from greed'],
]

/** Registers a new ideology, named with a word of the given language for its strongest claim. */
export function createIdeology(w: World, _rng: Rng, opts: { languageId: number; axes: number[]; founderId?: number; parentId?: number; summary: string }): Ideology {
  const axes = Float32Array.from({ length: N_AXES }, (_, i) => clamp(opts.axes[i] ?? 0, -1, 1))
  return w.ideologies.create((id) => ({
    id, name: ideologyName(w, opts.languageId, axes), foundedTick: w.tick, endedTick: -1, parentId: opts.parentId ?? 0, axes,
    founderId: opts.founderId ?? 0, summary: opts.summary, adherents: 0,
  }))
}

/** -1 opposed .. 1 same. 0 when either side has no ideology. */
export function ideologicalAffinity(w: World, a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  if (a === b) return 1
  const x = w.ideologies.get(a)?.axes, y = w.ideologies.get(b)?.axes
  if (!x || !y) return 0
  let d = 0
  for (let i = 0; i < N_AXES; i++) d += Math.abs(x[i]! - y[i]!)
  return clamp(1 - (2.4 * d) / N_AXES, -1, 1)
}

const byWeight = (axes: ArrayLike<number>): number[] =>
  Array.from({ length: N_AXES }, (_, i) => i).sort((a, b) => Math.abs(axes[b]!) - Math.abs(axes[a]!) || a - b)

/** Plain-language claims of the strongest axes. */
export function describeAxes(axes: ArrayLike<number>): string {
  const claims = byWeight(axes).slice(0, 3).filter((i, k) => k === 0 || Math.abs(axes[i]!) > 0.3).map((i) => TENETS[i]![axes[i]! < 0 ? 1 : 3])
  return claims.length === 1 ? claims[0]! : `${claims.slice(0, -1).join(', ')} and ${claims.at(-1)}`
}

function ideologyName(w: World, languageId: number, axes: Float32Array): string {
  const taken = new Set(w.ideologies.all().map((i) => i.name))
  const stem = (i: number): string => {
    const raw = word(w, languageId, TENETS[i]![axes[i]! < 0 ? 0 : 2]).replace(/\s+/g, '')
    return raw.charAt(0).toUpperCase() + raw.slice(1)
  }
  const ranked = byWeight(axes)
  // A stem of one or two letters is no word, and a harmless word can turn into a bad one with its ending.
  const named = (x: string): string => { const root = x.replace(/[aeiouāēīōūöüë']+$/, ''), name = `${root}ism`; return root.length < 3 || isUnfitName(name) ? '' : name }
  let last = ''
  const free = (x: string): string => { const name = named(x); last ||= name; return taken.has(name) ? '' : name }
  for (const i of ranked) { const name = free(stem(i)); if (name) return name }
  for (const i of ranked) for (const j of ranked) if (i !== j) { const name = free(stem(i) + stem(j).toLowerCase()); if (name) return name }
  let name = last || `The ${w.languages.get(languageId)?.name ?? 'Common'} school`
  while (taken.has(name)) name = `New ${name}`
  return name
}

/** What life in a settlement pushes its people to believe, -1..1 per axis. */
function circumstances(ctx: SimContext, s: Settlement, civ: Civ | undefined): Float64Array {
  const { w } = ctx
  const c = w.cultures.get(s.cultureId)?.axes
  const culture = (a: CultureAxis): number => c?.[CU[a]] ?? 0.5
  const hunger = clamp01(1 - s.foodSecurity)
  const danger = Math.max(s.besiegedBy ? 1 : 0, s.occupierId ? 0.7 : 0, civ?.crisis ?? 0)
  const misrule = civ ? (1 - civ.government.legitimacy) * 0.7 + civ.government.corruption * 0.5 + civ.government.taxRate : 0
  const out = new Float64Array(N_AXES)
  out[AX.authority] = 0.7 * danger + 0.5 * (culture('hierarchy') - 0.5) - 0.8 * misrule
  out[AX.equality] = 1.6 * (s.inequality - 0.35) + 0.5 * hunger + 0.5 * (culture('collectivism') - culture('hierarchy'))
  out[AX.tradition] = 0.8 * (culture('kinship') - culture('openness')) - 0.6 * s.unrest
  out[AX.expansion] = 0.9 * (culture('martial') - 0.5) + (s.occupierId ? 0.6 : 0) - (civ?.warWeariness ?? 0) * 0.7
  out[AX.faith] = 0.9 * (culture('spirituality') - 0.5) + 0.3 * hunger - (hasTech(s, 'scientific_method') ? 0.45 : 0)
  out[AX.market] = 0.6 * (s.prosperity - 0.45) + (hasTech(s, 'currency') ? 0.2 : -0.15) - 0.6 * hunger
  out[AX.ecology] = 0.8 * (culture('nature_reverence') - 0.5) + 0.7 * (0.3 - w.planet.forest[s.cell]!) + 1.2 * w.planet.pollution[s.cell]!
  for (let i = 0; i < N_AXES; i++) out[i] = clamp(out[i]!, -1, 1)
  return out
}

/** Adds a person's own leanings (temperament, wealth, age) to what circumstances push for. */
function lean(w: World, row: number, base: ArrayLike<number>, meanWealth: number, out: Float64Array): Float64Array {
  const p = w.people
  const at = row * N_PERSONALITY
  const t = (k: PersonalityTrait): number => (p.personality[at + PE[k]!]! - 128) / 128
  const rich = clamp((p.wealth[row]! / (meanWealth + 0.01) - 1) * 0.35, -0.35, 0.7)
  const age = clamp((w.tick - p.bornTick[row]!) / 160 - 1, -0.6, 0.8)
  out[AX.authority] = base[AX.authority]! + 0.4 * t('caution') + 0.3 * t('aggression') - 0.3 * t('curiosity')
  out[AX.equality] = base[AX.equality]! + 0.5 * t('empathy') + 0.2 * t('cooperation') - rich
  out[AX.tradition] = base[AX.tradition]! + 0.5 * age - 0.5 * t('adaptability') - 0.2 * t('curiosity')
  out[AX.expansion] = base[AX.expansion]! + 0.5 * t('aggression') + 0.3 * t('ambition') - 0.3 * t('empathy')
  out[AX.faith] = base[AX.faith]! + 0.2 * t('caution') - 0.4 * t('curiosity')
  out[AX.market] = base[AX.market]! + 0.4 * t('ambition') + 0.8 * rich - 0.2 * t('cooperation')
  out[AX.ecology] = base[AX.ecology]! + 0.3 * t('empathy') - 0.2 * t('ambition')
  return out
}
function agreement(axes: Float32Array, leaning: Float64Array): number {
  let dot = 0, norm = 0
  for (let i = 0; i < N_AXES; i++) { dot += axes[i]! * leaning[i]!; norm += Math.abs(axes[i]!) }
  return norm > 0 ? dot / norm : 0
}
function meanWealthOf(w: World, rows: readonly number[]): number {
  let sum = 0
  for (const r of rows) sum += w.people.wealth[r]!
  return rows.length ? sum / rows.length : 0
}

/** Share of the civ's adults it takes before a new school of thought finds the ground occupied. */
const crowding = (w: World, civ: Civ): number =>
  w.ideologies.filter((i) => i.endedTick < 0 && i.adherents > civ.population * 0.05).length

/** Yearly chance that somebody in this civ founds a school of political thought. */
export function emergenceRate(w: World, civ: Civ): number {
  const g = civ.government
  const upheaval = clamp01(Math.max(1 - g.legitimacy - 0.15, 1 - g.stability - 0.15, civ.crisis, civ.warWeariness))
  const philosophy = hasTech(civ, 'philosophy') ? 0.01 * (hasTech(civ, 'printing') ? 2.2 : 1) * (0.4 + 2 * upheaval) : 0
  const despair = upheaval > 0.6 && civ.population > 200 ? 0.006 * upheaval : 0
  const size = clamp(Math.sqrt(civ.population / 1000), 0.35, 2.5)
  return ((philosophy + despair) * size * w.config.rates.culturalDrift) / (1 + crowding(w, civ))
}

/** A thinker answers the conditions of the day; friends, kin and the discontented follow first. */
function emerge(ctx: SimContext, civ: Civ): void {
  const { w } = ctx
  const p = w.people
  const rng = ctx.rng(`ideology:emerge:${civ.id}`)
  if (!rng.chance(rateToChance(emergenceRate(w, civ), 1))) return
  let founder = -1, best = 0
  for (const s of ctx.settlements()) {
    if (s.civId !== civ.id) continue
    for (const r of ctx.residents(s.id)) {
      if (ctx.tick - p.bornTick[r]! < 22 * 4) continue
      const score = (p.person(r, PE.curiosity) + p.person(r, PE.persistence) + p.person(r, PE.ambition)) / 765 + p.skills[r * N_SKILLS + SCHOLARSHIP]! / 160
        + p.skills[r * N_SKILLS + LEADERSHIP]! / 400 + (p.flags[r]! & FLAG.literate ? 0.4 : 0) + p.stress[r]! * 0.3 + rng.next() * 0.6
      if (score > best) { best = score; founder = r }
    }
  }
  if (founder < 0) return
  const s = w.settlements.must(p.settlement[founder]!)
  const residents = ctx.residents(s.id)
  const base = circumstances(ctx, s, civ)
  const mean = meanWealthOf(w, residents)
  const own = lean(w, founder, base, mean, new Float64Array(N_AXES))
  const parent = w.ideologies.get(p.ideology[founder]!)
  const axes = Array.from(own, (v, i) => v * 0.9 + base[i]! * 0.4 + rng.normal(0, 0.14) + (parent ? parent.axes[i]! * 0.5 : 0))
  const peak = Math.max(...axes.map(Math.abs))
  if (peak < 0.2) return
  const scale = rng.range(0.75, 1) / peak
  for (let i = 0; i < N_AXES; i++) axes[i]! *= scale

  const claims = describeAxes(axes)
  const idea = createIdeology(w, rng, { languageId: s.languageId, axes, founderId: p.id[founder]!, parentId: parent?.id ?? 0, summary: `Teaches that ${claims}.` })
  p.ideology[founder] = idea.id
  p.fame[founder]! += 5
  p.remember(founder, 'discovery', 70, ctx.tick)
  let followers = 1
  const scratch = new Float64Array(N_AXES)
  for (const r of residents) {
    if (followers >= 14 || r === founder || ctx.tick - p.bornTick[r]! < AGE_OF_REASON) continue
    const close = p.affinity(r, idea.founderId) > 0 || p.spouse[r] === idea.founderId || p.mother[r] === idea.founderId || p.father[r] === idea.founderId
    if ((close || rng.chance(0.08 + 0.2 * p.stress[r]!)) && agreement(idea.axes, lean(w, r, base, mean, scratch)) > 0.08) { p.ideology[r] = idea.id; followers++ }
  }
  idea.adherents = followers

  const why = emergenceCause(s, civ)
  const hardship = ctx.signals.hardship.get(s.id)
  ctx.emit({
    type: 'ideology', importance: civ.population > 800 ? 3 : 2, title: `${p.fullName(founder)} taught ${idea.name} in ${s.name}`,
    description: `${p.fullName(founder)} of ${s.name} began to teach that ${claims}${parent ? `, breaking with ${parent.name}` : ''}. ${followers === 1 ? 'Nobody else agreed at first' : `${followers - 1} neighbours and kin agreed at once`}.`,
    cause: why, causes: hardship ? [hardship] : [], cell: s.cell, people: [idea.founderId], settlements: [s.id], civs: [civ.id], data: { ideologyId: idea.id, followers },
  })
}

/** The most pressing condition in the founder's home, stated with its measured value. */
function emergenceCause(s: Settlement, civ: Civ): string {
  const g = civ.government
  const reasons: [number, string][] = [
    [(1 - s.foodSecurity) * 1.5, `Food in ${s.name} covered only ${Math.round(s.foodSecurity * 100)}% of what people needed`],
    [s.inequality - 0.35, `Wealth in ${s.name} was held by few (inequality ${s.inequality.toFixed(2)})`],
    [0.55 - g.legitimacy, `Only ${Math.round(g.legitimacy * 100)}% legitimacy was left to the rulers of ${civ.name}`],
    [g.corruption - 0.35, `Corruption among the officials of ${civ.name} had reached ${Math.round(g.corruption * 100)}%`],
    [civ.warWeariness * 0.8, `${civ.name} was worn down by war`],
  ]
  const worst = reasons.reduce((a, b) => (b[0] > a[0] ? b : a))
  if (worst[0] > 0.08) return worst[1]
  return hasTech(civ, 'printing') ? `Printed books carried arguments about government through ${s.name}` : `Schools of philosophy in ${civ.name} argued about how people should be ruled`
}

/** Adults weigh ideas met through friends, the street, trade partners and the government. */
function spread(ctx: SimContext, s: Settlement): void {
  const { w } = ctx
  if (!w.ideologies.find((i) => i.endedTick < 0)) return
  const p = w.people
  const rows = ctx.residents(s.id)
  if (rows.length === 0) return
  const rng = ctx.rng(`ideology:spread:${s.id}`)
  const ids: number[] = [], weights: number[] = []
  const expose = (id: number, weight: number): void => {
    if (id === 0) return
    const at = ids.indexOf(id)
    if (at >= 0) weights[at]! += weight
    else { ids.push(id); weights.push(weight) }
  }
  for (const r of rows) expose(p.ideology[r]!, 1 / rows.length)
  const civ = w.civs.get(s.civId)
  if (civ) expose(civ.ideologyId, hasTech(s, 'printing') ? 0.06 : 0.02)
  // Travellers: one person met per open trade route, and one from the capital.
  const meet = (from: number): void => {
    const others = from === s.id ? [] : ctx.residents(from)
    if (others.length) expose(p.ideology[rng.pick(others)]!, 0.05)
  }
  for (const t of w.tradeRoutes) if (t.closedTick < 0 && (t.from === s.id || t.to === s.id)) meet(t.from === s.id ? t.to : t.from)
  if (civ) meet(civ.capitalId)
  if (ids.length === 0) return

  const base = circumstances(ctx, s, civ)
  const mean = meanWealthOf(w, rows)
  const scratch = new Float64Array(N_AXES)
  const reach = 0.09 * clamp(s.mods[COMMUNICATION]! || 1, 0.6, 3) * w.config.rates.culturalDrift
  for (const r of rows) {
    if (ctx.tick - p.bornTick[r]! < AGE_OF_REASON) continue
    const discontent = 0.4 + p.stress[r]! + s.unrest
    if (!rng.chance(reach * discontent * (p.flags[r]! & FLAG.literate ? 1.6 : 0.8))) continue
    const held = p.ideology[r]!
    // Half of all persuasion comes from somebody the person knows.
    const friend = rng.chance(0.5) ? p.row(p.relId[r * N_RELATIONS + rng.int(0, N_RELATIONS - 1)]!) : -1
    const offered = friend >= 0 && !p.dead[friend] && p.ideology[friend]! > 0 ? p.ideology[friend]! : ids[rng.weighted(weights)] ?? 0
    const idea = w.ideologies.get(offered)
    const leaning = lean(w, r, base, mean, scratch)
    const current = w.ideologies.get(held)
    const now = current ? agreement(current.axes, leaning) : 0.06
    if (idea && idea.endedTick < 0 && offered !== held && agreement(idea.axes, leaning) > now + (current ? 0.12 : 0)) p.ideology[r] = offered
    else if (current && now < -0.12) p.ideology[r] = 0
  }
}

/** Yearly count of followers; near-identical schools merge and forgotten ones end. */
function census(ctx: SimContext): void {
  const { w } = ctx
  const living = w.ideologies.filter((i) => i.endedTick < 0)
  if (living.length === 0) return
  const p = w.people
  const count = new Map<number, number>()
  /** Followers of each ideology per settlement, keyed by both ids in one number. */
  const local = new Map<number, number>(), SPAN = 2 ** 26
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && p.ideology[r]) {
    const id = p.ideology[r]!, key = id * SPAN + p.settlement[r]!
    count.set(id, (count.get(id) ?? 0) + 1)
    local.set(key, (local.get(key) ?? 0) + 1)
  }
  for (const i of living) i.adherents = count.get(i.id) ?? 0
  // A forgotten ideology keeps the home it had last.
  const most = new Map<number, number>()
  for (const [key, n] of local) {
    const id = Math.floor(key / SPAN)
    if (n > (most.get(id) ?? 0)) { most.set(id, n); const i = w.ideologies.get(id); if (i) i.homeId = key % SPAN }
  }

  for (const small of living) {
    if (small.adherents === 0) continue
    const big = living.find((o) => o !== small && o.endedTick < 0 && o.adherents > small.adherents * 1.5 && ideologicalAffinity(w, o.id, small.id) > 0.8)
    if (!big || ctx.tick - small.foundedTick < 80) continue
    for (let r = 0; r < p.count; r++) if (p.ideology[r] === small.id) p.ideology[r] = big.id
    const moved = small.adherents
    big.adherents += moved
    end(ctx, small, `${small.name} merged into ${big.name}`, `Its ${moved} followers came to see no difference between ${small.name} and ${big.name}, which already had ${big.adherents - moved}.`,
      `Both teach nearly the same thing: ${describeAxes(big.axes)}`, big.id)
  }
  for (const i of living) if (i.adherents === 0 && i.endedTick < 0) {
    end(ctx, i, `${i.name} was forgotten`, `Nobody follows ${i.name} any more, ${Math.round((ctx.tick - i.foundedTick) / 4)} years after it was first taught.`, 'Its last followers died or turned to other ideas', 0)
  }
}
function end(ctx: SimContext, i: Ideology, title: string, description: string, cause: string, into: number): void {
  const { w } = ctx
  i.endedTick = ctx.tick
  i.adherents = 0
  for (const c of w.civs) if (c.endedTick < 0) {
    if (c.ideologyId === i.id) c.ideologyId = into
    for (const f of c.factions) if (f.ideologyId === i.id) f.ideologyId = into
  }
  const home = i.homeId ? w.settlements.get(i.homeId) : undefined
  ctx.emit({ type: 'ideology', importance: 1, title, description, cause, people: [i.founderId], settlements: home ? [home.id] : [], civs: home ? [home.civId] : [], data: { ideologyId: i.id } })
}

/** Ideas spread settlement by settlement in rotation, so each place is visited once a year. */
export const ideologySystem: System = {
  name: 'ideology',
  run(ctx) {
    const turn = ctx.tick % 4
    for (const s of ctx.settlements()) if (s.id % 4 === turn) spread(ctx, s)
    for (const c of ctx.civs()) if (c.id % 4 === turn) emerge(ctx, c)
    if (turn === 3) census(ctx)
  },
}
