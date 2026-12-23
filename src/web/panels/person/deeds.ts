import { nounOf, TECH_DEFS } from '../../../sim/systems/techdefs.ts'
import type { World } from '../../../sim/types.ts'
import type { Selection } from '../../state/store.ts'
import { isFlag } from './model.ts'
import type { Subject } from './model.ts'
import { They, their, yearText } from './words.ts'

/** Something the person did or held, as a sentence with {x} where the linked name goes. */
export interface Deed { text: string; name: string; to: Selection | null; tick: number }

/** Offices, foundings and firsts, read from the state of the world. Oldest first. */
export function deeds(w: World, s: Subject): Deed[] {
  const out: Deed[] = []
  const alive = s.died < 0, id = s.id, He = They(s)
  const add = (tick: number, text: string, name = '', to: Selection | null = null): void => void out.push({ tick, text, name, to })
  for (const c of w.civs) {
    const to: Selection = { kind: 'civ', id: c.id }
    for (const l of c.leaders) if (l.personId === id) add(l.fromTick, l.toTick < 0 && c.leaderId === id ? `Leads {x} since ${yearText(l.fromTick)}.` : `Led {x} from ${yearText(l.fromTick)}${l.toTick >= 0 ? ` to ${yearText(l.toTick)}` : ''}.`, c.name, to)
    for (const f of c.factions) if (f.leaderId === id) add(w.tick, `Heads the faction ${f.name} in {x}.`, c.name, to)
  }
  for (const p of w.settlements) if (p.founderId === id) add(p.foundedTick, `Founded {x} in ${yearText(p.foundedTick)}.`, p.name, { kind: 'settlement', id: p.id })
  for (const r of w.religions) {
    if (r.founderId === id) add(r.foundedTick, `Founded the faith {x} in ${yearText(r.foundedTick)}.`, r.name, { kind: 'religion', id: r.id })
    if (r.leaderId === id && r.endedTick < 0) add(w.tick, 'Leads the faith {x}.', r.name, { kind: 'religion', id: r.id })
  }
  for (const i of w.ideologies) if (i.founderId === id) add(i.foundedTick, `First set out {x} in ${yearText(i.foundedTick)}.`, i.name, { kind: 'ideology', id: i.id })
  w.tech.first.forEach((f, i) => { if (f && f.inventorId === id) add(f.tick, `Was the first in the world to work out {x}, in ${yearText(f.tick)}.`, TECH_DEFS[i] ? nounOf(TECH_DEFS[i]) : 'a new craft', f.eventId ? { kind: 'event', id: f.eventId } : null) })
  for (const c of w.cultures) for (const x of c.works ?? []) if (x.personId === id) add(x.tick, `Made {x}, ${/^[aeiou]/i.test(x.form) ? 'an' : 'a'} ${x.form} known across the ${c.name} culture.`, x.title, x.eventId ? { kind: 'event', id: x.eventId } : null)
  for (const a of w.armies) if (a.commanderId === id) add(w.tick, `Commands ${a.name} of {x}.`, w.civs.get(a.civId)?.name ?? 'an unknown people', a.civId ? { kind: 'civ', id: a.civId } : null)
  if (isFlag(s, 'founder')) add(-1e9, `Was one of the first people in this world.`)
  if (isFlag(s, 'godMade')) add(-1e9, `${He} ${alive ? 'was' : 'had been'} created by a divine act, not born.`)
  if (isFlag(s, 'noble')) add(s.born, `${alive ? 'Belongs' : 'Belonged'} to a noble family.`)
  if (isFlag(s, 'clergy')) add(w.tick, `${alive ? 'Serves' : 'Served'} among the clergy.`)
  if (isFlag(s, 'soldier') && !w.armies.find((a) => a.commanderId === id)) add(w.tick, `${alive ? 'Serves' : 'Served'} as a soldier.`)
  if (isFlag(s, 'captive')) add(w.tick, `${alive ? 'Is' : 'Was'} held captive.`)
  if (isFlag(s, 'exile')) add(w.tick, `${alive ? 'Lives' : 'Lived'} in exile from ${their(s)} people.`)
  return out.sort((a, b) => a.tick - b.tick)
}
