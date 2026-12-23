import { rateToChance } from '../../core/dmath.ts'
import type { EntityTable } from '../../core/table.ts'
import type { Deposit, Planet } from '../../types.ts'
import { knowsDeposit, mapOf, noteDeposit } from '../exploration/maps.ts'
import { DEPOSIT_LABEL, G, M, O, ORE_OF, VALUE } from './goods.ts'
import { gain } from './stock.ts'
import { make, reach, type Turn } from './turn.ts'

/** Miners walk or cart from deposits up to this many cells away. */
const RINGS = 2

interface DepositIndex { nextId: number; size: number; byCell: Map<number, Deposit[]>; near: Map<number, readonly Deposit[]> }
/** Derived from the deposit table and rebuilt whenever deposits are added or removed. */
const indexes = new WeakMap<EntityTable<Deposit>, DepositIndex>()

/** Deposits within reach of a cell, nearest first. */
export function depositsNear(p: Planet, cell: number): readonly Deposit[] {
  const table = p.deposits
  let ix = indexes.get(table)
  if (!ix || ix.nextId !== table.nextId || ix.size !== table.size) {
    ix = { nextId: table.nextId, size: table.size, byCell: new Map(), near: new Map() }
    for (const d of table) { const list = ix.byCell.get(d.cell); if (list) list.push(d); else ix.byCell.set(d.cell, [d]) }
    indexes.set(table, ix)
  }
  let near = ix.near.get(cell)
  if (!near) ix.near.set(cell, (near = reach(p.grid, cell, RINGS).flatMap((c) => ix.byCell.get(c) ?? [])))
  return near
}

/** Splits digging between the deposits people know, in favour of what is scarce here. `spare` is household labour left over from other chores. */
export function dig(t: Turn, spare: number): void {
  const { s, w } = t
  const near = depositsNear(w.planet, s.cell)
  if (near.length === 0) return
  const miners = s.labor[O.miner], mapId = mapOf(w, s)
  for (const d of near) if (ORE_OF[d.kind].notice === Infinity && t.know.ores[d.kind]) noteDeposit(w, mapId, d)
  if (((t.ctx.tick + s.id) & 3) === 0) prospect(t, near, miners + 0.1 * t.effort)
  const hands = (miners + 0.5 * spare) * s.mods[M.mine] * t.tool
  if (hands <= 0) return
  /** Units one worker would raise from each deposit, and how much that is wanted. */
  const rate = new Float64Array(near.length), pull = new Float64Array(near.length)
  let total = 0
  for (let i = 0; i < near.length; i++) {
    const d = near[i], ore = ORE_OF[d.kind]
    if (d.remaining <= 0 || !t.know.ores[d.kind] || s.stock[ore.good] >= 2 * t.goal[ore.good] || !knowsDeposit(w, mapId, d.id)) continue
    // The best of a deposit is taken first, so it gets harder as it empties.
    rate[i] = ore.perWorker * (d.cell === s.cell ? 1 : 0.6) * (0.35 + (0.65 * d.remaining) / d.initial)
    pull[i] = rate[i] * VALUE[ore.good] * s.price[ore.good] * s.price[ore.good]
    total += pull[i]
  }
  for (let i = 0; i < near.length; i++) {
    if (pull[i] <= 0) continue
    const d = near[i], g = ORE_OF[d.kind].good
    const out = Math.min(d.remaining, 2 * t.goal[g] - s.stock[g], (hands * pull[i] * rate[i]) / total)
    d.remaining = Math.max(0, d.remaining - make(t, miners > 0 ? O.miner : O.none, g, out))
    if (d.remaining < 0.5) exhaust(t, d)
  }
}

/** Once a year people notice what lies near their paths; ores are recognised only by those who know what they are for, and what strangers found is news here. */
function prospect(t: Turn, near: readonly Deposit[], eyes: number): void {
  const { ctx, w, s } = t, mapId = mapOf(w, s)
  if (!near.some((d) => d.remaining > 0 && t.know.ores[d.kind] && !knowsDeposit(w, mapId, d.id))) return
  const rng = ctx.rng(`economy:prospect:${s.id}`)
  for (const d of near) {
    if (d.remaining <= 0 || !t.know.ores[d.kind] || knowsDeposit(w, mapId, d.id)) continue
    if (!rng.chance(rateToChance(ORE_OF[d.kind].notice * Math.min(1.5, eyes / 10) * w.config.rates.discovery, 1))) continue
    noteDeposit(w, mapId, d)
    const rows = ctx.residents(s.id).filter((r) => w.people.ageYears(r, ctx.tick) >= 14)
    const finders = rows.filter((r) => w.people.occupation[r] === O.miner)
    const finder = rows.length ? rng.pick(finders.length ? finders : rows) : -1
    const name = DEPOSIT_LABEL[d.kind], who = finder >= 0 ? w.people.fullName(finder) : `People of ${s.name}`
    if (finder >= 0) w.people.remember(finder, 'discovery', 45, ctx.tick)
    ctx.emit({
      type: 'discovery', importance: 1, title: `${who} found ${name} near ${s.name}`,
      description: `${who} recognised ${name} in the ground ${d.cell === s.cell ? `beside ${s.name}` : `within a day or two of ${s.name}`}. The deposit holds about ${Math.round(d.remaining)} units.`,
      cause: `${s.name} knew how to use ${name} and had ${Math.max(1, Math.round(eyes))} people working the surrounding land`, cell: d.cell,
      people: finder >= 0 ? [w.people.id[finder]] : [], settlements: [s.id], civs: [s.civId], data: { deposit: d.id, kind: d.kind, size: Math.round(d.remaining) }, key: `deposit-found:${d.id}`, keyYears: 1e6,
    })
  }
}

function exhaust(t: Turn, d: Deposit): void {
  const { ctx, s, w } = t, name = DEPOSIT_LABEL[d.kind], good = ORE_OF[d.kind].good
  if (d.remaining > 0) gain(w, s, good, d.remaining)
  d.remaining = 0
  const left = depositsNear(w.planet, s.cell).filter((o) => o !== d && o.remaining > 0 && knowsDeposit(w, mapOf(w, s), o.id) && ORE_OF[o.kind].good === good).length
  ctx.emit({
    type: 'resource_depleted', importance: ORE_OF[d.kind].notice === Infinity ? 1 : 2, title: `The ${name} near ${s.name} is worked out`,
    description: `Miners from ${s.name} took the last of a ${name} deposit that once held ${Math.round(d.initial)} units.`,
    cause: `${s.name} and its neighbours dug out all ${Math.round(d.initial)} units faster than new finds replaced them`, cell: d.cell, settlements: [s.id], civs: [s.civId],
    consequences: [left > 0 ? `${left} other known ${name} ${left === 1 ? 'source remains' : 'sources remain'} within reach` : `${s.name} must now trade for ${name} or do without`],
    data: { deposit: d.id, kind: d.kind, size: Math.round(d.initial) }, key: `deposit-empty:${d.id}`, keyYears: 1e6,
  })
}
