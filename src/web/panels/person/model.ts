import { FLAG, N_IMMUNITIES, N_MEMORIES, N_NEEDS, N_PERSONALITY, N_RELATIONS, N_SKILLS, N_TRAITS, TECH_INDEX, TECH_WORDS } from '../../../sim/constants.ts'
import { bitHas } from '../../../sim/core/bitset.ts'
import type { HistoricalEvent, PersonRecord, World } from '../../../sim/types.ts'
import type { Look } from './portrait.ts'

/** Bonds, learning and standing. The archive keeps them only for people with a name beyond their village or a role in history. */
export interface Inner {
  status: number
  ideology: number
  knowledge: Uint32Array
  relations: { id: number; kind: number; affinity: number }[]
}
/** What only the living have. The archive of the dead keeps none of it. */
export interface Present extends Inner {
  row: number
  action: number
  goal: number
  goalProgress: number
  health: number
  stress: number
  needs: ArrayLike<number>
  wealth: number
  mtLine: number
  yLine: number
  infection: number
  infectedTick: number
  immune: number[]
  dueTick: number
  unbornFather: number
  army: number
}
/** One person, living or dead, in one shape. `now` is null for the dead. */
export interface Subject {
  id: number
  given: string
  family: string
  name: string
  sex: 0 | 1
  born: number
  /** -1 while alive */
  died: number
  cause: string
  deathEvent: number
  mother: number
  father: number
  spouse: number
  children: number
  birthSettlement: number
  settlement: number
  civ: number
  culture: number
  language: number
  religion: number
  occupation: number
  fame: number
  flags: number
  traits: ArrayLike<number>
  personality: ArrayLike<number>
  skills: ArrayLike<number>
  memories: { kind: number; valence: number; tick: number; ref: number }[]
  /** False when the archive kept only the outline of a life: no body, character, skills or memories. */
  detail: boolean
  /** Null when nobody recorded it: an ordinary person who has died. */
  inner: Inner | null
  now: Present | null
}

const nameOf = (given: string, family: string): string => (family ? `${given} ${family}` : given) || 'Unnamed person'

export function fromRow(w: World, row: number): Subject {
  const p = w.people
  const memories: Subject['memories'] = []
  for (let i = row * N_MEMORIES; i < (row + 1) * N_MEMORIES; i++) if (p.memKind[i]) memories.push({ kind: p.memKind[i]!, valence: p.memValence[i]!, tick: p.memTick[i]!, ref: p.memRef[i]! })
  const relations: Present['relations'] = []
  for (let i = row * N_RELATIONS; i < (row + 1) * N_RELATIONS; i++) if (p.relId[i]) relations.push({ id: p.relId[i]!, kind: p.relKind[i]!, affinity: p.relAffinity[i]! })
  const cut = <T extends Uint8Array | Uint32Array>(a: T, n: number): T => a.slice(row * n, (row + 1) * n) as T
  const inner: Inner = { status: p.status[row]!, ideology: p.ideology[row]!, knowledge: cut(p.knowledge, TECH_WORDS), relations }
  return {
    id: p.id[row]!, given: p.given[row]!, family: p.family[row]!, name: nameOf(p.given[row]!, p.family[row]!), sex: p.sex[row] === 1 ? 1 : 0, born: p.bornTick[row]!, died: -1, cause: '', deathEvent: 0,
    mother: p.mother[row]!, father: p.father[row]!, spouse: p.spouse[row]!, children: p.children[row]!, birthSettlement: p.birthSettlement[row]!, settlement: p.settlement[row]!, civ: w.settlements.get(p.settlement[row]!)?.civId ?? 0,
    culture: p.culture[row]!, language: p.language[row]!, religion: p.religion[row]!, occupation: p.occupation[row]!, fame: p.fame[row]!, flags: p.flags[row]!,
    traits: cut(p.traits, N_TRAITS), personality: cut(p.personality, N_PERSONALITY), skills: cut(p.skills, N_SKILLS), memories, detail: true, inner,
    now: {
      ...inner, row, action: p.action[row]!, goal: p.goal[row]!, goalProgress: p.goalProgress[row]! / 255, health: p.health[row]!, stress: p.stress[row]!, needs: cut(p.needs, N_NEEDS), wealth: p.wealth[row]!, mtLine: p.mtLine[row]!, yLine: p.yLine[row]!, infection: p.infection[row]!, infectedTick: p.infectedTick[row]!, immune: [...cut(p.immune, N_IMMUNITIES)].filter((d) => d > 0),
      dueTick: p.dueTick[row]!, unbornFather: p.unbornFather[row]!, army: p.army[row]!,
    },
  }
}
export const fromRecord = (r: PersonRecord): Subject => ({
  id: r.id, given: r.given, family: r.family, name: nameOf(r.given, r.family), sex: r.sex, born: r.born, died: r.died, cause: r.cause, deathEvent: r.deathEvent, mother: r.mother, father: r.father, spouse: r.spouse, children: r.children,
  birthSettlement: r.birthSettlement, settlement: r.settlement, civ: r.civ, culture: r.culture, language: r.language, religion: r.religion, occupation: r.occupation, fame: r.fame, flags: r.flags,
  traits: r.traits, personality: r.personality, skills: r.skills, memories: r.memories.map(([kind, valence, tick, ref]) => ({ kind, valence, tick, ref })),
  detail: r.traits.length > 0, inner: r.known ? { status: r.status ?? 0, ideology: r.ideology ?? 0, knowledge: Uint32Array.from(r.known), relations: (r.ties ?? []).map(([id, kind, affinity]) => ({ id, kind, affinity })) } : null, now: null,
})
export const ageOf = (s: Subject, tick: number): number => Math.max(0, ((s.died >= 0 ? s.died : tick) - s.born) / 4)

export const isFlag = (s: Subject, flag: keyof typeof FLAG): boolean => (s.flags & FLAG[flag]) !== 0

/** Everything the portrait needs. Dress follows the culture's cloth and the crafts practised at home. */
export function lookOf(w: World, s: Subject): Look {
  const style = w.cultures.get(s.culture)?.style
  const known = w.settlements.get(s.settlement)?.known
  const has = (t: keyof typeof TECH_INDEX): boolean => known !== undefined && bitHas(known, TECH_INDEX[t])
  return {
    id: s.id, sex: s.sex, age: ageOf(s, w.tick), traits: s.traits, health: s.now?.health ?? 0.85, fed: s.now ? s.now.needs[0]! / 255 : 0.85, stress: s.now?.stress ?? 0.25,
    cloth: style?.cloth ?? 0x6b5a48, accent: style?.clothAccent ?? 0xb08a58, ornament: style?.ornament ?? 0.2, garment: has('electricity') ? 'modern' : has('printing') ? 'tailored' : has('weaving') ? 'woven' : 'hide',
    culture: s.culture, leader: isFlag(s, 'leader'), clergy: isFlag(s, 'clergy'),
  }
}

/** Parents to children, over the living and the recently dead still held in the world. Built once per state. */
export interface KinIndex { children: Map<number, number[]>; dead: Map<number, PersonRecord> }
let kin: { w: World; tick: number; count: number; index: KinIndex } | null = null
export function kinIndex(w: World): KinIndex {
  if (kin && kin.w === w && kin.tick === w.tick && kin.count === w.people.count) return kin.index
  const p = w.people
  const children = new Map<number, number[]>()
  const add = (parent: number, child: number): void => {
    if (parent === 0) return
    const list = children.get(parent)
    if (list) list.push(child)
    else children.set(parent, [child])
  }
  for (let r = 0; r < p.count; r++) if (!p.dead[r]) { add(p.mother[r]!, p.id[r]!); add(p.father[r]!, p.id[r]!) }
  const dead = new Map<number, PersonRecord>()
  for (const d of w.history.pendingDead) { dead.set(d.id, d); add(d.mother, d.id); add(d.father, d.id) }
  kin = { w, tick: w.tick, count: p.count, index: { children, dead } }
  return kin.index
}
/** Someone the world itself still holds: alive, or dead since the last save. */
export function localSubject(w: World, id: number): Subject | null {
  const row = w.people.row(id)
  if (row >= 0 && !w.people.dead[row]) return fromRow(w, row)
  const record = kinIndex(w).dead.get(id)
  return record ? fromRecord(record) : null
}

/** All events in memory, once each, oldest first. */
export function allEvents(w: World, loaded: HistoricalEvent[]): HistoricalEvent[] {
  const byId = new Map<number, HistoricalEvent>()
  for (const e of w.history.recent) byId.set(e.id, e)
  for (const e of w.history.pending) byId.set(e.id, e)
  for (const e of loaded) if (e.tick <= w.tick) byId.set(e.id, e)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}
