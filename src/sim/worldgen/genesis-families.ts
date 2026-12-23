/** Plans the families of a founding group: elders, couples, children, and kinship that runs across its bands. */
import { clamp, lerp, smoothstep } from '../core/dmath.ts'
import type { Rng } from '../core/rng.ts'

export interface PersonPlan {
  sex: 0 | 1
  /** Age in ticks (seasons). */
  age: number
  /** Indices into the plan, -1 = unknown. Parents always come before their children. */
  mother: number
  father: number
  spouse: number
  /** False for forebears who died before the simulation begins; they exist only to make siblings related. */
  alive: boolean
  /** Index into the group's pool of family names. */
  family: number
  /** People who live together and stay in one band. */
  household: number
  lineage: number
}
export interface GroupPlan { people: PersonPlan[]; families: number }

const YEAR = 4
const ADULT_WOMAN = 17 * YEAR, ADULT_MAN = 20 * YEAR
const OLDEST = 80 * YEAR
/** Youngest age at which a founder can have become a parent. */
const MIN_PARENT = 16 * YEAR

/** Chance that a forager child born `age` ticks ago is still alive. */
function survival(age: number): number {
  const y = age / YEAR
  if (y < 1) return lerp(0.96, 0.82, y)
  if (y < 5) return lerp(0.82, 0.69, (y - 1) / 4)
  if (y < 15) return lerp(0.69, 0.61, (y - 5) / 10)
  return Math.max(0.3, lerp(0.61, 0.4, (y - 15) / 30))
}

/**
 * Builds exactly `size` living people. Each lineage starts from a root couple of any age; their grown children
 * marry into other lineages or take partners whose own parents are dead, and those couples have children.
 */
export function planGroup(rng: Rng, size: number): GroupPlan {
  const people: PersonPlan[] = []
  const families = Math.max(2, Math.round(size / 16))
  /** Unmarried adults looking for a partner, by sex. */
  const single: [number[], number[]] = [[], []]
  let living = 0, households = 0, lineages = 0

  const add = (x: Omit<PersonPlan, 'spouse'>): number => {
    if (x.alive && living >= size) return -1
    if (x.alive) living++
    return people.push({ ...x, spouse: -1 }) - 1
  }
  const stranger = (sex: 0 | 1, age: number, household: number, alive = true): number =>
    add({ sex, age: Math.round(age), mother: -1, father: -1, alive, family: rng.int(0, families - 1), household, lineage: lineages++ })

  /** Surviving children of a couple so far, added oldest first. Grown ones are returned to look for partners. */
  const bearChildren = (mother: number, father: number, household: number): number[] => {
    const m = people[mother]!, f = people[father]!
    const lineage = f.lineage
    const grown: number[] = []
    const orphaned = !m.alive && !f.alive
    for (let at = rng.range(17.5, 21.5) * YEAR; at < Math.min(m.age, 43 * YEAR); at += rng.range(2.1, 4.9) * YEAR) {
      const age = Math.round(m.age - at)
      if (f.age - age < MIN_PARENT || (orphaned && age < 15 * YEAR) || !rng.chance(survival(age))) continue
      const c = add({ sex: rng.chance(0.512) ? 1 : 0, age, mother, father, alive: true, family: f.family, household, lineage })
      if (c < 0) break
      if (age >= ADULT_WOMAN) grown.push(c)
    }
    return grown
  }

  /** Finds or brings in a partner, sets up their household and raises their children. */
  const settleDown = (who: number): number[] => {
    const x = people[who]!
    const woman = x.sex === 0
    const youth = woman ? ADULT_WOMAN : ADULT_MAN
    if (x.age < youth) return []
    if (!rng.chance(x.age < youth + 3 * YEAR ? 0.55 : 0.93)) { single[x.sex].push(who); return [] }
    const pool = single[woman ? 1 : 0]
    const at = pool.findIndex((o) => {
      const gap = (woman ? people[o]!.age - x.age : x.age - people[o]!.age) / YEAR
      return people[o]!.lineage !== x.lineage && gap >= -4 && gap <= 14
    })
    const household = households++
    let partner: number
    if (at >= 0) partner = pool.splice(at, 1)[0]!
    else {
      const gap = clamp(rng.normal(4, 4), -3, 14) * YEAR
      partner = woman ? stranger(1, Math.max(ADULT_MAN, x.age + gap), household) : stranger(0, Math.max(ADULT_WOMAN, x.age - gap), household)
      if (partner < 0) return []
    }
    x.spouse = partner
    people[partner]!.spouse = who
    x.household = people[partner]!.household = household
    return bearChildren(woman ? who : partner, woman ? partner : who, household)
  }

  while (living < size) {
    // Root couple of any generation; the older they are, the likelier that one or both have died.
    const household = households++
    const age = rng.range(27, 75) * YEAR
    const loss = 0.9 * smoothstep(28, 82, age / YEAR)
    const mother = stranger(0, age, household, !rng.chance(loss))
    if (mother < 0) break
    const father = stranger(1, clamp(age + rng.range(-2, 9) * YEAR, ADULT_MAN, OLDEST), household, !rng.chance(loss))
    if (father < 0) break
    people[father]!.lineage = people[mother]!.lineage
    if (people[mother]!.alive && people[father]!.alive) { people[mother]!.spouse = father; people[father]!.spouse = mother }
    for (const queue = bearChildren(mother, father, household); queue.length > 0 && living < size;) queue.push(...settleDown(queue.shift()!))
  }
  return { people, families }
}

export const MIN_BAND = 25, MAX_BAND = 70

/** How many bands a group of this size forms: each has 25 to 70 people. */
export const bandCount = (rng: Rng, size: number): number => rng.int(Math.max(1, Math.ceil(size / 60)), Math.max(1, Math.floor(size / 34), Math.ceil(size / 60)))

/** Gives every household a band, keeping kin together where there is room. Returns the band per person (-1 for the dead). */
export function assignBands(rng: Rng, people: PersonPlan[], bands: number): number[] {
  const size: number[] = []
  /** Household in which one of the couple grew up. */
  const origin: number[] = []
  for (const x of people) if (x.alive) size[x.household] = (size[x.household] ?? 0) + 1
  for (const x of people) {
    const parent = x.mother >= 0 ? people[x.mother]!.household : -1
    if (parent >= 0 && parent !== x.household) origin[x.household] = parent
  }
  const total = size.reduce((a, b) => a + (b ?? 0), 0)
  const share = Array.from({ length: bands }, () => rng.range(0.8, 1.2))
  const shareSum = share.reduce((a, b) => a + b, 0)
  const target = share.map((x) => (x / shareSum) * total)
  const count = new Array<number>(bands).fill(0)
  const home: number[] = []
  const argBest = (score: (b: number) => number): number => {
    let best = 0
    for (let b = 1; b < bands; b++) if (score(b) > score(best)) best = b
    return best
  }
  const live = Array.from(size, (_, h) => h).filter((h) => size[h]! > 0)
  for (const h of live) {
    const kin = home[origin[h] ?? -1]
    const b = kin !== undefined && count[kin]! + size[h]! <= target[kin]! && rng.chance(0.7) ? kin : argBest((x) => target[x]! - count[x]!)
    home[h] = b
    count[b]! += size[h]!
  }
  // Even out bands that ended up outside the viable range.
  for (let i = 0; i < 40 && bands > 1; i++) {
    const big = argBest((b) => count[b]!), small = argBest((b) => -count[b]!)
    if (count[small]! >= MIN_BAND && count[big]! <= MAX_BAND) break
    const h = live.find((x) => home[x] === big && size[x]! < count[big]! - count[small]!)
    if (h === undefined) break
    home[h] = small
    count[big]! -= size[h]!
    count[small]! += size[h]!
  }
  return people.map((x) => (x.alive ? home[x.household]! : -1))
}
