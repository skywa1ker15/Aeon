/** Moves the coastline when the sea rises or falls, and warns the people it reaches. */
import { WATER_LAKE, WATER_NONE } from '../constants.ts'
import type { SimContext } from '../types.ts'
import { refreshWater } from '../worldgen/hydrology.ts'
import { dynamicsOf, lastShift, signed } from './environment-climate.ts'
import { globalWarming } from './environment-weather.ts'

export function runCoast(ctx: SimContext): void {
  updateCoast(ctx)
  flagFlooded(ctx)
}

/** Redraws the coastline once the sea has moved a metre; elevations are whole metres, so nothing changes in between. */
function updateCoast(ctx: SimContext): void {
  const { w } = ctx, p = w.planet, d = dynamicsOf(w), from = d.coastLevel, moved = p.seaLevel - from
  if (Math.abs(moved) < 1) return
  d.coastLevel = p.seaLevel
  const flipped = refreshWater(p)
  if (flipped.length === 0) return
  const exposed = flipped.filter((c) => p.water[c] === WATER_NONE).length, drowned = flipped.length - exposed
  if (Math.trunc(from / 5) === Math.trunc(p.seaLevel / 5)) return
  const rising = moved > 0, level = `${Math.abs(p.seaLevel).toFixed(0)} m ${p.seaLevel < 0 ? 'below' : 'above'} its first level`
  ctx.emit({
    type: 'climate_shift', importance: 3, title: rising ? `The sea rises to ${level}` : `The sea falls to ${level}`,
    description: `The sea now stands ${level}. The latest metre ${rising ? `covered ${drowned}` : `uncovered ${exposed}`} stretches of coast.`,
    cause: `Land ice has ${rising ? 'melted' : 'grown'} to ${Math.round(w.climate.iceVolume * 100)} percent of its normal volume in a climate ${signed(globalWarming(w))} °C from normal`,
    causes: lastShift(w),
    data: { seaLevel: Math.round(p.seaLevel * 10) / 10, drowned, exposed }, key: `sea:${Math.round(p.seaLevel / 5)}`, keyYears: 200,
  })
}

/** People whose ground is now under water are told to leave every season until they have gone. */
function flagFlooded(ctx: SimContext): void {
  const { w, signals } = ctx, p = w.planet
  for (const s of w.settlements) {
    if (s.endedTick >= 0 || p.water[s.cell] === WATER_NONE || (s.mobile && s.destCell >= 0)) continue
    const water = p.water[s.cell] === WATER_LAKE ? 'lake' : 'sea'
    const depth = Math.max(0, p.seaLevel - p.elevation[s.cell]!)
    const eventId = ctx.emit({
      type: 'flood', importance: s.population >= 100 ? 3 : 2, title: `The ${water} covers ${s.name}`,
      description: `The ground of ${s.name} is under ${water} water${water === 'sea' && depth >= 1 ? `, ${depth.toFixed(0)} m deep` : ''}. Its ${s.population} people must leave.`,
      cause: water === 'sea' ? `The sea stands ${signed(p.seaLevel)} m from its first level and the ground of ${s.name} lies at ${p.elevation[s.cell]} m` : `The lake beside ${s.name} spread over its ground`,
      causes: lastShift(w), cell: s.cell, settlements: [s.id], civs: [s.civId], key: `flooded:${s.id}:${s.cell}`, keyYears: 25,
      data: { seaLevel: Math.round(p.seaLevel * 10) / 10, ground: p.elevation[s.cell]! },
    })
    const push = signals.pushFactors.get(s.id) ?? { hunger: 0, danger: 0, crowding: 0, oppression: 0, eventId: 0 }
    push.danger += 3
    push.eventId ||= eventId
    signals.pushFactors.set(s.id, push)
    if (eventId && !signals.hardship.has(s.id)) signals.hardship.set(s.id, eventId)
  }
}
