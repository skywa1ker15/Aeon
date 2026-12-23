import {
  GENOME_BYTES, N_ANCESTRY, N_IMMUNITIES, N_MEMORIES, N_NEEDS, N_PERSONALITY, N_RELATIONS, N_SKILLS, N_TRAITS, TECH_WORDS, MEMORY_KINDS, RELATION_KINDS,
} from '../constants.ts'
import type { MemoryKind, RelationKind } from '../constants.ts'

/**
 * Living people, one row each, stored column by column. A person's id is permanent;
 * the row is not. Rules:
 *  - Rows only move inside `sweep()`, which the engine calls at the end of a tick.
 *    Row numbers are therefore stable within a tick.
 *  - `add()` may reallocate columns. Never keep a column in a local variable across a birth.
 *  - A person who died this tick has `dead[row] === 1` until the sweep. Skip them.
 *  - Strided columns hold N values per row: people.skills[row * N_SKILLS + k].
 */
const SPEC = {
  id: [Uint32Array, 1],
  dead: [Uint8Array, 1],
  /** 0 female, 1 male */
  sex: [Uint8Array, 1],
  bornTick: [Int32Array, 1],
  mother: [Uint32Array, 1],
  father: [Uint32Array, 1],
  /** Current spouse id or 0. */
  spouse: [Uint32Array, 1],
  settlement: [Uint32Array, 1],
  birthSettlement: [Uint32Array, 1],
  culture: [Uint32Array, 1],
  language: [Uint32Array, 1],
  religion: [Uint32Array, 1],
  ideology: [Uint32Array, 1],
  /** Maternal and paternal lineage tags. New ones appear by mutation. */
  mtLine: [Uint32Array, 1],
  yLine: [Uint32Array, 1],
  genome: [Uint8Array, GENOME_BYTES],
  /** Share of descent from each founding people in `genetics.memory.stocks`, about 255 in all. All zero until genetics has counted someone whose parents are unknown. */
  ancestry: [Uint8Array, N_ANCESTRY],
  traits: [Uint8Array, N_TRAITS],
  personality: [Uint8Array, N_PERSONALITY],
  needs: [Uint8Array, N_NEEDS],
  skills: [Uint8Array, N_SKILLS],
  occupation: [Uint8Array, 1],
  action: [Uint8Array, 1],
  goal: [Uint8Array, 1],
  /** 0..255 progress toward the goal. */
  goalProgress: [Uint8Array, 1],
  /** 0..1; reaching 0 kills. */
  health: [Float32Array, 1],
  /** 0 calm .. 1 breaking point */
  stress: [Float32Array, 1],
  wealth: [Float32Array, 1],
  /** Social standing 0..1 */
  status: [Float32Array, 1],
  /** Historical significance; about 1 for a locally known person, 10+ for a world figure. */
  fame: [Float32Array, 1],
  /** Technologies this person can practise and teach. */
  knowledge: [Uint32Array, TECH_WORDS],
  flags: [Uint32Array, 1],
  army: [Uint32Array, 1],
  /** Tick when a pregnancy ends, or -1. */
  dueTick: [Int32Array, 1],
  unbornFather: [Uint32Array, 1],
  children: [Uint8Array, 1],
  infection: [Uint32Array, 1],
  infectedTick: [Int32Array, 1],
  /** Disease ids this person is immune to (ring buffer, 0 = empty). */
  immune: [Uint32Array, N_IMMUNITIES],
  relId: [Uint32Array, N_RELATIONS],
  relKind: [Uint8Array, N_RELATIONS],
  /** -100..100 */
  relAffinity: [Int8Array, N_RELATIONS],
  memKind: [Uint8Array, N_MEMORIES],
  /** Emotional weight -100..100 */
  memValence: [Int8Array, N_MEMORIES],
  memTick: [Int32Array, N_MEMORIES],
  /**
   * What the memory is about, 0 = not known. A person id for birth_of_child, death_of_*, marriage, parting, friendship,
   * betrayal and mentor; a TECHS index for discovery; for every other kind (migration, journey, lost_home, war, famine ...)
   * the id of the event that happened then or stood behind it, never a settlement id.
   */
  memRef: [Uint32Array, N_MEMORIES],
} as const

const codes = <T extends string>(names: readonly T[]): Readonly<Record<T, number>> => Object.fromEntries(names.map((n, i) => [n, i])) as Record<T, number>
const MEMORY_CODE = codes(MEMORY_KINDS)
const RELATION_CODE = codes(RELATION_KINDS)

type Spec = typeof SPEC
export type PeopleColumns = { [K in keyof Spec]: InstanceType<Spec[K][0]> }
export const PEOPLE_COLUMNS = Object.keys(SPEC) as (keyof Spec)[]
export const columnStride = (name: keyof Spec): number => SPEC[name][1]

/** Compile-time check that the explicit columns below match SPEC. */
type Columns = { [K in keyof PeopleColumns]: PeopleColumns[K] }
export class PeopleStore implements Columns {
  // Columns are spelled out so the engine keeps the store as a fast fixed-shape object: assigning
  // fifty properties by computed name would turn it into a hash table and slow every system.
  id = new Uint32Array(0)
  dead = new Uint8Array(0)
  sex = new Uint8Array(0)
  bornTick = new Int32Array(0)
  mother = new Uint32Array(0)
  father = new Uint32Array(0)
  spouse = new Uint32Array(0)
  settlement = new Uint32Array(0)
  birthSettlement = new Uint32Array(0)
  culture = new Uint32Array(0)
  language = new Uint32Array(0)
  religion = new Uint32Array(0)
  ideology = new Uint32Array(0)
  mtLine = new Uint32Array(0)
  yLine = new Uint32Array(0)
  genome = new Uint8Array(0)
  ancestry = new Uint8Array(0)
  traits = new Uint8Array(0)
  personality = new Uint8Array(0)
  needs = new Uint8Array(0)
  skills = new Uint8Array(0)
  occupation = new Uint8Array(0)
  action = new Uint8Array(0)
  goal = new Uint8Array(0)
  goalProgress = new Uint8Array(0)
  health = new Float32Array(0)
  stress = new Float32Array(0)
  wealth = new Float32Array(0)
  status = new Float32Array(0)
  fame = new Float32Array(0)
  knowledge = new Uint32Array(0)
  flags = new Uint32Array(0)
  army = new Uint32Array(0)
  dueTick = new Int32Array(0)
  unbornFather = new Uint32Array(0)
  children = new Uint8Array(0)
  infection = new Uint32Array(0)
  infectedTick = new Int32Array(0)
  immune = new Uint32Array(0)
  relId = new Uint32Array(0)
  relKind = new Uint8Array(0)
  relAffinity = new Int8Array(0)
  memKind = new Uint8Array(0)
  memValence = new Int8Array(0)
  memTick = new Int32Array(0)
  memRef = new Uint32Array(0)

  /** Rows in use, including people who died this tick. */
  count = 0
  capacity = 0
  nextId = 1
  given: string[] = []
  family: string[] = []
  /**
   * Row + 1 of the person with id `firstId + i`, 0 when that person is gone. Ids are handed out in order and people live
   * about a century, so the window from the oldest living person to the newest stays short.
   */
  private slots = new Int32Array(0)
  private firstId = 1

  constructor(capacity = 1024) { this.grow(capacity) }

  private grow(capacity: number): void {
    const self = this as unknown as Record<string, unknown>
    for (const name of PEOPLE_COLUMNS) {
      const [Ctor, stride] = SPEC[name]
      const next = new Ctor(capacity * stride)
      const old = self[name] as Uint8Array | undefined
      if (old) (next as Uint8Array).set(old.subarray(0, this.count * stride))
      self[name] = next
    }
    this.capacity = capacity
  }

  /** Adds a zeroed person and returns the row. Prefer lifecycle.spawnPerson, which fills everything in. */
  add(): number {
    if (this.count === this.capacity) this.grow(Math.ceil(this.capacity * 1.5))
    // Rows past the last person are always zero: fresh columns start that way and `sweep()` clears what it frees.
    const row = this.count++
    const id = this.nextId++
    this.id[row] = id
    this.dueTick[row] = -1
    this.health[row] = 1
    this.given[row] = ''
    this.family[row] = ''
    if (id - this.firstId >= this.slots.length) this.reindex()
    else this.slots[id - this.firstId] = row + 1
    return row
  }
  /** Row of a living person, or -1 (never lived, already archived, or id 0). */
  row(id: number): number {
    const i = id - this.firstId
    return i >= 0 && i < this.slots.length ? this.slots[i]! - 1 : -1
  }
  /** Rebuilds the id window around the people present, with room for the births of the next years. */
  private reindex(): void {
    const { id, count } = this
    let low = this.nextId, high = 0
    for (let r = 0; r < count; r++) {
      const x = id[r]!
      if (x < low) low = x
      if (x > high) high = x
    }
    const span = Math.max(0, high - low + 1)
    if (span >= this.slots.length || (this.slots.length > 8192 && span < this.slots.length >> 3)) this.slots = new Int32Array(span + (span >> 1) + 1024)
    else this.slots.fill(0)
    this.firstId = low
    for (let r = 0; r < count; r++) this.slots[id[r]! - low] = r + 1
  }
  /** True when the person is alive right now. */
  isAlive(id: number): boolean {
    const r = this.row(id)
    return r >= 0 && this.dead[r] === 0
  }
  fullName(row: number): string {
    const f = this.family[row]
    return f ? `${this.given[row]} ${f}` : this.given[row]!
  }
  ageYears(row: number, tick: number): number { return (tick - this.bornTick[row]!) / 4 }
  trait(row: number, index: number): number { return this.traits[row * N_TRAITS + index]! }
  person(row: number, index: number): number { return this.personality[row * N_PERSONALITY + index]! }

  /** Stores a memory, replacing the weakest or oldest one. */
  remember(row: number, kind: MemoryKind, valence: number, tick: number, ref = 0): void {
    let slot = 0
    let weakest = Infinity
    for (let i = 0; i < N_MEMORIES; i++) {
      const at = row * N_MEMORIES + i
      if (this.memKind[at] === 0) { slot = i; weakest = -1; break }
      const w = Math.abs(this.memValence[at]!) - (tick - this.memTick[at]!) * 0.25
      if (w < weakest) { weakest = w; slot = i }
    }
    if (weakest > Math.abs(valence)) return
    const at = row * N_MEMORIES + slot
    this.memKind[at] = MEMORY_CODE[kind]
    this.memValence[at] = Math.max(-100, Math.min(100, Math.round(valence)))
    this.memTick[at] = tick
    this.memRef[at] = ref
  }
  /** Creates or updates a relationship from `row` toward another person. */
  relate(row: number, otherId: number, kind: RelationKind, delta: number): void { this.bond(row, otherId, RELATION_CODE[kind], delta) }
  /** The same with the numeric code of the kind, for loops over many people. */
  bond(row: number, otherId: number, code: number, delta: number): void {
    const { relId, relKind, relAffinity } = this, first = row * N_RELATIONS
    let at = -1
    let weakest = Infinity
    for (let i = first; i < first + N_RELATIONS; i++) {
      if (relId[i] === otherId) { at = i; break }
      const w = relId[i] === 0 ? -1 : Math.abs(relAffinity[i]!)
      if (w < weakest) { weakest = w; at = i }
    }
    if (relId[at] !== otherId) {
      if (weakest > Math.abs(delta) + 20) return
      relId[at] = otherId
      relAffinity[at] = 0
    }
    relKind[at] = code
    relAffinity[at] = Math.max(-100, Math.min(100, Math.round(relAffinity[at]! + delta)))
  }
  /** Affinity toward another person, 0 when unknown. */
  affinity(row: number, otherId: number): number {
    for (let i = 0; i < N_RELATIONS; i++) if (this.relId[row * N_RELATIONS + i] === otherId) return this.relAffinity[row * N_RELATIONS + i]!
    return 0
  }

  /** Removes the dead, keeping row order. Engine only. */
  sweep(): number {
    const { dead, count, given, family } = this
    // Survivors form long unbroken runs between the dead, so whole runs move at once.
    const from: number[] = [], to: number[] = [], length: number[] = []
    let w = -1
    for (let r = 0; r < count; r++) {
      if (!dead[r]) continue
      if (w < 0) w = r
      const start = r + 1
      let end = start
      while (end < count && !dead[end]) end++
      if (end > start) {
        from.push(start); to.push(w); length.push(end - start)
        for (let i = start; i < end; i++, w++) { given[w] = given[i]!; family[w] = family[i]! }
      }
      r = end - 1
    }
    if (w < 0) return 0
    const self = this as unknown as Record<string, Uint8Array>
    for (const name of PEOPLE_COLUMNS) {
      const stride = SPEC[name][1], column = self[name]!
      for (let i = 0; i < from.length; i++) column.copyWithin(to[i]! * stride, from[i]! * stride, (from[i]! + length[i]!) * stride)
      column.fill(0, w * stride, count * stride)
    }
    this.count = w
    given.length = w
    family.length = w
    this.reindex()
    return count - w
  }

  /** Used by the persistence codec: columns trimmed to `count`. */
  dump(): { nextId: number; count: number; given: string[]; family: string[]; columns: Record<string, ArrayBufferView> } {
    const self = this as unknown as Record<string, Uint8Array>
    const columns: Record<string, ArrayBufferView> = {}
    for (const name of PEOPLE_COLUMNS) columns[name] = self[name]!.slice(0, this.count * SPEC[name][1])
    return { nextId: this.nextId, count: this.count, given: this.given.slice(0, this.count), family: this.family.slice(0, this.count), columns }
  }
  static load(data: ReturnType<PeopleStore['dump']>): PeopleStore {
    const p = new PeopleStore(Math.max(64, Math.ceil(data.count * 1.25)))
    const self = p as unknown as Record<string, Uint8Array>
    for (const name of PEOPLE_COLUMNS) {
      const src = data.columns[name]
      if (src) self[name]!.set(src as Uint8Array)
    }
    p.count = data.count
    p.nextId = data.nextId
    p.given = data.given
    p.family = data.family
    p.reindex()
    return p
  }
}
