/** How knowledge lives on: children and apprentices learn, some people learn to read, scribes write things down, readers bring lost skills back. */
import { BUILDINGS, FLAG, GOODS, MODS, N_RELATIONS, N_TRAITS, OCCUPATIONS, RELATION_KINDS, TECH_INDEX, TECH_WORDS, TRAITS } from '../constants.ts'
import type { Occupation } from '../constants.ts'
import { bitClear, bitCount, bitEach, bitHas, bitSet } from '../core/bitset.ts'
import type { Rng } from '../core/rng.ts'
import type { Civ, Settlement, SimContext, World } from '../types.ts'
import { aptitude, BOOKISH, COMMON, CRAFT, DEEP, DIFFICULTY, GRASP, LEARNED, levelOf, prepared, TRADE, WITHIN, WRITABLE, WRITING } from './techrules.ts'
import type { Survey } from './techrules.ts'
import { TECH_DEFS } from './techdefs.ts'

const SCHOOL = BUILDINGS.indexOf('school'), LIBRARY = BUILDINGS.indexOf('library'), BOOKS = GOODS.indexOf('books')
const ARCHIVES = (['temple', 'hall', 'palace', 'school'] as const).map((b) => BUILDINGS.indexOf(b))
const MENTOR = RELATION_KINDS.indexOf('mentor'), COGNITION = TRAITS.indexOf('cognition')
/** Yearly chance to learn letters on the job: the work of scholars and officials rests on them, traders and healers mostly manage without. */
const POST = new Float64Array(OCCUPATIONS.length)
for (const [o, chance] of Object.entries({ scholar: 0.05, official: 0.05, engineer: 0.03, priest: 0.02, ruler: 0.02, trader: 0.006, healer: 0.006 } satisfies Partial<Record<Occupation, number>>)) POST[OCCUPATIONS.indexOf(o as Occupation)] = chance
const knows = (s: Settlement, t: keyof typeof TECH_INDEX): boolean => bitHas(s.known, TECH_INDEX[t])

/** Gives a person a technology. Writing makes them literate. */
export function learn(w: World, r: number, tech: number): void {
  const p = w.people
  bitSet(p.knowledge, tech, r * TECH_WORDS)
  if (tech === WRITING) p.flags[r] |= FLAG.literate
}
/** Able to follow this technology, and able to read when it only exists in books. */
export const canLearn = (w: World, r: number, tech: number): boolean =>
  aptitude(w, r) >= GRASP * DIFFICULTY[tech] && (!bitHas(BOOKISH, tech) || (w.people.flags[r] & FLAG.literate) !== 0)

const INDUSTRY = MODS.indexOf('industry')
/** Share of children whose families can spare them from work: hardly any while most hands are needed for food, more with a surplus and cheap books, most once machines work. */
const spared = (s: Settlement, free: number): number => 0.02 + 0.15 * Math.max(0, free - 0.4) + (knows(s, 'printing') ? 0.05 : 0) + 0.7 * s.mods[INDUSTRY]
/** Share of children in a classroom: what families can spare (half as many again where the law sends all children), school buildings, and literate adults to teach. */
export function schooling(s: Settlement, civ: Civ | undefined, v: Pick<Survey, 'literate' | 'adults' | 'tied'>): number {
  if (!knows(s, 'schooling')) return 0
  const pop = Math.max(1, s.population)
  const law = civ?.laws.some((l) => l.law === 'public_education') ? 1.6 : 1
  return Math.min(1, law * spared(s, 1 - v.tied / Math.max(1, v.adults)), 0.06 + (s.buildings[SCHOOL] * 600) / pop, (v.literate * 12) / (0.35 * pop))
}

/** Yearly chance to pick up reading without a school, a literate home or a job that needs it. */
const casualReading = (s: Settlement): number =>
  0.0002 + (knows(s, 'alphabet') ? 0.0004 : 0) + (knows(s, 'paper') ? 0.0004 : 0) + (knows(s, 'printing') ? 0.004 : 0)
const CLASSROOM = 0.22
/** Yearly chance that a person aged 6 to 30 learns to read and write. */
function lettersChance(w: World, r: number, casual: number, schooled: boolean): number {
  const p = w.people
  const mother = p.row(p.mother[r]), father = p.row(p.father[r])
  const home = (mother >= 0 && p.flags[mother] & FLAG.literate) || (father >= 0 && p.flags[father] & FLAG.literate) ? 0.004 : 0
  const post = Math.max(POST[p.occupation[r]], p.status[r] > 0.7 ? 0.015 : 0)
  return (casual + home + post + (schooled ? CLASSROOM : 0)) * (0.4 + (0.6 * p.traits[r * N_TRAITS + COGNITION]) / 128)
}

/** Share of the society a skill needed to come about (TechDef.scale) that is also needed to keep it in regular use. */
export const UPKEEP = 0.6
/** 0..1: how much call a society of this size has for a skill. */
const callFor = (tech: number, society: number): number => Math.min(1, society / (UPKEEP * (TECH_DEFS[tech].scale ?? 1)))
const SCALED: number[] = TECH_DEFS.flatMap((d, t) => (d.scale && t !== WRITING ? [t] : []))
/** Skills that stand idle this year because too few people are left to need them or to supply their parts: nobody learns them and those who could do them begin to forget. Null when all are in use. */
export function idleSkills(known: Uint32Array, society: number, rng: Rng): Uint32Array | null {
  let idle: Uint32Array | null = null
  for (const t of SCALED) if (bitHas(known, t) && callFor(t, society) < 1 && rng.chance(1 - callFor(t, society))) bitSet(idle ??= new Uint32Array(TECH_WORDS), t)
  return idle
}

/** One year of teaching. Parents and mentors pass on what they know, trades train their own, schools reach further; skills held by one or two people spread slowly, and deep ones hardly leave the trade, so a place with few people cannot keep them all. */
export function teach(ctx: SimContext, s: Settlement, v: Survey, classes: number, idle: Uint32Array | null, rng: Rng): void {
  const { w } = ctx, p = w.people, W = TECH_WORDS
  const known = idle ? s.known.map((k, i) => k & ~idle[i]) : s.known
  const hungry = s.foodSecurity < 0.6 || s.hungerSeasons > 2 ? 0.6 : 1
  const letters = bitHas(v.once, WRITING), casual = casualReading(s)
  for (const r of v.rows) {
    const age = (ctx.tick - p.bornTick[r]) / 4
    // One holder in eight loses an idle skill each year.
    if (idle) for (let i = 0; i < W; i++) if (idle[i] & p.knowledge[r * W + i]) p.knowledge[r * W + i] &= ~(idle[i] & rng.u32() & rng.u32() & rng.u32())
    if (age < 5 || age >= 60) continue
    const young = age < 20
    // The same children go to school every year.
    const schooled = age < 18 && classes > 0 && (Math.imul(p.id[r], 0x9e3779b1) >>> 0) / 4294967296 < classes
    let literate = (p.flags[r] & FLAG.literate) !== 0
    if (letters && !literate && age >= 6 && age < 30) {
      // Roll against the highest possible chance first: looking up families is the slow part.
      const roll = rng.next()
      if (roll < 1.6 * (casual + 0.06 + (schooled ? CLASSROOM : 0)) && roll < lettersChance(w, r, casual, schooled)) { learn(w, r, WRITING); literate = true }
    }
    if (!rng.chance((young ? 0.8 : age < 35 ? 0.4 : 0.15) * hungry)) continue
    const at = r * W, K = p.knowledge
    if (((known[0] & ~K[at]) | (known[1] & ~K[at + 1]) | (known[2] & ~K[at + 2]) | (known[3] & ~K[at + 3])) === 0) continue
    const level = levelOf(aptitude(w, r) * (age < 16 ? 0.4 + (0.6 * age) / 16 : 1)) * W
    const job = p.occupation[r] * W
    // Parents teach until adulthood, a mentor at any age.
    const mother = age < 18 ? p.row(p.mother[r]) : -1, father = age < 18 ? p.row(p.father[r]) : -1
    let mentor = -1
    for (let k = 0; k < N_RELATIONS && mentor < 0; k++) if (p.relKind[r * N_RELATIONS + k] === MENTOR) mentor = p.row(p.relId[r * N_RELATIONS + k])
    for (let i = 0; i < W; i++) {
      let miss = known[i] & ~K[at + i] & WITHIN[level + i]
      if (!literate) miss &= ~BOOKISH[i]
      if (i === WRITING >>> 5) miss &= ~(1 << (WRITING & 31))
      if (miss === 0) continue
      // Random bit patterns: each bit of a is set with chance 1/2, b 1/4, c 1/8, d 1/16, e 1/32, f 1/64.
      const a = rng.u32(), b = a & rng.u32(), c = b & rng.u32(), d = c & rng.u32(), e = d & rng.u32(), f = e & rng.u32()
      // Outside the trade, simple skills are picked up along the way; deep ones need a school or years at someone's side.
      const easy = ~DEEP[i], passing = schooled ? (easy & c) | e : young ? (easy & d) | f : easy & e
      const trade = TRADE[job + i], kin = (mother >= 0 ? K[mother * W + i] : 0) | (father >= 0 ? K[father * W + i] : 0) | (mentor >= 0 ? K[mentor * W + i] : 0)
      let got = COMMON[i] & (young ? b : c)
      got |= trade & (CRAFT[i] & (young ? b : c) | LEARNED[i] & c)
      got |= CRAFT[i] & passing
      got |= kin & (COMMON[i] & a | CRAFT[i] & ((easy & c) | d) | LEARNED[i] & d)
      if (schooled) got |= LEARNED[i] & d
      else if (literate) got |= LEARNED[i] & ((easy & e) | f)
      const rare = v.once[i] & ~v.thrice[i]
      got &= miss & (~rare | rng.u32())
      if (got) K[at + i] |= got
    }
  }
}

/** Apprentices a place can spare for deep skills each year, per adult. */
const SPARED_HANDS = 0.012
/** Masters of a skill that only one or two people hold look for someone to teach before it dies with them. In small groups, and for hard skills, they often find nobody: all deep skills at risk compete for the few young people who can be spared. */
export function apprentice(ctx: SimContext, v: Survey, idle: Uint32Array | null, rng: Rng): void {
  const { w } = ctx, p = w.people
  if (v.rows.length === 0) return
  const eager = (0.35 * v.adults) / (v.adults + 15)
  let deep = 0
  for (let i = 0; i < TECH_WORDS; i++) for (let k = (v.once[i] & ~v.thrice[i] & DEEP[i]) >>> 0; k !== 0; k = (k & (k - 1)) >>> 0) deep++
  const place = Math.min(eager, (SPARED_HANDS * v.adults) / Math.max(1, deep))
  for (let i = 0; i < TECH_WORDS; i++) {
    let rare = (v.once[i] & ~v.thrice[i] & ~(idle ? idle[i] : 0)) >>> 0
    while (rare) {
      const tech = i * 32 + 31 - Math.clz32(rare & -rare)
      rare = (rare & (rare - 1)) >>> 0
      if (!rng.chance((bitHas(DEEP, tech) ? place : eager) * (1 - DIFFICULTY[tech] / 120))) continue
      for (let tries = 0; tries < 5; tries++) {
        const r = rng.pick(v.rows)
        const age = p.ageYears(r, ctx.tick)
        if (p.dead[r] || age < 10 || age > 45 || bitHas(p.knowledge, tech, r * TECH_WORDS) || !canLearn(w, r, tech)) continue
        learn(w, r, tech)
        break
      }
    }
  }
}

/** Texts a settlement can keep: a shelf in temples, halls and private rooms, far more in a library. */
export function shelf(s: Settlement): number {
  let n = 4 + 60 * s.buildings[LIBRARY] + Math.min(20, s.stock[BOOKS] / 20)
  for (const b of ARCHIVES) n += 3 * Math.min(2, s.buildings[b])
  return Math.floor(n)
}

/** Scribes copy what is practised; texts nobody can read rot. Returns techs whose text was destroyed for want of a place to keep them. */
export function keepRecords(s: Settlement, v: Survey, rng: Rng): number[] {
  const rec = s.recorded
  let kept = bitCount(rec)
  if (v.literate === 0) {
    if (kept) for (let i = 0; i < TECH_WORDS; i++) rec[i] &= ~(rng.u32() & rng.u32() & rng.u32() & rng.u32() & rng.u32())
    return []
  }
  const room = shelf(s)
  if (kept > room + 6) {
    const texts: number[] = [], burnt: number[] = []
    bitEach(rec, (t) => texts.push(t))
    for (const t of rng.shuffle(texts)) { if (kept <= room) break; bitClear(rec, t); burnt.push(t); kept-- }
    return burnt.sort((a, b) => a - b)
  }
  if (!knows(s, 'writing') || kept >= room || !rng.chance(Math.min(1, 0.04 * v.literate) * (knows(s, 'printing') ? 1 : knows(s, 'paper') ? 0.7 : 0.4))) return []
  for (let i = 0; i < TECH_WORDS; i++) {
    let fresh = (s.known[i] & WRITABLE[i] & ~rec[i] & rng.u32() & rng.u32()) >>> 0
    while (fresh && kept < room) {
      const low = fresh & -fresh
      rec[i] |= low
      fresh = (fresh & (fresh - 1)) >>> 0
      kept++
    }
  }
  return []
}

/** Techs described in local texts that nobody practises but people here have a use for, with a reader able to follow them: [tech, reader row]. */
export function readable(w: World, s: Settlement, v: Survey, society: number, rng: Rng): [number, number][] {
  const out: [number, number][] = []
  if (v.literate === 0) return out
  const p = w.people
  bitEach(s.recorded, (t) => {
    if (bitHas(s.known, t) || v.best < GRASP * DIFFICULTY[t] || !prepared(t, s.known) || !rng.chance(0.15 * callFor(t, society) ** 2)) return
    let best = -1, top = 0
    for (const r of v.rows) {
      if (p.dead[r] || !(p.flags[r] & FLAG.literate) || p.ageYears(r, w.tick) < 15) continue
      const a = aptitude(w, r)
      if (a > top) { top = a; best = r }
    }
    if (best >= 0 && top >= GRASP * DIFFICULTY[t]) out.push([t, best])
  })
  return out
}
