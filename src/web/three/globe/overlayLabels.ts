/**
 * Names on the globe. Text is drawn once into a canvas atlas and shown as screen-aligned quads in a single draw call.
 * A few times per second the labels are placed: most important first, no overlaps, nothing behind the planet, at most 60.
 */
import * as THREE from 'three'
import { hashString } from '../../../sim/core/rng.ts'
import type { Selection } from '../../state/store.ts'
import type { GeoFeature, World } from '../../../sim/types.ts'
import { KNOWN } from './overlayAreas.ts'
import { GROUP, roomFor, type Mark } from './overlayMarks.ts'
import { LIFT, radiusOf, type GroundShape } from './overlayShape.ts'
import { GLSL_OUTPUT, hashArray, mixHex, ORDER, overlayMaterial, overlayMesh, TONE, writeColor, type SharedUniforms } from './overlayShared.ts'

const MAX_SHOWN = 60, MAX_CANDIDATES = 320, MAX_SIGNS = 140, ATLAS_W = 2048
/** Seconds between two placements while the view moves. */
const PLACE_EVERY = 0.12
const FONT = '"Instrument Sans Variable", ui-sans-serif, system-ui, sans-serif'

interface Style { px: number; weight: number; italic?: boolean; caps?: boolean; /** Extra space between letters, in em. */ spacing?: number; color: number; icon?: boolean }
interface Label {
  text: string; style: Style; cell: number; x: number; y: number; z: number; priority: number
  /** Angular radius of the thing named; 0 for points. */
  span: number
  /** Share of the label's width the thing must fill on screen before its name appears. */
  need: number
  /** The sign this name belongs to; the name appears together with it. */
  mark: Mark | null
  selection: Selection | null
}

const vertex = /* glsl */ `
uniform vec2 uAtlas; uniform float uRaster, uSnap;
attribute vec3 aPos, aState; attribute vec4 aRect, aTint;
varying vec2 vUv; varying vec4 vTint;
void main() {
  // aRect: x, y, width, height in atlas texels. aState: offset of the centre in px, opacity.
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(aPos, 1.0);
  float alpha = aState.z * limb((modelMatrix * vec4(aPos, 1.0)).xyz);
  vec2 size = aRect.zw / uRaster * uDpr, at = (clip.xy / clip.w * 0.5 + 0.5) * uView + aState.xy * uDpr - size * 0.5;
  // While the view rests, texels fall exactly on pixels.
  at = mix(at, floor(at + 0.5), uSnap) + (position.xy * 0.5 + 0.5) * size;
  vUv = (aRect.xy + vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5) * aRect.zw) / uAtlas;
  vTint = vec4(aTint.rgb, alpha);
  gl_Position = alpha < 0.01 || clip.w <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(at / uView * 2.0 - 1.0, 0.0, 1.0);
}`
const fragment = /* glsl */ `
uniform sampler2D uText;
varying vec2 vUv; varying vec4 vTint;
void main() {
  // Red = letters, green = the soft dark halo that keeps them readable on any ground.
  vec2 t = texture(uText, vUv).rg;
  float a = max(t.r, t.g * 0.78);
  if (a < 0.01) discard;
  gl_FragColor = vec4(mix(vec3(0.004, 0.006, 0.007), vTint.rgb * 1.12, t.r / max(a, 1e-3)), a * vTint.a);
  ${GLSL_OUTPUT}
}`

type AreaKind = GeoFeature['kind']
const FEATURE: Record<AreaKind, Style & { need: number; rank: number }> = {
  continent: { px: 15, weight: 500, caps: true, spacing: 0.42, color: 0xcfc8b6, need: 1.1, rank: 210 },
  ocean: { px: 16, weight: 400, italic: true, spacing: 0.3, color: 0x9fc4d4, need: 1, rank: 420 },
  sea: { px: 13.5, weight: 400, italic: true, spacing: 0.16, color: 0x9fc4d4, need: 0.9, rank: 380 },
  lake: { px: 11.5, weight: 450, italic: true, color: 0x9fc4d4, need: 0.95, rank: 170 },
  river: { px: 11, weight: 450, italic: true, color: 0x9fc4d4, need: 0.9, rank: 150 },
  island: { px: 11.5, weight: 500, spacing: 0.06, color: 0xcfc8b6, need: 0.5, rank: 190 },
  mountains: { px: 11.5, weight: 600, caps: true, spacing: 0.2, color: 0xd2c3ab, need: 0.75, rank: 260 },
  desert: { px: 11.5, weight: 500, caps: true, spacing: 0.24, color: 0xdcc08e, need: 0.85, rank: 180 },
  forest: { px: 11.5, weight: 500, caps: true, spacing: 0.24, color: 0xa9c3a0, need: 0.95, rank: 140 },
  peak: { px: 11, weight: 500, color: 0xd2c3ab, need: 0, rank: 160, icon: true },
  volcano: { px: 11, weight: 500, color: 0xe0a48c, need: 0, rank: 230, icon: true },
}
/** Places tried for a name: around its sign, or for areas the middle and then a little below or above it. */
const SIDES = [[1, 0], [-1, 0], [0, -1], [0, 1]] as const, SHIFTS = [0, -1, 1, -2, 2] as const

export class LabelOverlay {
  readonly mesh: THREE.Mesh
  private labels: Label[] = []
  /** Settlement signs, most important first. Names keep clear of them. */
  private signs: Mark[] = []
  private readonly atlas: Atlas
  private readonly uniforms
  private readonly material: THREE.ShaderMaterial
  private readonly geometry = new THREE.InstancedBufferGeometry()
  private readonly state = new Float32Array(MAX_CANDIDATES * 3)
  private readonly goal = new Uint8Array(MAX_CANDIDATES)
  private readonly side = new Int8Array(MAX_CANDIDATES)
  private readonly order: number[] = []
  /** Screen boxes taken in the current placement: x0, y0, x1, y1 in px, and the label they belong to (-1 = a sign). */
  private readonly boxes = new Float32Array((MAX_SHOWN + MAX_SIGNS) * 4)
  private readonly boxOf = new Int16Array(MAX_SHOWN + MAX_SIGNS)
  private boxCount = 0
  /** Results of look and project: distance to the eye, position on screen. */
  private away = 1
  private sx = 0
  private sy = 0
  private readonly view = new THREE.Matrix4()
  private readonly seen = new THREE.Matrix4()
  private wait = 0
  private stale = true
  private key = 0
  private readonly byWeight = (a: number, b: number): number => this.rank(b) - this.rank(a)
  private emphasis: Selection | null = null
  /** Under the exploration veil: how well each cell is known. Names of unknown places stay hidden. */
  private known: Uint8Array | null = null

  constructor(shared: SharedUniforms, raster: number) {
    const atlasHeight = raster > 1.3 ? 2048 : 1024
    this.atlas = new Atlas(raster, atlasHeight)
    this.uniforms = { uText: { value: this.atlas.texture }, uAtlas: { value: new THREE.Vector2(ATLAS_W, atlasHeight) }, uRaster: { value: raster }, uSnap: { value: 1 } }
    this.material = overlayMaterial(shared, vertex, fragment, this.uniforms)
    this.material.depthTest = false
    const g = this.geometry
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3))
    g.setIndex([0, 1, 2, 0, 2, 3])
    g.setAttribute('aPos', new THREE.InstancedBufferAttribute(new Float32Array(MAX_CANDIDATES * 3), 3))
    g.setAttribute('aRect', new THREE.InstancedBufferAttribute(new Float32Array(MAX_CANDIDATES * 4), 4))
    g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Uint8Array(MAX_CANDIDATES * 4), 4, true))
    g.setAttribute('aState', new THREE.InstancedBufferAttribute(this.state, 3).setUsage(THREE.DynamicDrawUsage))
    g.instanceCount = 0
    this.mesh = overlayMesh(g, this.material, ORDER.labels, 'labels')
    // Redraw once the interface font has arrived.
    void document.fonts?.load(`600 16px ${FONT}`).then(() => { this.atlas.clear(); this.layoutText() })
  }

  rebuild(world: World, shape: GroundShape, marks: Mark[]): boolean {
    let key = hashArray(world.planet.owner, shape.key)
    for (const s of world.settlements) if (s.endedTick < 0) key = hashArray([s.id, s.cell, s.population >> 3, hashString(s.name)], key)
    for (const c of world.civs) key = hashArray([c.id, c.endedTick, c.color, c.capitalId, hashString(c.name)], key)
    for (const f of world.planet.features) key = hashArray([hashString(f.name), f.cell], key)
    for (const h of world.hazards) key = hashArray([h.id], key)
    if (key === this.key) return false
    this.key = key
    const shown = new Map<string, { side: number; state: Float32Array }>()
    this.labels.forEach((l, i) => { if (this.goal[i]) shown.set(idOf(l), { side: this.side[i]!, state: this.state.slice(i * 3, i * 3 + 3) }) })

    const labels: Label[] = [], P = world.planet.grid.pos, count = world.planet.grid.count
    const add = (cell: number, l: Omit<Label, 'cell' | 'x' | 'y' | 'z'>): void => {
      if (cell < 0 || cell >= count || !l.text) return
      const r = radiusOf(shape, cell) + LIFT * 2
      labels.push({ ...l, cell, x: P[cell * 3]! * r, y: P[cell * 3 + 1]! * r, z: P[cell * 3 + 2]! * r })
    }
    for (const t of territories(world)) {
      const civ = world.civs.get(t.civId)
      if (!civ || civ.endedTick >= 0) continue
      const big = Math.sqrt(t.cells / count)
      add(t.cell, { text: civ.name, style: { px: Math.round(Math.min(24, 14 + big * 75)), weight: 650, caps: true, spacing: 0.24, color: mixHex(civ.color, 0xfff6e6, 0.42) }, priority: 900 + big * 1000, span: 2 * big, need: 0.62, mark: null, selection: { kind: 'civ', id: civ.id } })
    }
    for (const m of marks) {
      if (m.group !== GROUP.places) continue
      const s = world.settlements.get(m.selection.id)
      if (!s) continue
      const px = m.capital ? 14 : s.population >= 1000 ? 13.5 : 12.5
      add(s.cell, { text: s.name, style: { px, weight: m.capital ? 650 : 550, color: TONE.bone }, priority: 300 + Math.log2(1 + s.population) * 38 + (m.capital ? 260 : 0), span: 0, need: 0, mark: m, selection: m.selection })
    }
    for (const f of world.planet.features) {
      if (!f.name) continue
      const look = FEATURE[f.kind], point = f.kind === 'peak' || f.kind === 'volcano'
      const span = point ? 0 : f.kind === 'river' ? f.size * shape.form.spacing * 0.35 : 2 * Math.sqrt(f.size / count)
      add(f.cell, { text: f.name, style: look, priority: look.rank + (point ? f.size / 200 : Math.min(150, span * 200)), span, need: look.need, mark: null, selection: null })
    }
    for (const h of world.hazards) add(h.cell, { text: h.name, style: { px: 12, weight: 500, italic: true, color: 0xf0b49a }, priority: 340 + h.severity * 200, span: 2 * Math.sqrt(Math.max(1, h.cells.length) / count), need: 0.35, mark: null, selection: h.eventId ? { kind: 'event', id: h.eventId } : null })

    labels.sort((a, b) => b.priority - a.priority)
    labels.length = Math.min(labels.length, MAX_CANDIDATES)
    this.labels = labels
    this.signs = marks.filter((m) => m.group === GROUP.places).slice(0, MAX_SIGNS)
    labels.forEach((l, i) => {
      const was = shown.get(idOf(l))
      this.goal[i] = was ? 1 : 0
      this.side[i] = was?.side ?? 0
      if (was) this.state.set(was.state, i * 3)
      else this.state[i * 3 + 2] = 0
    })
    this.order.length = 0
    for (let i = 0; i < labels.length; i++) this.order.push(i)
    this.layoutText()
    return true
  }

  /** Makes sure every text is in the atlas and refreshes the static attributes. */
  private layoutText(): void {
    const g = this.geometry, pos = g.getAttribute('aPos').array as Float32Array, rect = g.getAttribute('aRect').array as Float32Array, tint = g.getAttribute('aTint').array as Uint8Array
    if (!this.labels.every((l) => this.atlas.get(l.text, l.style))) {
      // Full: start over with only what is needed now, most important first.
      this.atlas.clear()
      for (const l of this.labels) this.atlas.get(l.text, l.style)
    }
    this.labels.forEach((l, i) => {
      pos[i * 3] = l.x; pos[i * 3 + 1] = l.y; pos[i * 3 + 2] = l.z
      rect.set(this.atlas.get(l.text, l.style) ?? [0, 0, 0, 0], i * 4)
      writeColor(tint, i * 4, l.style.color)
    })
    for (const name of ['aPos', 'aRect', 'aTint', 'aState']) g.getAttribute(name).needsUpdate = true
    g.instanceCount = this.labels.length
    this.stale = true
  }

  private rank(i: number): number {
    const l = this.labels[i]!, e = this.emphasis
    return l.priority + (this.goal[i] ? 45 : 0) + (e && l.selection && e.kind === l.selection.kind && e.id === l.selection.id ? 1e5 : 0)
  }

  /** Places the names again soon, for changes the camera does not show. */
  refresh(): void { this.stale = true }

  /** width and height are the view in px. Runs every frame; places labels a few times per second and only when something moved. */
  update(dt: number, camera: THREE.PerspectiveCamera, width: number, height: number, zoom: number, emphasis: Selection | null, known: Uint8Array | null): void {
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.wait -= dt
    const still = this.view.equals(this.seen)
    this.uniforms.uSnap.value = still ? 1 : 0
    if (this.stale || (this.wait <= 0 && (!still || emphasis !== this.emphasis || known !== this.known))) {
      this.wait = PLACE_EVERY
      this.stale = false
      this.seen.copy(this.view)
      this.emphasis = emphasis
      this.known = known
      this.place(camera, width, height, zoom)
    }
    let moving = false
    for (let i = 0; i < this.labels.length; i++) {
      const a = this.state[i * 3 + 2]!, b = this.goal[i]!
      if (a === b) continue
      this.state[i * 3 + 2] = Math.abs(b - a) < 0.02 ? b : a + (b - a) * Math.min(1, dt * 9)
      moving = true
    }
    if (moving) this.geometry.getAttribute('aState').needsUpdate = true
  }

  private place(camera: THREE.PerspectiveCamera, width: number, height: number, zoom: number): void {
    const eye = camera.position, focal = height * 0.5 * camera.projectionMatrix.elements[5]!
    // From far away only places with much empty ground around them are named.
    const crowd = 4 + 26 * Math.min(1, Math.max(0, eye.length() - 1.5))
    this.boxCount = 0
    for (const m of this.signs) {
      const r = m.size * zoom
      if (this.look(eye, m) > 0.1 && m.reach * (focal / this.away) > roomFor(r) && this.project(m, width, height)) this.take(this.sx - r, this.sy - r, this.sx + r, this.sy + r, -1)
    }
    this.order.sort(this.byWeight)
    let shown = 0
    for (const i of this.order) {
      const l = this.labels[i]!, rect = shown < MAX_SHOWN ? this.atlas.get(l.text, l.style) : undefined
      let ok = false
      if (rect && (!this.known || this.known[l.cell]! >= KNOWN)) {
        const facing = this.look(eye, l), w = rect[2]! / this.atlas.raster, h = rect[3]! / this.atlas.raster, perRadian = focal / this.away
        // Slightly easier to stay than to appear, so names do not flicker at a threshold.
        const slack = this.goal[i] ? 0.85 : 1, reach = l.span * perRadian * 2
        ok = facing > (l.mark ? 0.3 : 0.24) * slack && (l.mark ? l.mark.reach * perRadian > (roomFor(l.mark.size * zoom) + (l.mark.capital ? 3 : crowd)) * slack : reach >= w * l.need * slack) && reach < Math.max(width, height) * 2.2
        // Peaks have no extent of their own: they are named only from close by.
        if (l.span === 0 && !l.mark) ok &&= this.away < 1.1 / slack
        ok &&= this.project(l, width, height) && this.fit(i, l, w, h, zoom)
      }
      this.goal[i] = ok ? 1 : 0
      if (ok) shown++
    }
  }
  /** How squarely a point faces the eye, 1 = straight below it; leaves the distance in `away`. */
  private look(eye: THREE.Vector3, p: { x: number; y: number; z: number }): number {
    const dx = eye.x - p.x, dy = eye.y - p.y, dz = eye.z - p.z
    this.away = Math.sqrt(dx * dx + dy * dy + dz * dz)
    return (dx * p.x + dy * p.y + dz * p.z) / (this.away * Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z))
  }
  /** Screen position in px from the lower left, into sx and sy; false when outside the view. */
  private project(p: { x: number; y: number; z: number }, width: number, height: number): boolean {
    const e = this.view.elements, w = e[3]! * p.x + e[7]! * p.y + e[11]! * p.z + e[15]!
    this.sx = ((e[0]! * p.x + e[4]! * p.y + e[8]! * p.z + e[12]!) / w * 0.5 + 0.5) * width
    this.sy = ((e[1]! * p.x + e[5]! * p.y + e[9]! * p.z + e[13]!) / w * 0.5 + 0.5) * height
    return w > 0 && this.sx > -20 && this.sy > -10 && this.sx < width + 20 && this.sy < height + 10
  }

  /** Finds a free spot for the label around its anchor and takes it. */
  private fit(i: number, l: Label, w: number, h: number, zoom: number): boolean {
    const pad = this.atlas.pad, r = l.mark ? l.mark.size * zoom : 0, tries = l.mark ? SIDES.length : SHIFTS.length, visible = this.state[i * 3 + 2]! > 0.05
    for (let k = 0; k < tries; k++) {
      // A visible label keeps its side; only a hidden one may choose another.
      const s = visible ? this.side[i]! : k, side = SIDES[s % 4]!
      const ox = l.mark ? side[0] * (w * 0.5 + r - pad + 5) : 0, oy = l.mark ? side[1] * (h * 0.5 + r - pad + 3) : SHIFTS[s]! * (h * 0.5 + 5)
      const x = this.sx + ox, y = this.sy + oy, hw = w * 0.5 - pad + 3, hh = h * 0.5 - pad + 1
      if (!this.blocked(x - hw, y - hh, x + hw, y + hh)) {
        this.take(x - hw, y - hh, x + hw, y + hh, i)
        this.side[i] = s
        if (this.state[i * 3] !== ox || this.state[i * 3 + 1] !== oy) {
          this.state[i * 3] = ox; this.state[i * 3 + 1] = oy
          this.geometry.getAttribute('aState').needsUpdate = true
        }
        return true
      }
      if (visible) break
    }
    return false
  }
  private blocked(x0: number, y0: number, x1: number, y1: number): boolean {
    const b = this.boxes
    for (let i = 0; i < this.boxCount * 4; i += 4) if (x0 < b[i + 2]! && x1 > b[i]! && y0 < b[i + 3]! && y1 > b[i + 1]!) return true
    return false
  }
  private take(x0: number, y0: number, x1: number, y1: number, label: number): void {
    const o = this.boxCount * 4
    this.boxes[o] = x0; this.boxes[o + 1] = y0; this.boxes[o + 2] = x1; this.boxes[o + 3] = y1
    this.boxOf[this.boxCount++] = label
  }
  /** What the label under a point names. Coordinates in px from the lower left. */
  at(x: number, y: number): Label | null {
    for (let i = 0; i < this.boxCount; i++) {
      const o = i * 4, l = this.boxOf[i]!
      if (l >= 0 && x >= this.boxes[o]! && x <= this.boxes[o + 2]! && y >= this.boxes[o + 1]! && y <= this.boxes[o + 3]!) return this.labels[l] ?? null
    }
    return null
  }
  dispose(): void { this.geometry.dispose(); this.material.dispose(); this.atlas.texture.dispose() }
}

const idOf = (l: Label): string => (l.selection ? l.selection.kind + l.selection.id : l.text)

/** One anchor per civ: the owned cell nearest to the middle of its largest connected piece. */
function territories(world: World): { civId: number; cell: number; cells: number }[] {
  const { owner, grid: g } = world.planet, seen = new Uint8Array(g.count), best = new Map<number, number[]>()
  for (let c = 0; c < g.count; c++) {
    const id = owner[c]!
    if (!id || seen[c]) continue
    const piece = [c]
    seen[c] = 1
    for (let i = 0; i < piece.length; i++) for (let k = 0; k < 6; k++) { const m = g.neighbors[piece[i]! * 6 + k]!; if (m >= 0 && !seen[m] && owner[m] === id) { seen[m] = 1; piece.push(m) } }
    if (piece.length > (best.get(id)?.length ?? 0)) best.set(id, piece)
  }
  return [...best].map(([civId, piece]) => {
    let x = 0, y = 0, z = 0, cell = piece[0]!, top = -Infinity
    for (const c of piece) { x += g.pos[c * 3]!; y += g.pos[c * 3 + 1]!; z += g.pos[c * 3 + 2]! }
    for (const c of piece) { const d = g.pos[c * 3]! * x + g.pos[c * 3 + 1]! * y + g.pos[c * 3 + 2]! * z; if (d > top) { top = d; cell = c } }
    return { civId, cell, cells: piece.length }
  })
}

/** Texts packed in rows on one canvas. Red channel = letters, green = halo. */
class Atlas {
  readonly texture: THREE.CanvasTexture
  readonly raster: number
  /** Empty border around each text, in px. */
  readonly pad = 6
  private readonly canvas = document.createElement('canvas')
  private readonly ink: CanvasRenderingContext2D
  private readonly rects = new Map<string, [number, number, number, number]>()
  private rows: { y: number; h: number; x: number }[] = []
  private bottom = 0
  constructor(raster: number, height: number) {
    this.raster = raster
    this.canvas.width = ATLAS_W
    this.canvas.height = height
    this.ink = this.canvas.getContext('2d')!
    this.texture = new THREE.CanvasTexture(this.canvas)
    this.texture.flipY = false
    this.texture.generateMipmaps = false
    this.texture.minFilter = THREE.LinearFilter
    this.clear()
  }
  clear(): void {
    this.rects.clear()
    this.rows = []
    this.bottom = 0
    this.ink.globalCompositeOperation = 'source-over'
    this.ink.fillStyle = '#000'
    this.ink.fillRect(0, 0, this.canvas.width, this.canvas.height)
    this.texture.needsUpdate = true
  }
  get(text: string, style: Style): [number, number, number, number] | undefined {
    const key = `${style.px}|${style.weight}|${style.italic ? 1 : 0}|${style.spacing ?? 0}|${text}`
    return this.rects.get(key) ?? this.draw(key, style.caps ? text.toLocaleUpperCase('en') : text, style)
  }
  private draw(key: string, text: string, style: Style): [number, number, number, number] | undefined {
    const c = this.ink, s = this.raster, px = style.px * s, gap = (style.spacing ?? 0) * px, icon = style.icon ? px * 0.95 : 0
    c.font = `${style.italic ? 'italic ' : ''}${style.weight} ${px}px ${FONT}`
    // Spaced text is set letter by letter; plain text keeps the font's kerning.
    const letters = gap > 0 ? [...text] : [text], widths = letters.map((l) => c.measureText(l).width)
    const w = Math.ceil(icon + widths.reduce((a, b) => a + b, 0) + gap * (letters.length - 1) + this.pad * 2 * s), h = Math.ceil((px * 1.24 + this.pad * 2 * s) / 8) * 8
    let row = this.rows.find((r) => r.h === h && r.x + w <= ATLAS_W)
    if (!row) {
      if (w > ATLAS_W || this.bottom + h > this.canvas.height) return undefined
      this.rows.push((row = { y: this.bottom, h, x: 0 }))
      this.bottom += h
    }
    const rect: [number, number, number, number] = [row.x, row.y, w, h]
    row.x += w
    const x0 = rect[0] + this.pad * s, y0 = rect[1] + h / 2 + px * 0.34
    const each = (paint: (l: string, x: number) => void): void => { let x = x0 + icon; letters.forEach((l, i) => { paint(l, x); x += widths[i]! + gap }) }
    const triangle = (): void => { c.beginPath(); c.moveTo(x0, y0); c.lineTo(x0 + px * 0.33, y0 - px * 0.6); c.lineTo(x0 + px * 0.66, y0); c.closePath() }
    c.save()
    c.beginPath(); c.rect(...rect); c.clip()
    c.globalCompositeOperation = 'lighter'
    c.lineJoin = 'round'
    c.strokeStyle = 'rgb(0 200 0)'
    c.shadowColor = 'rgb(0 255 0)'
    c.shadowBlur = 5 * s
    c.lineWidth = 2.4 * s
    each((l, x) => c.strokeText(l, x, y0))
    if (icon) { triangle(); c.stroke() }
    c.shadowBlur = 0
    c.shadowColor = 'transparent'
    c.fillStyle = 'rgb(255 0 0)'
    each((l, x) => c.fillText(l, x, y0))
    if (icon) { triangle(); c.fill() }
    c.restore()
    this.rects.set(key, rect)
    this.texture.needsUpdate = true
    return rect
  }
}
