/** Making beliefs, comparing them, and moving people between them. */
import { FLAG } from '../../constants.ts'
import { clamp01 } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Civ, Religion, SimContext, World } from '../../types.ts'
import { creationStory, branchQualifier, faithName, holyPlaces, makeDeities, mythOf, mythOfNature, principle, ritualOf, tenetsOf } from './lore.ts'
import type { Kind, Temper } from './lore.ts'
import { axis, domainsOf, knows, survey } from './surroundings.ts'
import type { Domain, Surroundings } from './surroundings.ts'

/** Zeal, tolerance and hierarchy a kind of belief starts from; culture shifts them. */
export const BASE: Record<Kind, readonly [number, number, number]> = {
  animism: [0.45, 0.65, 0.12], ancestor: [0.45, 0.5, 0.3], nature: [0.4, 0.68, 0.15], polytheism: [0.45, 0.65, 0.5], monotheism: [0.68, 0.32, 0.55], dualism: [0.62, 0.36, 0.48], philosophy: [0.36, 0.7, 0.28],
}
const KINDS = Object.keys(BASE) as Kind[]

export interface FaithOptions {
  cultureId: number
  languageId: number
  cell: number
  kind?: Kind
  parentId?: number
  founderId?: number
  /** Second source of a merged faith. */
  mergeId?: number
  /** Overrides for what the founder insists on. */
  temper?: Partial<Temper>
}

/** Which belief fits a way of life. Foragers address spirits and forebears; courts and scribes bring pantheons, single gods and schools. */
function kindFor(rng: Rng, here: Surroundings, axes: Float32Array | undefined, not?: Kind): Kind {
  const s = here.settlement
  const farming = knows(s, 'agriculture') ? 1 : 0, writing = knows(s, 'writing') ? 1 : 0, thought = knows(s, 'philosophy') ? 1 : 0
  const trouble = Math.min(3, here.remembered.length) / 3
  const weight: Record<Kind, number> = {
    animism: 2.6 - 1.9 * farming - 0.5 * writing, ancestor: 0.6 + 1.6 * axis(axes, 'kinship') - 0.5 * writing, nature: 0.4 + 1.6 * axis(axes, 'nature_reverence') - 0.4 * writing,
    polytheism: 0.3 + farming * (1 + 1.4 * axis(axes, 'hierarchy')), monotheism: 0.03 + 0.35 * farming + 0.8 * writing + 0.4 * trouble * farming,
    dualism: 0.03 + 0.3 * farming + 0.35 * writing + 0.4 * trouble, philosophy: writing * (0.2 + 1.2 * axis(axes, 'learning')) + 0.9 * thought,
  }
  if (not) weight[not] *= 0.15
  return KINDS[rng.weighted(KINDS.map((k) => weight[k]))]
}

export function createReligion(w: World, rng: Rng, opts: FaithOptions): Religion {
  const parent = w.religions.get(opts.parentId ?? 0), other = w.religions.get(opts.mergeId ?? 0)
  const axes = w.cultures.get(opts.cultureId)?.axes
  const here = survey(w, opts.cell)
  const domains = domainsOf(here, axes, rng.fork('domains'))
  const kind = opts.kind ?? parent?.kind ?? kindFor(rng, here, axes)
  // A founder who changes the kind of belief keeps the name of the old chief god and little else.
  const branch = parent?.kind === kind ? parent : undefined
  const [z, t, h] = branch ? [branch.zeal, branch.tolerance, branch.hierarchy] : BASE[kind]
  const lean = branch ? 0.1 : 0.4
  const temper: Temper = {
    zeal: clamp01(opts.temper?.zeal ?? z + (axis(axes, 'spirituality') - 0.5) * lean + rng.range(-0.06, 0.06)),
    tolerance: clamp01(opts.temper?.tolerance ?? t + (axis(axes, 'openness') - 0.5) * lean + rng.range(-0.06, 0.06)),
    hierarchy: clamp01(opts.temper?.hierarchy ?? h + (axis(axes, 'hierarchy') - 0.5) * lean + rng.range(-0.06, 0.06)),
  }
  const founderRow = w.people.row(opts.founderId ?? 0)
  const deities = branch ? inheritGods(w, rng, branch, other, here, domains, opts.languageId) : makeDeities(w, rng.fork('gods'), kind, here, domains, opts.languageId)
  if (parent?.deities[0] && !branch && deities[0]) deities[0].name = parent.deities[0].name
  const fresh = storyAt(rng, deities, here, domains)
  // A branch does not repeat an act it already inherited in other words.
  const kept = branch ? [...branch.rituals.slice(0, 2), ...(other?.rituals.slice(0, 1) ?? [])] : []
  const rites = domains.filter((d) => !kept.some((t) => t.includes(d.rite))).slice(0, 3).map((d) => ritualOf(rng, kind, deities, here, d))
  const tenets = tenetsOf(rng, kind, deities, temper, axes, domains)
  const subject = deities[0]?.name ?? (founderRow >= 0 ? w.people.given[founderRow] : principle(w, opts.languageId, rng))
  const seat = parent?.seatId ? (w.settlements.get(parent.seatId)?.cell ?? -1) : (parent?.sacredCells[0]?.cell ?? -1)
  // At genesis the camp does not exist yet, so the people lend their name instead.
  const place = here.settlement?.name ?? w.cultures.get(opts.cultureId)?.name ?? 'Later'
  const qualifier = branch && !other ? branchQualifier(w, rng, seat, opts.cell, place, branch, temper) : ''
  const holy = holyPlaces(w, rng.fork('holy'), opts.languageId, deities, here, domains)
  const shared = (r: Religion | undefined, n: number): Religion['sacredCells'] => (r?.sacredCells ?? []).slice(0, n).map(({ cell, name, why }) => ({ cell, name, why }))
  const mix = (a: string[], b: string[], n: number): string[] => [...new Set([...a, ...b])].slice(0, n)
  return w.religions.create((id) => ({
    id, name: faithName(w, rng.fork('name'), kind, subject, place, qualifier), parentId: parent?.id ?? 0, foundedTick: w.tick, endedTick: -1, kind, founderId: opts.founderId ?? 0, deities,
    creation: branch && !other && branch.creation ? branch.creation : creationStory(rng, kind, deities, here, domains),
    myths: branch ? mix([...branch.myths.slice(-2), ...(other?.myths.slice(-2) ?? [])], fresh, 5) : fresh,
    rituals: mix(kept, rites, branch ? 4 : 3),
    tenets: branch ? mix(tenets.slice(0, 3), branch.tenets, 5) : tenets,
    ...temper, leaderId: opts.founderId ?? 0, institution: '',
    sacredCells: parent ? [...shared(parent, 2), ...shared(other, 1), ...holy.filter((x) => !parent.sacredCells.some((y) => y.cell === x.cell)).slice(0, 1)] : holy,
    adherents: 0, seatId: here.settlement?.id ?? 0, peakAdherents: 0,
  }))
}

/** A branch keeps its gods and takes in one local power; a merged faith carries gods of both sides. */
function inheritGods(w: World, rng: Rng, parent: Religion, other: Religion | undefined, here: Surroundings, domains: Domain[], languageId: number): Religion['deities'] {
  const { kind } = parent
  if (kind === 'philosophy') return []
  const gods = parent.deities.map((d) => ({ ...d }))
  if (other) {
    const extra = other.deities.filter((d) => !gods.some((g) => g.name === d.name)).slice(0, 3).map((d) => ({ ...d }))
    if (gods.length + extra.length) return [...gods.slice(0, 4), ...extra]
  }
  if (!gods.length) return makeDeities(w, rng.fork('gods'), kind, here, domains, languageId)
  const local = domains.find((d) => !gods.some((g) => g.domain === d.phrase))
  if (kind !== 'monotheism' && kind !== 'dualism' && gods.length < 7 && local) gods.push({ name: makeDeities(w, rng.fork('local'), 'monotheism', here, [local], languageId)[0].name, domain: local.phrase })
  return gods
}

function storyAt(rng: Rng, gods: Religion['deities'], here: Surroundings, domains: Domain[]): string[] {
  const out = here.remembered.slice(0, 2).map((e) => mythOf(rng, gods, here, rng.pick(domains.slice(0, 3)), e))
  while (out.length < 2) out.push(mythOfNature(rng, gods, here, domains[out.length] ?? domains[0]))
  return out
}

/** Generations between two faiths through their nearest shared ancestor, or -1 when unrelated. A parent always has the lower id. */
function kinship(w: World, a: number, b: number): number {
  for (let steps = 0; a > 0 && b > 0; steps++) {
    if (a === b) return steps
    if (a > b) a = w.religions.get(a)?.parentId ?? 0
    else b = w.religions.get(b)?.parentId ?? 0
  }
  return -1
}

export const related = (w: World, a: number, b: number): boolean => kinship(w, a, b) >= 0

/** -1 hostile .. 1 same faith, from tolerance and ancestry. Being without a faith (0) offends only the zealous. */
export function religiousAffinity(w: World, a: number, b: number): number {
  if (a === b) return 1
  const x = w.religions.get(a), y = w.religions.get(b)
  if (!x || !y) {
    const one = x ?? y
    return one ? 0.1 - 0.5 * one.zeal * (1 - one.tolerance) : 0
  }
  const steps = kinship(w, a, b)
  let v = steps >= 0 ? 0.6 - 0.12 * steps : x.kind === y.kind ? 0.12 : 0
  // A recent split hurts more than an old difference.
  if (steps >= 0) v -= 0.5 * Math.max(0, 1 - (w.tick - Math.max(x.foundedTick, y.foundedTick)) / 400) * (1 - Math.min(x.tolerance, y.tolerance))
  const exclusive = (r: Religion): number => (r.kind === 'monotheism' || r.kind === 'dualism' ? 0.12 : 0)
  v += (x.tolerance + y.tolerance) / 2 - 0.5 - 0.6 * Math.max(x.zeal * (1 - x.tolerance), y.zeal * (1 - y.tolerance)) - exclusive(x) - exclusive(y)
  return Math.max(-1, Math.min(0.9, v))
}

/** Changes what a person believes. Ordination does not carry over. */
export function convert(ctx: SimContext, row: number, religionId: number, eventId = 0): void {
  const p = ctx.w.people
  if (p.religion[row] === religionId) return
  p.religion[row] = religionId
  p.flags[row] &= ~FLAG.clergy
  p.remember(row, 'conversion', 22, ctx.tick, eventId)
}

/** Followers of each faith among a civ's people, largest first. Entry 0 counts the unaffiliated. */
export function faithShares(ctx: SimContext, civ: Civ): { id: number; share: number }[] {
  const n = new Map<number, number>()
  const p = ctx.w.people
  let total = 0
  for (const s of ctx.w.settlements) {
    if (s.endedTick >= 0 || s.civId !== civ.id) continue
    for (const r of ctx.residents(s.id)) { n.set(p.religion[r], (n.get(p.religion[r]) ?? 0) + 1); total++ }
  }
  return [...n].map(([id, k]) => ({ id, share: k / total })).sort((a, b) => b.share - a.share || a.id - b.id)
}

/** 0 divided .. 1 one shared faith. Related and friendly faiths count for part of a full match. */
export function religiousUnity(ctx: SimContext, civ: Civ, shares = faithShares(ctx, civ)): number {
  const lead = shares.find((x) => x.id > 0)
  if (!lead) return shares.length ? 0.5 : 0
  let unity = 0
  for (const x of shares) unity += x.id === lead.id ? x.share : x.share * 0.6 * Math.max(0, religiousAffinity(ctx.w, lead.id, x.id))
  return clamp01(unity)
}
