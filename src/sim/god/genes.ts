/** Rewrites genomes so that an inherited trait moves by a chosen amount and is passed on to children. */
import { GENOME_BYTES, LOCI, N_PERSONALITY, N_TRAITS, TRAITS } from '../constants.ts'
import { clamp } from '../core/dmath.ts'
import { geneticValues } from '../systems/genetics-genome.ts'
import type { Act } from './power.ts'

const N_OUTPUTS = N_TRAITS + N_PERSONALITY
/** Alleles on either side of the switch point of genes with two forms. */
const LOW = 64, HIGH = 192

interface Levers {
  /** Change of the trait per unit of one allele, most specific genes first, so that other traits move as little as possible. */
  loci: { locus: number; perUnit: number }[]
  /** Genes that decide the trait by which of two forms they have. */
  switches: number[]
}
/** Pure function of the gene map, which is the same in every world. */
const cache = new Map<number, Levers>()

/** Finds out what each gene does by changing one at a time in a neutral genome. */
function leversOf(trait: number): Levers {
  const known = cache.get(trait)
  if (known) return known
  const genome = new Uint8Array(GENOME_BYTES).fill(LOW)
  const base = new Float32Array(N_OUTPUTS), now = new Float32Array(N_OUTPUTS)
  geneticValues(genome, 0, base)
  const loci: { locus: number; perUnit: number; own: number }[] = [], switches: number[] = []
  for (let l = 0; l < LOCI; l++) {
    genome[l] = LOW + 20
    geneticValues(genome, 0, now)
    const slopes = Array.from(now, (v, k) => (v - base[k]!) / 20)
    genome[l] = genome[l + LOCI] = HIGH
    geneticValues(genome, 0, now)
    genome[l] = genome[l + LOCI] = LOW
    const jumps = slopes.map((slope, k) => Math.abs(now[k]! - base[k]! - 2 * (HIGH - LOW) * slope) > 1)
    if (jumps[trait]) switches.push(l)
    if (jumps.some(Boolean) || Math.abs(slopes[trait]!) < 1e-4) continue
    loci.push({ locus: l, perUnit: slopes[trait]!, own: Math.abs(slopes[trait]!) / slopes.reduce((sum, x) => sum + Math.abs(x), 0) })
  }
  loci.sort((x, y) => y.own - x.own || x.locus - y.locus)
  const levers = { loci, switches }
  cache.set(trait, levers)
  return levers
}

/** Changes one genome in place so that the trait moves by about `wanted`. */
function rewrite(genome: Uint8Array, trait: number, wanted: number): void {
  const values = new Float32Array(N_OUTPUTS)
  const read = (): number => { geneticValues(genome, 0, values); return values[trait]! }
  const { loci, switches } = leversOf(trait)
  const goal = read() + wanted
  for (const l of switches) {
    const kept: [number, number] = [genome[l]!, genome[l + LOCI]!]
    let best = kept, miss = Math.abs(goal - read())
    for (const pair of [[LOW, LOW], [HIGH, LOW], [HIGH, HIGH]] as [number, number][]) {
      genome[l] = pair[0]
      genome[l + LOCI] = pair[1]
      const d = Math.abs(goal - read())
      if (d < miss - 1) { miss = d; best = pair }
    }
    genome[l] = best[0]
    genome[l + LOCI] = best[1]
  }
  let left = goal - read()
  for (const { locus, perUnit } of loci) {
    // Half of the change on each copy, then whatever the first copy could not take.
    for (const [at, share] of [[locus, 0.5], [locus + LOCI, 1], [locus, 1]] as const) {
      const old = genome[at]!
      genome[at] = clamp(Math.round(old + (left * share) / perUnit), 0, 255)
      left -= (genome[at]! - old) * perUnit
    }
    if (Math.abs(left) < 0.5) return
  }
}

/**
 * Moves a trait of some people by a step, or to a value, through their genes. Their own bodies change by what the
 * genes changed; upbringing and luck stay. Returns the average of the visible trait before and after.
 */
export function shiftTrait(a: Act, rows: readonly number[], traitName: string, relative: boolean, value: number): { before: number; after: number } {
  const p = a.w.people, trait = (TRAITS as readonly string[]).indexOf(traitName)
  const old = new Float32Array(N_OUTPUTS), now = new Float32Array(N_OUTPUTS)
  let before = 0, after = 0
  for (const row of rows) {
    const visible = p.traits[row * N_TRAITS + trait]!
    const genome = p.genome.subarray(row * GENOME_BYTES, (row + 1) * GENOME_BYTES)
    geneticValues(genome, 0, old)
    rewrite(genome, trait, relative ? value : value - visible)
    geneticValues(genome, 0, now)
    for (let k = 0; k < N_TRAITS; k++) p.traits[row * N_TRAITS + k] = clamp(Math.round(p.traits[row * N_TRAITS + k]! + now[k]! - old[k]!), 0, 255)
    before += visible
    after += p.traits[row * N_TRAITS + trait]!
  }
  return { before: before / rows.length, after: after / rows.length }
}
