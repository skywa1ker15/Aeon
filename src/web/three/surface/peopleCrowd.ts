import { ACTIONS, FLAG, MEMORY_KINDS, N_MEMORIES, N_PERSONALITY, PERSONALITY } from '../../../sim/constants.ts'
import type { Action, HazardKind } from '../../../sim/constants.ts'
import type { Army, Settlement, World } from '../../../sim/types.ts'
import type { Place, ViewContext } from '../types.ts'
import { armiesAt, holderOf, sideIn } from './armyCamp.ts'
import { PART } from './peopleBody.ts'
import type { PartName } from './peopleBody.ts'
import { CLIP, CLIP_IS_GAIT, CLIP_RATE } from './peopleClips.ts'
import type { ClipName } from './peopleClips.ts'
import { CARRIED_UNTIL, OCC, hash01, statureOf, wardrobeOf, writeLook } from './peopleLook.ts'
import type { Wardrobe } from './peopleLook.ts'
import { LIVE_TEXELS, LOOK_TEXELS } from './peopleMaterial.ts'
import { NavGrid } from './peopleNav.ts'
import { DRAWN } from './peopleProps.ts'
import { Sites } from './peopleSites.ts'
import type { Home, Quarters, Site } from './peopleSites.ts'

/**
 * Where everyone is and what they are doing. The season's action of each real resident decides the working day;
 * the clock decides whether they sleep, work, eat or gather; weather, danger, sickness and grief override both.
 */
const STAGE = { sleep: 0, home: 1, work: 2, social: 3, shelter: 4, flee: 5, siege: 6, mourn: 7, ill: 8, rest: 9, battle: 10, invest: 11, camp: 12 } as const
type Stage = (typeof STAGE)[keyof typeof STAGE]
type Tool = Exclude<PartName, 'body'> | 'drawn' | ''
const FLEE_FROM = new Set<HazardKind>(['flood', 'wildfire', 'eruption', 'earthquake', 'tsunami'])
const HIDE_FROM = new Set<HazardKind>(['storm', 'hurricane'])
const SOCIABLE = PERSONALITY.indexOf('sociability')
/** Tools carried upright or over the shoulder on the way. */
const LONG = new Set<Tool>(['spear', 'staff', 'hoe', 'shovel', 'rifle', 'rod', 'pick'])
const LOADS = new Set<Tool>(['basket', 'sack', 'drum'])
const TAU = Math.PI * 2
/** People shown at most. Larger places are beyond what one patch of ground can hold. */
export const MAX_PEOPLE = 4096

interface Group { x: number; z: number; members: Agent[]; seated: boolean; r: number; phase: number; dance: boolean }
/** An army from elsewhere that stands here. Quarters are null when it lives in the houses. */
interface Unit { state: Army['state']; size: number; quarters: Quarters | null; at: Site; /** Where its ranks stand before a besieged place, facing it. */ posts: Site[] }
/** Two sides of a war facing each other: people per side, metres between the front ranks and the middle. */
interface Line { x: number; z: number; nx: number; nz: number; files: number; gap: number }
export interface Agent {
  id: number; row: number; slot: number; age: number; scale: number; action: Action; occ: number; flags: number
  x: number; y: number; z: number; yaw: number; speed: number
  home: Home; seat: number; household: number
  wake: number; start: number; stop: number; bed: number; pace: number
  group: Group | null; place: number
  carrier: Agent | null
  stage: Stage | -1; turn: number; think: number; dwell: number
  tx: number; tz: number; tyaw: number; clip: ClipName; tool: Tool; walkClip: ClipName; gait: number
  path: number[]; at: number; moving: boolean; indoors: boolean; enter: boolean
  anim: number; phase: number; oldAnim: number; oldPhase: number; blend: number; bits: number
  look: number; ill: boolean; grieving: boolean
  /** Army of someone who is not at home here, place in it, side in a battle fought here (-1 none) and what they fight with. */
  unit: Unit | null; rank: number; side: 0 | 1 | -1; arms: Tool
}

export class Crowd {
  readonly agents: Agent[] = []
  readonly byId = new Map<number, Agent>()
  look = new Float32Array(0)
  live = new Float32Array(0)
  capacity = 0
  /** Set when fixed looks changed and must be uploaded. */
  lookDirty = false
  nav: NavGrid | null = null
  private sites: Sites | null = null
  private place: Place | null = null
  private world: World | null = null
  private dress: Wardrobe | null = null
  private clock = -1
  private time = 0
  private free: number[] = []
  private danger: { x: number; z: number } | null = null
  private storm = false
  private besieged = false
  private line: Line | null = null
  private festival = false
  private music = false
  private season = 0
  private near = new Int32Array(4096)
  private next = new Int32Array(0)
  private searches = 0

  setPlace(place: Place): void {
    const same = this.place?.cell === place.cell && this.place.settlementId === place.settlementId && this.agents.length > 0
    this.place = place
    if (!place.layout) { this.clear(); this.nav = null; this.sites = null; return }
    this.nav = new NavGrid(place.field, place.layout)
    this.sites = new Sites(place.field, place.layout, this.nav)
    if (!same) this.clear()
    this.sync(place.world)
    if (!same) this.clock = -1
    // The place was only rebuilt around them: people stay where they are and find their way anew.
    else for (const a of this.agents) if (a.stage !== -1) { a.dwell = a.moving ? 0 : Math.min(a.dwell, 4); a.moving = false; if (!a.indoors) this.nav.settle(a, 20) }
  }
  clear(): void { this.agents.length = 0; this.byId.clear(); this.free = []; this.capacity = 0 }

  /** Matches the figures to the residents and the soldiers here at this moment: new ones appear, the dead and departed go, changed ones are redrawn. */
  sync(w: World): void {
    const place = this.place, found = place ? w.settlements.get(place.settlementId) : undefined, s = found && found.endedTick < 0 ? found : undefined
    const armies = place ? new Map(armiesAt(w, place.cell).map((a) => [a.id, a])) : new Map<number, Army>()
    const host = s ?? [...armies.values()].map((a) => w.settlements.get(a.homeId)).find((x) => x !== undefined)
    if (!place?.layout || !this.sites || !host) { this.clear(); return }
    this.world = w
    const p = w.people, rows: number[] = []
    for (let r = 0; r < p.count && rows.length < MAX_PEOPLE; r++) {
      // Soldiers are where their army stands: enemies and allies may be here, and one's own may be away.
      const army = p.army[r] ? w.armies.get(p.army[r]!) : undefined
      if (p.dead[r] || (army ? army.cell !== place.cell : p.settlement[r] !== s?.id)) continue
      rows.push(r)
    }
    this.dress = wardrobeOf(w, host)
    this.conditions(w, s)
    this.reserve(rows.length)
    const here = new Set<number>()
    for (const r of rows) here.add(p.id[r]!)
    for (let i = this.agents.length - 1; i >= 0; i--) {
      const a = this.agents[i]!
      if (here.has(a.id)) continue
      this.byId.delete(a.id)
      this.free.push(a.slot)
      this.agents.splice(i, 1)
    }
    // Everyone wears the clothes and carries the arms of their own home.
    const tailors = new Map<number, { dress: Wardrobe; sway: number; key: number }>()
    const tailor = (id: number): { dress: Wardrobe; sway: number; key: number } => {
      let t = tailors.get(id)
      if (!t) {
        const home = w.settlements.get(id), dress = !home || home === host ? this.dress! : wardrobeOf(w, home), common = `${dress.garment}${dress.cloth.getHex()}${dress.accent.getHex()}${dress.ornament.toFixed(1)}`
        let key = 0
        for (let i = 0; i < common.length; i++) key = Math.imul(key ^ common.charCodeAt(i), 0x01000193)
        tailors.set(id, (t = { dress, sway: Math.round(dress.temp / 6) + (dress.sunny ? 100 : 0) + dress.metal * 7, key }))
      }
      return t
    }
    const units = new Map<number, Unit>(), count = new Map<number, number>()
    for (const a of armies.values()) { const quarters = this.sites.camps.get(a.id) ?? null; units.set(a.id, { state: a.state, size: a.soldiers.length, quarters, at: quarters?.at ?? this.sites.plaza(hash01(a.id, 12)), posts: a.state === 'besieging' && quarters ? this.siegePosts(quarters.at, a.soldiers.length) : [] }) }
    for (const r of rows) {
      const { dress, sway, key } = tailor(p.settlement[r]!)
      const id = p.id[r]!, { age, scale } = statureOf(w, r)
      let a = this.byId.get(id)
      if (!a) { a = this.make(id); this.agents.push(a); this.byId.set(id, a) }
      a.row = r; a.age = age; a.scale = scale; a.action = ACTIONS[p.action[r]!] ?? 'idle'; a.occ = p.occupation[r]!; a.flags = p.flags[r]!
      a.pace = (age < 14 ? 0.95 + age * 0.03 : age > 58 ? 1.05 - Math.min(0.4, (age - 58) * 0.015) : 1.3) * (0.9 + 0.2 * hash01(id, 90)) * (0.7 + 0.3 * Math.min(1, p.health[r]! * 1.5))
      a.ill = p.health[r]! < 0.32 || (p.infection[r]! > 0 && p.health[r]! < 0.62)
      const army = p.army[r]!, away = army > 0 && p.settlement[r] !== s?.id
      a.unit = away ? units.get(army) ?? null : null
      a.arms = armsOf(dress, army || r)
      a.rank = army ? count.get(army) ?? 0 : 0
      if (army) count.set(army, a.rank + 1)
      a.grieving = false
      for (let m = 0; m < N_MEMORIES; m++) { const k = MEMORY_KINDS[p.memKind[r * N_MEMORIES + m]!]; if (k?.startsWith('death') && w.tick - p.memTick[r * N_MEMORIES + m]! <= 1) a.grieving = true }
      const looks = (Math.floor(age * (age < 18 ? 4 : 1)) * 977 + a.occ * 131 + (a.flags & 0x7ff) * 7 + Math.round(p.status[r]! * 5) * 53 + Math.round(p.health[r]! * 4) * 19 + Math.round(p.needs[r * 6]! / 64) * 11 + sway * 3 + key) | 0
      if (looks !== a.look) { a.look = looks; writeLook(w, r, dress, this.look, a.slot); this.lookDirty = true }
    }
    this.households(w)
    this.gatherings(w)
    this.muster(w, s)
  }
  /** Ground for blocks of 48 soldiers out of bowshot, one before each gate and nearest the camp first; without walls, on the side of the camp. */
  private siegePosts(camp: Site, soldiers: number): Site[] {
    const { gates, center, radius } = this.sites!, nav = this.nav!, toCamp = Math.atan2(camp.x - center.x, camp.z - center.z)
    const from = gates.length > 0 ? [...gates].sort((a, b) => Math.hypot(a.x - camp.x, a.z - camp.z) - Math.hypot(b.x - camp.x, b.z - camp.z)) : [0, 0.6, -0.6, 1.2, -1.2].map((t) => ({ x: center.x + Math.sin(toCamp + t) * radius, z: center.z + Math.cos(toCamp + t) * radius, yaw: toCamp + t }))
    const posts: (Site & { room: number })[] = []
    for (const g of from) {
      let best: (Site & { room: number }) | null = null
      for (let k = 0; k < 15; k++) {
        const out = [36, 28, 46, 22, 58][Math.floor(k / 3)]!, aside = [0, 14, -14][k % 3]!, x = g.x + Math.sin(g.yaw) * out + Math.cos(g.yaw) * aside, z = g.z + Math.cos(g.yaw) * out - Math.sin(g.yaw) * aside
        let room = 0
        for (let i = -4; i <= 4; i += 2) for (let j = 0; j <= 8; j += 2) if (nav.free(x + Math.cos(g.yaw) * i * 1.2 + Math.sin(g.yaw) * j, z - Math.sin(g.yaw) * i * 1.2 + Math.cos(g.yaw) * j)) room++
        if (!best || room > best.room + 2) best = { x, z, r: 5, yaw: g.yaw + Math.PI, room }
      }
      if (best) posts.push(best)
    }
    return posts.sort((a, b) => Math.floor(b.room / 9) - Math.floor(a.room / 9)).slice(0, Math.max(1, Math.ceil(soldiers / 48)))
  }
  /** Lines up both sides of a battle fought here. Without soldiers of both sides on the spot there is nothing to show but those who remained. */
  private muster(w: World, s: Settlement | undefined): void {
    const front = this.sites!.front, war = front ? w.wars.get(front.war) : undefined, held = s ? holderOf(s) : 0
    this.line = null
    const sides: [Agent[], Agent[]] = [[], []]
    for (const a of this.agents) {
      a.side = -1
      if (!war || a.carrier || a.ill) continue
      const army = w.armies.get(w.people.army[a.row]!), side = army ? (army.warId === war.id ? sideIn(war, army.civId) : -1) : a.flags & FLAG.soldier || a.occ === OCC.soldier ? sideIn(war, held) : -1
      if (side >= 0) sides[side as 0 | 1].push(a)
    }
    if (!front || sides[0].length === 0 || sides[1].length === 0) return
    const shots = sides.filter((l) => l.filter((a) => a.arms === 'rifle').length * 2 > l.length).length
    this.line = { x: front.x, z: front.z, nx: front.nx, nz: front.nz, files: Math.max(1, Math.min(32, sides[0].length, sides[1].length)), gap: [1.05, 6, 11][shots]! }
    for (const side of [0, 1] as const) sides[side].sort((a, b) => a.id - b.id).forEach((a, i) => { a.side = side; a.rank = i })
  }
  private make(id: number): Agent {
    return {
      id, row: 0, slot: this.free.pop()!, age: 0, scale: 1, action: 'idle', occ: 0, flags: 0, x: 0, y: 0, z: 0, yaw: 0, speed: 0, home: this.sites!.homes[0]!, seat: 0, household: id, wake: 6, start: 8, stop: 17, bed: 21, pace: 1.3,
      group: null, place: 0, carrier: null, stage: -1, turn: 0, think: hash01(id, 1), dwell: 0, tx: 0, tz: 0, tyaw: 0, clip: 'idle', tool: '', walkClip: 'walk', gait: 1, path: [], at: 0, moving: false, indoors: false, enter: false,
      anim: 0, phase: hash01(id, 2), oldAnim: 0, oldPhase: 0, blend: 0, bits: 0, look: NaN, ill: false, grieving: false, unit: null, rank: 0, side: -1, arms: '',
    }
  }
  /** Grows the per-person tables in powers of two, keeping slots. */
  private reserve(n: number): void {
    if (n <= this.capacity && this.look.length > 0) return
    let cap = Math.max(128, this.capacity)
    while (cap < n) cap *= 2
    const look = new Float32Array(cap * LOOK_TEXELS * 4), live = new Float32Array(cap * LIVE_TEXELS * 4)
    look.set(this.look.subarray(0, Math.min(look.length, this.look.length)))
    for (let i = cap - 1; i >= this.capacity; i--) this.free.push(i)
    if (this.capacity === 0) { this.free = []; for (let i = cap - 1; i >= 0; i--) this.free.push(i) }
    this.look = look; this.live = live; this.capacity = cap; this.next = new Int32Array(cap); this.lookDirty = true
  }
  private conditions(w: World, s: Settlement | undefined): void {
    const cell = this.place!.cell
    this.danger = null; this.storm = false
    for (const h of w.hazards) {
      if (h.startTick > w.tick || h.endTick < w.tick || (h.cell !== cell && !h.cells.includes(cell))) continue
      if (FLEE_FROM.has(h.kind)) { const a = hash01(h.id, 5) * TAU; this.danger = { x: Math.cos(a), z: Math.sin(a) } }
      if (HIDE_FROM.has(h.kind)) this.storm = true
    }
    this.besieged = s !== undefined && s.besiegedBy > 0
    this.season = w.tick & 3
    this.festival = w.cultures.get(s?.cultureId ?? 0)?.celebrations.some((c) => c.season === this.season) ?? false
    this.music = this.dress!.has('music')
  }
  /** Families share a home; infants go on a parent's back. Assignment prefers homes with room and changes little from year to year. */
  private households(w: World): void {
    const p = w.people, homes = this.sites!.homes, head = (id: number): Agent | undefined => (id ? this.byId.get(id) : undefined)
    const find = (a: Agent, depth = 0): number => {
      if (depth < 3 && a.age < 24) { const own = p.spouse[a.row] ? head(p.spouse[a.row]!) : undefined, up = own ? undefined : head(p.mother[a.row]!) ?? head(p.father[a.row]!); if (up) return find(up, depth + 1) }
      const mate = head(p.spouse[a.row]!)
      return mate ? Math.min(a.id, mate.id) : a.id
    }
    const load = new Float32Array(homes.length), homeOf = new Map<number, number>(), seats = new Map<number, number>()
    const locals: Agent[] = []
    for (const a of this.agents) {
      if (!a.unit) { a.household = find(a); locals.push(a); continue }
      // Soldiers from elsewhere sleep six to a tent, round their fires, or in the houses of the place they hold.
      const q = a.unit.quarters, beds: Home[] = q ? (q.tents.length > 0 ? q.tents : (q.fires.length > 0 ? q.fires : [q.at]).map((f) => ({ x: f.x, z: f.z, r: 2, yaw: 0, roof: false, size: 10 }))) : homes, n = q?.tents.length ? 6 : 12
      a.household = a.id; a.home = beds[Math.floor(a.rank / n) % beds.length]!; a.seat = a.rank % n; a.carrier = null
      a.wake = 5 + hash01(a.id, 11) * 0.8; a.start = a.wake + 0.8; a.stop = 18; a.bed = 20.8 + hash01(a.id, 14) * 1.4
    }
    const sorted = locals.sort((a, b) => a.household - b.household || b.age - a.age)
    const grand = homes.findIndex((h) => h.roof && h.size > 900)
    for (const a of sorted) {
      let h = homeOf.get(a.household)
      if (h === undefined) {
        const lead = this.byId.get(a.household)
        if (lead && (lead.flags & FLAG.leader) !== 0 && grand >= 0) h = grand
        else {
          // Of three candidate homes take the one with most room per head.
          h = 0
          let best = Infinity
          for (let k = 0; k < 3; k++) { const c = Math.floor(hash01(a.household, 200 + k) * homes.length), v = (load[c]! + 1) / homes[c]!.size; if (v < best) { best = v; h = c } }
        }
        homeOf.set(a.household, h)
      }
      load[h]!++
      const seat = seats.get(h) ?? 0
      seats.set(h, seat + 1)
      a.home = homes[h]!; a.seat = seat
      const kid = a.age < 13, old = a.age > 62
      a.wake = 5.2 + hash01(a.id, 11) * 1.5 + (kid ? 0.8 : 0); a.start = a.wake + 1 + hash01(a.id, 12) * 0.9; a.stop = 16.4 + hash01(a.id, 13) * 1.6 - (old ? 1.5 : 0); a.bed = kid ? 19.4 + hash01(a.id, 14) * 0.8 : 20.6 + hash01(a.id, 14) * 1.9
      a.carrier = null
    }
    const busy = new Set<number>()
    for (const a of locals) {
      if (a.age >= CARRIED_UNTIL) continue
      const able = (b: Agent | undefined): b is Agent => b !== undefined && b.age >= 12 && !busy.has(b.id) && !b.ill
      const m = head(p.mother[a.row]!), f = head(p.father[a.row]!)
      a.carrier = able(m) ? m : able(f) ? f : (sorted.find((b) => b.household === a.household && b.age < 60 && able(b)) ?? null)
      if (!a.carrier) continue
      busy.add(a.carrier.id)
      const from = a.carrier.slot * LOOK_TEXELS * 4, to = a.slot * LOOK_TEXELS * 4, L = this.look
      // The bundle sits on the carrier's back, so it takes the carrier's build; whatever would fill that space is left at home.
      for (const k of [28, 29, 32, 33]) L[to + k] = L[from + k]!
      L[to + 30] = 1
      for (const n of ['cloak', 'packBasket', 'quiver'] as const) if ((L[from + 36]! >> PART[n]) & 1) L[from + 36]! -= 1 << PART[n]
      this.lookDirty = true
    }
  }
  /** Circles of talk on the plazas, made of families and neighbours. */
  private gatherings(w: World): void {
    const sites = this.sites!, p = w.people
    for (const a of this.agents) a.group = null
    const people = this.agents.filter((a) => a.age >= 5 && !a.carrier && !a.unit && (a.action === 'socialise' || hash01(a.id, 21) < 0.35 + p.personality[a.row * N_PERSONALITY + SOCIABLE]! / 400)).sort((a, b) => hash01(a.household, 22) - hash01(b.household, 22) || a.id - b.id)
    let i = 0, n = 0
    const count = sites.plazas.map(() => 0), dancing = this.festival && this.music
    while (i < people.length) {
      const size = Math.min(people.length - i, 2 + Math.floor(hash01(people[i]!.id, 23) * 4)), which = n % sites.plazas.length, plaza = sites.plazas[which]!, k = count[which]!++
      const ring = dancing && which === 0 ? 7 : 0, wide = 2.6 + ring + Math.sqrt(k) * 3.1, full = wide > plaza.r * 1.6 + ring, home = people[i]!.home
      // When the plaza is full, neighbours meet before their own doors.
      const from = full ? home : plaza, r = full ? 3.5 + hash01(people[i]!.id, 26) * 5 : wide, a = full ? hash01(people[i]!.id, 27) * TAU : k * 2.39996 + which
      const g: Group = { x: from.x + Math.cos(a) * r, z: from.z + Math.sin(a) * r, members: people.slice(i, i + size), seated: hash01(people[i]!.id, 24) < 0.4, r: 0.52 + size * 0.13, phase: hash01(people[i]!.id, 25), dance: dancing && !full && n % 3 === 0 }
      // The first circles sit around real hearths and campfires.
      const fire = g.dance ? undefined : sites.fires[n - Math.ceil(n / 3) * (dancing ? 1 : 0)]
      if (fire) { g.x = fire.x; g.z = fire.z; g.seated = true; g.r = 1.25 + size * 0.09 } else this.nav!.settle(g, 8)
      g.members.forEach((m, j) => { m.group = g; m.place = j })
      i += size; n++
    }
  }

  // ───────── what to do now
  private stageOf(a: Agent, hour: number, wet: number): Stage {
    if (this.danger) return STAGE.flee
    if (this.line && hour > 6.5 && hour < 19) {
      if (a.side >= 0) return STAGE.battle
      if (!a.unit) return STAGE.shelter
    }
    if (a.unit) {
      if (hour < a.wake || hour > a.bed) return hash01(a.id, 31) < 0.14 ? STAGE.camp : STAGE.sleep
      if (this.storm || wet > 0.72) return STAGE.shelter
      if (a.ill) return STAGE.ill
      // Besiegers hold their ranks before the walls in turns of a few hours.
      return a.unit.state === 'besieging' && hour > 6.5 && hour < 19 && hash01(a.id, 33 + Math.floor(hour / 3)) < 0.6 ? STAGE.invest : STAGE.camp
    }
    if (this.besieged) return a.flags & FLAG.soldier || a.occ === OCC.soldier ? STAGE.siege : STAGE.shelter
    const guard = a.occ === OCC.soldier && hash01(a.id, 31) < 0.25
    if (hour < a.wake || hour > a.bed) return guard ? STAGE.work : STAGE.sleep
    if (this.storm || wet > 0.72) return STAGE.shelter
    if (a.action === 'flee') return STAGE.flee
    if (a.ill) return STAGE.ill
    if (hour < a.start) return STAGE.home
    if (hour < a.stop) return a.grieving && a.age > 6 && hour < 13 ? STAGE.mourn : hour > 11.9 && hour < 13 && hash01(a.id, 32) < 0.5 && a.age > 6 ? STAGE.rest : STAGE.work
    return a.group && wet < 0.35 ? STAGE.social : STAGE.home
  }
  private go(a: Agent, x: number, z: number, yaw: number, clip: ClipName, tool: Tool, dwell: number, gait = 1): void {
    a.tx = x; a.tz = z; a.tyaw = yaw; a.clip = clip; a.tool = tool; a.dwell = dwell; a.gait = gait
    a.walkClip = gait > 2 ? 'run' : a.age > 66 && !LOADS.has(tool) ? 'walkOld' : tool === 'jar' ? 'walkHead' : LOADS.has(tool) ? 'walkLoad' : LONG.has(tool) ? 'walkPole' : 'walk'
  }
  /** A spot inside a site that nobody stands on. */
  private spread(a: Agent, s: Site, k: number, clip: ClipName, tool: Tool, dwell: number, yaw?: number, gait = 1): void {
    const p = { x: s.x, z: s.z }
    for (let i = 0; i < 4; i++) {
      const r = s.r * Math.sqrt(hash01(a.id, k * 7 + i)), t = hash01(a.id, k * 7 + i + 3) * TAU
      p.x = s.x + Math.cos(t) * r; p.z = s.z + Math.sin(t) * r
      if (this.nav!.free(p.x, p.z) && !this.taken(a, p.x, p.z, 0.85)) break
    }
    this.nav!.settle(p, 6)
    this.go(a, p.x, p.z, yaw ?? hash01(a.id, k * 7 + 5) * TAU, clip, tool, dwell, gait)
  }
  private taken(a: Agent, x: number, z: number, r: number): boolean {
    const i = Math.floor(x / 2), j = Math.floor(z / 2)
    for (let u = i - 1; u <= i + 1; u++) for (let v = j - 1; v <= j + 1; v++) for (let k = this.near[(u * 73 + v * 179) & 4095]! - 1; k >= 0; k = this.next[k]! - 1) {
      const b = this.agents[k]!
      if (b !== a && !b.indoors && !b.carrier && (b.tx - x) ** 2 + (b.tz - z) ** 2 < r * r) return true
    }
    return false
  }
  private choose(a: Agent): void {
    const sites = this.sites!, n = ++a.turn, h = (k: number): number => hash01(a.id, n * 37 + k), home = a.home, kid = a.age < 13, wait = 9 + h(1) * 16
    a.enter = false
    const door = (clip: ClipName, tool: Tool, dwell = wait): void => {
      // The household sits in an arc before its door or around its hearth.
      const row = Math.floor(a.seat / 7), t = home.yaw + (((a.seat % 7) + 0.5 + (row % 2) * 0.5) / 7 - 0.5) * (home.roof ? 2.5 : TAU), r = home.r * 0.55 + 0.9 + row * 0.95 + hash01(a.id, 44) * 0.35, x = home.x + Math.sin(t) * r, z = home.z + Math.cos(t) * r
      const p = { x, z }
      this.nav!.settle(p, 5)
      this.go(a, p.x, p.z, home.roof ? home.yaw + (h(2) - 0.5) * 2.2 : t + Math.PI, clip, tool, dwell)
    }
    const inside = (): void => { this.go(a, home.x, home.z, home.yaw + Math.PI, 'idle', '', 40); a.enter = true }
    // An infant whom nobody can carry lies at home.
    if (a.age < CARRIED_UNTIL) return home.roof ? inside() : door('sleepSide', '', 60)
    switch (a.stage) {
      case STAGE.sleep:
      case STAGE.shelter:
        if (home.roof) return inside()
        if (a.stage === STAGE.shelter) return door(h(1) < 0.5 ? 'huddle' : 'sit', '')
        { // Open camp: sleepers lie like spokes with their feet to the hearth.
          const ring = Math.floor(a.seat / 7), t = ((a.seat % 7) / 7) * TAU + ring * 0.4 + hash01(a.household, 9) * 6, r = 1.75 + ring * 1.9
          return this.go(a, home.x + Math.sin(t) * r, home.z + Math.cos(t) * r, t + Math.PI, hash01(a.id, 41) < 0.6 ? 'sleepBack' : 'sleepSide', '', 60)
        }
      case STAGE.ill: return home.roof && hash01(a.id, 42) < 0.6 ? inside() : door(h(1) < 0.6 ? 'sleepBack' : 'sit', '', 60)
      case STAGE.mourn: return door(h(1) < 0.75 ? 'mourn' : 'huddle', '', 45)
      case STAGE.rest: return door(h(1) < 0.6 ? 'sitEat' : 'sitTalk', h(1) < 0.6 ? 'bowl' : '', 40)
      case STAGE.home: {
        if (kid && h(3) < 0.55) return this.play(a, home, n)
        const k = h(3)
        return k < 0.3 ? door('sitEat', 'bowl', 30) : k < 0.55 ? door('sitTalk', '', 25) : k < 0.72 ? door('sit', '', 25) : k < 0.84 ? door('listen', '') : door(this.dress!.has('fire') ? 'tend' : 'idle', '')
      }
      case STAGE.social: return this.join(a)
      case STAGE.flee: {
        const away = this.danger ?? { x: Math.cos(a.home.yaw), z: Math.sin(a.home.yaw) }, r = sites.radius * 1.2 + 25 + h(1) * 25, side = (hash01(a.id, 43) - 0.5) * sites.radius * 0.9
        const p = { x: sites.center.x + away.x * r - away.z * side, z: sites.center.z + away.z * r + away.x * side }
        this.nav!.settle(p, 30)
        this.go(a, p.x, p.z, Math.atan2(-away.x, -away.z), h(2) < 0.6 ? 'huddle' : 'sit', h(3) < 0.25 && !kid ? 'sack' : '', 30, 2.6)
        if (!LOADS.has(a.tool)) a.walkClip = 'flee'
        return
      }
      case STAGE.siege: {
        // Ranks six wide inside the gate, or before the plaza when there is no wall.
        const post = sites.gates[a.id % Math.max(1, sites.gates.length)] ?? { ...sites.plaza(0), yaw: 0 }, rank = this.rankOf(a), col = (rank % 6) - 2.5, back = Math.floor(rank / 6) * 1.5 + (sites.gates.length ? 7 : 0), c = Math.cos(post.yaw), s = Math.sin(post.yaw)
        const x = post.x + col * 1.1 * c - back * s, z = post.z - col * 1.1 * s - back * c
        return this.go(a, x, z, post.yaw, rank % 6 === 0 && this.weapon() === 'spear' ? 'thrust' : 'guard', this.weapon() === 'sword' ? 'spear' : this.weapon(), 60, 1.3)
      }
      case STAGE.battle: return this.fight(a, h)
      case STAGE.invest: {
        // Blocks eight wide face the town.
        const posts = a.unit!.posts, post = posts[a.rank % Math.max(1, posts.length)] ?? a.unit!.at, k = Math.floor(a.rank / Math.max(1, posts.length)), file = k % 8, row = Math.floor(k / 8) % 7
        const c = Math.cos(post.yaw), s = Math.sin(post.yaw), side = (file - 3.5) * 1.15, back = -row * 1.6, p = { x: post.x + s * back + c * side, z: post.z + c * back - s * side }
        // Where a river or a cliff leaves no room for the ranks, they wait in camp.
        if (!this.nav!.settle(p, 9)) return this.spread(a, a.unit!.at, n, 'guard', upright(a.arms), wait * 2)
        return this.go(a, p.x, p.z, post.yaw, a.arms === 'rifle' && row === 0 && h(5) < 0.6 ? 'aimRifle' : 'guard', upright(a.arms), 40 + h(6) * 30, 1.1)
      }
      case STAGE.camp: {
        const at = a.unit!.at, q = a.unit!.quarters, dark = this.clock < a.wake || this.clock > a.bed, k = h(5)
        if (dark || k < 0.26) {
          // Sentries look outward from the edge of the camp, or stand at the gates and round the square of a place they hold.
          const gate = !q && sites.gates.length > 0 ? sites.gates[a.rank % sites.gates.length]! : null, t = gate ? 0 : (a.rank * 2.39996 + h(6) * 0.4) % TAU, r = (q ? at.r + 4 : at.r * 0.95) + h(7) * 3
          const p = gate ? { x: gate.x + Math.cos(gate.yaw) * (a.rank % 2 ? 3 : -3), z: gate.z - Math.sin(gate.yaw) * (a.rank % 2 ? 3 : -3) } : { x: at.x + Math.sin(t) * r, z: at.z + Math.cos(t) * r }
          this.nav!.settle(p, 6)
          return this.go(a, p.x, p.z, gate ? gate.yaw : t, 'guard', upright(a.arms), 45 + h(8) * 40)
        }
        const fires = q?.fires.length ? q.fires : null, fire = fires?.[Math.floor(hash01(a.id, 45) * fires.length)]
        if (k < 0.62 && fire) {
          const t = hash01(a.id, 46) * TAU, r = 1.7 + (a.rank % 3) * 0.8, p = { x: fire.x + Math.sin(t) * r, z: fire.z + Math.cos(t) * r }
          this.nav!.settle(p, 3)
          return this.go(a, p.x, p.z, t + Math.PI, k < 0.36 ? 'sitEat' : k < 0.5 ? 'sitTalk' : 'sit', k < 0.36 ? 'bowl' : '', wait * 2)
        }
        return k < 0.8 ? this.spread(a, { ...at, r: at.r * 0.8 }, n, h(6) < 0.4 ? 'talk' : h(6) < 0.7 ? 'listen' : 'idle', '', wait) : door(h(6) < 0.5 ? 'carveSit' : 'sit', h(6) < 0.5 ? 'knife' : '', wait * 1.6)
      }
      default: return this.work(a, n, h, wait, door)
    }
  }
  /** The front ranks of both sides stand face to face, man against man; the others wait behind them. The line sways back and forth. */
  private fight(a: Agent, h: (k: number) => number): void {
    const l = this.line!, own = a.side === 0 ? -1 : 1, file = a.rank % l.files, row = Math.floor(a.rank / l.files), sway = (hash01(Math.floor(this.time / 9) * 31 + (file >> 2), 47) - 0.5) * (l.gap > 3 ? 0 : 2.4)
    const along = (file - (l.files - 1) / 2) * 1.5, deep = own * (l.gap + row * 1.8) + sway, p = { x: l.x + l.nz * along + l.nx * deep, z: l.z - l.nx * along + l.nz * deep }
    this.nav!.settle(p, 12)
    const gun = a.arms === 'rifle', press = row === 0 || (gun && row === 1), clip: ClipName = !press || h(5) < 0.16 ? 'guard' : gun ? 'aimRifle' : l.gap > 3 ? 'aimSpear' : a.arms === 'sword' ? 'slash' : 'thrust'
    this.go(a, p.x, p.z, Math.atan2(-own * l.nx, -own * l.nz), clip, clip === 'slash' ? 'sword' : upright(a.arms), 5 + h(6) * 6, 2.3)
  }
  /** Of three sites drawn for this person, the one nearest home: a day is short. */
  private closest(a: Agent, l: Site[]): Site | undefined {
    let best: Site | undefined, near = Infinity
    for (let k = 0; k < 3; k++) { const s = l[Math.floor(hash01(a.id, 75 + k) * l.length)]; if (!s) break; const d = Math.hypot(s.x - a.home.x, s.z - a.home.z); if (d < near) { near = d; best = s } }
    return best
  }
  private rankOf(a: Agent): number { let k = 0; for (const b of this.agents) { if (b === a) break; if (!b.unit && b.flags & FLAG.soldier || b.occ === OCC.soldier) k++ } return k }
  private weapon(): Tool { const d = this.dress!; return d.has('firearms') ? 'rifle' : d.metal > 1 && hash01(this.agents.length, 3) < 0.35 ? 'sword' : 'spear' }
  private join(a: Agent): void {
    const g = a.group
    if (!g) return this.spread(a, this.sites!.plaza(hash01(a.household, 51)), a.turn, 'idle', '', 15)
    const t = (a.place / g.members.length) * TAU + g.phase * TAU, r = g.r * (g.seated ? 1.35 : 1)
    this.go(a, g.x + Math.sin(t) * r, g.z + Math.cos(t) * r, t + Math.PI, g.dance ? (a.place % 3 === 2 ? 'clap' : 'dance') : g.seated ? 'sit' : 'listen', '', 20)
    if (g.dance && a.place === 0 && g.phase < 0.4) { a.clip = 'drum'; a.tool = 'drum' }
  }
  private play(a: Agent, around: Site, n: number): void {
    // Children of one neighbourhood run between the same few points, so they chase each other.
    const k = Math.floor(this.time / 7) + (a.id % 3), c = { x: around.x + (hash01(k, 61) - 0.5) * 16, z: around.z + (hash01(k, 62) - 0.5) * 16, r: 1.8, yaw: 0 }, u = hash01(a.id, n * 5 + 64)
    this.spread(a, c, n, u < 0.3 ? 'jump' : u < 0.55 ? 'groundPlay' : u < 0.7 ? 'dance' : u < 0.85 ? 'idle' : 'clap', '', 3 + u * 9, undefined, u < 0.8 && a.age > 3 ? 2.2 : 1)
  }
  private work(a: Agent, n: number, h: (k: number) => number, wait: number, door: (clip: ClipName, tool: Tool, dwell?: number) => void): void {
    const sites = this.sites!, d = this.dress!, kid = a.age < 13, own = hash01(a.id, 71), any = (l: Site[]): Site | undefined => this.closest(a, l), open = any(sites.meadow) ?? sites.plaza(own)
    const toward = (s: Site): number => Math.atan2(s.x - a.tx, s.z - a.tz)
    if (a.age < 3.5) return this.spread(a, a.home, n, h(5) < 0.5 ? 'groundPlay' : h(5) < 0.75 ? 'sit' : 'idle', '', wait)
    switch (a.action) {
      case 'forage': {
        const wood = any(sites.forest) ?? open, bag = d.has('basketry')
        return h(5) < 0.6 ? this.spread(a, wood, n, 'forage', bag ? 'basket' : '', wait) : this.spread(a, wood, n, 'pickBush', bag ? 'armBasket' : '', wait)
      }
      case 'hunt': {
        const bow = d.has('bow') && own < 0.6, party = sites.forest[Math.floor(hash01(a.id >> 2, 72) * sites.forest.length)] ?? open, out = { x: sites.center.x + (party.x - sites.center.x) * 1.15, z: sites.center.z + (party.z - sites.center.z) * 1.15, r: 6, yaw: party.yaw }
        const look = party.yaw + (h(6) - 0.5) * 0.8, aim = h(5) < 0.55
        return this.spread(a, out, n, aim ? (bow ? 'aimBow' : 'aimSpear') : bow ? 'idle' : 'idlePole', bow ? (aim ? 'drawn' : 'bow') : 'spear', wait * 0.8, look, h(7) < 0.2 ? 2.4 : 0.9)
      }
      case 'fish': case 'sail': {
        const s = any(sites.shore) ?? sites.building(own, 'port')
        if (!s) return this.spread(a, open, n, 'forage', '', wait)
        return a.action === 'sail' && h(5) < 0.4 ? this.spread(a, { ...s, r: 4 }, n, 'idle', 'sack', wait) : this.spread(a, { ...s, r: 2.4 }, n, d.has('fishing_gear') ? 'fish' : 'aimSpear', d.has('fishing_gear') ? 'rod' : 'spear', wait * 2.5, s.yaw + (h(6) - 0.5) * 0.4)
      }
      case 'fetch_water': {
        const s = any(sites.shore) ?? sites.building(own, 'well')
        if (!s || n % 2) return door('idleClasp', '', 8)
        this.spread(a, s, n, 'forage', '', 10, s.yaw)
        return
      }
      case 'farm': {
        const f = sites.fields[Math.floor(own * sites.fields.length)]
        if (!f) return this.spread(a, open, n, 'hoe', 'hoe', wait)
        // Along a furrow, one step after another, then the next.
        const c = Math.cos(f.rot), s = Math.sin(f.rot), rows = Math.max(1, Math.floor(f.d / 1.6)), row = (Math.floor(own * 97) + Math.floor(n / 14)) % rows, u = ((((own * 7) % 1) * f.w + n * 1.1) % (f.w * 0.92)) - f.w * 0.46, v = (row + 0.5) * (f.d / rows) - f.d / 2
        const harvest = this.season === 2
        return this.go(a, f.x + u * c + v * s, f.z - u * s + v * c, f.rot + Math.PI / 2, harvest ? 'forage' : 'hoe', harvest ? (d.has('basketry') ? 'basket' : '') : 'hoe', 8 + h(1) * 8, 0.6)
      }
      case 'herd': return this.spread(a, sites.building(own, 'pasture') ?? open, n, h(5) < 0.7 ? 'idlePole' : 'listen', 'staff', wait * 1.5, h(6) * TAU, 0.8)
      case 'craft': case 'research': {
        const s = a.occ === OCC.engineer || a.action === 'research' ? sites.building(own, 'laboratory', 'factory', 'workshop', 'library') : sites.building(own, 'workshop', 'forge', 'factory'), k = hash01(a.id, 73)
        const clip: ClipName = a.action === 'research' && k < 0.5 ? 'read' : k < 0.35 ? 'craftSit' : k < 0.65 ? 'carveSit' : 'craftStand', tool: Tool = clip === 'read' ? (d.has('writing') ? 'book' : '') : clip === 'carveSit' ? 'knife' : 'hammer'
        if (clip === 'read' && !tool) return s ? this.spread(a, s, n, 'craftStand', 'hammer', wait * 2, s.yaw + Math.PI) : door('carveSit', 'knife', wait * 2)
        return s ? this.spread(a, { ...s, r: s.r + 1 }, n, clip, tool, wait * 2.5, s.yaw + (h(6) - 0.5) * 2) : door(clip, tool, wait * 2.5)
      }
      case 'build': {
        const s = sites.wall(a.id, n, this.nav!)
        if (h(5) < 0.28) return this.spread(a, s ? { ...s, r: 5 } : open, n, 'idle', d.has('basketry') && own < 0.5 ? 'basket' : 'sack', 4)
        return s ? this.go(a, s.x, s.z, s.yaw, 'hammer', 'hammer', wait * 1.6) : this.spread(a, sites.plaza(own), n, 'craftSit', 'hammer', wait)
      }
      case 'mine': return this.spread(a, sites.building(own, 'mine') ?? any(sites.meadow) ?? open, n, 'swing', d.metal > 0 ? 'pick' : 'hoe', wait * 1.4)
      case 'trade': { const s = sites.building(own, 'market') ?? sites.plaza(own); this.spread(a, { ...s, r: s.r * 0.8 }, n, h(5) < 0.4 ? 'talk' : h(5) < 0.7 ? 'talkBoth' : 'pickBush', h(5) >= 0.7 && d.has('basketry') ? 'armBasket' : '', wait); a.tyaw = toward(s); return }
      case 'train': case 'fight': {
        // Sparring pairs face each other two metres apart.
        const s = sites.building(own, 'barracks') ?? sites.plaza(0), pair = this.rankOf(a), k = pair >> 1, ring = s.r + 3 + Math.floor(k / 9) * 3.4, t = k * 0.7 + 0.4, tool = this.weapon(), side = pair & 1 ? 1 : -1
        const x = s.x + Math.cos(t) * ring + Math.sin(t) * side * 1.15, z = s.z + Math.sin(t) * ring - Math.cos(t) * side * 1.15, p = { x, z }
        this.nav!.settle(p, 3)
        const late = this.clock < a.wake || this.clock > a.bed
        return this.go(a, p.x, p.z, Math.atan2(-Math.sin(t) * side, Math.cos(t) * side), late || h(5) < 0.2 ? 'guard' : tool === 'rifle' ? 'aimRifle' : tool === 'sword' ? 'slash' : 'thrust', late && tool === 'sword' ? 'spear' : tool, wait * 1.5)
      }
      case 'heal': { const s = sites.building(own, 'hospital') ?? a.home; return this.spread(a, s, n, h(5) < 0.65 ? 'tend' : 'listen', '', wait * 1.5) }
      case 'study': { const s = sites.building(own, 'library', 'school') ?? sites.plaza(own), book = d.has('writing'); return this.spread(a, s, n, book && !kid ? 'read' : 'sit', book && !kid ? 'book' : '', wait * 3) }
      case 'teach': { const s = sites.building(own, 'school', 'shrine') ?? sites.plaza(own); return this.spread(a, { ...s, r: 2 }, n, 'teach', d.has('writing') ? 'book' : '', wait * 2, s.yaw) }
      case 'govern': { const s = sites.building(own, 'palace', 'hall') ?? sites.plaza(0); this.spread(a, s, n, h(5) < 0.45 ? 'talkBoth' : h(5) < 0.7 ? 'listen' : 'idleClasp', '', wait * 1.4); a.tyaw = toward(s) || s.yaw; return }
      case 'worship': { const s = sites.building(own, 'temple', 'shrine', 'monument') ?? sites.plaza(own); return this.spread(a, { ...s, r: s.r + 1.5 }, n, h(5) < 0.6 ? 'pray' : 'invoke', '', wait * 2, s.yaw + Math.PI) }
      case 'explore': case 'migrate': {
        const t = own * TAU + n * 0.5, r = sites.radius * (1.05 + 0.4 * h(5))
        return this.spread(a, { x: sites.center.x + Math.cos(t) * r, z: sites.center.z + Math.sin(t) * r, r: 5, yaw: 0 }, n, h(6) < 0.5 ? 'idlePole' : 'sit', a.action === 'migrate' && own < 0.5 ? 'sack' : 'staff', 6, t)
      }
      case 'make_art': {
        const s = sites.wall(a.id, 0, this.nav!)
        if (s && own < 0.6) return this.go(a, s.x, s.z, s.yaw, 'paint', 'brush', wait * 2.5)
        return this.music && own > 0.8 ? door('drum', 'drum', wait * 2) : door('carveSit', 'knife', wait * 2.5)
      }
      case 'socialise': return this.join(a)
      case 'court': { const mate = this.byId.get(this.world!.people.spouse[a.row]!); if (mate && !mate.carrier) { const side = a.id < mate.id ? 1 : -1, key = Math.min(a.id, mate.id), s = { x: a.home.x + (hash01(key, 81) - 0.5) * 9, z: a.home.z + (hash01(key, 82) - 0.5) * 9 }; this.nav!.settle(s, 6); return this.go(a, s.x + side * 0.42, s.z, -side * Math.PI / 2, side > 0 ? 'talk' : 'listen', '', wait * 2) } return this.join(a) }
      case 'care': return door(h(5) < 0.4 ? 'tend' : h(5) < 0.7 ? 'sitTalk' : 'idleClasp', '', wait * 1.5)
      case 'rest': return door(h(5) < 0.7 ? 'sit' : 'sleepSide', '', wait * 2.5)
      case 'play': return this.play(a, h(6) < 0.5 ? a.home : sites.plaza(hash01(a.household, 74)), n)
      default:
        if (kid) return this.play(a, h(6) < 0.6 ? a.home : sites.plaza(hash01(a.household, 74)), n)
        // Nothing asked of them this season: at home, about the plaza, among friends.
        return h(5) < 0.4 && a.group ? this.join(a) : h(5) < 0.75 ? door(h(6) < 0.45 ? 'sit' : h(6) < 0.7 ? 'sitTalk' : a.age > 62 ? 'idleOld' : 'idleClasp', a.age > 62 && h(6) >= 0.7 ? 'staff' : '', wait * 1.6) : this.spread(a, sites.plaza(own), n, a.age > 62 ? 'idleOld' : 'idle', a.age > 62 ? 'staff' : '', wait)
    }
  }

  // ───────── moving
  /** Puts everyone where this hour finds them, some already on their way. */
  private settleAll(hour: number, wet: number): void {
    this.clock = hour
    this.near.fill(0)
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i]!
      a.stage = this.stageOf(a, hour, wet)
      a.turn = Math.floor(hash01(a.id, 5) * 40)
      this.choose(a)
      a.moving = false; a.blend = 0; a.speed = 0
      a.x = a.tx; a.z = a.tz; a.yaw = a.tyaw; a.indoors = a.enter
      a.dwell *= hash01(a.id, 6)
      if (!a.enter && a.stage !== STAGE.sleep && hash01(a.id, 7) < 0.13) {
        const x = a.x, z = a.z, t = 0.2 + 0.6 * hash01(a.id, 8)
        a.turn++
        this.choose(a)
        const px = x + (a.tx - x) * t, pz = z + (a.tz - z) * t
        if (this.nav!.free(px, pz)) { a.x = px; a.z = pz }
        this.depart(a)
      }
      a.y = this.nav!.height(a.x, a.z)
      this.start(a, a.moving ? a.walkClip : this.clipNow(a), true)
      // Whoever is placed later keeps clear of those already standing.
      this.enter(i)
    }
  }
  private depart(a: Agent): void {
    const d = Math.hypot(a.tx - a.x, a.tz - a.z)
    a.indoors = false
    if (d < 0.25) { a.moving = false; return }
    this.searches++
    a.path = this.nav!.path(a.x, a.z, a.tx, a.tz)
    a.at = 0
    a.moving = true
    if (a.speed === 0) a.speed = 0.3
  }
  private start(a: Agent, clip: ClipName, now = false): void {
    const k = CLIP[clip]
    if (k === a.anim) return
    if (!now) { a.oldAnim = a.anim; a.oldPhase = a.phase; a.blend = 1 }
    // Gaits share a rhythm, so a walk that becomes a run keeps the same foot forward.
    if (!(CLIP_IS_GAIT[k] && CLIP_IS_GAIT[a.anim])) a.phase = hash01(a.id, k + 100)
    a.anim = k
  }
  /** In a circle one speaks at a time while the others listen. */
  private clipNow(a: Agent): ClipName {
    const g = a.group
    if (!g || g.dance || (a.clip !== 'listen' && a.clip !== 'sit') || (a.stage !== STAGE.social && a.action !== 'socialise' && a.action !== 'idle') || Math.hypot(a.x - g.x, a.z - g.z) > g.r * 1.7 + 0.5) return a.clip
    const beat = Math.floor(this.time / 6.5 + g.phase * 10), speaking = Math.floor(hash01(beat, Math.floor(g.phase * 1e6)) * g.members.length) === a.place
    return speaking ? (g.seated ? 'sitTalk' : (beat + a.place) % 2 ? 'talk' : 'talkBoth') : a.clip
  }
  private index(): void { this.near.fill(0); for (let i = 0; i < this.agents.length; i++) this.enter(i) }
  private enter(i: number): void { const a = this.agents[i]!, k = (Math.floor(a.x / 2) * 73 + Math.floor(a.z / 2) * 179) & 4095; this.next[i] = this.near[k]!; this.near[k] = i + 1 }

  update(dt: number, ctx: ViewContext, eye: { x: number; z: number }): void {
    if (!this.nav || this.agents.length === 0) return
    const hour = ctx.hour, wet = Math.max(ctx.weather.rain, ctx.weather.storm * 1.2, ctx.weather.snow * 0.8, ctx.weather.ash)
    const jump = Math.abs(hour - this.clock), step = Math.min(jump, 24 - jump)
    if (this.clock < 0 || step > 0.6 || this.agents.some((a) => a.stage === -1)) {
      if (this.clock < 0 || step > 0.6) this.settleAll(hour, wet)
      else for (const a of this.agents) if (a.stage === -1) { a.stage = this.stageOf(a, hour, wet); this.choose(a); a.x = a.tx; a.z = a.tz; a.yaw = a.tyaw; a.indoors = a.enter; a.y = this.nav.height(a.x, a.z); this.start(a, this.clipNow(a), true) }
    }
    this.clock = hour
    this.time += dt
    this.searches = 0
    this.index()
    // A fast clock would leave people behind their day, so they hurry a little.
    const haste = dt > 0 ? 1 + Math.min(0.5, (step / dt) * 2.5) : 1
    const live = this.live
    for (const a of this.agents) {
      if (a.carrier) continue
      const dx = a.x - eye.x, dz = a.z - eye.z, near = dx * dx + dz * dz
      a.think -= dt
      if (a.think <= 0) {
        a.think = 0.8 + hash01(a.id, 3) * 0.6
        const s = this.stageOf(a, hour, wet)
        if (s !== a.stage) { a.stage = s; a.dwell = Math.min(a.dwell, hash01(a.id, 4) * 3) }
        if (!a.moving) this.start(a, this.clipNow(a))
      }
      if (!a.moving) {
        a.dwell -= dt
        if (a.dwell <= 0 && this.searches < 5) { this.choose(a); if (!(a.indoors && a.enter)) this.depart(a); if (!a.moving) this.arrive(a) }
      }
      if (a.moving) this.walk(a, dt, haste, near)
      else a.yaw = turn(a.yaw, a.tyaw, dt * 4)
      const gait = CLIP_IS_GAIT[a.anim]!
      a.phase += gait ? (a.speed * dt * CLIP_RATE[a.anim]!) / a.scale : dt * CLIP_RATE[a.anim]! * (0.88 + 0.24 * hash01(a.id, 91)) * (a.age < 13 ? 1.15 : 1)
      a.phase -= Math.floor(a.phase)
      if (a.blend > 0) { a.blend = Math.max(0, a.blend - dt / 0.38); a.oldPhase += dt * CLIP_RATE[a.oldAnim]!; a.oldPhase -= Math.floor(a.oldPhase) }
      a.y = near < 900 ? this.place!.field.heightAt(a.x, a.z) : this.nav.height(a.x, a.z)
      const o = a.slot * LIVE_TEXELS * 4, e = a.blend * a.blend * (3 - 2 * a.blend), clip = a.moving ? a.walkClip : a.clip
      live[o] = a.x; live[o + 1] = a.y; live[o + 2] = a.z; live[o + 3] = a.yaw
      live[o + 4] = a.anim; live[o + 5] = a.phase; live[o + 6] = a.oldAnim; live[o + 7] = a.oldPhase
      live[o + 8] = e; live[o + 9] = toolBits(a, clip); live[o + 10] = clip === 'sleepBack' || clip === 'sleepSide' ? 1 : clip === 'pray' || clip === 'mourn' ? 0.8 : 0
      live[o + 11] = a.anim === CLIP.talk || a.anim === CLIP.talkBoth || a.anim === CLIP.sitTalk || a.anim === CLIP.teach ? 1 : 0
    }
    for (const a of this.agents) {
      const c = a.carrier
      if (!c) continue
      a.x = c.x; a.y = c.y; a.z = c.z; a.yaw = c.yaw; a.indoors = c.indoors; a.home = c.home
      const from = c.slot * LIVE_TEXELS * 4, to = a.slot * LIVE_TEXELS * 4
      for (let i = 0; i < 9; i++) live[to + i] = live[from + i]!
      live[to + 9] = 0
    }
  }
  private walk(a: Agent, dt: number, haste: number, near: number): void {
    const gx = a.path[a.at]!, gz = a.path[a.at + 1]!, last = a.at + 2 >= a.path.length
    let dx = gx - a.x, dz = gz - a.z
    const d = Math.hypot(dx, dz)
    if (d < (last ? 0.12 : 0.7) || (last && d < a.speed * dt)) {
      if (last) { a.x = gx; a.z = gz; a.moving = false; this.arrive(a); return }
      a.at += 2
      return
    }
    dx /= d; dz /= d
    if (near < 6400) {
      // Give way to whoever is close: slide past on the free side.
      const i = Math.floor(a.x / 2), j = Math.floor(a.z / 2)
      let px = 0, pz = 0
      for (let u = i - 1; u <= i + 1; u++) for (let v = j - 1; v <= j + 1; v++) for (let k = this.near[(u * 73 + v * 179) & 4095]! - 1; k >= 0; k = this.next[k]! - 1) {
        const b = this.agents[k]!
        if (b === a || b.indoors || b.carrier) continue
        const ex = a.x - b.x, ez = a.z - b.z, q = Math.hypot(ex, ez)
        if (q > 0.9 || q < 1e-4) continue
        const f = (0.9 - q) / 0.9 / q, side = ex * -dz + ez * dx >= 0 ? 1 : -1
        px += ex * f + -dz * side * f * 0.35; pz += ez * f + dx * side * f * 0.35
      }
      if (px || pz) { dx += px * 1.2; dz += pz * 1.2; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l }
    }
    const want = a.gait > 2 ? a.pace * a.gait : a.pace * a.gait * haste * (LOADS.has(a.tool) ? 0.85 : 1) * (near > 14400 ? 2 : 1), top = last ? Math.min(want, 0.35 + d * 1.6) : want
    a.speed += (top - a.speed) * Math.min(1, dt * 4)
    a.x += dx * a.speed * dt; a.z += dz * a.speed * dt
    a.yaw = turn(a.yaw, Math.atan2(dx, dz), dt * 6)
    this.start(a, a.gait > 2 && a.speed < 1.5 ? 'walk' : a.walkClip)
  }
  private arrive(a: Agent): void {
    a.speed = 0; a.moving = false
    a.indoors = a.enter
    // Water is drawn, then carried home on the head.
    if (a.action === 'fetch_water' && a.stage === STAGE.work && a.clip === 'forage' && this.dress!.has('pottery')) a.tool = 'jar'
    this.start(a, this.clipNow(a))
  }
}
/** What a soldier fights with, from what is known at home. */
function armsOf(d: Wardrobe, seed: number): Tool { return d.has('firearms') ? 'rifle' : d.metal > 1 && hash01(seed, 3) < 0.35 ? 'sword' : 'spear' }
/** Ranks at rest hold something with a shaft. */
const upright = (t: Tool): Tool => (t === 'sword' ? 'spear' : t)
/** Which held pieces show. Some need a posture: a full jar rides on the head only while walking. */
function toolBits(a: Agent, clip: ClipName): number {
  if (a.tool === '') return clip === 'walkOld' ? 1 << (PART.staff - 24) : 0
  if (clip === 'walkOld') return 1 << (PART.staff - 24)
  if (a.tool === 'drawn') return clip === 'aimBow' ? (1 << (DRAWN - 24)) : 1 << (PART.bow - 24)
  if (a.tool === 'jar' && clip !== 'walkHead' && !a.moving) return 0
  if ((a.tool === 'bowl' || a.tool === 'book' || a.tool === 'drum') && a.moving) return a.tool === 'book' ? 1 << (PART.book - 24) : 0
  if (LOADS.has(a.tool) && !a.moving && clip !== 'forage' && clip !== 'drum') return 0
  return 1 << (PART[a.tool] - 24)
}
function turn(from: number, to: number, max: number): number {
  const d = ((((to - from + Math.PI) % TAU) + TAU) % TAU) - Math.PI
  return from + Math.max(-max, Math.min(max, d * Math.min(1, max * 1.5) + Math.sign(d) * Math.min(Math.abs(d), max * 0.15)))
}
