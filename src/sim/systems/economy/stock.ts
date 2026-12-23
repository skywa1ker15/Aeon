import { GOODS, N_GOODS } from '../../constants.ts'
import type { Settlement, World } from '../../types.ts'

/*
 * Every change of a stock goes through this file. Stocks are 32-bit floats, so the books record the change that really
 * happened to the stored number, and `opening + extracted - consumed - spoiled = stocks + goods on the road` holds for good.
 */
const put = (s: Settlement, g: number, amount: number): number => {
  const before = s.stock[g]
  s.stock[g] = before + amount
  return s.stock[g] - before
}
const remove = (s: Settlement, g: number, amount: number): number => {
  const before = s.stock[g]
  s.stock[g] = Math.max(0, before - amount)
  return before - s.stock[g]
}

/** Adds newly made or gathered goods. */
export function gain(w: World, s: Settlement, g: number, amount: number): number {
  if (!(amount > 0) || amount === Infinity) return 0
  const d = put(s, g, amount)
  w.economy.extracted[g] += d
  s.produced[g] += d
  return d
}
/** Uses up to `amount`; returns what was there to use. */
export function use(w: World, s: Settlement, g: number, amount: number): number {
  if (!(amount > 0)) return 0
  const d = remove(s, g, amount)
  w.economy.consumed[g] += d
  s.consumed[g] += d
  return d
}
/** Rot, breakage, theft and abandonment. */
export function lose(w: World, s: Settlement, g: number, amount: number): number {
  if (!(amount > 0)) return 0
  const d = remove(s, g, amount)
  w.economy.spoiled[g] += d
  return d
}
/** Takes goods out for transport. They stay on the books until `unload` or `loseOnRoad`. */
export function load(s: Settlement, g: number, amount: number): number {
  return amount > 0 ? remove(s, g, amount) : 0
}
export function unload(w: World, s: Settlement, g: number, amount: number): void {
  // What rounding shaves off counts as breakage.
  w.economy.spoiled[g] += amount - put(s, g, amount)
}
export function loseOnRoad(w: World, g: number, amount: number): void { w.economy.spoiled[g] += amount }

/** All goods in stores and on the road. */
function held(w: World): Float64Array {
  const sum = new Float64Array(N_GOODS)
  for (const s of w.settlements) for (let g = 0; g < N_GOODS; g++) sum[g] += s.stock[g]
  for (const c of w.caravans) sum[c.good] += c.amount
  return sum
}
/** Starts the books: whatever people hold now that the flows do not explain is the opening stock. */
export function openBooks(w: World): void {
  const e = w.economy
  if (!e.opening) e.opening = held(w).map((x, g) => x - e.extracted[g] + e.consumed[g] + e.spoiled[g])
}
/** Goods whose stores do not match the recorded flows, for validation. Empty when every unit is accounted for. */
export function auditStocks(w: World, tolerance = 1e-6): { good: string; held: number; expected: number }[] {
  const e = w.economy
  if (!e.opening) return []
  const now = held(w)
  return GOODS.flatMap((good, g) => {
    const expected = e.opening![g] + e.extracted[g] - e.consumed[g] - e.spoiled[g]
    const slack = tolerance * (1 + e.extracted[g] + e.opening![g])
    return Math.abs(now[g] - expected) <= slack ? [] : [{ good, held: now[g], expected }]
  })
}
/** Goods left in places nobody lives in any more are lost. */
export function writeOffRuins(w: World): void {
  for (const s of w.settlements) {
    if (s.endedTick < 0 || w.tick - s.endedTick > 8) continue
    for (let g = 0; g < N_GOODS; g++) lose(w, s, g, s.stock[g])
  }
}
