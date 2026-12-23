/** Wildlife pieces: food web around a species, regions in words, and population change. */
import { useEffect, useMemo, useState } from 'react'
import { BIOMES } from '../../../sim/constants.ts'
import { BY_CLIMATE, BY_DISEASE, BY_HABITAT, BY_HUNGER, BY_HUNTING, BY_RIVALS } from '../../../sim/systems/ecology/regions.ts'
import type { Guild, Region, Species, World } from '../../../sim/types.ts'
import { actions } from '../../state/store.ts'
import { Button, formatNumber } from '../../ui/kit.tsx'
import { Creature } from './creature.tsx'
import { coords, inDate } from './shared.tsx'

export const GUILD: Record<Guild, string> = {
  grazer: 'grazer', browser: 'leaf eater', omnivore: 'omnivore', predator: 'predator', apex: 'top predator', scavenger: 'scavenger', decomposer: 'decomposer', small_mammal: 'small mammal',
  bird: 'bird', fish: 'fish', sea_mammal: 'sea mammal', plankton: 'kind of plankton', insect: 'insect',
}
/** What species without recorded prey live on. */
const FORAGE: Record<Guild, string> = {
  grazer: 'grasses', browser: 'leaves and shoots', omnivore: 'roots, fruit and seeds', predator: 'whatever it can catch', apex: 'whatever it can catch', scavenger: 'carrion', decomposer: 'dead matter',
  small_mammal: 'seeds and roots', bird: 'seeds and fruit', fish: 'plankton and algae', sea_mammal: 'plankton', plankton: 'sunlight and minerals', insect: 'plants',
}
export const totalOf = (s: Species): number => { let n = 0; for (let i = 0; i < s.pop.length; i++) n += s.pop[i]!; return Math.round(n) }
/** Insects and plankton run into the billions, so large counts get a word instead of digits. */
export function headcount(n: number): string {
  const [v, word] = n >= 1e12 ? [n / 1e12, ' trillion'] : n >= 1e9 ? [n / 1e9, ' billion'] : n >= 1e6 ? [n / 1e6, ' million'] : [n, '']
  return word ? `${v >= 10 ? Math.round(v).toLocaleString('en') : v.toFixed(1)}${word}` : Math.round(v).toLocaleString('en')
}
export const weight = (kg: number): string => (kg >= 1000 ? `${formatNumber(kg / 1000)} tonnes` : kg >= 1 ? `${formatNumber(Math.round(kg))} kg` : kg >= 0.001 ? `${formatNumber(Math.round(kg * 1000))} g` : 'less than a gram')

/** Cell nearest the middle of a region, which may be scattered. */
function heart(w: World, r: Region): number {
  const p = w.planet.grid.pos, step = Math.max(1, Math.floor(r.cells.length / 400))
  let x = 0, y = 0, z = 0
  for (let i = 0; i < r.cells.length; i += step) { const c = r.cells[i]! * 3; x += p[c]!; y += p[c + 1]!; z += p[c + 2]! }
  let best = r.cells[0] ?? 0, bd = -Infinity
  for (let i = 0; i < r.cells.length; i += step) { const c = r.cells[i]!, d = p[c * 3]! * x + p[c * 3 + 1]! * y + p[c * 3 + 2]! * z; if (d > bd) { bd = d; best = c } }
  return best
}
/** "Temperate forest", with a named feature or coordinates to tell it from its neighbours. */
export function regionPlace(w: World, r: Region): { cell: number; name: string; where: string } {
  const cell = heart(w, r)
  const biome = (BIOMES as readonly string[]).includes(r.biome) ? r.biome.replaceAll('_', ' ') : 'region'
  const feature = w.planet.features.find((f) => f.name !== '' && w.planet.region[f.cell] === r.index)
  return { cell, name: biome.charAt(0).toUpperCase() + biome.slice(1), where: feature?.name ?? coords(w, cell) }
}
export const habitatWord = (h: number): string => (h >= 0.8 ? 'healthy' : h >= 0.55 ? 'strained' : h >= 0.3 ? 'badly damaged' : 'nearly gone')

const LOSSES: [slot: number, words: string][] = [[BY_HUNTING, 'hunting by people'], [BY_HABITAT, 'loss of habitat'], [BY_CLIMATE, 'a changing climate'], [BY_HUNGER, 'hunger'], [BY_DISEASE, 'disease'], [BY_RIVALS, 'rival species']]
/** What has cost the species most of late, worst first. Losses under two percent are not worth naming. */
export function lossWords(s: Species): string | null {
  const l = s.losses
  if (!l) return null
  const worst = LOSSES.filter(([k]) => (l[k] ?? 0) >= 0.02).sort((a, b) => l[b[0]]! - l[a[0]]!).slice(0, 3).map(([, t]) => t)
  return worst.length === 0 ? 'nothing out of the ordinary' : worst.length === 1 ? worst[0]! : `${worst.slice(0, -1).join(', ')} and ${worst.at(-1)}`
}

// ───────── change over time
interface Count { tick: number; total: number }
/** First count of each species seen while this page has been open. The world keeps no yearly counts per species. */
const firstSeen = new Map<string, Count>()
export function useTrend(w: World, rev: number, s: Species): string {
  const total = totalOf(s), key = `${w.meta.id}/${s.id}`
  useEffect(() => {
    if (firstSeen.size > 4000) firstSeen.clear()
    for (const x of w.species) { const k = `${w.meta.id}/${x.id}`, was = firstSeen.get(k); if (!was || was.tick > w.tick) firstSeen.set(k, { tick: w.tick, total: totalOf(x) }) }
  }, [w, rev])
  const was = firstSeen.get(key)
  if (s.extinctTick >= 0 || !was || was.tick >= w.tick || was.total === 0) return ''
  const change = total / was.total - 1
  const word = Math.abs(change) < 0.02 ? 'Steady' : `${change > 0 ? (change > 0.25 ? 'Rising fast' : 'Rising') : change < -0.25 ? 'Falling fast' : 'Falling'}: ${change > 0 ? 'up' : 'down'} ${Math.round(Math.abs(change) * 100)} percent`
  return `${word} since ${inDate(was.tick)}, the first count on this page`
}

// ───────── food web
function Tier({ list, side }: { list: { s: Species; n: number }[]; side: 'above' | 'below' }) {
  const [all, setAll] = useState(false)
  const shown = all ? list : list.slice(0, 4)
  return (
    <>
      <ul className="wv-tier" data-side={side} data-many={shown.length > 4 || undefined}>
        {shown.map(({ s, n }) => (
          <li key={s.id}>
            <button type="button" onClick={() => actions.select({ kind: 'species', id: s.id })}>
              <Creature species={s} width={62} height={44} /><span>{s.name}</span><small>{s.extinctTick >= 0 ? 'extinct' : headcount(n)}</small>
            </button>
          </li>
        ))}
      </ul>
      {list.length > 4 && <Button tone="quiet" className="wv-more" onClick={() => setAll(!all)}>{all ? 'Show the four most numerous' : `Show all ${list.length} ${side === 'above' ? 'hunters' : 'kinds of prey'}`}</Button>}
    </>
  )
}
export function FoodWeb({ w, rev, s }: { w: World; rev: number; s: Species }) {
  const { hunters, prey } = useMemo(() => {
    const count = (xs: (Species | undefined)[]): { s: Species; n: number }[] => xs.filter((x) => x !== undefined).map((x) => ({ s: x, n: totalOf(x) })).sort((a, b) => b.n - a.n)
    return { hunters: count(w.species.filter((x) => x.id !== s.id && x.prey.includes(s.id) && (x.extinctTick < 0 || s.extinctTick >= 0))), prey: count(s.prey.map((id) => w.species.get(id))) }
  }, [w, rev, s])
  return (
    <div className="wv-web">
      {hunters.length > 0 ? <><Tier list={hunters} side="above" /><p>{hunters.length === 1 ? 'eats' : 'eat'}</p></> : <p>{s.extinctTick >= 0 ? 'Nothing is recorded as having hunted it.' : 'No animal hunts it.'}</p>}
      <strong>{s.name}</strong>
      {prey.length > 0 ? <><p>eats</p><Tier list={prey} side="below" /></> : <p>lives on {FORAGE[s.guild]}</p>}
    </div>
  )
}
