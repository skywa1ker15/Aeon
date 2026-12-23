import type { HistoricalEvent, SimContext } from '../../types.ts'
import { seasonalRain } from '../environment.ts'
import { G, O } from './goods.ts'
import { foodWorkers } from './household.ts'
import { POOR_SOIL } from './land.ts'
import type { Turn } from './turn.ts'

/** Kinds of event that can empty a granary. */
const HARVEST_KILLERS = new Set(['drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'earthquake', 'temperature_extreme', 'tsunami', 'blight'])
const WARLIKE = new Set(['war_declared', 'battle', 'siege', 'raid', 'occupation', 'rebellion', 'blockade'])
const SICKNESS = new Set(['epidemic', 'pandemic'])
const FOOD_JOBS = new Set([O.forager, O.hunter, O.fisher, O.farmer, O.herder])
/** Opening words of the line that closes a famine. */
const ENOUGH = 'Food was sufficient again'

const pct = (x: number): string => `${Math.round(100 * x)}%`
const years = (seasons: number): string => (seasons < 4 ? `${seasons} ${seasons === 1 ? 'season' : 'seasons'}` : `${Math.round(seasons / 4)} ${seasons < 6 ? 'year' : 'years'}`)
const recent = (ctx: SimContext, id: number): HistoricalEvent | undefined => (id ? ctx.w.history.recent.findLast((e) => e.id === id) : undefined)

/** Why this place is short of food, from the state of the world, with the events behind it. */
export function blameHunger(t: Turn): { cause: string; causes: number[] } {
  const { ctx, w, s } = t, p = w.planet, c = s.cell
  const siege = s.besiegedBy ? w.wars.get(s.besiegedBy) : undefined
  if (siege) return { cause: `Enemy forces in the ${siege.name} kept food from reaching ${s.name}`, causes: [siege.eventId] }
  const signal = ctx.signals.hardship.get(s.id) ?? 0, event = recent(ctx, signal)
  const income = `${s.name} brought in ${pct(t.foodMade / Math.max(1, t.foodNeed))} of the food it needed this season`
  if (event && HARVEST_KILLERS.has(event.type)) return { cause: `${event.title}, and ${income}`, causes: [event.id] }
  if (event && WARLIKE.has(event.type)) return { cause: `Fighting disrupted work and supply (${event.title}); ${income}`, causes: [event.id] }
  if (event && SICKNESS.has(event.type)) return { cause: `Too many people were ill to bring in food (${event.title}); ${income}`, causes: [event.id] }
  const hazard = w.hazards.find((h) => h.startTick <= ctx.tick && h.cells.includes(c) && ['drought', 'blight', 'locusts', 'flood', 'eruption', 'coldwave', 'heatwave'].includes(h.kind))
  if (hazard) return { cause: `${hazard.name || `A ${hazard.kind}`} hit the land around ${s.name}, and ${income}`, causes: [hazard.eventId] }
  const usual = seasonalRain(w, c, ctx.tick)
  if (usual > 40 && p.rain[c] < 0.7 * usual) return { cause: `Only ${p.rain[c]} mm of rain fell where ${Math.round(usual)} mm is usual in this season, and ${income}`, causes: [signal] }
  const hands = foodWorkers(s), fed = (s.accounts?.yields.reduce((a, b) => a + b, 0) ?? 0) / 4
  if (hands < 0.18 * t.people) {
    const heads = ctx.residents(s.id).filter((r) => FOOD_JOBS.has(w.people.occupation[r])).length
    const labour = heads < 0.25 * t.people ? `Only ${heads} of ${t.people} people worked to bring in food` : `The ${heads} people who worked for food could do only the work of about ${Math.max(1, Math.round(hands))}`
    return { cause: `${labour}, and ${income}`, causes: [signal] }
  }
  let plants = 0
  for (const n of t.near) plants += p.vegetation[n]
  const thin = plants / t.near.length
  if (s.labor[O.farmer] > 0.4 * hands && p.soil[c] < POOR_SOIL + 0.06) return { cause: `The fields around ${s.name} were worn out by long farming, and ${income}`, causes: [signal] }
  return {
    cause: `${t.people} people lived off land that fed ${Math.max(1, Math.round(fed * t.people))} over the past year${thin < 0.4 ? ', and the wild plants nearby had been picked thin' : ''}`,
    causes: [signal],
  }
}

/** Price of food, against the usual worth, at which it is dear, and below which it counts as ordinary again. */
const DEAR = 3.5, CHEAP = 2.5
/** Scarcity shows at the market before it shows in graves: the first season of dear food in a town goes into the record. */
function marketDay(t: Turn): void {
  const { ctx, s } = t, books = s.accounts!, price = s.price[G.food]
  if (books.dear) { if (price < CHEAP) books.dear = false; return }
  if (price < DEAR) return
  books.dear = true
  if (books.famineId || s.mobile || t.people < 100) return
  const { cause, causes } = blameHunger(t)
  const id = ctx.emit({
    type: 'market', importance: t.people >= 800 ? 2 : 1, title: `Food became dear in ${s.name}`, description: `Food cost ${price.toFixed(1)} times its usual worth at the market of ${s.name}. ${s.stock[G.food] < 0.05 * t.foodNeed ? 'The stores were empty, with' : `The stores held ${pct(s.stock[G.food] / Math.max(1, t.foodNeed))} of a season's food for`} ${t.people} people${s.stock[G.food] < 0.05 * t.foodNeed ? ' to feed' : ''}.`,
    cause, causes, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { foodPrice: Math.round(100 * price) / 100, population: t.people }, key: `dear:${s.civId ? `civ${s.civId}` : s.id}`, keyYears: 15,
  })
  if (id && !ctx.signals.hardship.has(s.id)) ctx.signals.hardship.set(s.id, id)
}

/** Declares famines, keeps the hardship signal alive while they last, and records their end. */
export function watchHunger(t: Turn, ration: number): void {
  const { ctx, w, s } = t, books = s.accounts!
  // Behaviour already counts the hunger people feel; poor prospects are a reason to go before the stores are empty.
  if (s.foodSecurity < 0.8) {
    const push = ctx.signals.pushFactors.get(s.id) ?? { hunger: 0, danger: 0, crowding: 0, oppression: 0, eventId: 0 }
    push.hunger += 0.8 - s.foodSecurity
    push.eventId ||= books.famineId || (ctx.signals.hardship.get(s.id) ?? 0)
    ctx.signals.pushFactors.set(s.id, push)
  }
  marketDay(t)
  if (!books.famineId) {
    // A lean season is not a famine: hunger must be deep, or lasting.
    if (t.people < 12 || !((s.hungerSeasons >= 2 && ration < 0.62) || (s.hungerSeasons >= 3 && ration < 0.78) || (ration < 0.4 && s.foodSecurity < 0.6))) return
    const { cause, causes } = blameHunger(t)
    const stock = s.stock[G.food]
    books.famineId = ctx.emit({
      type: 'famine', importance: t.people >= 800 ? 3 : t.people >= 120 ? 2 : 1, title: `Famine in ${s.name}`,
      description: `${s.name} could give its ${t.people} people only ${pct(ration)} of the food they needed. ${stock < 0.1 * t.foodNeed ? 'The stores were empty' : `${Math.round(stock)} rations were left in store`} after ${years(s.hungerSeasons)} of hunger.`,
      cause, causes, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { population: t.people, ration: Math.round(100 * ration), foodPrice: Math.round(100 * s.price[G.food]) / 100 },
      key: `famine:${s.id}`, keyYears: t.people < 60 ? 12 : 5,
    })
  }
  if (!books.famineId) return
  if (s.hungerSeasons > 0) { ctx.signals.hardship.set(s.id, books.famineId); return }
  const famine = recent(ctx, books.famineId), length = famine ? ctx.tick - famine.tick : 0
  if (famine && !famine.consequences.some((x) => x.startsWith(ENOUGH))) {
    const lost = Number(famine.data['population'] ?? 0) - t.people
    const end = `${ENOUGH} in ${s.name} after ${years(Math.max(1, length))}${lost > 0 ? `; ${lost} fewer people lived there` : ''}`
    ctx.consequence(famine.id, end)
    if (length >= 4 && t.people >= 60) {
      ctx.emit({
        type: 'famine', importance: 1, title: `The famine in ${s.name} ended`, description: `${end}. The stores held ${Math.round((10 * s.stock[G.food]) / Math.max(1, t.foodNeed)) / 10} seasons of food.`,
        cause: `${s.name} brought in ${pct(t.foodMade / Math.max(1, t.foodNeed))} of the food it needed this season`, causes: [famine.id], cell: s.cell, settlements: [s.id], civs: [s.civId], data: { seasons: length, population: t.people },
      })
    }
  }
  books.famineId = 0
}
