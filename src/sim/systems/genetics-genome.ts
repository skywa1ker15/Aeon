/** From genes to bodies: the locus map, founders, meiosis, expression, inherited illness, kinship and what the traits are good for. */
import {
  GENOME_BYTES, GOODS, LOCI, N_PERSONALITY, N_TRAITS, PERSONALITY, TRAITS,
} from '../constants.ts'
import type { PersonalityTrait, Trait } from '../constants.ts'
import { clamp, clamp01, lerp, smoothstep } from '../core/dmath.ts'
import { altitude } from '../core/geo.ts'
import type { PeopleStore } from '../core/people.ts'
import { Rng } from '../core/rng.ts'
import type { Settlement, World } from '../types.ts'

// ───────── locus map: the same biology in every world
/** Loci sit on 8 chromosomes of 8; neighbours are inherited together unless a crossover falls between them. */
export const CHROMOSOME = 8
/** Major loci have two alleles, told apart at 128. Dark eyes and milk digestion are dominant; curl is additive. */
const EYE = 5, HAIR = 19, DAIRY = 42
/** An allele below this byte at a health locus is a broken gene. One copy is silent, two cause the illness. */
const BROKEN = 24
/** `loss` = share of normal health and vigour lost by a person with two broken copies. */
export const HEREDITARY_CONDITIONS = [
  { locus: 2, name: 'failing lungs', loss: 0.9 }, { locus: 11, name: 'sickle blood', loss: 0.75 }, { locus: 16, name: 'wasting muscles', loss: 0.8 },
  { locus: 23, name: 'bleeding sickness', loss: 0.6 }, { locus: 28, name: 'brittle bones', loss: 0.5 }, { locus: 37, name: 'seizures', loss: 0.45 },
  { locus: 46, name: 'weak heart', loss: 0.6 }, { locus: 51, name: 'deafness', loss: 0.2 }, { locus: 55, name: 'night blindness', loss: 0.2 },
  { locus: 60, name: 'albinism', loss: 0.25 },
] as const
/** One broken copy here protects against infection, which keeps the illness in the population. */
const SICKLE = 11

const POLYGENIC = 0, MAJOR = 1, HEALTH = 2
const LOCUS_KIND = new Uint8Array(LOCI)
for (const l of [EYE, HAIR, DAIRY]) LOCUS_KIND[l] = MAJOR
for (const c of HEREDITARY_CONDITIONS) LOCUS_KIND[c.locus] = HEALTH

const T = Object.fromEntries(TRAITS.map((t, i) => [t, i])) as Record<Trait, number>
/** Outputs of the gene map: the traits, then the personality dimensions. */
const N_OUTPUTS = N_TRAITS + N_PERSONALITY
/** Share of the variation between people that is inherited, for traits without a major locus. */
const HERITABILITY: Record<Exclude<Trait, 'eye_color' | 'hair_form' | 'dairy_digestion'>, number> = {
  height: 0.8, build: 0.6, strength: 0.5, endurance: 0.5, skin_tone: 0.95, hair_color: 0.9, face_shape: 0.8, nose_shape: 0.8,
  cold_adapt: 0.6, heat_adapt: 0.6, altitude_adapt: 0.6, immunity: 0.45, metabolism: 0.5, fertility: 0.3, longevity: 0.25, cognition: 0.5, creativity: 0.4,
}
const PERSONALITY_HERITABILITY = 0.45
const TRAIT_SD = 28, PERSONALITY_SD = 36
/** Spread of allele values inside a founder group, and between groups for ordinary and for visible traits. */
const ALLELE_SD = 26, GROUP_SD = 11, VISIBLE_GROUP_SD = 20
const VISIBLE: readonly Trait[] = ['skin_tone', 'hair_color', 'face_shape', 'nose_shape', 'height']
const LOCI_PER_OUTPUT = 6

/** Sparse weights: output k reads the loci in [start[k], start[k + 1]). Built once from a constant seed. */
const MAP = (() => {
  const rng = new Rng(0x47454e45)
  const poly = rng.shuffle(Array.from({ length: LOCI }, (_, l) => l).filter((l) => LOCUS_KIND[l] === POLYGENIC))
  const start = new Uint16Array(N_OUTPUTS + 1), locus: number[] = [], weight: number[] = []
  const noise = new Float32Array(N_OUTPUTS), groupSd = new Float32Array(LOCI).fill(GROUP_SD)
  const names: readonly (Trait | PersonalityTrait)[] = [...TRAITS, ...PERSONALITY]
  names.forEach((name, k) => {
    const major = k === T.eye_color || k === T.hair_form || k === T.dairy_digestion
    const h2 = k >= N_TRAITS ? PERSONALITY_HERITABILITY : HERITABILITY[name as keyof typeof HERITABILITY]
    const sd = k >= N_TRAITS ? PERSONALITY_SD : TRAIT_SD
    const geneSd = major ? 9 : sd * Math.sqrt(h2)
    noise[k] = major ? 5 : sd * Math.sqrt(1 - h2)
    // Each output leads one or two loci of its own and shares the others (pleiotropy).
    const chosen = [poly[k]!]
    if (k + N_OUTPUTS < poly.length) chosen.push(poly[k + N_OUTPUTS]!)
    while (chosen.length < LOCI_PER_OUTPUT) { const l = rng.pick(poly); if (!chosen.includes(l)) chosen.push(l) }
    const raw = chosen.map((_, i) => rng.range(0.7, 1.3) / (1 + 0.45 * i) * (rng.chance(0.5) ? 1 : -1))
    // The eye colour gene also darkens hair and skin a little.
    if (name === 'hair_color' || name === 'skin_tone') { chosen.push(EYE); raw.push(name === 'hair_color' ? 0.3 : 0.2) }
    const norm = Math.sqrt(raw.reduce((s, x) => s + x * x, 0))
    const spread = Math.sqrt(ALLELE_SD * ALLELE_SD + GROUP_SD * GROUP_SD) / Math.SQRT2
    chosen.forEach((l, i) => { locus.push(l); weight.push((raw[i]! / norm) * (geneSd / spread) / 2) })
    if ((VISIBLE as readonly string[]).includes(name)) for (const l of chosen.slice(0, 3)) groupSd[l] = VISIBLE_GROUP_SD
    start[k + 1] = locus.length
  })
  return { start, locus: Uint8Array.from(locus), weight: Float32Array.from(weight), noise, groupSd }
})()

const byte = (x: number): number => clamp(Math.round(x), 0, 255)

// ───────── founders
/**
 * Allele profile of a founder population, one byte per locus: the mean allele value at polygenic loci, the
 * frequency (0..255 = 0..1) of the dark, curled or milk-digesting allele at major loci, and the frequency of
 * broken genes (0..255 = 0..8 percent) at health loci. Pass `parent` for a group that branched off another.
 */
export function founderProfile(rng: Rng, parent?: Uint8Array): Uint8Array {
  const out = new Uint8Array(LOCI)
  for (let l = 0; l < LOCI; l++) {
    const kind = LOCUS_KIND[l]
    if (parent) out[l] = byte(rng.normal(parent[l], kind === POLYGENIC ? GROUP_SD / 2 : 12))
    else if (kind === POLYGENIC) out[l] = clamp(byte(rng.normal(128, MAP.groupSd[l])), 40, 215)
    else if (kind === HEALTH) out[l] = rng.int(0, 255)
    else out[l] = l === DAIRY ? rng.int(0, 20) : byte(rng.normal(115, 55))
  }
  return out
}

/** Where a people has lived for thousands of years: latitude in radians, normal temperatures in C, metres above the sea. */
export interface Homeland { latitude: number; mean: number; winter: number; altitude: number }
export const homelandOf = (w: World, cell: number): Homeland => {
  const p = w.planet, mean = p.tempMean[cell]! / 100
  return { latitude: p.grid.lat[cell]!, mean, winter: mean - Math.abs(p.tempSwing[cell]!) / 100, altitude: altitude(p, cell) }
}
/** 1 under the tropical sun .. 0 where winters are dark. */
const sunlight = (latitude: number): number => 1 - smoothstep(0.17, 1.05, Math.abs(latitude))
/** Skin tone that suits a latitude: dark enough against the sun, light enough to make vitamin D. */
export const suitedSkin = (latitude: number): number => 50 + 165 * sunlight(latitude)

/**
 * What a homeland has made of a people before history begins. Skin, hair, eyes, build and tolerance of cold, heat and thin
 * air move by `share` (0..1) toward what suits the place. The allele means change as little as possible and every trait the
 * climate has no say in, the mind above all, keeps the value it had.
 */
export function adaptProfile(rng: Rng, profile: Uint8Array, home: Homeland, share: number): Uint8Array {
  const out = profile.slice(), at = Float64Array.from(profile)
  const sun = sunlight(home.latitude), cold = 1 - smoothstep(-12, 10, home.winter), heat = smoothstep(16, 29, home.mean)
  const frequency = (l: number, wanted: number): void => { out[l] = byte(lerp(profile[l]!, 255 * wanted, share)) }
  frequency(EYE, lerp(profile[EYE]! / 255, 0.97, sun))
  frequency(HAIR, lerp(profile[HAIR]! / 255, 0.9, sun * heat))
  at[EYE] = 64 + (128 * out[EYE]!) / 255
  const value = (k: number): number => { let v = 128; for (let i = MAP.start[k]!; i < MAP.start[k + 1]!; i++) v += 2 * MAP.weight[i]! * (at[MAP.locus[i]!]! - 128); return v }
  const goal = Float64Array.from({ length: N_OUTPUTS }, (_, k) => value(k))
  const toward = (trait: Trait, wanted: number): void => { goal[T[trait]] = lerp(goal[T[trait]]!, wanted, share) }
  toward('skin_tone', suitedSkin(home.latitude))
  // Without a strong sun nothing keeps hair dark, and some peoples lose the colour.
  toward('hair_color', lerp(goal[T.hair_color]! - 60 * rng.next(), 195, sun))
  toward('cold_adapt', 128 + 45 * cold - 10 * heat)
  toward('heat_adapt', 128 + 45 * heat - 10 * cold)
  toward('altitude_adapt', 128 + 50 * smoothstep(1500, 4000, home.altitude))
  toward('build', 128 + 18 * cold - 14 * heat)
  toward('nose_shape', 128 + 32 * heat - 20 * cold)
  // Repeated projection onto one trait after another settles on the nearest allele means that meet all goals.
  for (let sweep = 0; sweep < 60; sweep++) for (let k = 0; k < N_OUTPUTS; k++) {
    let norm = 0
    for (let i = MAP.start[k]!; i < MAP.start[k + 1]!; i++) if (MAP.locus[i] !== EYE) norm += 4 * MAP.weight[i]! * MAP.weight[i]!
    const step = (goal[k]! - value(k)) / norm
    for (let i = MAP.start[k]!; i < MAP.start[k + 1]!; i++) { const l = MAP.locus[i]!; if (l !== EYE) at[l] = clamp(at[l]! + 2 * MAP.weight[i]! * step, 25, 230) }
  }
  for (let l = 0; l < LOCI; l++) if (LOCUS_KIND[l] === POLYGENIC) out[l] = byte(at[l]!)
  return out
}

const BROKEN_FREQUENCY = 0.08
/** Draws a diploid genome from a profile: both alleles independently, so genotypes are in Hardy-Weinberg proportions. */
export function founderGenome(rng: Rng, profile: Uint8Array): Uint8Array {
  const out = new Uint8Array(GENOME_BYTES)
  for (let i = 0; i < GENOME_BYTES; i++) {
    const l = i % LOCI
    const f = profile[l]!
    if (LOCUS_KIND[l] === POLYGENIC) out[i] = byte(rng.normal(f, ALLELE_SD))
    else if (LOCUS_KIND[l] === MAJOR) out[i] = byte(rng.normal(rng.chance(f / 255) ? 192 : 64, 14))
    else out[i] = rng.chance((f / 255) * BROKEN_FREQUENCY) ? rng.int(0, BROKEN - 1) : Math.max(BROKEN + 8, byte(rng.normal(140, ALLELE_SD)))
  }
  return out
}

// ───────── inheritance
/** Mutations per locus and gamete at rate 1. */
const MUTATION = 0.0035

/** Changes one allele in place: usually a small step, rarely a large one. */
function mutate(rng: Rng, allele: number, locus: number): number {
  const kind = LOCUS_KIND[locus]
  const large = rng.chance(0.05)
  const step = rng.normal(0, large ? 60 : 14)
  if (kind === POLYGENIC) return byte(allele + step)
  if (kind === MAJOR) {
    // The mirror image is the other allele; small steps stay inside the same one.
    if (large) return 255 - allele
    return allele < 128 ? clamp(byte(allele + step), 0, 127) : clamp(byte(allele + step), 128, 255)
  }
  if (allele < BROKEN) return allele
  return large ? rng.int(0, BROKEN - 1) : Math.max(BROKEN + 8, byte(allele + step))
}

/** Meiosis in one parent: each chromosome starts on a random strand and switches at up to two crossovers. */
function gamete(rng: Rng, parent: Uint8Array, out: Uint8Array, at: number, rate: number): void {
  for (let c = 0; c < LOCI; c += CHROMOSOME) {
    const bits = rng.u32()
    let strand = (bits & 1) * LOCI
    const first = (bits >>> 1) & 7
    const second = ((bits >>> 4) & 3) === 0 ? (bits >>> 6) & 7 : -1
    for (let i = 0; i < CHROMOSOME; i++) {
      if (i === first) strand = LOCI - strand
      if (i === second) strand = LOCI - strand
      out[at + c + i] = parent[strand + c + i]!
    }
  }
  for (let n = rng.poisson(LOCI * MUTATION * rate); n > 0; n--) {
    const l = rng.int(0, LOCI - 1)
    out[at + l] = mutate(rng, out[at + l]!, l)
  }
}

/**
 * Meiosis with crossover, independent assortment and mutation from two parents (living rows, or genome copies).
 * `mutationRate` multiplies the natural rate: pass config.rates.mutation. `out` avoids an allocation; it must not overlap a parent.
 */
export function conceive(rng: Rng, mother: Uint8Array, father: Uint8Array, mutationRate: number, out: Uint8Array = new Uint8Array(GENOME_BYTES)): Uint8Array {
  gamete(rng, mother, out, 0, mutationRate)
  gamete(rng, father, out, LOCI, mutationRate)
  return out
}

/** New branch of a maternal or paternal line per birth at mutation rate 1. */
const LINE_MUTATION = 0.006
/** Lineage tag for a child: the parent's, or by rare mutation a new one. Parent line 0 always starts a new line. */
export function nextLineage(w: World, parentLine: number, rng: Rng): number {
  if (parentLine > 0 && !rng.chance(LINE_MUTATION * w.config.rates.mutation)) return parentLine
  return w.genetics.nextLine++
}

// ───────── expression
/** Inherited value of every trait and personality dimension (no upbringing, sex or luck), written to `out[0..29]`. */
export function geneticValues(genome: Uint8Array, offset: number, out: Float32Array): void {
  for (let k = 0; k < N_OUTPUTS; k++) {
    let v = 128
    for (let i = MAP.start[k]!; i < MAP.start[k + 1]!; i++) {
      const l = offset + MAP.locus[i]!
      v += MAP.weight[i]! * (genome[l]! + genome[l + LOCI]! - 256)
    }
    out[k] = v
  }
  const copies = (l: number): number => (genome[offset + l]! >> 7) + (genome[offset + l + LOCI]! >> 7)
  out[T.eye_color]! += copies(EYE) > 0 ? 30 : -70
  out[T.hair_form]! += (copies(HAIR) - 1) * 55
  out[T.dairy_digestion]! += copies(DAIRY) > 0 ? 75 : -85
}

/** Pull that human bodies are made for, m/s2. */
export const HOME_GRAVITY = 9.81
/** 0 = well fed, 1 = starving; how hard this season is on growing bodies here. */
export const deprivation = (s: Settlement | undefined): number =>
  s ? Math.max(clamp01((0.9 - s.foodSecurity) / 0.7), Math.min(0.6, s.hungerSeasons / 10)) : 0

/** Half the average difference between men and women. */
const SEX_HEIGHT = 23, SEX_STRENGTH = 22
/** Height lost by a child carried and born in complete famine. */
const FAMINE_BIRTH_HEIGHT = 12

/** Height gained and strength lost by a child that grows up almost weightless, and height lost per doubling of the pull people evolved under. */
const LIGHT_HEIGHT = 22, LIGHT_STRENGTH = 45, HEAVY_HEIGHT = 14

/** Fills traits and genetic personality for a row from its genome, sex, birthplace and chance. Set those columns first. */
export function express(w: World, row: number, rng: Rng): void {
  const p = w.people
  const v = new Float32Array(N_OUTPUTS)
  geneticValues(p.genome, row * GENOME_BYTES, v)
  const sign = p.sex[row] === 1 ? 1 : -1
  v[T.height]! += sign * SEX_HEIGHT - FAMINE_BIRTH_HEIGHT * deprivation(w.settlements.get(p.settlement[row]!))
  v[T.strength]! += sign * SEX_STRENGTH
  // Bones and muscles grow to the load they carry.
  const pull = w.rules.gravity / HOME_GRAVITY - 1
  if (pull < 0) { v[T.height]! -= LIGHT_HEIGHT * pull; v[T.strength]! += LIGHT_STRENGTH * pull } else if (pull > 0) v[T.height]! -= HEAVY_HEIGHT * Math.min(2, pull)
  for (let k = 0; k < N_TRAITS; k++) p.traits[row * N_TRAITS + k] = byte(v[k]! + rng.normal(0, MAP.noise[k]))
  for (let k = 0; k < N_PERSONALITY; k++) p.personality[row * N_PERSONALITY + k] = byte(v[N_TRAITS + k]! + rng.normal(0, MAP.noise[N_TRAITS + k]))
}

// ───────── inherited illness and kinship
const isBroken = (genome: Uint8Array, locus: number): boolean => genome[locus]! < BROKEN && genome[locus + LOCI]! < BROKEN

/** 0 = no inherited illness .. 1 = cannot live. Only two broken copies of the same gene count, so children of relatives are at higher risk. */
export function hereditaryRisk(genome: Uint8Array): number {
  let vigour = 1
  for (const c of HEREDITARY_CONDITIONS) if (isBroken(genome, c.locus)) vigour *= 1 - c.loss
  return 1 - vigour
}
/** Names of the inherited illnesses a genome causes. */
export const hereditaryConditions = (genome: Uint8Array): string[] => HEREDITARY_CONDITIONS.filter((c) => isBroken(genome, c.locus)).map((c) => c.name)

function relatedness(p: PeopleStore, a: number, b: number, depth: number): number {
  if (a === 0 || b === 0) return 0
  if (a === b) return 0.5
  if (depth === 0) return 0
  let young = p.row(a), old = p.row(b), other = b
  if (young < 0 || (old >= 0 && p.bornTick[old]! > p.bornTick[young]!)) { young = old; other = a }
  if (young < 0) return 0
  return 0.5 * (relatedness(p, p.mother[young]!, other, depth - 1) + relatedness(p, p.father[young]!, other, depth - 1))
}
/** Coefficient of kinship through known parents and grandparents: siblings and parent-child 0.25, half siblings and aunt-nephew 0.125, first cousins 0.0625. */
export const kinship = (w: World, rowA: number, rowB: number): number => relatedness(w.people, w.people.id[rowA]!, w.people.id[rowB]!, 4)
/** Parent and child, siblings, half siblings, grandparents, aunts and uncles. First cousins are not included. */
export const areCloseKin = (w: World, rowA: number, rowB: number): boolean => kinship(w, rowA, rowB) >= 0.125

// ───────── what the traits are good for. Each is 0.6..1.4, 1 = average; divide a risk by it.
const LIVESTOCK = GOODS.indexOf('livestock')
/** Trait as -1..1 around the founder average. */
const z = (w: World, row: number, trait: number): number => (w.people.traits[row * N_TRAITS + trait]! - 128) / 127
const tolerance = (x: number): number => clamp(1 + x, 0.6, 1.4)

/**
 * How heavily a lasting strain (a hard winter, damp heat, lean fare, thin air) weighs on a body that bears it this well: about 1 averaged over an
 * ordinary people, half of that for those made for it and several times as much for those who are not. This steep rise is what lets harsh country select.
 */
export const burden = (tolerance: number): number => 0.85 / (tolerance * tolerance * tolerance)
/** Cold-adapted, stocky bodies that burn food fast lose less heat. */
export const coldTolerance = (w: World, row: number): number =>
  tolerance(0.75 * z(w, row, T.cold_adapt) + 0.25 * z(w, row, T.build) + 0.15 * z(w, row, T.metabolism))
/** Heat-adapted, slender bodies shed heat; dark skin guards against the sun. */
export const heatTolerance = (w: World, row: number): number =>
  tolerance(0.75 * z(w, row, T.heat_adapt) - 0.25 * z(w, row, T.build) + 0.15 * z(w, row, T.skin_tone))
/** Blood and lungs for thin air. */
export const altitudeTolerance = (w: World, row: number): number =>
  tolerance(0.8 * z(w, row, T.altitude_adapt) + 0.2 * z(w, row, T.endurance))
/** Short, strong bodies carry a heavy pull best. */
export const gravityTolerance = (w: World, row: number): number =>
  tolerance(0.5 * z(w, row, T.strength) - 0.5 * z(w, row, T.height))
/** 0..1 how badly a skin tone fits the sun of a place: burns and lost folate when too light, weak bones when too dark. */
export const sunMismatch = (w: World, row: number, suited: number): number =>
  clamp01((Math.abs(w.people.traits[row * N_TRAITS + T.skin_tone]! - suited) - 30) / 130)
/** Immune strength, plus the protection that a single sickle gene gives. */
export const infectionResistance = (w: World, row: number): number => {
  const at = row * GENOME_BYTES + SICKLE
  const carrier = w.people.genome[at]! < BROKEN !== w.people.genome[at + LOCI]! < BROKEN
  return tolerance(0.85 * z(w, row, T.immunity) + (carrier ? 0.12 : 0))
}
/** 0..1 how much of the milk drunk past infancy feeds this person: nothing without a working copy of the gene. */
export const milkUse = (w: World, row: number): number => clamp01((w.people.traits[row * N_TRAITS + T.dairy_digestion]! - 128) / 60)
/** Slow metabolism, small stature, little muscle and body reserves help in hunger. Where herds are kept, so does digesting milk. */
export const famineResistance = (w: World, row: number): number => {
  const s = w.settlements.get(w.people.settlement[row]!)
  const milk = s && s.population > 0 ? 0.2 * Math.min(1, s.stock[LIVESTOCK]! / s.population) : 0
  return tolerance(-0.6 * z(w, row, T.metabolism) - 0.3 * z(w, row, T.height) - 0.15 * z(w, row, T.strength) + 0.25 * z(w, row, T.build) + milk * z(w, row, T.dairy_digestion))
}
