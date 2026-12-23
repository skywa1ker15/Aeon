/** The map layers: one colour per cell, a legend with units, area names, and the real value of any cell. */
import { BIOMES, DEPOSIT_KINDS } from '../../../sim/constants.ts'
import type { DepositKind } from '../../../sim/constants.ts'
import { bitCount } from '../../../sim/core/bitset.ts'
import { altitude, cellAreaKm2, isLand } from '../../../sim/core/geo.ts'
import type { Deposit, World } from '../../../sim/types.ts'
import type { Selection } from '../../state/store.ts'
import { formatNumber, formatPercent, humanize } from '../../ui/kit.tsx'
import { areasOf, DENSITY_KM, livingSettlements, nearestSettlement, peopleDensity, REACH_KM } from './areas.ts'
import type { Seen } from './areas.ts'
import { BIOME_COLORS, DEPOSIT_FAMILIES, DEVELOPMENT, HEIGHT, hexRgb, muted, numRgb, PEOPLE, PLANTS, RAIN, ramp, rgbCss, seriesColor, STRESS, TEMPERATURE, WILDLIFE } from './palette.ts'
import type { Rgb, Stop } from './palette.ts'

export type LayerId =
  | 'political' | 'population' | 'development' | 'religion' | 'language' | 'culture'
  | 'terrain' | 'biome' | 'vegetation' | 'wildlife' | 'resources' | 'plates' | 'temperature' | 'rainfall'
export interface LayerInfo { id: LayerId; name: string; variants?: { id: string; name: string }[] }
export const LAYER_GROUPS: { name: string; layers: LayerInfo[] }[] = [
  { name: 'People', layers: [
    { id: 'political', name: 'Political' }, { id: 'population', name: 'Population' },
    { id: 'religion', name: 'Religion' }, { id: 'language', name: 'Language' }, { id: 'culture', name: 'Culture' },
    { id: 'development', name: 'Development', variants: [{ id: 'techniques', name: 'Techniques' }, { id: 'prosperity', name: 'Prosperity' }, { id: 'farmland', name: 'Farmland' }] },
  ] },
  { name: 'Land', layers: [
    { id: 'terrain', name: 'Terrain' }, { id: 'biome', name: 'Biomes' },
    { id: 'vegetation', name: 'Vegetation', variants: [{ id: 'plants', name: 'All plants' }, { id: 'forest', name: 'Forest' }] },
    { id: 'wildlife', name: 'Wildlife' }, { id: 'resources', name: 'Resources' }, { id: 'plates', name: 'Plates and stress' },
  ] },
  { name: 'Climate', layers: [
    { id: 'temperature', name: 'Temperature', variants: [{ id: 'now', name: 'This season' }, { id: 'normal', name: 'Yearly average' }] },
    { id: 'rainfall', name: 'Rainfall', variants: [{ id: 'now', name: 'This season' }, { id: 'normal', name: 'Yearly normal' }] },
  ] },
]
export const layerInfo = (id: LayerId): LayerInfo => LAYER_GROUPS.flatMap((g) => g.layers).find((l) => l.id === id)!

export interface RampLegend { name?: string; stops: Stop[]; ticks: { at: number; text: string }[] }
export interface LegendItem { key: string | number; name: string; color: string; value: string; select?: Selection; cell?: number; /** Choosing the entry shows only its marks. */ only?: string }
export interface AreaLabel { text: string; cell: number; /** Cells in the labelled area. */ size: number }
export interface LayerView {
  id: LayerId
  /** RGBA per cell; alpha is the strength of the tint, 0 = nothing to show. */
  colors: Uint8Array
  /** Area each cell belongs to, for crisp edges and border lines. */
  category: Uint32Array | null
  crisp: boolean
  line: boolean
  /** Terrain colours the sea by depth; other layers keep it quiet. */
  natural: boolean
  about: string
  /** Shown instead of the legend when the world has nothing of this kind yet. */
  empty: string | null
  ramps: RampLegend[]
  items: LegendItem[]
  column: string
  labels: AreaLabel[]
  /** Deposits to mark: the ones the viewer knows of. */
  sites: Deposit[]
  read(cell: number): string
}

const ticks = (values: number[], text: (v: number) => string): RampLegend['ticks'] => values.map((at) => ({ at, text: text(at) }))
const scaled = (stops: Stop[], lo: number, hi: number): Stop[] => stops.map(([t, c]) => [lo + t * (hi - lo), c])
const signed = (v: number): string => (v < 0 ? `−${Math.abs(v)}` : `${v}`)
export const formatKm2 = (v: number): string => `${formatNumber(v)} km²`
export const formatHeight = (m: number): string => (m >= 0 ? `${Math.round(m).toLocaleString('en')} m above sea level` : `${Math.round(-m).toLocaleString('en')} m deep`)
export const formatTemp = (t: number): string => `${signed(Math.round(t))} °C`

/** `ores` holds the ids of the deposits the viewer knows of; without it, everything anyone ever found is shown. */
export function buildLayer(w: World, id: LayerId, variant: string, seen: Seen, ores?: ReadonlySet<number>): LayerView {
  const p = w.planet, n = p.grid.count
  const colors = new Uint8Array(n * 4)
  const paint = (cell: number, c: Rgb, alpha: number): void => { const o = cell * 4; colors[o] = c[0]; colors[o + 1] = c[1]; colors[o + 2] = c[2]; colors[o + 3] = alpha }
  const v: LayerView = { id, colors, category: null, crisp: false, line: false, natural: false, about: '', empty: null, ramps: [], items: [], column: '', labels: [], sites: [], read: () => '' }
  /** Smooth colour from a number per cell. */
  const shade = (value: (cell: number) => number, stops: Stop[], where: (cell: number) => boolean, alpha = 225): void => {
    const color = ramp(stops)
    for (let c = 0; c < n; c++) if (where(c)) paint(c, color(value(c)), alpha)
  }
  const land = (c: number): boolean => isLand(p, c)
  const everywhere = (): boolean => true

  switch (id) {
    case 'terrain': {
      v.natural = true
      const color = ramp(HEIGHT), ice = hexRgb(BIOME_COLORS[3]), iceCode = BIOMES.indexOf('ice')
      for (let c = 0; c < n; c++) if (land(c)) paint(c, p.biome[c] === iceCode ? ice : color(altitude(p, c)), 255)
      v.about = 'Height of the land and depth of the sea. Pale blue-white ground is permanent ice.'
      v.ramps = [
        { name: 'Land, m above sea level', stops: HEIGHT, ticks: ticks([0, 2000, 4000, 6000], (x) => x.toLocaleString('en')) },
        { name: 'Sea, m deep', stops: SEA_STOPS, ticks: ticks([0, 2000, 4000, 6000], (x) => x.toLocaleString('en')) },
      ]
      v.read = (c) => formatHeight(land(c) ? Math.max(0, altitude(p, c)) : Math.min(0, altitude(p, c)))
      break
    }
    case 'biome': {
      v.crisp = true
      v.category = new Uint32Array(n)
      const count = new Uint32Array(BIOMES.length)
      let total = 0
      for (let c = 0; c < n; c++) {
        if (!land(c)) continue
        const b = p.biome[c]!
        v.category[c] = b + 1
        paint(c, hexRgb(BIOME_COLORS[b]!), 235)
        if (seen(c)) { count[b]!++; total++ }
      }
      v.about = 'The kind of living country each area supports.'
      v.column = 'Share of land'
      v.items = BIOMES.map((name, b) => ({ key: b, name: humanize(name), color: BIOME_COLORS[b]!, value: share(count[b]! / total), n: count[b]! })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)
      v.read = (c) => humanize(BIOMES[p.biome[c]!]!)
      break
    }
    case 'vegetation': {
      const field = variant === 'forest' ? p.forest : p.vegetation, what = variant === 'forest' ? 'covered by forest' : 'covered by plants'
      shade((c) => field[c]!, PLANTS, land)
      v.about = variant === 'forest' ? 'Share of the ground under trees this season.' : 'Share of the ground covered by living plants this season.'
      v.ramps = [{ stops: PLANTS, ticks: ticks([0, 0.25, 0.5, 0.75, 1], formatPercent) }]
      v.read = (c) => (land(c) ? `${formatPercent(field[c]!)} ${what}` : 'Open water')
      break
    }
    case 'temperature': {
      const field = variant === 'normal' ? p.tempMean : p.temp
      shade((c) => field[c]! / 100, TEMPERATURE, everywhere)
      v.about = variant === 'normal' ? 'Average air temperature over a normal year.' : 'Average air temperature this season.'
      v.ramps = [{ stops: TEMPERATURE, ticks: ticks([-30, -15, 0, 15, 30, 45], (x) => `${signed(x)}°`), name: '°C' }]
      v.read = (c) => (variant === 'normal' ? `${formatTemp(field[c]! / 100)} on average, give or take ${Math.round(Math.abs(p.tempSwing[c]!) / 100)}° with the seasons` : `${formatTemp(field[c]! / 100)} this season`)
      break
    }
    case 'rainfall': {
      const yearly = variant === 'normal', field = yearly ? p.precip : p.rain, top = yearly ? 3000 : 800
      const stops = scaled(RAIN, 0, top)
      shade((c) => field[c]!, stops, everywhere)
      v.about = yearly ? 'Rain and melted snow in a normal year.' : 'Rain and melted snow that fell this season.'
      v.ramps = [{ stops, name: 'mm', ticks: ticks(yearly ? [0, 1000, 2000, 3000] : [0, 200, 400, 600, 800], (x) => (x === top ? `${x.toLocaleString('en')}+` : x.toLocaleString('en'))) }]
      v.read = (c) => `${field[c]!.toLocaleString('en')} mm ${yearly ? 'in a normal year' : 'this season'}`
      break
    }
    case 'plates': {
      v.category = Uint32Array.from(p.plate, (x) => x + 1)
      v.line = true
      shade((c) => p.stress[c]! / 255, STRESS, everywhere, 235)
      v.about = 'Strain in the crust. Earthquakes and eruptions follow it. Lines are the edges of the plates.'
      v.ramps = [{ stops: STRESS, name: 'Share of the highest possible stress', ticks: ticks([0, 0.25, 0.5, 0.75, 1], formatPercent) }]
      v.read = (c) => `Tectonic stress ${formatPercent(p.stress[c]! / 255)}`
      break
    }
    case 'wildlife': {
      const alive = w.species.filter((s) => s.extinctTick < 0)
      const rich = new Uint16Array(p.regions.length)
      for (const s of alive) for (let r = 0; r < rich.length; r++) if ((s.pop[r] ?? 0) >= 1) rich[r]!++
      const top = Math.max(1, ...rich)
      const stops = scaled(WILDLIFE, 0, top)
      const at = (c: number): number => rich[p.region[c]!] ?? 0
      if (alive.length === 0) v.empty = 'No wild species live on this planet.'
      else shade(at, stops, everywhere)
      v.about = 'Living wild species in each natural region, on land and at sea.'
      v.ramps = [{ stops, name: 'Species', ticks: ticks([...new Set([0, Math.round(top / 2), top])], String) }]
      v.read = (c) => {
        const r = p.region[c]!, k = at(c)
        if (k === 0) return 'No wild species'
        const most = alive.filter((s) => !SMALL_LIFE.has(s.guild) && (s.pop[r] ?? 0) >= 1).sort((a, b) => b.pop[r]! - a.pop[r]!)[0]
        return `${k} wild species${most ? `, most often ${most.name}` : ''}`
      }
      break
    }
    case 'resources': {
      const known = p.deposits.filter((d) => (ores ? ores.has(d.id) : d.discovered) && seen(d.cell))
      v.sites = known
      v.about = `${ores ? 'Deposits that these people know of. Others may have found more on the same land.' : 'Deposits that anyone has found. Undiscovered ones are not shown.'} Choose a kind to see it alone.`
      v.column = 'Sites and what is left'
      if (known.length === 0) v.empty = ores ? 'These people know of no deposit.' : 'Nobody has found a deposit yet.'
      for (const f of DEPOSIT_FAMILIES) for (const kind of f.kinds) {
        const of = known.filter((d) => d.kind === kind)
        if (of.length === 0) continue
        const left = of.reduce((a, d) => a + d.remaining, 0) / Math.max(1, of.reduce((a, d) => a + d.initial, 0))
        v.items.push({ key: kind, name: humanize(kind), color: f.color, value: `${of.length} · ${formatPercent(left)}`, only: kind })
      }
      v.read = (c) => {
        const here = known.filter((d) => d.cell === c)
        return here.length ? here.map((d) => `${humanize(d.kind)}, ${formatPercent(d.remaining / Math.max(1, d.initial))} left`).join('; ') : 'No known deposit'
      }
      break
    }
    case 'population': {
      const values = peopleDensity(w)
      const log = (x: number): number => Math.log10(Math.max(0.1, x))
      const stops = scaled(PEOPLE, -1, 2.7), color = ramp(stops)
      for (let c = 0; c < n; c++) if (values[c]! > 0) paint(c, color(log(values[c]!)), 235 * Math.min(1, values[c]!) ** 0.35)
      if (livingSettlements(w).length === 0) v.empty = 'Nobody lives on this planet now.'
      v.about = `People per 1,000 km², averaged over ${DENSITY_KM} km. Nobody lives where there is no colour.`
      v.ramps = [{ stops, ticks: [0.1, 1, 10, 100].map((x) => ({ at: Math.log10(x), text: String(x) })) }]
      v.read = (c) => (values[c]! > 0 ? `${values[c]! < 10 ? values[c]!.toFixed(1) : Math.round(values[c]!).toLocaleString('en')} people per 1,000 km²` : 'Nobody lives here')
      break
    }
    case 'development': {
      if (variant === 'farmland') {
        shade((c) => p.farmed[c]!, DEVELOPMENT, (c) => land(c) && p.farmed[c]! > 0.004)
        if (!p.farmed.some((x) => x > 0.004)) v.empty = 'No land is farmed yet.'
        v.about = 'Share of the ground under fields and pasture.'
        v.ramps = [{ stops: DEVELOPMENT, ticks: ticks([0, 0.25, 0.5, 0.75, 1], formatPercent) }]
        v.read = (c) => (!land(c) ? 'Open water' : p.farmed[c]! > 0.004 ? `${formatPercent(p.farmed[c]!)} farmed` : 'Not farmed')
        break
      }
      const near = nearestSettlement(w), tech = variant !== 'prosperity'
      const score = new Map(livingSettlements(w).map((s) => [s.id, tech ? bitCount(s.known) : s.prosperity]))
      const top = tech ? Math.max(1, ...score.values()) : 1
      const stops = scaled(DEVELOPMENT, 0, top)
      shade((c) => score.get(near[c]!) ?? 0, stops, (c) => near[c]! > 0)
      if (score.size === 0) v.empty = 'Nobody lives on this planet now.'
      v.about = `${tech ? 'Techniques practised in the nearest settlement' : 'How well off the nearest settlement is'}, drawn up to ${REACH_KM} km around it.`
      v.ramps = [{ stops, name: tech ? 'Techniques' : undefined, ticks: tech ? ticks([...new Set([0, Math.round(top / 2), top])], String) : ticks([0, 0.5, 1], formatPercent) }]
      v.read = (c) => {
        const s = w.settlements.get(near[c]!)
        if (!s) return 'No settlement nearby'
        return tech ? `${score.get(s.id)} techniques practised in ${s.name}` : `Prosperity in ${s.name} ${formatPercent(s.prosperity)}`
      }
      break
    }
    case 'political': {
      v.category = p.owner
      v.crisp = v.line = true
      for (let c = 0; c < n; c++) {
        const civ = p.owner[c] ? w.civs.get(p.owner[c]!) : undefined
        if (civ) paint(c, muted(numRgb(civ.color)), 160)
      }
      const areas = areasOf(p.grid, p.owner, seen), km2 = cellAreaKm2(p)
      v.about = 'Land held by each civilization.'
      v.column = 'Land held'
      for (const a of [...areas.values()].sort((x, y) => y.total - x.total)) {
        const civ = w.civs.get(a.id)
        if (!civ) continue
        v.items.push({ key: a.id, name: civ.name, color: rgbCss(muted(numRgb(civ.color))), value: formatKm2(a.total * km2), select: { kind: 'civ', id: a.id }, cell: a.cell })
        v.labels.push({ text: civ.name, cell: a.cell, size: a.size })
      }
      if (v.items.length === 0) v.empty = 'No civilization holds land yet.'
      v.read = (c) => {
        const civ = p.owner[c] ? w.civs.get(p.owner[c]!) : undefined
        return civ ? `Held by ${civ.name}` : land(c) ? 'Held by no one' : ''
      }
      break
    }
    case 'religion': case 'language': case 'culture': {
      const near = nearestSettlement(w)
      const key = id === 'religion' ? 'religionId' : id === 'language' ? 'languageId' : 'cultureId'
      const table = id === 'religion' ? w.religions : id === 'language' ? w.languages : w.cultures
      v.category = Uint32Array.from(near, (s) => (s ? (w.settlements.get(s)?.[key] ?? 0) : 0))
      v.crisp = v.line = true
      const areas = areasOf(p.grid, v.category, seen)
      const people = peopleBy(w, id, seen)
      const rootOf = (x: number): number => {
        if (id === 'language') return w.languages.get(x)?.familyId ?? x
        let r = x
        for (let i = 0; i < 64; i++) { const up = table.get(r)?.parentId ?? 0; if (!up || !table.has(up)) break; r = up }
        return r
      }
      // Cultures carry a colour of their own, already close to their parent's.
      const color = id === 'culture'
        ? new Map([...areas.keys()].map((x) => [x, muted(numRgb(w.cultures.get(x)?.color ?? 0x78766f))]))
        : lineageColors([...areas.keys()], rootOf, (x) => people.get(x) ?? 0)
      for (let c = 0; c < n; c++) { const k = v.category[c]!; if (k) paint(c, color.get(k) ?? [120, 118, 112], 175) }
      v.about = `${id === 'religion' ? 'The main religion' : id === 'language' ? 'The main language' : 'The main culture'} of the nearest settlement, drawn up to ${REACH_KM} km around it. ${id === 'culture' ? '' : 'Related ones share a hue.'}`.trim()
      v.column = 'People'
      for (const a of [...areas.values()].sort((x, y) => (people.get(y.id) ?? 0) - (people.get(x.id) ?? 0))) {
        const e = table.get(a.id)
        if (!e) continue
        v.items.push({ key: a.id, name: e.name, color: rgbCss(color.get(a.id)!), value: formatNumber(people.get(a.id) ?? 0), select: { kind: id, id: a.id }, cell: a.cell })
        v.labels.push({ text: e.name, cell: a.cell, size: a.size })
      }
      if (v.items.length === 0) v.empty = id === 'religion' ? 'No religion is the main one anywhere yet.' : `No ${id} is recorded on this map yet.`
      v.read = (c) => {
        const s = w.settlements.get(near[c]!), e = s ? table.get(s[key]) : undefined
        return !s ? 'No settlement nearby' : e ? `${e.name}, as in ${s.name}` : id === 'religion' ? `No main religion in ${s.name}` : `Not recorded in ${s.name}`
      }
      break
    }
  }
  return v
}

/** Matches the sea shading in the shader. */
export const SEA_SHALLOW = '#2b4a57', SEA_DEEP = '#0f1f28'
const SEA_STOPS: Stop[] = [[0, SEA_SHALLOW], [6000, SEA_DEEP]]
const SMALL_LIFE = new Set(['plankton', 'insect', 'decomposer'])
const share = (x: number): string => (x > 0 && x < 0.01 ? 'under 1%' : formatPercent(x))

/** Living people per religion, language or culture, counting only settlements on the map in view. */
function peopleBy(w: World, id: 'religion' | 'language' | 'culture', seen: Seen): Map<number, number> {
  const p = w.people, column = p[id], out = new Map<number, number>()
  const visible = new Set(livingSettlements(w).filter((s) => seen(s.cell)).map((s) => s.id))
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && visible.has(p.settlement[r]!)) out.set(column[r]!, (out.get(column[r]!) ?? 0) + 1)
  return out
}
/** Families ranked by people get the hues; members of a family get its shades. */
function lineageColors(ids: number[], rootOf: (id: number) => number, people: (id: number) => number): Map<number, Rgb> {
  const families = new Map<number, number[]>()
  for (const x of ids) { const r = rootOf(x), f = families.get(r); if (f) f.push(x); else families.set(r, [x]) }
  const sum = (f: number[]): number => f.reduce((a, x) => a + people(x), 0)
  const out = new Map<number, Rgb>()
  ;[...families.values()].sort((a, b) => sum(b) - sum(a) || a[0]! - b[0]!).forEach((f, rank) => {
    f.sort((a, b) => people(b) - people(a) || a - b).forEach((x, k) => out.set(x, seriesColor(rank, k)))
  })
  return out
}

/** Family colour of a resource kind. */
export const depositColor = (kind: DepositKind): string => DEPOSIT_FAMILIES.find((f) => (f.kinds as readonly string[]).includes(kind))?.color ?? DEPOSIT_FAMILIES[0].color
export const depositOrder = (kind: DepositKind): number => DEPOSIT_KINDS.indexOf(kind)
