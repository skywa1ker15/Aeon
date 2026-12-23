/** Flat planetary map with layers, the maps of living peoples, and marks for places, routes, wars and hazards. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { bitHas } from '../../sim/core/bitset.ts'
import { isLand } from '../../sim/core/geo.ts'
import type { World } from '../../sim/types.ts'
import { actions, useStore } from '../state/store.ts'
import type { Overlays, Selection } from '../state/store.ts'
import { Button, Empty } from '../ui/kit.tsx'
import './map.css'
import { compareMaps, EVERYONE, knowledgeOf, livingSettlements, viewers } from './map/areas.ts'
import type { Seen } from './map/areas.ts'
import { buildLayer, layerInfo } from './map/layers.ts'
import type { LayerId, LegendItem } from './map/layers.ts'
import { cellFacts, cellTitle, hazardsAt, locate } from './map/locate.ts'
import type { Shown } from './map/marks.ts'
import { hexRgb } from './map/palette.ts'
import { quietMeridian } from './map/projection.ts'
import { CompareLegend, LayerLegend, LayerPicker, MapBar, MarkSwitches, Viewpoint } from './map/Rail.tsx'
import { MapStage } from './map/stage.ts'
import type { Aim } from './map/stage.ts'

interface Choices {
  layer: LayerId
  variants: Partial<Record<LayerId, string>>
  viewer: string
  other: string
  /** The one kind of deposit shown, or '' for all. */
  deposit: string
  /** Central meridian in radians east, or null for the one that keeps land whole. */
  centre: number | null
  rivers: boolean
  grid: boolean
}
/** Kept while the page is open, so leaving the map and coming back changes nothing. */
let remembered: Choices = { layer: 'political', variants: {}, viewer: '', other: '', deposit: '', centre: null, rivers: true, grid: true }
let rememberedView: { x: number; y: number; zoom: number } | null = null

const TINTS: [string, string] = ['#dfa45c', '#79a9bd']
const OVERLAY: Partial<Record<keyof Shown, keyof Overlays>> = { settlements: 'settlements', routes: 'routes', wars: 'armies', hazards: 'hazards', names: 'labels' }
const LAYER_OF: Partial<Record<Selection['kind'], LayerId>> = { civ: 'political', religion: 'religion', language: 'language', culture: 'culture' }

export function MapView() {
  const world = useStore((s) => s.world)
  if (!world) return <Empty>No world is loaded, so there is no map to draw.</Empty>
  return <PlanetMap world={world} />
}

function PlanetMap({ world }: { world: World }) {
  const rev = useStore((s) => s.rev), selection = useStore((s) => s.selection), overlays = useStore((s) => s.overlays)
  const events = useStore((s) => s.events), quality = useStore((s) => s.quality), still = useStore((s) => s.reducedMotion)
  const [choices, setChoices] = useState(remembered)
  const choose = (patch: Partial<Choices>): void => setChoices((c) => (remembered = { ...c, ...patch }))
  const [failure, setFailure] = useState('')
  const [zoom, setZoom] = useState(1)
  /** Counts stages: a lost graphics context is answered with a new one. */
  const [turn, setTurn] = useState(0)
  const [aim, setAim] = useState<Aim | null>(null)
  const host = useRef<HTMLDivElement>(null), tip = useRef<HTMLDivElement>(null), stage = useRef<MapStage | null>(null)

  const list = useMemo(() => viewers(world), [world, rev])
  const byKey = (key: string) => (key ? [...list.civs, ...list.places].find((v) => v.key === key) ?? null : null)
  const viewer = choices.viewer === EVERYONE ? list.everyone : byKey(choices.viewer), found = byKey(choices.other)
  const other = viewer && viewer !== list.everyone && found?.key !== viewer.key ? found : null
  const mapA = viewer?.cells ?? null, mapB = other?.cells ?? null
  const layerId = other ? 'political' : choices.layer
  const variant = choices.variants[layerId] ?? layerInfo(layerId).variants?.[0]?.id ?? ''

  const seen = useMemo<Seen>(() => {
    return mapA ? (c) => bitHas(mapA, c) || (!!mapB && bitHas(mapB, c)) : () => true
  }, [world, rev, mapA, mapB])
  const ores = viewer?.ores
  const layer = useMemo(() => buildLayer(world, layerId, variant, seen, ores), [world, rev, layerId, variant, seen, ores])
  // The observer sees everything, and is told how much of it living people have seen.
  const surveyed = mapA ?? list.everyone?.cells ?? null
  const known = useMemo(() => (surveyed ? knowledgeOf(world, surveyed) : null), [world, rev, surveyed])
  const comparison = useMemo(() => (mapA && mapB ? compareMaps(world, mapA, mapB) : null), [world, rev, mapA, mapB])
  const homeCentre = useMemo(() => quietMeridian(world.planet.grid, (c) => isLand(world.planet, c)), [world, rev])
  const centre = choices.centre ?? homeCentre
  const place = useMemo(() => locate(world, selection, events), [world, rev, selection, events])
  const shown = useMemo<Shown>(() => ({ settlements: overlays.settlements, routes: overlays.routes, wars: overlays.armies, hazards: overlays.hazards, names: overlays.labels, rivers: choices.rivers, grid: choices.grid }), [overlays, choices.rivers, choices.grid])
  const settled = useMemo(() => livingSettlements(world).map((s) => s.cell).filter(seen), [world, rev, seen])
  const counts = useMemo(() => ({
    settlements: settled.length,
    routes: world.tradeRoutes.filter((r) => r.closedTick < 0 && r.path.some(seen)).length,
    wars: world.wars.filter((x) => x.endTick < 0 && (x.battles.length === 0 ? !viewer : x.battles.some((b) => seen(b.cell)))).length,
    hazards: world.hazards.filter((h) => h.cells.some(seen)).length,
  }), [world, rev, seen, settled, viewer])

  useEffect(() => {
    try {
      const s = new MapStage(host.current!, {
        aim: (a) => {
          if (a && tip.current) {
            const w = host.current!.clientWidth, h = host.current!.clientHeight
            tip.current.style.transform = `translate(${a.x}px, ${a.y}px) translate(${a.x > w - 290 ? 'calc(-100% - 14px)' : '16px'}, ${a.y > h - 150 ? 'calc(-100% - 12px)' : '16px'})`
          }
          setAim((old) => (old && a && old.cell === a.cell && old.byKey === a.byKey && old.hit?.title === a.hit?.title && old.hit?.cell === a.hit?.cell ? old : a))
        },
        pick: (a) => actions.select(a.hit?.selection ?? { kind: 'cell', id: a.cell }),
        zoom: setZoom,
        lost: () => setTurn((n) => n + 1),
      })
      if (rememberedView) s.setView(rememberedView)
      else s.start = livingSettlements(world).reduce<{ cell: number; population: number }>((a, b) => (b.population > a.population ? b : a), { cell: -1, population: 0 }).cell
      stage.current = s
      return () => { rememberedView = s.getView(); stage.current = null; s.dispose() }
    } catch (e) { setFailure(e instanceof Error ? e.message : String(e)) }
  }, [turn])
  const focusId = selection && LAYER_OF[selection.kind] === layerId ? selection.id : 0
  useEffect(() => {
    if (!stage.current) return
    stage.current.maxDpr = quality === 'low' ? 1 : 2
    stage.current.reducedMotion = still || matchMedia('(prefers-reduced-motion: reduce)').matches
    stage.current.setCentre(centre)
  }, [quality, still, centre, turn])
  useEffect(() => {
    stage.current?.setSurface({ world, layer, maps: mapA ? (mapB ? [mapA, mapB] : [mapA]) : [], tints: [hexRgb(TINTS[0]), hexRgb(TINTS[1])], hazards: shown.hazards, focus: focusId, detail: quality === 'low' ? 0 : 1 })
  }, [world, rev, layer, mapA, mapB, shown.hazards, focusId, quality, turn])
  useEffect(() => {
    stage.current?.setMarks({ world, layer, seen, shown, selected: place && { cell: place.cell }, deposit: layer.items.some((i) => i.only === choices.deposit) ? choices.deposit : '' })
  }, [world, rev, layer, seen, shown, place, choices.deposit, turn])

  const pickItem = (item: LegendItem): void => {
    if (item.only !== undefined) choose({ deposit: item.only === choices.deposit ? '' : item.only })
    if (item.select) actions.select(item.select)
    if (item.cell !== undefined) stage.current?.focus(item.cell, 3)
  }
  const unseen = other ? `Neither ${viewer!.name} nor ${other.name} has been here.` : viewer === list.everyone ? 'No living people have this place on their maps.' : `${viewer?.name} has not been here.`
  const describe = (cell: number): string => (mapA && mapB ? comparedAt(mapA, mapB, cell, viewer!.name, other!.name) : layer.read(cell))

  return (
    <div className="mv">
      <div className="mv-stage">
        <h2 className="mv-hidden">Map of {world.meta.name}</h2>
        {failure ? <div className="mv-fail"><Empty>This browser could not draw the map. It reported: {failure}.</Empty></div> : (
          <div className="mv-host" ref={host} tabIndex={0} role="application" aria-label="Flat map of the planet. Arrow keys move it, plus and minus zoom, Enter selects the place under the centre mark." />
        )}
        <div ref={tip} className="mv-tip" hidden={!aim} aria-hidden="true">{aim && <Readout world={world} aim={aim} seen={seen} blank={unseen} value={describe(aim.cell)} layer={layerId} />}</div>
        <p className="mv-hidden" role="status">{aim?.byKey ? spoken(world, aim, seen, describe(aim.cell), layerId) : ''}</p>
        {place && (
          <section className="k-panel mv-place" aria-label="Selected place">
            <h3>{seen(place.cell) || selection?.kind !== 'cell' ? place.title : 'Blank on this map'}</h3>
            {seen(place.cell)
              ? <>{place.text && <p>{place.text}</p>}{!['', place.title, `Held by ${place.title}`].includes(describe(place.cell)) && <p>{describe(place.cell)}</p>}<p className="mv-dim">{cellFacts(world, place.cell, layerId)}</p></>
              : <p>{unseen}</p>}
            <div>
              <Button tone="main" onClick={() => { actions.flyTo(place.cell, 'globe'); actions.open('observe') }}>Show on the planet</Button>
              {place.settlement > 0 && <Button onClick={() => { actions.flyTo(place.cell, 'surface'); actions.open('observe') }}>Go down to it</Button>}
              <Button tone="quiet" onClick={() => actions.select(null)}>Close</Button>
            </div>
          </section>
        )}
        <MapBar centre={centre} home={homeCentre} zoom={zoom} onCentre={(rad) => choose({ centre: Math.abs(rad - homeCentre) < 1e-9 ? null : rad })} onZoom={(f) => stage.current?.zoomBy(f)} onHome={() => stage.current?.home()}
          onPeople={settled.length > 0 ? () => stage.current?.frameCells(settled) : undefined} />
      </div>
      <div className="mv-rail">
        <Viewpoint list={list} viewer={viewer} other={other} known={known} onViewer={(key) => choose({ viewer: key, other: key === choices.other ? '' : choices.other })} onOther={(key) => choose({ other: key })} />
        <LayerPicker value={other ? null : choices.layer} onChange={(id) => choose({ layer: id, other: '' })} />
        {comparison && viewer && other
          ? <CompareLegend a={viewer} b={other} result={comparison} colors={TINTS} />
          : <LayerLegend layer={layer} variant={variant} only={choices.deposit} onVariant={(v) => choose({ variants: { ...choices.variants, [layerId]: v } })} onPick={pickItem} />}
        <MarkSwitches shown={shown} counts={counts} onChange={(key, on) => { const o = OVERLAY[key]; if (o) actions.overlay({ [o]: on }); else choose({ [key]: on }) }} />
        <section className="mv-block mv-help"><p className="k-note">Drag to move, scroll or pinch to zoom, click a place to select it. With the map in focus, use the arrow keys, + and −, and Enter.</p></section>
      </div>
    </div>
  )
}

function Readout({ world, aim, seen, blank, value, layer }: { world: World; aim: Aim; seen: Seen; blank: string; value: string; layer: LayerId }) {
  if (!seen(aim.cell)) return <><strong>Blank on this map</strong><p>{blank}</p></>
  const title = aim.hit?.title ?? cellTitle(world, aim.cell), hazard = hazardsAt(world, aim.cell)
  return (
    <>
      <strong>{title}</strong>
      {aim.hit?.text && <p>{aim.hit.text}</p>}
      {value && value !== title && <p>{value}</p>}
      {hazard && <p className="mv-hazard">{hazard}</p>}
      <p className="mv-dim">{cellFacts(world, aim.cell, layer)}</p>
    </>
  )
}
const spoken = (w: World, a: Aim, seen: Seen, value: string, layer: LayerId): string =>
  seen(a.cell) ? [a.hit?.title ?? cellTitle(w, a.cell), a.hit?.text, value, hazardsAt(w, a.cell), cellFacts(w, a.cell, layer)].filter(Boolean).join('. ') : 'Blank on this map.'

function comparedAt(a: Uint32Array, b: Uint32Array, cell: number, nameA: string, nameB: string): string {
  const x = bitHas(a, cell), y = bitHas(b, cell)
  return x && y ? `Known to ${nameA} and ${nameB}` : x ? `Known only to ${nameA}` : y ? `Known only to ${nameB}` : 'Known to neither'
}
