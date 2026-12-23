/**
 * Disease and bodily care. Infections are carried by individual people (`people.infection`); a settlement
 * without a carrier costs nothing. Each season: spread and course of active infections. Once a year per
 * settlement, in rotation: sanitation, fading immunity, inherited illness, vaccination and new jumps
 * from animals, water and insects.
 */
import { TICKS_PER_YEAR } from '../constants.ts'
import type { Disease, SimContext, System } from '../types.ts'
import { vaccinate, vaccineTargets } from './health/campaigns.ts'
import { sanitationTarget, yearlyBodies } from './health/care.ts'
import { emerge } from './health/emergence.ts'
import { retireDiseases, runOutbreaks } from './health/outbreak.ts'

export { introduceDisease } from './health/emergence.ts'
export { eradicateDisease } from './health/outbreak.ts'
export { createDisease } from './health/strain.ts'

function run(ctx: SimContext): void {
  const living = ctx.settlements(), turn = ctx.tick % TICKS_PER_YEAR
  let targets: Disease[] | undefined
  for (const s of living) {
    if (s.id % TICKS_PER_YEAR !== turn || s.population === 0) continue
    s.sanitation += (sanitationTarget(ctx.w, s) - s.sanitation) * 0.5
    const rows = ctx.residents(s.id)
    yearlyBodies(ctx, s, rows)
    vaccinate(ctx, s, rows, (targets ??= vaccineTargets(ctx.w)))
    emerge(ctx, s)
  }
  runOutbreaks(ctx, living)
  if (turn === 0) retireDiseases(ctx)
}

export const healthSystem: System = { name: 'health', run }
