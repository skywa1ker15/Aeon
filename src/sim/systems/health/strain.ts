/** Diseases as agents: rolled parameters, names, daughter strains and slow adaptation to human hosts. */
import { clamp, pow } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Disease, SimContext, World } from '../../types.ts'

export type Outbreak = NonNullable<Disease['outbreaks']>[number]
export type DiseaseOptions = Partial<Pick<Disease, 'name' | 'transmission' | 'contagion' | 'lethality' | 'duration' | 'immunity' | 'reservoirSpecies' | 'parentId'>>
/** Ways to catch it. `flea` is the rodent-borne branch of `vector`, which does not need a warm marsh. */
export type Route = Disease['transmission'] | 'flea'

export const LIFELONG = 9999
/** Lethality below which selection no longer favours milder strains. */
const MILD = 0.015

interface Form { noun: string; symptoms: string; /** Lasts for years and spreads slowly. */ slow?: boolean }
const FORMS: Record<Route, Form[]> = {
  air: [
    { noun: 'cough', symptoms: 'deep cough, fever and blood in the phlegm' },
    { noun: 'pox', symptoms: 'high fever, then pustules over face and limbs' },
    { noun: 'rash', symptoms: 'fever, red eyes and a spreading red rash' },
    { noun: 'sweating sickness', symptoms: 'sudden chills, drenching sweat and aching limbs' },
    { noun: 'throat', symptoms: 'swollen neck and a grey skin across the throat that chokes the young' },
    { noun: 'wasting', symptoms: 'years of coughing, night sweats and loss of flesh', slow: true },
  ],
  water: [
    { noun: 'flux', symptoms: 'fever, cramps and bloody stools' },
    { noun: 'purge', symptoms: 'violent watery stools, sunken eyes and collapse within days' },
    { noun: 'gut fever', symptoms: 'weeks of fever, belly pain and rose-coloured spots' },
    { noun: 'jaundice', symptoms: 'yellow skin and eyes, nausea and exhaustion' },
  ],
  contact: [
    { noun: 'boil fever', symptoms: 'painful boils, fever and blackened skin' },
    { noun: 'running sore', symptoms: 'weeping sores on mouth, hands and feet' },
    { noun: 'bleeding fever', symptoms: 'fever, vomiting and bleeding from the gums' },
    { noun: 'itch', symptoms: 'burning rash and broken skin that festers' },
    { noun: 'leprosy', symptoms: 'pale numb patches of skin and slow loss of fingers and toes', slow: true },
  ],
  vector: [
    { noun: 'ague', symptoms: 'shaking chills and fever that return every few days' },
    { noun: 'marsh fever', symptoms: 'burning fever, headache and yellowed eyes' },
    { noun: 'sleep', symptoms: 'swollen glands, confusion and a sleep from which many do not wake', slow: true },
    { noun: 'bone fever', symptoms: 'fever with severe pain in joints and back' },
  ],
  flea: [
    { noun: 'swelling', symptoms: 'fever and hard black swellings in groin and armpit' },
    { noun: 'spotted fever', symptoms: 'long fever, delirium and dark spots over the trunk' },
  ],
}
const QUALITIES = ['red', 'grey', 'black', 'white', 'pale', 'burning', 'creeping', 'sudden', 'winter', 'summer', 'dry', 'weeping', 'bitter', 'long', 'quiet', 'blue'] as const

/** Ranges per route: contagion (cases per case and season in a dense susceptible group), immunity in seasons. */
const PROFILE: Record<Route, { contagion: [number, number]; immunity: [number, number]; lifelong: number; deadliest: number }> = {
  air: { contagion: [2.6, 6.5], immunity: [60, 200], lifelong: 0.6, deadliest: 0.32 },
  water: { contagion: [2, 4.6], immunity: [40, 120], lifelong: 0.1, deadliest: 0.26 },
  contact: { contagion: [1.7, 3.8], immunity: [60, 200], lifelong: 0.4, deadliest: 0.36 },
  vector: { contagion: [2, 5], immunity: [32, 100], lifelong: 0.15, deadliest: 0.26 },
  flea: { contagion: [2, 4], immunity: [60, 160], lifelong: 0.2, deadliest: 0.45 },
}

export function routeOf(w: World, d: Disease): Route {
  return d.transmission === 'vector' && w.species.get(d.reservoirSpecies)?.guild === 'small_mammal' ? 'flea' : d.transmission
}
/** "the red flux"; keeps names the owner gave with their own article. */
export const called = (d: Disease): string => (/^the /i.test(d.name) ? d.name : `the ${d.name}`)
export const Called = (d: Disease): string => { const s = called(d); return s[0]!.toUpperCase() + s.slice(1) }
/** Chronic infections burn slowly for years and never make a sudden epidemic. */
export const isSlow = (d: Disease): boolean => d.duration >= 12

/** True when it persists outside people, in animals, water or insects, and can return after years of silence. Strains that arose in people cannot. */
export function hasRefuge(w: World, d: Disease): boolean {
  if (d.parentId) return false
  const animal = w.species.get(d.reservoirSpecies)
  if (animal) return animal.extinctTick < 0
  return d.transmission === 'water' || d.transmission === 'vector'
}

function pickName(w: World, rng: Rng, noun: string, place: string): string {
  const taken = new Set<string>()
  for (const d of w.diseases) taken.add(d.name)
  if (place && rng.chance(0.4) && !taken.has(`${place} ${noun}`)) return `${place} ${noun}`
  const start = rng.int(0, QUALITIES.length - 1)
  for (let i = 0; i < QUALITIES.length; i++) {
    const name = `${QUALITIES[(start + i) % QUALITIES.length]!} ${noun}`
    if (!taken.has(name)) return name
  }
  for (let n = 2; ; n++) {
    const name = place ? `${place} ${noun} of year ${Math.floor(w.tick / 4)}${n > 2 ? ` (${n - 1})` : ''}` : `${noun} ${n}`
    if (!taken.has(name)) return name
  }
}

/** Creates a disease with rolled or given parameters. Nobody is infected until introduceDisease or a natural jump. */
export function createDisease(ctx: SimContext, rng: Rng, opts: DiseaseOptions = {}, place = ''): Disease {
  const { w } = ctx
  const parent = opts.parentId ? w.diseases.get(opts.parentId) : undefined
  const transmission = opts.transmission ?? parent?.transmission ?? rng.pick(['air', 'water', 'contact', 'vector'] as const)
  // A strain adapted to people has left its animal host, except where an insect must carry it.
  const reservoirSpecies = opts.reservoirSpecies ?? (transmission === 'vector' ? parent?.reservoirSpecies : 0) ?? 0
  const route: Route = transmission === 'vector' && w.species.get(reservoirSpecies)?.guild === 'small_mammal' ? 'flea' : transmission
  const kin = parent?.transmission === transmission ? parent : undefined
  const forms = FORMS[route]
  const form = (kin && forms.find((f) => kin.name.endsWith(f.noun))) || (rng.chance(0.85) ? rng.pick(forms.filter((f) => !f.slow)) : rng.pick(forms))
  const prof = PROFILE[route]

  // Most infections are mild; the skewed roll leaves about one in nine that kills more than a tenth of its cases.
  const u = rng.next()
  let lethality = 0.004 * pow(prof.deadliest / 0.004, pow(u, 2.6))
  let contagion = rng.range(...prof.contagion)
  let duration = rng.chance(0.75) ? 1 : 2
  let immunity = rng.chance(prof.lifelong) ? LIFELONG : rng.int(...prof.immunity)
  if (form.slow) {
    // Each patient passes it to one or two others over the whole illness, so it lingers in few people.
    duration = rng.int(12, 32)
    contagion = rng.range(1.1, 1.9) / duration
    lethality = rng.range(0.12, 0.45)
    immunity = rng.int(80, 240)
  }
  if (kin) {
    contagion = Math.min(prof.contagion[1] * 1.15, kin.contagion * rng.range(0.85, 1.25))
    lethality = kin.lethality * rng.range(0.5, 1.7)
    duration = Math.max(1, kin.duration + (kin.duration > 4 ? rng.int(-3, 3) : 0))
    immunity = kin.immunity
  }
  return w.diseases.create((id) => ({
    id, name: opts.name?.trim() || pickName(w, rng, form.noun, place), parentId: parent?.id ?? 0, emergedTick: ctx.tick, extinctTick: -1, reservoirSpecies, transmission,
    contagion: clamp(opts.contagion ?? contagion, 0.02, 20), lethality: clamp(opts.lethality ?? lethality, 0, 1), duration: Math.max(1, Math.round(opts.duration ?? duration)),
    immunity: Math.max(0, Math.round(opts.immunity ?? immunity)), symptoms: kin?.symptoms ?? form.symptoms, cases: 0, totalCases: 0, totalDeaths: 0, eventId: 0, outbreaks: [],
  }))
}

/** One season of selection while it circulates: strains that keep hosts on their feet replace deadlier ones. */
export function adapt(d: Disease, rng: Rng, mutation: number): void {
  if (isSlow(d)) return
  const step = clamp(0.006 * mutation, 0, 0.1)
  if (d.lethality > MILD) d.lethality = clamp(d.lethality - (d.lethality - MILD) * step * rng.range(0, 2), 0, 1)
}
