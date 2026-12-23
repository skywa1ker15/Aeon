/**
 * Everything drawn over the coloured planet: graticule, rivers, routes, wars, places and names.
 * Paths are built once per world, viewer and central meridian in map units, then only transformed.
 */
import { cellSizeKm, isLand } from '../../../sim/core/geo.ts'
import { MAX_NEIGHBORS } from '../../../sim/core/grid.ts'
import type { GeoFeature, Settlement, World } from '../../../sim/types.ts'
import type { Selection } from '../../state/store.ts'
import { cssColor, formatPercent, humanize } from '../../ui/kit.tsx'
import { livingSettlements } from './areas.ts'
import type { Seen } from './areas.ts'
import { shoreLine } from './glmap.ts'
import type { Camera } from './glmap.ts'
import { depositColor, depositOrder } from './layers.ts'
import type { LayerView } from './layers.ts'
import { INK } from './palette.ts'
import { HALF_HEIGHT, HALF_WIDTH, heightOf, inverse, projectGrid, stretchOf, wrap } from './projection.ts'

export interface Shown { settlements: boolean; routes: boolean; wars: boolean; hazards: boolean; names: boolean; rivers: boolean; grid: boolean }
export interface MarkData {
  world: World
  layer: LayerView
  seen: Seen
  shown: Shown
  /** Ringed place, or null. */
  selected: { cell: number } | null
  /** The only kind of deposit drawn, '' = all. */
  deposit: string
}
/** Something under the pointer. */
export interface Hit { selection: Selection; cell: number; title: string; text: string }
interface Mark extends Hit { x: number; y: number; r: number }
interface Box { x: number; y: number; w: number; h: number }
interface Label { text: string; cell: number; font: string; color: string; place: 'centre' | 'beside'; gap: number; need: number }

const RAD = Math.PI / 180
const FONT = "'Instrument Sans Variable', ui-sans-serif, system-ui, sans-serif"
const TEXT = '#f1eee7'
const bone = (a: number): string => `rgb(${INK.bone} / ${a})`
/** Discharge classes: at least this much water, line width in px, zoom from which it is drawn. */
const RIVER_CLASSES = [[60, 1.9, 0], [16, 1.3, 0], [5, 1, 1.9], [1.2, 0.8, 4]] as const
/** Offsets in line heights and text widths tried for names of areas, nearest first. */
const CENTRE_SPOTS: [number, number][] = [[0, 0], [-1.1, 0], [1.1, 0], [0, 0.3], [0, -0.3], [-2.1, 0], [2.1, 0], [-1.2, 0.35], [1.2, -0.35], [-3.2, 0], [3.2, 0]]
/** Wild places are named in bone, water in blue. */
const WET = new Set<GeoFeature['kind']>(['ocean', 'sea', 'lake', 'river'])
const BROAD = new Set<GeoFeature['kind']>(['continent', 'ocean', 'sea', 'desert', 'forest', 'mountains', 'island', 'lake'])

function planetOutline(): Path2D {
  const path = new Path2D()
  for (const side of [1, -1]) for (let i = -90; i <= 90; i++) path[side === 1 && i === -90 ? 'moveTo' : 'lineTo'](side * Math.PI * stretchOf(i * RAD), heightOf(side * i * RAD))
  path.closePath()
  return path
}

export class Marks {
  private data: MarkData | null = null
  private centre = NaN
  private outline = planetOutline()
  private rivers: Path2D[] = []
  private routes: { path: Path2D; sea: boolean; blocked: boolean; width: number }[] = []
  private grids: [coarse: Path2D, fine: Path2D] = [new Path2D(), new Path2D()]
  private widths = new Map<string, number>()
  private marks: Mark[] = []

  setData(d: MarkData): void {
    const same = this.data?.world === d.world && this.data.seen === d.seen
    this.data = d
    if (!same) this.centre = NaN
  }
  /** Text widths change once the web font has loaded. */
  forgetText(): void { this.widths.clear() }

  /** Map position of a cell. */
  position(cell: number, centre: number): [number, number] {
    const p = projectGrid(this.data!.world.planet.grid)
    return [wrap(p.east[cell]! - centre) * p.stretch[cell]!, p.height[cell]!]
  }

  private rebuild(centre: number): void {
    this.centre = centre
    const { world: w, seen } = this.data!, p = w.planet, g = p.grid, pr = projectGrid(g)
    const lonOf = (c: number): number => wrap(pr.east[c]! - centre)
    // Lines pass a little beside the cell centres, always the same way, so they do not trace the grid.
    const loose = 0.26 * (cellSizeKm(p) / p.radiusKm)
    const nodeX = (c: number, lon: number): number => (lon + Math.sin(c * 12.9898) * loose) * pr.stretch[c]!
    const nodeY = (c: number): number => pr.height[c]! + Math.sin(c * 78.233) * loose * 0.86
    /** Node of a neighbour on the same side of the map edge as `lon`. */
    const beside = (lon: number, from: number, to: number): [number, number, number] => {
      const l = lon + wrap(pr.east[to]! - pr.east[from]!)
      return [nodeX(to, l), nodeY(to), l]
    }

    const shore = shoreLine(p)
    this.rivers = RIVER_CLASSES.map(() => new Path2D())
    const drawn = (c: number): boolean => p.river[c]! >= RIVER_CLASSES.at(-1)![0] && isLand(p, c) && seen(c)
    for (let c = 0; c < g.count; c++) {
      if (!drawn(c)) continue
      const lon = lonOf(c), x = nodeX(c, lon), y = nodeY(c)
      const d = p.downstream[c]!
      let ex = x, ey = y
      if (d >= 0 && seen(d)) {
        // Half way the next cell takes over. Into water the line stops at the coast, on the straight between the centres.
        if (isLand(p, d)) { const [dx, dy] = beside(lon, c, d); ex = (x + dx) / 2; ey = (y + dy) / 2 } else {
          const t = shore[c]! / (shore[c]! - shore[d]!), cx = lon * pr.stretch[c]!, cy = pr.height[c]!
          ex = cx + ((lon + wrap(pr.east[d]! - pr.east[c]!)) * pr.stretch[d]! - cx) * t; ey = cy + (pr.height[d]! - cy) * t
        }
      }
      let source = true
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const u = g.neighbors[c * MAX_NEIGHBORS + k]!
        if (u < 0 || p.downstream[u] !== c || !drawn(u)) continue
        source = false
        const [ux, uy] = beside(lon, c, u), path = this.rivers[classOf(p.river[u]!)]!
        path.moveTo((x + ux) / 2, (y + uy) / 2)
        path.quadraticCurveTo(x, y, ex, ey)
      }
      // A stream that is born and ends in the same cell is too short to draw.
      if (source && d >= 0 && isLand(p, d)) { const path = this.rivers[classOf(p.river[c]!)]!; path.moveTo(x, y); path.lineTo(ex, ey) }
    }

    const open = w.tradeRoutes.filter((r) => r.closedTick < 0)
    const most = Math.max(1e-6, ...open.map((r) => r.volume))
    this.routes = open.map((r) => {
      const a = w.settlements.get(r.from)?.cell, b = w.settlements.get(r.to)?.cell
      const cells = [...(a === undefined ? [] : [a]), ...r.path, ...(b === undefined ? [] : [b])].filter((c, i, all) => c !== all[i - 1])
      const path = new Path2D()
      let lon = 0, px = 0, py = 0, pen = false
      cells.forEach((c, i) => {
        if (!seen(c)) { pen = false; return }
        if (!pen || i === 0) { lon = lonOf(c); px = nodeX(c, lon); py = nodeY(c); path.moveTo(px, py); pen = true; return }
        let [x, y, l] = beside(lon, cells[i - 1]!, c)
        path.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2)
        if (i === cells.length - 1 || !seen(cells[i + 1]!)) path.lineTo(x, y)
        // Past the edge of the map the line continues on the other side.
        if (Math.abs(l) > Math.PI) { l = wrap(l); x = nodeX(c, l); path.moveTo(x, y) }
        lon = l; px = x; py = y
      })
      return { path, sea: r.bySea, blocked: r.blockedBy > 0, width: 0.9 + 1.5 * Math.sqrt(r.volume / most) }
    })

    this.grids = [30, 10].map((step) => {
      const path = new Path2D()
      for (let la = -90 + step; la < 90; la += step) { const y = heightOf(la * RAD), x = Math.PI * stretchOf(la * RAD); path.moveTo(-x, y); path.lineTo(x, y) }
      for (let lo = -180; lo < 180; lo += step) {
        const l = wrap(lo * RAD - centre)
        for (let la = -90; la <= 90; la += 3) path[la === -90 ? 'moveTo' : 'lineTo'](l * stretchOf(la * RAD), heightOf(la * RAD))
      }
      return path
    }) as [Path2D, Path2D]
  }

  /** `cam.scale` is device pixels per map unit; width and height are CSS pixels. `aim` draws the keyboard mark. */
  draw(ctx: CanvasRenderingContext2D, cam: Camera, width: number, height: number, dpr: number, fit: number, aim: boolean): void {
    const d = this.data
    if (!d) return
    if (cam.centre !== this.centre) this.rebuild(cam.centre)
    const { world: w, seen, shown } = d
    const scale = cam.scale / dpr, zoom = cam.scale / fit
    const ox = width / 2 - cam.x * scale, oy = height / 2 + cam.y * scale
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    ctx.setTransform(dpr * scale, 0, 0, -dpr * scale, dpr * ox, dpr * oy)
    ctx.lineJoin = ctx.lineCap = 'round'
    const stroke = (path: Path2D, color: string, px: number, dash: number[] = []): void => {
      ctx.strokeStyle = color; ctx.lineWidth = px / scale; ctx.setLineDash(dash.map((x) => x / scale)); ctx.stroke(path)
    }
    ctx.save()
    ctx.clip(this.outline)
    if (shown.grid) stroke(this.grids[zoom > 3.5 ? 1 : 0], bone(0.11), 1)
    if (shown.rivers) RIVER_CLASSES.forEach(([, px, from], i) => { if (zoom >= from) stroke(this.rivers[i]!, `rgb(${d.layer.natural ? '146 190 208' : INK.water} / ${d.layer.natural ? 0.9 : 0.62})`, px * Math.min(2.2, zoom ** 0.35)) })
    if (shown.routes) for (const r of this.routes) {
      stroke(r.path, `rgb(${INK.ground} / 0.55)`, r.width + 2)
      stroke(r.path, `rgb(${r.blocked ? INK.bad : INK.sun} / 0.9)`, r.width, r.blocked ? [2, 5] : r.sea ? [6, 4] : [])
    }
    ctx.restore()
    stroke(this.outline, bone(0.3), 1)
    ctx.setLineDash([])
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const px = (cell: number): [number, number] => { const [x, y] = this.position(cell, cam.centre); return [ox + x * scale, oy - y * scale] }
    const inside = (x: number, y: number, m = 20): boolean => x > -m && y > -m && x < width + m && y < height + m
    const marks: Mark[] = [], labels: Label[] = [], taken: Box[] = [], dots: Box[] = []
    const mark = (cell: number, r: number, hit: Omit<Hit, 'cell'>): [number, number] | null => {
      if (!seen(cell)) return null
      const [x, y] = px(cell)
      if (!inside(x, y)) return null
      marks.push({ ...hit, cell, x, y, r })
      dots.push({ x: x - r - 1, y: y - r - 1, w: 2 * r + 2, h: 2 * r + 2 })
      return [x, y]
    }
    const edge = (): void => { ctx.strokeStyle = `rgb(${INK.ground} / 0.85)`; ctx.lineWidth = 2.5; ctx.stroke() }
    const cellPx = scale * (cellSizeKm(w.planet) / w.planet.radiusKm)
    const across = (cells: number): number => 2 * Math.sqrt(cells / Math.PI) * cellPx

    for (const a of d.layer.labels) {
      const size = Math.round(Math.max(13, Math.min(21, 10 + across(a.size) * 0.06)))
      labels.push({ text: a.text, cell: a.cell, font: `600 ${size}px ${FONT}`, color: TEXT, place: 'centre', gap: 0, need: across(a.size) * 1.7 })
    }
    const natural = [...w.planet.features].filter((f) => f.name !== '' && seen(f.cell)).sort((a, b) => b.size - a.size)
    const nature = (f: GeoFeature): Label => ({
      text: f.name, cell: f.cell, font: `450 ${BROAD.has(f.kind) ? Math.round(Math.max(12, Math.min(17, 10 + across(f.size) * 0.03))) : 12}px ${FONT}`,
      color: WET.has(f.kind) ? '#a3c8d8' : '#cdcac1', place: BROAD.has(f.kind) ? 'centre' : 'beside', gap: 4, need: BROAD.has(f.kind) ? across(f.size) * 1.15 : cellPx * 9,
    })
    // Seas and continents come before towns, smaller features after them.
    labels.push(...natural.filter((f) => f.kind === 'ocean' || f.kind === 'continent').map(nature))

    if (d.layer.id === 'plates') for (const v of w.planet.volcanoes) {
      const at = mark(v.cell, 5, { selection: { kind: 'cell', id: v.cell }, title: v.name || 'Unnamed volcano', text: v.lastEruptionTick >= 0 ? `Volcano, last erupted in year ${Math.floor(v.lastEruptionTick / 4).toLocaleString('en')}` : 'Volcano, no eruption on record' })
      if (!at) continue
      ctx.beginPath(); ctx.moveTo(at[0], at[1] - 5); ctx.lineTo(at[0] + 5, at[1] + 4); ctx.lineTo(at[0] - 5, at[1] + 4); ctx.closePath()
      edge(); ctx.fillStyle = bone(0.95); ctx.fill()
    }
    const sites = d.layer.id === 'resources' ? w.planet.deposits.filter((x) => x.discovered && (d.deposit === '' || x.kind === d.deposit) && seen(x.cell)) : []
    // Many sites are drawn smaller until the view is close, and ore and fuel are named before stone and clay.
    const spare = sites.length > 150 ? Math.min(1, 0.5 + zoom * 0.09) : 1
    for (const x of sites.sort((a, b) => depositOrder(b.kind) - depositOrder(a.kind))) {
      const left = x.remaining / Math.max(1, x.initial), r = (3.2 + 2.2 * Math.sqrt(Math.max(0, left))) * spare
      const at = mark(x.cell, r, { selection: { kind: 'cell', id: x.cell }, title: `${humanize(x.kind)} deposit`, text: `${formatPercent(left)} left` })
      if (!at) continue
      ctx.beginPath(); ctx.moveTo(at[0], at[1] - r); ctx.lineTo(at[0] + r, at[1]); ctx.lineTo(at[0], at[1] + r); ctx.lineTo(at[0] - r, at[1]); ctx.closePath()
      edge(); ctx.fillStyle = depositColor(x.kind); ctx.fill()
      if (d.deposit === '' && (depositOrder(x.kind) >= 3 || zoom > 3)) labels.push({ text: humanize(x.kind), cell: x.cell, font: `500 12px ${FONT}`, color: depositColor(x.kind), place: 'beside', gap: r + 4, need: Infinity })
    }

    if (shown.settlements) {
      const places = livingSettlements(w).sort((a, b) => a.population - b.population)
      const shrink = places.length > 120 ? Math.min(1, 0.62 + zoom * 0.12) : 1
      const names: Label[] = []
      for (const s of places) {
        const civ = s.civId ? w.civs.get(s.civId) : undefined, capital = civ?.capitalId === s.id
        const r = (1.2 + 0.95 * Math.log10(Math.max(10, s.population))) * shrink
        const at = mark(s.cell, r, { selection: { kind: 'settlement', id: s.id }, title: s.name, text: settlementLine(w, s) })
        if (!at) continue
        const [x, y] = at
        ctx.beginPath(); ctx.arc(x, y, r, 0, 7); edge()
        if (s.mobile) { ctx.strokeStyle = bone(0.95); ctx.lineWidth = 1.4; ctx.stroke() } else { ctx.fillStyle = bone(0.95); ctx.fill() }
        if (capital) { ctx.beginPath(); ctx.arc(x, y, r + 2.6, 0, 7); ctx.strokeStyle = bone(0.95); ctx.lineWidth = 1.2; ctx.stroke() }
        if (shown.wars && s.besiegedBy) { ctx.beginPath(); ctx.arc(x, y, r + 5, 0, 7); ctx.strokeStyle = `rgb(${INK.bad})`; ctx.lineWidth = 1.8; ctx.setLineDash([3, 2.5]); ctx.stroke(); ctx.setLineDash([]) }
        names.push({ text: s.name, cell: s.cell, font: `${capital ? 600 : 500} ${capital ? 13.5 : 12.5}px ${FONT}`, color: capital ? TEXT : '#dedbd3', place: 'beside', gap: r + (capital ? 6 : 4), need: Infinity })
      }
      // Capitals and large places claim their space first.
      names.reverse().sort((a, b) => Number(b.font.startsWith('600')) - Number(a.font.startsWith('600')))
      labels.push(...names.slice(0, 160))
    }

    if (shown.wars) for (const war of w.wars) {
      if (war.endTick >= 0) continue
      const side = (ids: number[]): string => ids.map((x) => w.civs.get(x)?.name).filter(Boolean).join(', ')
      const text = `${war.name}. ${side(war.attackers)} against ${side(war.defenders)}`
      for (const b of war.battles.slice(-12)) {
        const at = mark(b.cell, 5, { selection: { kind: 'war', id: war.id }, title: b.name, text })
        if (!at) continue
        ctx.beginPath(); for (const s of [1, -1]) { ctx.moveTo(at[0] - 4, at[1] - 4 * s); ctx.lineTo(at[0] + 4, at[1] + 4 * s) }
        ctx.strokeStyle = `rgb(${INK.ground} / 0.85)`; ctx.lineWidth = 5; ctx.stroke()
        ctx.strokeStyle = `rgb(${INK.bad})`; ctx.lineWidth = 2; ctx.stroke()
      }
      const last = war.battles.at(-1)
      if (last && seen(last.cell)) labels.unshift({ text: last.name, cell: last.cell, font: `500 12.5px ${FONT}`, color: 'rgb(238 158 138)', place: 'beside', gap: 9, need: Infinity })
    }
    if (shown.wars) for (const a of w.armies) {
      const at = mark(a.cell, 6, { selection: { kind: 'war', id: a.warId }, title: a.name, text: `${a.soldiers.length.toLocaleString('en')} soldiers, ${a.state}` })
      if (!at) continue
      const [x, y] = at
      if (a.targetCell >= 0 && a.targetCell !== a.cell && seen(a.targetCell)) {
        const [tx, ty] = px(a.targetCell)
        if (Math.abs(tx - x) < width / 2) { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.strokeStyle = `rgb(${INK.bad} / 0.8)`; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]) }
      }
      ctx.beginPath(); ctx.rect(x - 5.5, y - 3.5, 11, 7); edge()
      ctx.fillStyle = cssColor(w.civs.get(a.civId)?.color ?? 0xb4b2aa); ctx.fill()
      ctx.strokeStyle = `rgb(${INK.bad})`; ctx.lineWidth = 1.4; ctx.stroke()
    }
    if (shown.hazards) for (const h of w.hazards) if (seen(h.cell)) labels.push({ text: h.name || humanize(h.kind), cell: h.cell, font: `500 12.5px ${FONT}`, color: '#f0c493', place: 'centre', gap: 0, need: cellPx > 2.6 ? Infinity : 0 })
    labels.push(...natural.filter((f) => f.kind !== 'ocean' && f.kind !== 'continent').map(nature))

    if (d.selected && seen(d.selected.cell)) {
      const [x, y] = px(d.selected.cell)
      ctx.beginPath(); ctx.arc(x, y, 11, 0, 7); ctx.strokeStyle = `rgb(${INK.ground} / 0.8)`; ctx.lineWidth = 4; ctx.stroke()
      ctx.strokeStyle = `rgb(${INK.sun})`; ctx.lineWidth = 2; ctx.stroke()
    }
    if (shown.names) this.write(ctx, labels, px, taken, dots, width, height, [oy - HALF_HEIGHT * scale, oy + HALF_HEIGHT * scale])
    if (shown.grid) this.degrees(ctx, cam, width, height, scale, ox, oy, zoom > 3.5 ? 10 : 30, taken)
    if (aim) {
      const x = width / 2, y = height / 2
      ctx.beginPath(); for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { ctx.moveTo(x + a * 5, y + b * 5); ctx.lineTo(x + a * 14, y + b * 14) }
      ctx.strokeStyle = `rgb(${INK.ground} / 0.85)`; ctx.lineWidth = 4; ctx.stroke()
      ctx.strokeStyle = `rgb(${INK.sun})`; ctx.lineWidth = 1.6; ctx.stroke()
    }
    this.marks = marks
  }

  private measure(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    const key = font + text
    let w = this.widths.get(key)
    if (w === undefined) { ctx.font = font; w = ctx.measureText(text).width; this.widths.set(key, w) }
    return w
  }

  /** Greedy placement in priority order: a name that finds no free spot is left out. */
  private write(ctx: CanvasRenderingContext2D, labels: Label[], px: (c: number) => [number, number], taken: Box[], dots: Box[], width: number, height: number, sheet: [number, number]): void {
    const hits = (b: Box, list: Box[]): boolean => list.some((o) => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y)
    const used = new Set<string>()
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.lineJoin = 'round'
    for (const l of labels) {
      const [x, y] = px(l.cell)
      if (x < 0 || y < 0 || x > width || y > height || used.has(l.text + l.cell)) continue
      const w = this.measure(ctx, l.font, l.text)
      if (w > l.need) continue
      const h = parseFloat(l.font.split(' ')[1]!) * 1.15
      const spots: [number, number][] = l.place === 'centre'
        ? CENTRE_SPOTS.map(([k, i]) => [x - w / 2 + i * w, y + k * h])
        : [[x + l.gap, y], [x - l.gap - w, y], [x - w / 2, y - l.gap - h / 2], [x - w / 2, y + l.gap + h / 2]]
      const top = Math.max(4, sheet[0] + 3), bottom = Math.min(height - 4, sheet[1] - 3)
      const free = (dodge: boolean): [number, number] | undefined => spots.find(([sx, sy]) => {
        const b = { x: sx - 2, y: sy - h / 2, w: w + 4, h }
        return b.x > 4 && b.x + b.w < width - 4 && b.y > top && b.y + b.h < bottom && !hits(b, taken) && !(dodge && hits(b, dots))
      })
      const at = free(true) ?? (l.place === 'centre' ? free(false) : undefined)
      if (!at) continue
      used.add(l.text + l.cell)
      taken.push({ x: at[0] - 3, y: at[1] - h / 2 - 1, w: w + 6, h: h + 2 })
      ctx.font = l.font
      ctx.strokeStyle = `rgb(${INK.ground} / 0.72)`
      ctx.lineWidth = 2.8
      ctx.strokeText(l.text, at[0], at[1])
      ctx.fillStyle = l.color
      ctx.fillText(l.text, at[0], at[1])
    }
  }

  /** Degrees along the left and, when zoomed in, the lower edge. */
  private degrees(ctx: CanvasRenderingContext2D, cam: Camera, width: number, height: number, scale: number, ox: number, oy: number, step: number, taken: Box[]): void {
    ctx.font = `450 12px ${FONT}`
    ctx.textBaseline = 'middle'
    ctx.fillStyle = 'rgb(160 158 151)'
    const put = (text: string, x: number, y: number): void => {
      const w = this.measure(ctx, ctx.font, text), b = { x: x - 3, y: y - 8, w: w + 6, h: 16 }
      if (taken.some((o) => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y)) return
      ctx.strokeStyle = `rgb(${INK.ground} / 0.72)`; ctx.lineWidth = 3
      ctx.strokeText(text, x, y); ctx.fillText(text, x, y)
      taken.push(b)
    }
    for (let la = -90 + step; la < 90; la += step) {
      const y = oy - heightOf(la * RAD) * scale
      if (y < 14 || y > height - 14) continue
      const text = la === 0 ? 'Equator' : `${Math.abs(la)}° ${la > 0 ? 'N' : 'S'}`
      put(text, Math.max(10, ox - Math.PI * stretchOf(la * RAD) * scale - 10 - this.measure(ctx, ctx.font, text)), y)
    }
    const low = inverse(0, (oy - (height - 14)) / scale)
    if (!low) return
    for (let lo = -180; lo < 180; lo += step) {
      const x = ox + wrap(lo * RAD - cam.centre) * stretchOf(low.lat) * scale
      if (x > 70 && x < width - 40) put(lo === 0 || lo === -180 ? `${Math.abs(lo)}°` : `${Math.abs(lo)}° ${lo > 0 ? 'E' : 'W'}`, x + 5, height - 14)
    }
  }

  /** Nearest mark within reach of a point in CSS pixels. */
  hit(x: number, y: number, reach: number): Hit | null {
    let best: Mark | null = null, bd = Infinity
    for (const m of this.marks) {
      const d = Math.hypot(m.x - x, m.y - y) - m.r
      // Later marks lie on top.
      if (d < reach && d <= Math.max(bd, 0)) { bd = d; best = m }
    }
    return best
  }
}

export const MAP_WIDTH = HALF_WIDTH * 2, MAP_HEIGHT = HALF_HEIGHT * 2
const classOf = (v: number): number => { const i = RIVER_CLASSES.findIndex(([min]) => v >= min); return i < 0 ? RIVER_CLASSES.length - 1 : i }

/** "Town of 1,240 people in Tarvi" */
export function settlementLine(w: World, s: Settlement): string {
  const people = `${s.population.toLocaleString('en')} ${s.population === 1 ? 'person' : 'people'}`
  if (s.endedTick >= 0) return `Abandoned ${s.kind}, at most ${s.peakPopulation.toLocaleString('en')} people`
  const civ = s.civId ? w.civs.get(s.civId) : undefined, holder = s.occupierId ? w.civs.get(s.occupierId) : undefined
  return `${humanize(s.kind)} of ${people}${civ ? ` in ${civ.name}` : ''}${holder ? `, occupied by ${holder.name}` : ''}${s.besiegedBy ? ', under siege' : ''}`
}
