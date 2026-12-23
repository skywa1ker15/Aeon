/** Works, teachings, remembrance days and golden ages. Each has a real maker and a recorded reason. */
import { CULTURE_AXES, FLAG, MEMORY_KINDS, N_MEMORIES, N_PERSONALITY, N_RELATIONS, N_SKILLS, N_TRAITS, OCCUPATIONS, PERSONALITY, RELATION_KINDS, SEASONS, SKILLS, TRAITS } from '../../constants.ts'
import type { EventType, MemoryKind } from '../../constants.ts'
import { clamp01, rateToChance } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Culture, HistoricalEvent, Settlement, SimContext, World } from '../../types.ts'
import { AXIS, kmBetween, meansOf, yearOf } from './means.ts'
import type { Means } from './means.ts'
import { teaching, valueName } from './text.ts'

const CREATIVITY = TRAITS.indexOf('creativity'), COGNITION = TRAITS.indexOf('cognition')
const CRAFTING = SKILLS.indexOf('crafting'), SCHOLARSHIP = SKILLS.indexOf('scholarship'), RITUAL = SKILLS.indexOf('ritual'), LEADERSHIP = SKILLS.indexOf('leadership')
const SOCIABILITY = PERSONALITY.indexOf('sociability')
const ARTIST = OCCUPATIONS.indexOf('artist'), CRAFTER = OCCUPATIONS.indexOf('crafter'), SCHOLAR = OCCUPATIONS.indexOf('scholar'), PRIEST = OCCUPATIONS.indexOf('priest'), ELDER = OCCUPATIONS.indexOf('elder'), RULER = OCCUPATIONS.indexOf('ruler')
const MAX_WORKS = 24, MAX_REMEMBERED = 5

/** Events people keep telling: the noun used in titles and the day kept for them. */
const THEMES: Partial<Record<EventType, { noun: string; feast: string }>> = {
  drought: { noun: 'drought', feast: 'Fast of the Dry Year' }, flood: { noun: 'flood', feast: 'Day of High Water' }, wildfire: { noun: 'fire', feast: 'Night Without Fires' }, storm: { noun: 'storm', feast: 'Day of the Storm' },
  hurricane: { noun: 'hurricane', feast: 'Day of the Great Wind' }, eruption: { noun: 'eruption', feast: 'Day of Ash' }, earthquake: { noun: 'earthquake', feast: 'Day of the Shaking' }, tsunami: { noun: 'great wave', feast: 'Day of the Wave' },
  blight: { noun: 'blight', feast: 'Fast of the Lost Harvest' }, famine: { noun: 'famine', feast: 'Fast of the Empty Stores' }, epidemic: { noun: 'sickness', feast: 'Day of the Names' }, pandemic: { noun: 'plague', feast: 'Day of the Names' },
  battle: { noun: 'battle', feast: 'Day of the Battle' }, siege: { noun: 'siege', feast: 'Day of the Closed Gates' }, raid: { noun: 'raid', feast: 'Night of the Raid' }, peace: { noun: 'peace', feast: 'Peace Day' }, revolution: { noun: 'revolution', feast: 'Day of the Rising' },
  civ_founded: { noun: 'founding', feast: 'Founding Day' }, settlement_destroyed: { noun: 'fall', feast: 'Day of the Lost Town' },
}

/** Newest first, within `years`, touching any of the settlements. */
export function findRecent(w: World, years: number, settlementIds: readonly number[], want: (e: HistoricalEvent) => boolean): HistoricalEvent | undefined {
  return w.history.recent.findLast((e) => e.tick >= w.tick - years * 4 && want(e) && e.settlements.some((s) => settlementIds.includes(s)))
}
const a = (noun: string): string => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const titled = (s: string): string => s.split(' ').map(upper).join(' ')
const adult = (w: World, r: number, years: number): boolean => w.people.ageYears(r, w.tick) >= years
const trait = (w: World, r: number, i: number): number => w.people.traits[r * N_TRAITS + i]!
const skill = (w: World, r: number, i: number): number => w.people.skills[r * N_SKILLS + i]!
/** Highest score wins; negative scores never do. */
function best(rows: readonly number[], score: (r: number) => number): number {
  let row = -1, top = 0
  for (const r of rows) { const s = score(r); if (s > top) { top = s; row = r } }
  return row
}

// ───────── what a work is about
interface Subject { title: string; about: string; because: string; causes: number[] }
const MEMORY_SUBJECTS: Partial<Record<MemoryKind, (name: string, year: number) => Omit<Subject, 'causes'>>> = {
  death_of_child: (n, y) => ({ title: `Lament for ${n || 'a Child'}`, about: 'in memory of a dead child', because: `had lost ${n ? `a child, ${n}, ` : 'a child '}in year ${y}` }),
  death_of_spouse: (n, y) => ({ title: n ? `For ${n}` : 'The Empty Place', about: `in memory of ${n || 'a dead spouse'}`, because: `was widowed in year ${y}` }),
  birth_of_child: (n, y) => ({ title: n ? `For ${n}, Newborn` : 'The Newborn', about: 'about a new child', because: `became a parent in year ${y}` }),
  migration: (_n, y) => ({ title: 'The Road Here', about: 'about leaving one home for another', because: `had moved here in year ${y}` }),
}
function nameOf(w: World, id: number): string {
  const r = w.people.row(id)
  return r >= 0 ? w.people.given[r]! : (w.history.pendingDead.findLast((d) => d.id === id)?.given ?? '')
}
/** Everything the maker could truthfully draw on, minus subjects already treated by this culture or lately by another. */
function subjectOf(ctx: SimContext, rng: Rng, c: Culture, s: Settlement, m: Means, row: number): Subject | undefined {
  const { w } = ctx, p = w.people
  const options: [number, Subject][] = []
  const add = (weight: number, title: string, about: string, because: string, causes: number[] = []): void => {
    if (weight > 0 && !c.works?.some((k) => k.title === title) && !w.history.recent.some((e) => e.type === 'art' && e.data['title'] === title)) options.push([weight, { title, about, because, causes }])
  }
  const event = findRecent(w, 40, [s.id], (e) => e.importance >= 2 && THEMES[e.type] !== undefined)
  if (event) {
    const noun = THEMES[event.type]!.noun, year = yearOf(event.tick)
    add(event.importance, `The ${titled(noun)} of Year ${year}`, `about the ${noun} that ${s.name} lived through in year ${year}`, `worked in ${s.name}, where people still talked about the ${noun} of year ${year}`, [event.id])
  }
  for (let i = 0; i < N_MEMORIES; i++) {
    const at = row * N_MEMORIES + i, make = MEMORY_SUBJECTS[MEMORY_KINDS[p.memKind[at]!]!]
    if (!make) continue
    const ref = p.memRef[at]!, x = make(nameOf(w, ref), yearOf(p.memTick[at]!))
    const death = ref ? w.history.recent.findLast((e) => e.type === 'death' && e.people[0] === ref) : undefined
    add(Math.abs(p.memValence[at]!) / 60, x.title, x.about, x.because, death ? [death.id] : [])
  }
  for (let i = 0; i < N_RELATIONS; i++) {
    const at = row * N_RELATIONS + i, other = p.row(p.relId[at]!), kind = RELATION_KINDS[p.relKind[at]!]!
    if (other >= 0 && p.relAffinity[at]! > 30 && (kind === 'friend' || kind === 'mentor' || kind === 'lover')) add(0.5, `Portrait of ${p.fullName(other)}`, `about ${p.fullName(other)}`, `was the ${kind === 'mentor' ? 'pupil' : kind} of ${p.fullName(other)}`)
  }
  const leader = p.row(w.civs.get(s.civId)?.leaderId ?? 0)
  if (leader >= 0 && leader !== row) add(1.5 * c.axes[AXIS.hierarchy]!, `${p.fullName(leader)} Presiding`, `honouring ${p.fullName(leader)}`, `lived under the rule of ${p.fullName(leader)}`)
  if (m.deity) add(1.5 * c.axes[AXIS.spirituality]!, `The Face of ${m.deity}`, `honouring ${m.deity}`, `lives in ${s.name}, where people honour ${m.deity}`)
  const nature = 1.2 * c.axes[AXIS.nature_reverence]!
  for (const animal of [...m.game, ...m.herds, ...m.fish]) add(nature, `The ${titled(animal)}`, `of ${a(animal)}`, `lives in ${s.name}, which eats ${animal} meat`)
  for (const f of w.planet.features) if (f.name && kmBetween(w, f.cell, s.cell) < 150) add(nature, `${f.name} Seen from ${s.name}`, `showing ${f.name}`, `lives ${Math.round(kmBetween(w, f.cell, s.cell))} km from ${f.name}`)
  const work = (name: string, share: number): string => `lives in ${s.name}, where ${name} is ${Math.round(share * 100)} percent of the work`
  if (m.crops[0]) add(2 * m.life.farm, `Bringing in the ${upper(m.crops[0])}`, 'about the harvest', work('farming', m.life.farm))
  if (m.game[0]) add(2 * m.life.hunt, `The Hunters of ${s.name}`, 'about a hunt', work('hunting', m.life.hunt))
  if (m.fish[0]) add(2 * m.life.fish, `The Fishers of ${s.name}`, 'about a day of fishing', work('fishing', m.life.fish))
  if (m.herds[0]) add(2 * m.life.herd, `The Herds of ${s.name}`, 'about a year with the animals', work('herding', m.life.herd))
  add(m.life.forage, `Gathering Near ${s.name}`, `about the search for ${m.gathered}`, work('gathering', m.life.forage))
  return options.length ? options[rng.weighted(options.map(([k]) => k))]![1] : undefined
}

// ───────── art
interface Form { form: string; did: string; how: string; can(m: Means): boolean }
/** Oldest to newest; the newest four a town can manage are the ones that draw attention. */
const FORMS: readonly Form[] = [
  { form: 'carving', did: 'carved', how: 'from a single piece of wood', can: (m) => m.has('stone_tools') && m.wood },
  { form: 'epic', did: 'composed', how: 'spoken from memory at gatherings', can: (m) => !m.has('writing') },
  { form: 'hide painting', did: 'painted', how: 'on stretched hide', can: (m) => m.has('cave_art') && m.hides },
  { form: 'rock painting', did: 'painted', how: 'on a rock face near the settlement', can: (m) => m.has('cave_art') && (m.land.rugged > 0.1 || m.stone) },
  { form: 'song', did: 'composed', how: 'for voices and instruments', can: (m) => m.has('music') },
  { form: 'painted vessel', did: 'made', how: 'in fired clay', can: (m) => m.has('pottery') },
  { form: 'tapestry', did: 'wove', how: 'in dyed thread', can: (m) => m.has('weaving') && m.has('dyeing') },
  { form: 'bronze figure', did: 'cast', how: 'in bronze', can: (m) => m.has('bronze') && (m.owns('copper') || m.owns('tools')) },
  { form: 'stone relief', did: 'carved', how: 'in cut stone', can: (m) => m.has('masonry') && m.stone },
  { form: 'poem', did: 'wrote', how: 'copied by hand', can: (m) => m.has('writing') && !m.has('printing') },
  { form: 'mosaic', did: 'laid', how: 'in coloured glass', can: (m) => m.has('glassmaking') && m.has('masonry') },
  { form: 'play', did: 'wrote', how: 'performed in public', can: (m) => m.has('writing') && m.population >= 300 },
  { form: 'novel', did: 'wrote', how: 'printed and sold', can: (m) => m.has('printing') },
  { form: 'symphony', did: 'composed', how: 'for a full orchestra', can: (m) => m.has('printing') && m.has('mechanics') && m.population >= 400 },
  { form: 'recording', did: 'recorded', how: 'and broadcast', can: (m) => m.has('radio') },
  { form: 'film', did: 'filmed', how: 'for public showing', can: (m) => m.has('optics') && m.has('electricity') && m.has('chemistry') },
  { form: 'interactive work', did: 'made', how: 'to be explored on a screen', can: (m) => m.has('computing') },
]

function keepWork(c: Culture, work: NonNullable<Culture['works']>[number]): void {
  const works = (c.works ??= [])
  works.push(work)
  if (works.length <= MAX_WORKS) return
  let drop = 0
  for (let i = 1; i < works.length - 1; i++) if (works[i]!.merit < works[drop]!.merit) drop = i
  works.splice(drop, 1)
}
const importanceOf = (merit: number): 1 | 2 | 3 => (merit > 0.84 ? 3 : merit > 0.68 ? 2 : 1)
const people = (s: Settlement, rows: number[]): { settlements: number[]; civs: number[]; cell: number; people: number[] } => ({ settlements: [s.id], civs: [s.civId], cell: s.cell, people: rows })

/** Works that outlast their maker are few however many towns there are, so the yearly chance per town falls as towns multiply. */
export function makeArt(ctx: SimContext, c: Culture, s: Settlement, living: number): void {
  const { w } = ctx, p = w.people
  const golden = c.goldenAge && c.goldenAge.endTick < 0 ? 2.5 : 1
  const ease = clamp01(s.foodSecurity) * (0.3 + s.prosperity)
  const chance = rateToChance(0.045 * golden * ease * (0.5 + c.axes[AXIS.craft_pride]!) * (12 / (12 + living)), 1)
  const rng = ctx.rng(`culture:art:${s.id}`)
  if (!rng.chance(chance)) return
  const row = best(ctx.residents(s.id), (r) => {
    const o = p.occupation[r]
    if (!adult(w, r, 16)) return -1
    // Most works come from people whose trade it is; others need rare talent.
    const base = trait(w, r, CREATIVITY) * 0.6 + skill(w, r, CRAFTING) * 0.4
    return o === ARTIST ? base + 60 + rng.range(0, 60) : o === CRAFTER ? base + rng.range(0, 60) : base - 30 + rng.range(0, 40)
  })
  if (row < 0) return
  const dedicated = p.occupation[row] === ARTIST ? 1 : p.occupation[row] === CRAFTER ? 0.55 : 0.35
  if (!rng.chance(dedicated)) return
  const m = meansOf(w, [s], s.cell)
  const forms = FORMS.filter((f) => f.can(m)).slice(-4)
  const f = forms.length ? rng.pick(forms) : { form: 'body painting', did: 'made', how: 'in ochre and ash' }
  const creativity = trait(w, row, CREATIVITY)
  const merit = clamp01(0.55 * (creativity / 255) + 0.25 * (skill(w, row, CRAFTING) / 255) + 0.12 * s.prosperity + (golden > 1 ? 0.08 : 0) + rng.normal(0.06, 0.07))
  const x = subjectOf(ctx, rng, c, s, m, row)
  if (!x) return
  const { title } = x
  const by = p.fullName(row), importance = importanceOf(merit)
  const better = (c.works ?? []).filter((k) => k.form !== 'teaching' && k.merit > merit).length
  const eventId = ctx.emit({
    type: 'art', importance, title: `${by} ${f.did} "${title}"`,
    description: `${by} of ${s.name}, aged ${Math.floor(p.ageYears(row, w.tick))}, ${f.did} "${title}", ${a(f.form)} ${x.about}, ${f.how}.`,
    cause: `${by} ${x.because}. ${golden > 1 ? `${s.name} was in a golden age, with patrons for good work.` : s.foodSecurity > 1.05 ? `${s.name} had food to spare, which left time for the work.` : s.foodSecurity >= 0.95 ? `${s.name} had enough to eat that year.` : `${s.name} was short of food at the time.`}`,
    causes: [...x.causes, ...(golden > 1 ? [c.goldenAge!.eventId] : [])], ...people(s, [p.id[row]!]), data: { culture: c.id, title, form: f.form, creativity, merit: Math.round(merit * 100) },
    consequences: better < 3 ? [`${better === 0 ? 'No' : `Only ${better}`} remembered work${better === 1 ? '' : 's'} of the ${c.name} ${better === 1 ? 'is' : 'are'} rated higher.`] : [],
  })
  p.fame[row] = p.fame[row]! + [0, 0.8, 2.5, 6][importance]!
  p.remember(row, 'mastery', 40 + importance * 15, w.tick, eventId)
  s.folkways![AXIS.craft_pride] = clamp01(s.folkways![AXIS.craft_pride]! + 0.006 * importance)
  keepWork(c, { title, form: f.form, personId: p.id[row]!, by, tick: w.tick, settlementId: s.id, eventId, merit })
}

/** A thinker puts into words the value that current life is pushing hardest on, which speeds that change up. */
export function teach(ctx: SimContext, c: Culture, s: Settlement, target: Float32Array, living: number, why: (axis: number, up: boolean) => { text: string; causes: number[] }): void {
  const { w } = ctx, p = w.people, folk = s.folkways!
  const rng = ctx.rng(`culture:teach:${s.id}`)
  const chance = rateToChance(0.022 * (0.4 + 1.6 * folk[AXIS.learning]!) * clamp01(s.foodSecurity) * (12 / (12 + living)), 1)
  if (!rng.chance(chance)) return
  let axis = 0, gap = 0
  for (let i = 0; i < folk.length; i++) { const d = Math.abs(target[i]! - folk[i]!); if (d > gap) { gap = d; axis = i } }
  if (gap < 0.05) return
  const row = best(ctx.residents(s.id), (r) => {
    const o = p.occupation[r]
    if (!adult(w, r, 28)) return -1
    return trait(w, r, COGNITION) * 0.5 + skill(w, r, SCHOLARSHIP) * 0.5 + (o === SCHOLAR || o === PRIEST ? 60 : o === ELDER || o === RULER ? 35 : 0) + rng.range(0, 50) - 90
  })
  if (row < 0) return
  const up = target[axis]! > folk[axis]!
  const lesson = teaching(axis, up)
  if (c.works?.some((k) => k.form === 'teaching' && k.title === lesson)) return
  const merit = clamp01(0.4 * (trait(w, row, COGNITION) / 255) + 0.35 * (skill(w, row, SCHOLARSHIP) / 255) + 0.8 * gap + rng.normal(0.05, 0.05))
  const importance = importanceOf(merit), by = p.fullName(row), reason = why(axis, up)
  folk[axis] = folk[axis]! + (target[axis]! - folk[axis]!) * 0.25
  const eventId = ctx.emit({
    type: 'philosophy', importance, title: `${by} taught that ${lesson}`,
    description: `${by} of ${s.name}, aged ${Math.floor(p.ageYears(row, w.tick))}, taught that ${lesson}. ${upper(valueName(axis, up))} gained weight in ${s.name}.`,
    cause: reason.text, causes: reason.causes, ...people(s, [p.id[row]!]), data: { culture: c.id, axis: CULTURE_AXES[axis]!, direction: up ? 1 : -1, cognition: trait(w, row, COGNITION), scholarship: skill(w, row, SCHOLARSHIP) },
    consequences: [`People in ${s.name} came to prize ${valueName(axis, up)} more.`],
  })
  p.fame[row] = p.fame[row]! + [0, 1, 3, 7][importance]!
  keepWork(c, { title: lesson, form: 'teaching', personId: p.id[row]!, by, tick: w.tick, settlementId: s.id, eventId, merit })
}

// ───────── feasts and remembrance
const organiser = (ctx: SimContext, s: Settlement, rng: Rng): number => best(ctx.residents(s.id), (r) => {
  const p = ctx.w.people, o = p.occupation[r]
  if (!adult(ctx.w, r, 20)) return -1
  return skill(ctx.w, r, RITUAL) + skill(ctx.w, r, LEADERSHIP) * 0.5 + p.personality[r * N_PERSONALITY + SOCIABILITY]! * 0.5 + (o === PRIEST || o === ARTIST || o === ELDER ? 60 : 0) + (p.flags[r]! & FLAG.leader ? 60 : 0) + rng.range(0, 40)
})
const FEAST_WORK: Record<string, [keyof Means['life'], string]> = { 'Harvest Feast': ['farm', 'Farming'], 'Herd Count': ['herd', 'Herding'], 'First Catch': ['fish', 'Fishing'], 'Long Hunt': ['hunt', 'Hunting'], Gathering: ['forage', 'Gathering'] }
/** Announces a feast that became part of the culture because life changed. */
export function announceFeast(ctx: SimContext, c: Culture, s: Settlement, m: Means, feast: Culture['celebrations'][number]): void {
  const row = organiser(ctx, s, ctx.rng(`culture:feast:${c.id}`))
  if (row < 0) return
  const p = ctx.w.people, by = p.fullName(row), work = FEAST_WORK[feast.name]
  ctx.emit({
    type: 'festival', importance: 1, title: `The ${c.name} began to hold the ${feast.name}`, description: `${by} called ${s.name} together for the first ${feast.name}. ${feast.about}`,
    cause: work ? `${work[1]} is now ${Math.round(m.life[work[0]] * 100)} percent of the work in ${s.name}, and the feast marks its season.` : `Winters in ${s.name} average ${Math.round(m.land.winterC)} degrees C, and people there keep fires through them.`, ...people(s, [p.id[row]!]), key: `culture:feast:${c.id}:${feast.name}`, keyYears: 2000,
    data: { culture: c.id, season: feast.season }, consequences: [`The ${feast.name} is held every ${SEASONS[feast.season]!}.`],
  })
  p.fame[row] = p.fame[row]! + 0.3
}

/** Turns a disaster, a victory or the death of a famous member into a yearly day of remembrance. */
export function rememberEvents(ctx: SimContext, c: Culture, homes: readonly Settlement[], cultures: number): void {
  const { w } = ctx
  const rng = ctx.rng(`culture:memory:${c.id}`)
  if (!homes.length || !rng.chance(rateToChance(0.14 * (0.4 + c.axes[AXIS.spirituality]!) * (6 / (6 + cultures)), 1))) return
  const known = new Set(c.celebrations.map((f) => f.eventId ?? 0))
  const ids = homes.map((s) => s.id), named = new Set(c.celebrations.map((f) => f.name))
  const isHero = (e: HistoricalEvent): boolean => e.type === 'death' && e.importance >= 2
  // A people is founded once, and no two days carry the same name.
  const dayOf = (x: HistoricalEvent): string => {
    const plain = isHero(x) ? `Day of ${nameOf(w, x.people[0]!) || x.title.replace(/ died$/, '')}` : THEMES[x.type]!.feast
    return !named.has(plain) ? plain : x.type === 'civ_founded' ? '' : `${plain} of Year ${yearOf(x.tick)}`
  }
  const e = findRecent(w, 30, ids, (x) => !known.has(x.id) && (isHero(x) || (x.importance >= 2 && THEMES[x.type] !== undefined)) && dayOf(x) !== '' && !named.has(dayOf(x)))
  if (!e) return
  const s = homes.find((h) => e.settlements.includes(h.id))!
  const row = organiser(ctx, s, rng)
  if (row < 0) return
  const season = e.tick % 4, year = yearOf(e.tick), name = dayOf(e)
  const by = w.people.fullName(row)
  const eventId = ctx.emit({
    type: 'festival', importance: 1, title: `The ${c.name} set aside the ${name}`, description: `${by} of ${s.name} asked people to keep the ${name} every ${SEASONS[season]!}, in memory of year ${year}: ${e.title}.`,
    cause: `People in ${s.name} still remembered year ${year}, when this happened: ${e.title}.`, causes: [e.id], ...people(s, [w.people.id[row]!]), data: { culture: c.id, season, remembers: e.id }, key: `culture:memory:${c.id}:${e.id}`, keyYears: 2000,
    consequences: [`The ${name} is kept every ${SEASONS[season]!} wherever the ${c.name} live.`],
  })
  ctx.consequence(e.id, `The ${c.name} keep the ${name} in memory of it.`)
  w.people.fame[row] = w.people.fame[row]! + 0.5
  for (const r of ctx.residents(s.id).slice(0, 40)) w.people.remember(r, 'festival', 25, w.tick, eventId)
  c.celebrations.push({ name, season, about: `Kept in memory of year ${year}: ${e.title}.`, eventId: e.id })
  const remembered = c.celebrations.filter((f) => f.eventId)
  if (remembered.length > MAX_REMEMBERED) c.celebrations.splice(c.celebrations.indexOf(remembered[0]!), 1)
}

// ───────── golden ages
const MAKERS: readonly number[] = [ARTIST, SCHOLAR, CRAFTER]
/** Begins when a people is better off than its neighbours, has stored food, and several makers with recent work; ends with want or war. */
export function goldenAge(ctx: SimContext, c: Culture, homes: readonly Settlement[], worldProsperity: number): void {
  const { w } = ctx
  const s = homes[0]
  if (!s) return
  let pop = 0, wealth = 0, food = 0
  for (const h of homes) { pop += h.population; wealth += h.prosperity * h.population; food += h.foodSecurity * h.population }
  if (pop === 0) return
  wealth /= pop; food /= pop
  const g = c.goldenAge
  if (g && g.endTick < 0) {
    const hard = food < 0.9, poor = wealth < Math.max(0.35, worldProsperity * 0.95), siege = s.besiegedBy > 0 || s.occupierId > 0
    const silent = w.tick - g.sinceTick > 160 && !(c.works ?? []).some((x) => x.tick > w.tick - 160)
    if (!(hard || poor || siege || silent)) return
    g.endTick = w.tick
    const years = yearOf(w.tick - g.sinceTick), made = (c.works ?? []).filter((x) => x.tick >= g.sinceTick).length
    ctx.emit({
      type: 'culture_shift', importance: 2, title: `The golden age of ${s.name} ended after ${years} years`, description: `${made} remembered works were made among the ${c.name} between year ${yearOf(g.sinceTick)} and year ${ctx.year}.`,
      cause: siege ? `${s.name} was under enemy control or siege.` : hard ? `Food fell to ${Math.round(food * 100)} percent of what people needed.` : poor ? `Prosperity among the ${c.name} fell to ${Math.round(wealth * 100)} of 100, no better than their neighbours.` : `No work from ${s.name} or its neighbours had been remembered for 40 years.`,
      causes: [g.eventId, ctx.signals.hardship.get(s.id) ?? 0], ...people(s, []), data: { culture: c.id, works: made },
    })
    return
  }
  if (pop < 120 || (g && w.tick - g.endTick < 600) || food < 1.1 || wealth < Math.max(0.5, worldProsperity * 1.12) || s.besiegedBy > 0) return
  const recent = (c.works ?? []).filter((x) => x.tick > w.tick - 160)
  if (recent.length < 2) return
  const makers = ctx.residents(s.id).filter((r) => MAKERS.includes(w.people.occupation[r]!) && trait(w, r, CREATIVITY) > 140)
  if (makers.length < 3 || !ctx.rng(`culture:golden:${c.id}`).chance(0.12)) return
  const who = makers.sort((a, b) => trait(w, b, CREATIVITY) - trait(w, a, CREATIVITY) || a - b).slice(0, 4)
  const eventId = ctx.emit({
    type: 'culture_shift', importance: 3, title: `A golden age began in ${s.name}`, description: `${makers.length} gifted makers and scholars were working in ${s.name} at once, among them ${who.slice(0, 2).map((r) => w.people.fullName(r)).join(' and ')}, and ${recent.length} remembered works came from the ${c.name} within 40 years.`,
    cause: `The ${c.name} had ${Math.round((food - 1) * 100)} percent more food than they needed and stood at ${Math.round(wealth * 100)} of 100 in prosperity, against ${Math.round(worldProsperity * 100)} for the world.`,
    causes: recent.map((x) => x.eventId), ...people(s, who.map((r) => w.people.id[r]!)), data: { culture: c.id, makers: makers.length },
    consequences: [`Works were made more than twice as often among the ${c.name}, and craft and learning gained respect.`],
  })
  c.goldenAge = { sinceTick: w.tick, endTick: -1, eventId, settlementId: s.id }
}
