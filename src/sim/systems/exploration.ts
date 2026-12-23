/**
 * Exploration: what each people knows of its planet. Maps grow from daily life, marches, trade and expeditions, are
 * shared, sold and copied, and fade where nothing is drawn or written. Towns with a spaceport go beyond it. Parts live in ./exploration/.
 */
import type { System } from '../types.ts'
import { followArmies, roam, yearly } from './exploration/everyday.ts'
import { launchExpeditions, onReturn } from './exploration/expeditions.ts'
import { mapOf, reveal } from './exploration/maps.ts'
import { flyRockets, supplyStations } from './exploration/space.ts'

export { announceDeposit, copyMap, createMap, explorationShare, knows, knowsDeposit, mapOf, reveal, shareMap } from './exploration/maps.ts'
export { meet } from './exploration/finds.ts'
export { isAloft, satellitesOver, stationShare } from './exploration/orbit.ts'

export const explorationSystem: System = {
  name: 'exploration',
  handlers: { 'exploration:return': onReturn },
  run(ctx) {
    const { w } = ctx
    followArmies(ctx)
    for (const s of ctx.settlements()) {
      if (s.mobile) reveal(w, mapOf(w, s), s.cell, 1)
      if ((ctx.tick + s.id) % 4 === 0) roam(ctx, s)
    }
    launchExpeditions(ctx)
    supplyStations(ctx)
    if (ctx.season !== 2) return
    flyRockets(ctx)
    yearly(ctx)
  },
}
