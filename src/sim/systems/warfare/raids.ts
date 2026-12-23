/** Raids between neighbours without a declared war: hungry or warlike settlements take food and herds, or drive others off shared grounds. */
import { clamp, clamp01, log } from '../../core/dmath.ts'
import type { Settlement, SimContext } from '../../types.ts'
import { cultureDistance } from '../culture.ts'
import { adjustOpinion, relationOf, treatyBetween } from '../diplomacy.ts'
import { addStock, takeStock } from '../economy.ts'
import { warAppetite } from '../politics.ts'
import { declareWar } from './declare.ts'
import { aliveCiv, atWar, axis, canFight, count, fighterWorth, fortification, GOOD, km, living, MOD, openTheatre, roundRandom, sideOf, slay } from './common.ts'
import type { Theatre } from './common.ts'

/** Distance a raiding party covers and still gets its loot home, on foot. */
const RAID_KM = 220
/** Foragers who live closer than this gather on the same land. */
const SHARED_KM = 130
/** So many raids between two states within so many years are no longer the doing of a few young fighters. */
const FEUD_RAIDS = 3, FEUD_YEARS = 6
const reachOf = (s: Settlement): number => RAID_KM * clamp(s.mods[MOD.land_travel]!, 0.8, 3)

/** Looks at every settlement that has a reason to raid this season. */
export function raidSeason(t: Theatre): void {
  const { ctx, w } = t
  const rate = w.config.rates.conflict
  if (rate <= 0) return
  for (const s of t.places) {
    if (!living(s) || s.population < 14 || s.besiegedBy || s.occupierId) continue
    const need = clamp01((0.85 - s.foodSecurity) / 0.85 + Math.min(0.3, s.hungerSeasons * 0.1))
    const martial = axis(w, s.cultureId, 'martial')
    // Hunger drives most raids; where war is prized, stealing herds is also a way to win a name.
    const chance = 0.09 * need * (0.35 + 1.1 * martial) + 0.0015 * martial
    const rng = ctx.rng(`raid:${s.id}`)
    if (!rng.chance(chance * rate)) continue
    const targets = t.places.filter((x) => isPrey(t, s, x))
    const k = rng.weighted(targets.map((x) => appeal(t, s, x, need)))
    if (k < 0) continue
    const why = need > 0.05 ? `Food in ${s.name} covered only ${Math.round(s.foodSecurity * 100)}% of need ${lootOf(targets[k]!) > 5 ? `while ${targets[k]!.name} still had stores` : `and ${targets[k]!.name} lived off the same land`}` : `Young fighters of ${s.name} wanted herds and standing`
    const hunger = need > 0.05 ? ctx.signals.hardship.get(s.id) : undefined
    raid(t, s, targets[k]!, why, hunger ? [hunger] : [], need)
  }
}

function isPrey(t: Theatre, s: Settlement, x: Settlement): boolean {
  if (x === s || !living(x) || x.population === 0 || x.besiegedBy || (x.civId !== 0 && x.civId === s.civId) || km(t.w, s.cell, x.cell) > reachOf(s)) return false
  if (!s.civId || !x.civId) return true
  const { w } = t
  return !treatyBetween(w, s.civId, x.civId, 'alliance') && w.civs.get(s.civId)?.overlordId !== x.civId && w.civs.get(x.civId)?.overlordId !== s.civId
}
const lootOf = (x: Settlement): number => x.stock[GOOD.food]! + x.stock[GOOD.livestock]! * 1.5
/** Worth of a target: what it has, how near and weak it is, and how little holds the raiders back. */
function appeal(t: Theatre, s: Settlement, x: Settlement, need: number): number {
  const { w } = t
  const loot = lootOf(x)
  const land = need > 0 && km(w, s.cell, x.cell) < SHARED_KM ? 0.15 + 0.3 * need : 0
  if (loot < 5 && land === 0) return 0
  let holds = 0.25 + 0.75 * cultureDistance(w, s.cultureId, x.cultureId)
  if (x.parentId === s.id || s.parentId === x.id || (x.parentId && x.parentId === s.parentId)) holds *= 0.3
  if (s.civId && x.civId) {
    const rel = relationOf(w, s.civId, x.civId)
    holds *= atWar(w, s.civId, x.civId) ? 1.6 : treatyBetween(w, s.civId, x.civId, 'peace') || treatyBetween(w, s.civId, x.civId, 'non_aggression') ? 0.12 : 0.5 + (rel?.tension ?? 20) / 100
  }
  return holds * (Math.min(3, loot / s.population) + land) * (1 - 0.6 * (km(w, s.cell, x.cell) / reachOf(s))) * clamp((1.6 * s.population) / x.population, 0.15, 1.5) * (1 - 0.6 * fortification(x))
}

/** Sends a party, fights whoever wakes up, and carries off what it can. Returns the event id, 0 when nobody went or it came to little. */
export function raid(t: Theatre, s: Settlement, x: Settlement, why: string, causes: number[], need: number): number {
  const { ctx, w } = t
  const p = w.people
  const rng = ctx.rng(`raid:party:${s.id}:${x.id}`)
  const able = ctx.residents(s.id).filter((r) => canFight(w, r, 45)).map((r) => ({ r, v: fighterWorth(w, r) + (p.sex[r] === 1 ? 0.25 : 0) })).sort((a, b) => b.v - a.v || a.r - b.r)
  const party = able.slice(0, clamp(Math.round(able.length * (0.15 + 0.2 * need)), 0, 40)).map((e) => e.r)
  if (party.length < 3) return 0
  const leader = party.reduce((a, b) => (p.status[b]! > p.status[a]! ? b : a))
  const seen = rng.chance(clamp(0.45 - 0.25 * w.planet.forest[x.cell]! + 0.35 * fortification(x) + x.population / 1500, 0.15, 0.9))
  const guards = seen ? ctx.residents(x.id).filter((r) => canFight(w, r, 58)).slice(0, Math.ceil(party.length * 1.4)) : []
  const worth = (rows: number[]): number => rows.reduce((n, r) => n + fighterWorth(w, r), 0.1)
  const edge = seen ? log((worth(party) * s.mods[MOD.attack]!) / (worth(guards) * x.mods[MOD.defense]! * (1 + fortification(x)))) + rng.normal(0.1, 0.5) : 1
  const success = edge > 0
  const fall = (rows: number[], rate: number): number[] => rng.shuffle([...rows]).slice(0, Math.min(rows.length, roundRandom(rng, rows.length * rate * rng.range(0.4, 1.6))))
  const deadS = guards.length ? fall(party, success ? 0.04 : 0.11) : [], deadX = guards.length ? fall(guards, success ? 0.09 : 0.04) : rng.chance(0.15) ? fall(ctx.residents(x.id).filter((r) => canFight(w, r, 58)), 0.01) : []

  const carry = party.length - deadS.length
  const share = success ? (seen ? 0.7 : 1) : 0
  const food = share ? takeStock(ctx, x, 'food', Math.min(x.stock[GOOD.food]! * 0.3, carry * 3 * share)) : 0
  const herd = share ? takeStock(ctx, x, 'livestock', Math.min(x.stock[GOOD.livestock]! * 0.3, carry * share)) : 0
  if (food > 0) addStock(ctx, s, 'food', food)
  if (herd > 0) addStock(ctx, s, 'livestock', herd)

  const loot = [food >= 1 ? `${Math.round(food)} rations of food` : '', herd >= 1 ? `${Math.round(herd)} livestock` : ''].filter(Boolean).join(' and ')
  const deaths = deadS.length + deadX.length
  const war = s.civId && x.civId ? atWar(w, s.civId, x.civId) : undefined
  // A scuffle that cost nobody much leaves bad blood but no mark in history.
  const eventId = !deaths && food + herd < Math.max(8, 0.1 * x.population) ? 0 : ctx.emit({
    type: 'raid', importance: deaths >= 5 || food > x.population ? 2 : 1, title: success ? `${s.name} raided ${x.name}` : `${x.name} drove off raiders from ${s.name}`,
    description: `${count(party.length, 'fighter')} from ${s.name} led by ${p.fullName(leader)} ${seen ? `were seen near ${x.name} and met by ${count(guards.length, 'defender')}` : `slipped into ${x.name} unseen`}. ${success ? (loot ? `They carried off ${loot}.` : `There was little to take, but they drove the people of ${x.name} off the land both had been using.`) : 'They left with nothing.'}`
      + (deaths ? ` ${count(deadS.length, 'raider')} and ${count(deadX.length, 'defender')} died.` : ' Nobody was killed.'),
    cause: why, causes: war ? [...causes, war.eventId] : causes, cell: x.cell, settlements: [x.id, s.id], civs: [s.civId, x.civId], people: [p.id[leader]!],
    data: { food: Math.round(food), livestock: Math.round(herd), raidersDead: deadS.length, defendersDead: deadX.length },
  })
  const tollOf = (civId: number): 'attackers' | 'defenders' => (war && sideOf(war, civId) === 1 ? 'defenders' : 'attackers')
  for (const r of deadS) slay(t, war ?? null, r, 'battle', tollOf(s.civId), s.civId, `killed raiding ${x.name}`, [eventId])
  for (const r of deadX) slay(t, war ?? null, r, 'battle', tollOf(x.civId), x.civId, `killed defending ${x.name} from raiders`, [eventId])
  for (const r of guards) if (!p.dead[r]) p.remember(r, 'war', -30, ctx.tick, eventId)
  if (success && !p.dead[leader]) { p.fame[leader]! += 0.3; p.status[leader] = Math.min(1, p.status[leader]! + 0.04) }
  if (s.civId && x.civId && !war) adjustOpinion(ctx, s.civId, x.civId, -8 - 2 * deadX.length, 8 + 2 * deadX.length, `fighters from ${s.name} raided ${x.name}`, eventId, s.civId)
  if (eventId) ctx.schedule(ctx.tick + 1, 'warfare:danger', { settlementId: x.id, danger: (success && !loot ? 0.55 : 0.2) + 0.05 * deadX.length, oppression: 0, eventId }, 10)

  if (eventId && feud(t, s, x, eventId)) return eventId
  // A wronged and warlike people answers in kind, less often each time.
  const anger = (0.12 + 0.35 * axis(w, x.cultureId, 'martial') + 0.08 * deadX.length) * w.config.rates.conflict
  if ((food + herd >= 5 || deadX.length) && rng.chance(clamp(anger, 0, 0.6))) ctx.schedule(ctx.tick + rng.int(1, 4), 'warfare:reprisal', { from: x.id, to: s.id, eventId })
  return eventId
}

/** Raids that keep coming end in open war: the state that suffered the last one calls up its fighters to pay the raiders back. */
function feud(t: Theatre, s: Settlement, x: Settlement, eventId: number): boolean {
  const { ctx, w } = t
  const me = aliveCiv(w, x.civId), other = aliveCiv(w, s.civId)
  if (!me || !other || atWar(w, me.id, other.id) || treatyBetween(w, me.id, other.id, 'peace') || me.warWeariness > 0.4) return false
  const raids = w.history.recent.filter((e) => e.type === 'raid' && ctx.tick - e.tick <= FEUD_YEARS * 4 && e.civs.includes(me.id) && e.civs.includes(other.id))
  if (raids.length < FEUD_RAIDS || !ctx.rng(`raid:feud:${me.id}:${other.id}`).chance((0.15 * (raids.length - FEUD_RAIDS + 1) + 0.6 * warAppetite(ctx, me)) * w.config.rates.conflict)) return false
  const last = raids.slice(-5)
  return declareWar(ctx, me.id, other.id, 'raid', 'raid', `${raids.length} raids between ${me.name} and ${other.name} in ${FEUD_YEARS} years, the last by fighters from ${s.name} on ${x.name}`, [eventId, ...last.map((e) => e.id).filter((id) => id !== eventId)]) !== null
}

/** Scheduled answer to an earlier raid or a quarrel at the border. */
export function reprisal(ctx: SimContext, payload: Record<string, unknown>): void {
  const t = openTheatre(ctx)
  const s = ctx.w.settlements.get(Number(payload['from'])), x = ctx.w.settlements.get(Number(payload['to']))
  if (!s || !x || !living(s) || s.population < 14 || s.besiegedBy || s.occupierId || !isPrey(t, s, x)) return
  raid(t, s, x, typeof payload['why'] === 'string' ? payload['why'] : `${s.name} had been raided by ${x.name} and wanted back what it lost`, [Number(payload['eventId'])].filter((id) => id > 0), 0.3)
}
