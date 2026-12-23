/**
 * Draws one person as a painted bust, from what the simulation knows about them. Pure: the same
 * look always gives the same picture. The result is one SVG document, used as an image source, so a
 * portrait costs a single DOM node wherever it appears.
 */
export type Garment = 'hide' | 'woven' | 'tailored' | 'modern'
export interface Look {
  id: number
  sex: 0 | 1
  age: number
  /** TRAITS order, 0..255. */
  traits: ArrayLike<number>
  /** 0..1, 1 = well. */
  health: number
  /** 0..1 how well fed. */
  fed: number
  /** 0..1 */
  stress: number
  cloth: number
  accent: number
  ornament: number
  garment: Garment
  /** Grooming follows the culture, so people of one culture look related. */
  culture: number
  leader: boolean
  clergy: boolean
}

// Positions in TRAITS. As in systems/genetics: skin, hair and eyes run light to dark, hair form straight to coiled; face and nose run narrow to broad.
const BUILD = 1, SKIN = 4, HAIR = 5, FORM = 6, EYE = 7, FACE = 8, NOSE = 9

type RGB = [number, number, number]
const rgb = (n: number): RGB => [(n >> 16) & 255, (n >> 8) & 255, n & 255]
const css = (c: RGB): string => `rgb(${c.map((v) => Math.round(Math.max(0, Math.min(255, v)))).join(' ')})`
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const ramp = (stops: number[], t: number): RGB => {
  const x = Math.max(0, Math.min(0.9999, t)) * (stops.length - 1)
  const i = Math.floor(x)
  return mix(rgb(stops[i]!), rgb(stops[i + 1]!), x - i)
}
const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v))
const n1 = (v: number): string => (Math.round(v * 10) / 10).toString()

const SKINS = [0xf0cfb6, 0xe3b590, 0xcf9a72, 0xb27d55, 0x8d5e3e, 0x68442e, 0x472d20]
const HAIRS = [0xc9a566, 0xa5733c, 0x7a4a28, 0x4d3021, 0x2f211a, 0x1b1614, 0x121011]
const EYES = [0x9db6c0, 0x7d9fb0, 0x6c8a84, 0x7a7540, 0x5f3c20, 0x422716, 0x2b1a11, 0x1f130d]
/** Share of grey hair at an age. Starts around 32 to 46, differs between people. */
export const greyShare = (id: number, age: number): number => clamp((age - 32 - (hash(id, 7) * 14)) / 32)

/** Small deterministic hash to 0..1. */
function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

export function portraitSvg(p: Look, crop: 'bust' | 'face' = 'bust'): string {
  const t = (i: number): number => ((p.traits[i] ?? 128) - 128) / 128
  const r = (k: number): number => hash(p.id, k)
  const age = p.age
  // Faces are shown small: a third of the strands is enough there.
  const few = (n: number): number => (crop === 'face' ? Math.ceil(n * 0.3) : n)
  const kid = clamp(1 - age / 17), baby = clamp(1 - age / 2.5), old = clamp((age - 44) / 34)
  const male = p.sex === 1 ? clamp((age - 12) / 8) : 0
  const gaunt = clamp(0.9 - Math.min(p.fed * 1.6, p.health * 1.4)) + old * 0.25

  // ── colours
  const base0 = ramp(SKINS, ((p.traits[SKIN] ?? 128) / 255))
  const depth = (p.traits[SKIN] ?? 128) / 255
  const base = mix(base0, [150, 146, 130], clamp((0.55 - p.health) * 0.6))
  const warm: RGB = [150, 62, 40]
  const shade = mix([base[0] * 0.62, base[1] * 0.52, base[2] * 0.5], warm, 0.08)
  const deep = mix([base[0] * 0.3, base[1] * 0.22, base[2] * 0.2], [30, 14, 12], 0.35)
  const light = mix(base, [255, 236, 208], 0.42 - depth * 0.16)
  const blush = mix(base, [186, 72, 56], 0.5 - depth * 0.2)
  const lip = mix(base, [152, 60, 54], 0.42 - depth * 0.1)
  const grey = greyShare(p.id, age)
  const hair0 = mix(ramp(HAIRS, clamp(((p.traits[HAIR] ?? 128) / 255) - kid * 0.06)), [190, 187, 181], grey * 0.88)
  const hairD: RGB = [hair0[0] * 0.5, hair0[1] * 0.48, hair0[2] * 0.48]
  const hairL = mix(hair0, [255, 226, 186], 0.26)

  // ── proportions. The head spans crown to chin; children have low, large eyes and short jaws.
  const turn = (r(1) - 0.5) * 7
  const fx = 100 + turn
  const w = 38.5 + t(FACE) * 4.2 + t(BUILD) * 1.8 + male * 1.4 + kid * 1.5 - gaunt * 1.2
  const jaw = w * (0.76 + male * 0.09 + t(FACE) * 0.05 + kid * 0.05 + old * 0.02 - gaunt * 0.05)
  const chinY = 158 - t(FACE) * 3 - kid * 11 + male * 2
  const chin = 13 + male * 5 + t(FACE) * 2 + kid * 2
  const crown = 40 - kid * 1
  const eyeY = 98 + kid * 7
  const noseY = 121 + kid * 1.5 + old * 1.5
  const mouthY = noseY + 13.5 + male * 0.8 - kid * 3.2
  const jawY = chinY - 21 + kid * 2
  const head = (o: number): string => {
    const L = 100 - w - o, R = 100 + w + o
    return `M100 ${n1(crown - o)}C${n1(100 + w * 0.66)} ${n1(crown - o)} ${n1(R)} 64 ${n1(R)} ${n1(90 + kid * 6)}C${n1(R)} ${n1(112 + kid * 4)} ${n1(100 + jaw * 1.07)} ${n1(jawY - 8)} ${n1(100 + jaw)} ${n1(jawY)}C${n1(100 + jaw * 0.86)} ${n1(chinY - 7)} ${n1(100 + chin + 3)} ${n1(chinY + o)} 100 ${n1(chinY + o)}`
      + `C${n1(100 - chin - 3)} ${n1(chinY + o)} ${n1(100 - jaw * 0.86)} ${n1(chinY - 7)} ${n1(100 - jaw)} ${n1(jawY)}C${n1(100 - jaw * 1.07)} ${n1(jawY - 8)} ${n1(L)} ${n1(112 + kid * 4)} ${n1(L)} ${n1(90 + kid * 6)}C${n1(L)} 64 ${n1(100 - w * 0.66)} ${n1(crown - o)} 100 ${n1(crown - o)}Z`
  }
  const neck = 17.5 + male * 6 + t(BUILD) * 2.5 - kid * 5
  const sh = 66 + male * 11 + t(BUILD) * 7 - kid * 19
  const shY = chinY + 29 - kid * 15 - male * 1.5 + t(0) * 2

  const neckPath = `M${n1(100 - neck)} ${n1(chinY - 26)}C${n1(100 - neck + 1)} ${n1(shY - 22)} ${n1(100 - neck - 2)} ${n1(shY - 12)} ${n1(100 - sh + 14)} ${n1(shY + 24)}V250H${n1(100 + sh - 14)}V${n1(shY + 24)}C${n1(100 + neck + 2)} ${n1(shY - 12)} ${n1(100 + neck - 1)} ${n1(shY - 22)} ${n1(100 + neck)} ${n1(chinY - 26)}Z`

  // ── hair
  const form = clamp((p.traits[FORM] ?? 128) / 255)
  const kind = form < 0.4 ? 0 : form < 0.61 ? 1 : form < 0.76 ? 2 : 3
  const custom = hash(p.culture, 3 + p.sex) * 0.7 + r(4) * 0.3
  const long = baby > 0.2 ? 0 : p.sex === 0 ? (custom < 0.2 ? 0.35 : 1) : age < 14 ? 0.15 : custom > 0.62 ? 0.8 : 0.1
  const recede = male * clamp((age - 28 - r(5) * 34) / 30) * (r(6) < 0.6 ? 1 : 0.25)
  const vol = ([5.5, 7.5, 11, 13][kind]! + r(8) * 2) * (1 - recede * 0.55) * (1 - baby * 0.75) * (1 - old * 0.2)
  const line = 62 - recede * 16 + kid * 3 + (p.sex ? -1 : 1) + r(9) * 3
  const part = 100 + (r(10) - 0.5) * 26 * (kind < 2 ? 1 : 0.3)
  const temple = 80 - recede * 14 + kid * 4
  const sideY = 104 + kid * 5 + (kind === 3 ? -2 : 0)
  const S = (x: number): number => 100 + (x > 0 ? 1 : -1) * Math.abs(x)
  const cap = `M${n1(S(-(w + vol * 0.55)))} ${n1(sideY)}C${n1(S(-(w + vol * 1.35)))} ${n1(66 - vol * 0.3)} ${n1(S(-w * 0.78))} ${n1(crown - vol * 1.05)} 100 ${n1(crown - vol)}`
    + `C${n1(S(w * 0.78))} ${n1(crown - vol * 1.05)} ${n1(S(w + vol * 1.35))} ${n1(66 - vol * 0.3)} ${n1(S(w + vol * 0.55))} ${n1(sideY)}`
    + `C${n1(S(w - 0.5))} ${n1(sideY - 2)} ${n1(S(w - 2.5))} ${n1(sideY - 9)} ${n1(S(w * 0.9))} ${n1(temple + 4)}C${n1(S(w * 0.84))} ${n1(temple - 8)} ${n1(part + (100 + w - part) * 0.55)} ${n1(line + 2)} ${n1(part)} ${n1(line)}`
    + `C${n1(part - (part - 100 + w) * 0.55)} ${n1(line + 2)} ${n1(S(-w * 0.84))} ${n1(temple - 8)} ${n1(S(-w * 0.9))} ${n1(temple + 4)}C${n1(S(-(w - 2.5)))} ${n1(sideY - 9)} ${n1(S(-(w - 0.5)))} ${n1(sideY - 2)} ${n1(S(-(w + vol * 0.55)))} ${n1(sideY)}Z`
  const tail = 150 + long * 52
  const spread = w + vol * (kind === 3 ? 1.7 : 1.1) + (kind > 1 ? 5 : 1)
  const back = long < 0.3
    ? `M${n1(100 - w - vol * 0.5)} 90C${n1(100 - w - vol)} 118 ${n1(100 - neck - 5)} 142 ${n1(100 - neck)} 148L${n1(100 + neck)} 148C${n1(100 + neck + 5)} 142 ${n1(100 + w + vol)} 118 ${n1(100 + w + vol * 0.5)} 90Z`
    : `M100 ${n1(crown - vol + 3)}C${n1(100 - w * 0.95)} ${n1(crown - vol + 3)} ${n1(100 - spread)} 62 ${n1(100 - spread)} 98C${n1(100 - spread - 1)} 130 ${n1(100 - spread - (kind > 1 ? 7 : 0))} ${n1(tail - 28)} ${n1(100 - spread + 7)} ${n1(tail)}`
      + `C${n1(100 - 24)} ${n1(tail + 7)} ${n1(100 + 24)} ${n1(tail + 7)} ${n1(100 + spread - 7)} ${n1(tail)}C${n1(100 + spread + (kind > 1 ? 7 : 0))} ${n1(tail - 28)} ${n1(100 + spread + 1)} 130 ${n1(100 + spread)} 98C${n1(100 + spread)} 62 ${n1(100 + w * 0.95)} ${n1(crown - vol + 3)} 100 ${n1(crown - vol + 3)}Z`
  const strands: string[] = []
  const hairLine = (d: string, k: number, o = 1): string =>
    `<path d="${d}" stroke="${css(k < 0.42 ? hairL : hairD)}" stroke-width="${n1(0.45 + k * 0.8)}" opacity="${n1((0.2 + k * 0.3) * o)}"/>`
  const curl = (x: number, y: number, z: number, k: number): string => hairLine(`M${n1(x - z)} ${n1(y)}a${n1(z)} ${n1(z * 0.85)} 0 1 ${k > 0.5 ? 1 : 0} ${n1(z * 1.55)} ${n1(z * 0.55)}`, k * 1.15, 1.1)
  // Two curves bound the hair on each side: hairline (u = 0) and outer contour (u = 1). Strands and curls lie between them.
  type Curve = [number, number][]
  const between = (side: number, u: number): Curve => {
    const edge = 100 + side * w
    const inner: Curve = [[part, line], [part + (edge - part) * 0.55, line + 2], [100 + side * w * 0.84, temple - 8], [100 + side * w * 0.9, temple + 4]]
    const outer: Curve = [[100, crown - vol], [100 + side * w * 0.78, crown - vol * 1.05], [100 + side * (w + vol * 1.35), 66 - vol * 0.3], [100 + side * (w + vol * 0.55), sideY]]
    return inner.map(([x, y], i) => [x + (outer[i]![0] - x) * u, y + (outer[i]![1] - y) * u])
  }
  if (baby < 0.5 && kind < 2) for (let i = 0, n = few(84); i < n; i++) {
    const [a, b, c, d] = between(i % 2 ? 1 : -1, Math.floor(i / 2) / (n / 2 - 1))
    const wob = (hash(p.id + i, 16) - 0.5) * (kind === 1 ? 7 : 2.5)
    strands.push(hairLine(`M${n1(a![0])} ${n1(a![1])}C${n1(b![0])} ${n1(b![1] + wob)} ${n1(c![0] - wob * 0.5)} ${n1(c![1])} ${n1(d![0])} ${n1(d![1])}`, hash(p.id + i, 11)))
  } else if (baby < 0.5) for (let i = 0, n = few(kind === 2 ? 190 : 280); i < n; i++) {
    const h = hash(p.id + i, 12), q = 1 - h, k = hash(p.id + i, 14), g = between(i % 2 ? 1 : -1, hash(p.id + i, 13) * 1.12)
    const at = (d: 0 | 1): number => q * q * q * g[0]![d] + 3 * q * q * h * g[1]![d] + 3 * q * h * h * g[2]![d] + h * h * h * g[3]![d]
    strands.push(curl(at(0), at(1), (kind === 2 ? 4 : 2.3) * (0.7 + k * 0.7), k))
  }
  const wave = kind > 0 ? 4 + kind * 2 : 1
  const backStrands: string[] = []
  if (long >= 0.3 && kind < 2) for (let i = 0, n = few(40); i < n; i++) {
    const side = i % 2 ? 1 : -1, u = i / n, k = hash(p.id + i, 15), x = 100 + side * (w * 0.55 + (spread - w * 0.55) * u)
    backStrands.push(hairLine(`M${n1(x)} 88C${n1(x + wave * (k - 0.3))} 116 ${n1(x - wave * k)} ${n1(tail - 34)} ${n1(x - side * 4 * u + wave * (0.5 - k))} ${n1(tail - 2)}`, k))
  }
  // Curly hair hangs as a mass of curls instead of strands.
  if (long >= 0.3 && kind > 1) for (let i = 0; i < few(190); i++) {
    const side = i % 2 ? 1 : -1, k = hash(p.id + i, 18), y = 84 + hash(p.id + i, 20) * (tail - 86)
    backStrands.push(curl(100 + side * (w * 0.9 + (spread - w * 0.9 + 3) * hash(p.id + i, 19)), y, (kind === 2 ? 4.2 : 2.5) * (0.7 + k * 0.6), k))
  }
  const lock = (side: 1 | -1): string => {
    const inX = 100 + side * w * 0.89, outX = 100 + side * (spread + 0.5), end = tail - 6 + r(side + 40) * 8
    let d = `<path d="M${n1(inX)} ${n1(temple - 4)}C${n1(100 + side * (w + 1))} ${n1(eyeY + 12)} ${n1(100 + side * (jaw + 9 + wave * 0.4))} ${n1(jawY - 4)} ${n1(100 + side * (jaw + 5))} ${n1(jawY + 22)}C${n1(100 + side * (jaw + 2))} ${n1(end - 18)} ${n1(100 + side * (jaw + 5))} ${n1(end - 6)} ${n1(100 + side * (jaw + 9))} ${n1(end)}C${n1(outX - side * 2)} ${n1(end - 3)} ${n1(outX + side * wave * 0.5)} ${n1(end - 34)} ${n1(outX)} 104L${n1(100 + side * (w + vol))} 72Z" fill="${css(mix(hair0, hairD, side > 0 ? 0.42 : 0.12))}"/>`
    for (let i = 0, n = few(16); i < n; i++) {
      const u = (i + 0.5) / n, k = hash(p.id + i * side, 17), a = inX + (outX - inX) * u, b = 100 + side * (jaw + 7) + (outX - 100 - side * (jaw + 8)) * u
      d += hairLine(`M${n1(a)} ${n1(temple + 2)}C${n1(a + side * 4 + wave * (k - 0.5))} ${n1(eyeY + 18)} ${n1(b + wave * (0.5 - k))} ${n1(jawY)} ${n1(b)} ${n1(end - 5)}`, k)
    }
    return d
  }
  const locks = long > 0.6 && kind < 2 && (p.sex === 0 || custom > 0.72) ? `<g fill="none" stroke-linecap="round" filter="url(#rough)">${lock(-1)}${lock(1)}</g>` : ''

  // ── beard
  const beardy = male > 0.9 && age > 19 ? hash(p.culture, 21) * 0.55 + r(22) * 0.6 : 0
  const beard = beardy > 0.86 ? 2 : beardy > 0.52 ? 1 : beardy > 0.3 ? 0.4 : 0
  const beardDrop = beard === 2 ? 16 + old * 12 : 4
  const beardPath = `M${n1(100 - w + 0.5)} ${n1(sideY - 3)}C${n1(100 - w + 1)} ${n1(jawY - 14)} ${n1(100 - jaw - 2)} ${n1(jawY - 2)} ${n1(100 - jaw - 1)} ${n1(jawY + 2)}C${n1(100 - jaw * 0.8)} ${n1(chinY)} ${n1(100 - chin)} ${n1(chinY + beardDrop)} 100 ${n1(chinY + beardDrop)}`
    + `C${n1(100 + chin)} ${n1(chinY + beardDrop)} ${n1(100 + jaw * 0.8)} ${n1(chinY)} ${n1(100 + jaw + 1)} ${n1(jawY + 2)}C${n1(100 + jaw + 2)} ${n1(jawY - 2)} ${n1(100 + w - 1)} ${n1(jawY - 14)} ${n1(100 + w - 0.5)} ${n1(sideY - 3)}`
    + `C${n1(100 + w * 0.88)} ${n1(mouthY - 14)} ${n1(fx + 25)} ${n1(mouthY - 5)} ${n1(fx + 17)} ${n1(mouthY - 5)}C${n1(fx + 9)} ${n1(mouthY - 10)} ${n1(fx - 9)} ${n1(mouthY - 10)} ${n1(fx - 17)} ${n1(mouthY - 5)}C${n1(fx - 25)} ${n1(mouthY - 5)} ${n1(100 - w * 0.88)} ${n1(mouthY - 14)} ${n1(100 - w + 0.5)} ${n1(sideY - 3)}Z`
  let beardStrands = ''
  if (beard >= 1) for (let i = 0; i < few(64); i++) {
    const k = hash(p.id + i, 23), u = (i % few(32)) / (few(32) - 1), side = u * 2 - 1, row = hash(p.id + i, 24)
    const x = 100 + side * (jaw - 1) * (1 - row * 0.25), y = mouthY - 2 + (1 - Math.abs(side)) * (8 + row * (chinY - mouthY - 6)) - Math.abs(side) * (18 - row * 22)
    const len = 6 + beardDrop * 0.5 * (1 - Math.abs(side)) + k * 3
    beardStrands += `<path d="M${n1(x)} ${n1(y)}q${n1(-side * 1.5 + (k - 0.5) * 3)} ${n1(len * 0.5)} ${n1(-side * 4)} ${n1(len)}" stroke="${css(k < 0.4 ? hairL : hairD)}" stroke-width="${n1(0.6 + k * 0.7)}" opacity="${n1(0.3 + k * 0.3)}"/>`
  }

  // ── eyes: drawn once with the outer corner on +x, mirrored for the other side
  const ew = 8.7 + kid * 1.3 + t(FACE) * 0.4, open = (4.7 + kid * 1.9 - old * 0.9 - male * 0.35) * (1 - clamp(0.5 - p.health) * 0.35)
  const iris = ramp(EYES, (p.traits[EYE] ?? 128) / 255)
  const lidDrop = old * 1.2
  const eyeShape = `M${n1(-ew)} 1.4C${n1(-ew * 0.55)} ${n1(-open)} ${n1(ew * 0.4)} ${n1(-open * 1.05)} ${n1(ew)} ${n1(-0.4 + lidDrop)}C${n1(ew * 0.5)} ${n1(open * 0.72)} ${n1(-ew * 0.4)} ${n1(open * 0.78)} ${n1(-ew)} 1.4Z`
  const gap = 17.6 + t(FACE) * 1.4 + t(NOSE) * 0.8 - kid * 0.4
  const eye = (side: 1 | -1): string => {
    const far = Math.sign(turn) === side ? 1 - Math.abs(turn) * 0.016 : 1
    const ix = -side * turn * 0.06
    return `<g transform="translate(${n1(fx + side * gap * far)} ${n1(eyeY)}) scale(${(side * far).toFixed(3)} 1)">`
      + `<path d="M${n1(-ew - 1)} ${n1(-open * 0.6 - 1.5)}C${n1(-ew * 0.5)} ${n1(-open - 4.6)} ${n1(ew * 0.55)} ${n1(-open - 4.4)} ${n1(ew + 2)} ${n1(-1.8 + lidDrop)}" fill="none" stroke="${css(shade)}" stroke-width="1.1" opacity=".75" stroke-linecap="round"/>`
      + `<clipPath id="e${side}"><path d="${eyeShape}"/></clipPath><path d="${eyeShape}" fill="${css(mix([232, 224, 212], base, 0.16 + old * 0.12))}"/>`
      + `<g clip-path="url(#e${side})"><circle cx="${n1(ix)}" cy="-.7" r="${n1(4.8 + kid * 0.9)}" fill="${css(mix(iris, [10, 8, 8], 0.35))}"/><circle cx="${n1(ix)}" cy="-.2" r="${n1(3.9 + kid * 0.8)}" fill="${css(iris)}"/><ellipse cx="${n1(ix)}" cy="1.7" rx="2.6" ry="1.6" fill="${css(mix(iris, [255, 236, 200], 0.4))}" opacity=".5"/><circle cx="${n1(ix)}" cy="-.7" r="2" fill="#0b0808"/>`
      + `<path d="M${-ew} ${n1(-open - 1)}H${ew}V${n1(-open * 0.32)}Q0 ${n1(-open * 0.9)} ${-ew} ${n1(-open * 0.1)}Z" fill="${css(deep)}" opacity=".34"/><circle cx="${n1(ix - side * 1.5)}" cy="-2.1" r="1" fill="#fff" opacity=".88"/></g>`
      + `<path d="M${n1(-ew - 0.3)} 1.6C${n1(-ew * 0.55)} ${n1(-open - 0.5)} ${n1(ew * 0.4)} ${n1(-open * 1.05 - 0.5)} ${n1(ew + 1.4)} ${n1(-0.8 + lidDrop)}C${n1(ew * 0.42)} ${n1(-open * 0.92 + 0.8)} ${n1(-ew * 0.5)} ${n1(-open * 0.85 + 0.7)} ${n1(-ew - 0.3)} 1.6Z" fill="${css(mix(deep, hairD, 0.4))}" opacity="${p.sex ? 0.85 : 0.96}"/>`
      + `<path d="M${n1(-ew * 0.7)} ${n1(open * 0.5)}C${n1(-ew * 0.2)} ${n1(open * 0.86)} ${n1(ew * 0.5)} ${n1(open * 0.7)} ${n1(ew)} .2" fill="none" stroke="${css(shade)}" stroke-width=".7" opacity=".6"/>`
      + (old > 0.05 ? `<path d="M${n1(ew + 3)} -1l5 -2.4M${n1(ew + 3)} 1.6l5.4 .4M${n1(-ew * 0.5)} ${n1(open + 3.4)}q${n1(ew * 0.8)} 3.6 ${n1(ew * 1.6)} .2" fill="none" stroke="${css(shade)}" stroke-width=".9" stroke-linecap="round" opacity="${n1(old * 0.7)}"/>` : '')
      + brow() + '</g>'
  }
  const brow = (): string => {
    const by = -11.4 - kid * 0.8 + male * 1.6 + p.stress * 1.1, inner = p.stress * 1.9, thick = (2.3 + male * 1.3) * (1 - baby * 0.6) * (1 - kid * 0.35)
    let s = `<path d="M${n1(-ew - 1)} ${n1(by + 1 + inner)}C${n1(-ew * 0.2)} ${n1(by - 1.8 + inner * 0.3)} ${n1(ew * 0.6)} ${n1(by - 2.4)} ${n1(ew + 4)} ${n1(by + 1.8)}C${n1(ew * 0.6)} ${n1(by - 2.4 + thick)} ${n1(-ew * 0.2)} ${n1(by - 1.8 + thick + inner * 0.3)} ${n1(-ew - 1)} ${n1(by + 1 + thick + inner)}Z" fill="${css(mix(hair0, hairD, 0.5))}" opacity="${n1(0.62 - kid * 0.22)}"/>`
    for (let i = 0; i < 13; i++) {
      const u = i / 12, x = -ew - 0.5 + u * (ew * 2 + 3), y = by + 1.6 + inner * (1 - u) - Math.sin(u * Math.PI) * 2.8 + thick * 0.5
      s += `<path d="M${n1(x)} ${n1(y + thick * 0.4)}l${n1(2.6 + u * 1.4)} ${n1(-thick * (0.62 - u * 0.55))}" stroke="${css(hairD)}" stroke-width=".8" opacity="${n1(0.55 - kid * 0.25)}" stroke-linecap="round"/>`
    }
    return s
  }

  // ── nose and mouth
  const nw = (6.9 + t(NOSE) * 2.9 + male * 0.8) * (1 - kid * 0.18)
  const bridge = 2.6 + t(NOSE) * 1.2 + male * 0.3
  const mw = 11.6 + male * 1 + t(FACE) * 1 - kid * 2.2
  const full = (1 + depth * 0.28 + (p.sex ? -0.06 : 0.1)) * (1 - old * 0.38)
  const mood = (0.45 - p.stress) * 1.6
  const lit = `opacity="${n1(0.62 - depth * 0.16)}"`

  // ── clothing
  const cloth = mix(rgb(p.cloth), [60, 56, 50], 0.2), clothD: RGB = [cloth[0] * 0.5, cloth[1] * 0.48, cloth[2] * 0.48], clothL = mix(cloth, [255, 232, 198], 0.22), trim = rgb(p.accent)
  const L = 100 - sh, R = 100 + sh
  const bodice = (open: number, deepV: number): string => `M${n1(L - 14)} 250C${n1(L - 12)} ${n1(shY + 26)} ${n1(L + 4)} ${n1(shY + 9)} ${n1(100 - neck - open - 6)} ${n1(shY - 7)}C${n1(100 - neck - open + 4)} ${n1(shY + deepV * 0.6)} ${n1(100 - 6)} ${n1(shY + deepV)} 100 ${n1(shY + deepV)}C106 ${n1(shY + deepV)} ${n1(100 + neck + open - 4)} ${n1(shY + deepV * 0.6)} ${n1(100 + neck + open + 6)} ${n1(shY - 7)}C${n1(R - 4)} ${n1(shY + 9)} ${n1(R + 12)} ${n1(shY + 26)} ${n1(R + 14)} 250Z`
  const folds = (crop === 'face' ? [] : [0, 1, 2, 3, 4, 5]).map((i) => { const s = i % 2 ? 1 : -1, k = hash(p.id + i, 31); return `<path d="M${n1(100 + s * (neck + 12 + i * 6))} ${n1(shY + 5 + i * 2)}q${n1(s * (4 + k * 8))} 20 ${n1(s * (1 + k * 6))} 50" stroke="${css(k > 0.5 ? clothD : clothL)}" stroke-width="${n1(2 + k * 3)}" opacity=".34" fill="none" filter="url(#b1)"/>` }).join('')
  let dress: string
  if (p.garment === 'hide') {
    const side = neck + 13, dip = shY + 30, pelt = mix(cloth, [206, 184, 150], 0.4)
    let hairs = ''
    for (let i = 0, n = few(230); i < n; i++) {
      const u = (i / (n - 1)) * 2 - 1, k = hash(p.id + i, 33), q = hash(p.id + i, 34)
      const x = 100 + u * side + (q - 0.5) * 12, y = shY - 9 + (1 - Math.abs(u) ** 1.7) * (dip - shY + 9) + (k - 0.5) * 9
      hairs += `<path d="M${n1(x)} ${n1(y)}q${n1(u * 3 + (k - 0.5) * 3)} 3 ${n1(u * 5 + (q - 0.5) * 6)} ${n1(7 + k * 4)}" stroke="${css(mix(k > 0.6 ? clothD : pelt, [240, 226, 200], q * 0.22))}" stroke-width="${n1(1 + q)}"/>`
    }
    dress = `<path d="${bodice(5, 32)}" fill="${css(cloth)}"/>${folds}<g fill="none" stroke-linecap="round">${hairs}</g>`
  } else if (p.garment === 'woven') {
    const edge = `M${n1(100 - neck - 9)} ${n1(shY - 7)}C${n1(100 - neck - 1)} ${n1(shY + 13)} 92 ${n1(shY + 22)} 100 ${n1(shY + 22)}C108 ${n1(shY + 22)} ${n1(100 + neck + 1)} ${n1(shY + 13)} ${n1(100 + neck + 9)} ${n1(shY - 7)}`
    dress = `<path d="${bodice(3, 22)}" fill="${css(cloth)}"/>${folds}<path d="${edge}" fill="none" stroke="${css(mix(trim, cloth, 0.12))}" stroke-width="${n1(5 + p.ornament * 3)}"/><path d="${edge}" fill="none" stroke="${css(clothD)}" stroke-width="1.4" stroke-dasharray="${p.ornament > 0.25 ? '1.6 3.4' : '40 0'}" opacity=".8"/>`
  } else {
    const modern = p.garment === 'modern'
    const shirt = mix(rgb(p.accent), [226, 220, 208], modern ? 0.72 : 0.55)
    dress = `<path d="${bodice(0, 12)}" fill="${css(shirt)}"/><path d="M${n1(100 - neck - 2)} ${n1(shY - 9)}L97 ${n1(shY + 17)}L${n1(100 - neck - 8)} ${n1(shY + 12)}Z M${n1(100 + neck + 2)} ${n1(shY - 9)}L103 ${n1(shY + 17)}L${n1(100 + neck + 8)} ${n1(shY + 12)}Z" fill="${css(mix(shirt, [255, 255, 255], 0.25))}" stroke="${css(mix(shirt, [40, 34, 30], 0.4))}" stroke-width=".7"/>`
      + `<path d="M${n1(L - 14)} 250C${n1(L - 12)} ${n1(shY + 26)} ${n1(L + 4)} ${n1(shY + 9)} ${n1(100 - neck - 9)} ${n1(shY - 5)}L${modern ? 90 : 95} 250Z M${n1(R + 14)} 250C${n1(R + 12)} ${n1(shY + 26)} ${n1(R - 4)} ${n1(shY + 9)} ${n1(100 + neck + 9)} ${n1(shY - 5)}L${modern ? 110 : 105} 250Z" fill="${css(cloth)}"/>`
      + `${folds}<path d="M${n1(100 - neck - 9)} ${n1(shY - 5)}L${n1(100 - neck - 15)} ${n1(shY + 19)}L${n1(100 - neck - 3)} ${n1(shY + 21)}L93 250M${n1(100 + neck + 9)} ${n1(shY - 5)}L${n1(100 + neck + 15)} ${n1(shY + 19)}L${n1(100 + neck + 3)} ${n1(shY + 21)}L107 250" fill="none" stroke="${css(clothD)}" stroke-width="1.6" stroke-linejoin="round"/>`
  }
  const beads = (p.ornament > 0.45 || p.leader) && age > 12 && p.garment !== 'modern'
    ? Array.from({ length: 13 }, (_, i) => { const u = i / 12 * 2 - 1; return `<circle cx="${n1(100 + u * (neck + 4))}" cy="${n1(shY + 9 - u * u * 17)}" r="${n1(p.leader ? 2.7 : 1.9)}" fill="${css(i % 3 ? mix(trim, [240, 220, 180], 0.35) : mix(trim, [60, 40, 26], 0.4))}"/>` }).join('') : ''
  const hood = p.clergy && p.garment !== 'modern' ? `<path d="M${n1(100 - neck - 34)} ${n1(shY + 22)}C${n1(100 - neck - 30)} ${n1(shY - 14)} ${n1(100 - neck - 8)} ${n1(shY - 18)} ${n1(100 - neck - 4)} ${n1(shY - 12)}C${n1(100 - neck + 4)} ${n1(shY + 18)} ${n1(100 + neck - 4)} ${n1(shY + 18)} ${n1(100 + neck + 4)} ${n1(shY - 12)}C${n1(100 + neck + 8)} ${n1(shY - 18)} ${n1(100 + neck + 30)} ${n1(shY - 14)} ${n1(100 + neck + 34)} ${n1(shY + 22)}C124 ${n1(shY + 38)} 76 ${n1(shY + 38)} ${n1(100 - neck - 34)} ${n1(shY + 22)}Z" fill="${css(mix(cloth, [232, 224, 208], 0.55))}"/>` : ''
  const band = p.leader ? `<path d="M${n1(100 - w - vol * 0.5)} 77Q100 ${n1(62 - recede * 8)} ${n1(100 + w + vol * 0.5)} 77" fill="none" stroke="${css(mix(trim, [236, 200, 130], 0.35))}" stroke-width="4.6"/><path d="M${n1(100 - w - vol * 0.5)} 79Q100 ${n1(64 - recede * 8)} ${n1(100 + w + vol * 0.5)} 79" fill="none" stroke="${css(mix(trim, [30, 20, 12], 0.55))}" stroke-width="1" opacity=".7"/><circle cx="${n1(fx)}" cy="${n1(70 - recede * 4)}" r="3.4" fill="${css(mix(trim, [255, 240, 210], 0.5))}"/>` : ''

  const ear = (s: 1 | -1): string => { const x = 100 + s * (w + 1.6 - turn * s * 0.35), y = eyeY + 9; return `<ellipse cx="${n1(x)}" cy="${n1(y)}" rx="4.8" ry="${n1(10.4 + old)}" transform="rotate(${s * 9} ${n1(x)} ${n1(y)})" fill="${css(mix(base, s > 0 ? shade : blush, 0.34))}"/><path d="M${n1(x + s * 1.6)} ${n1(y - 6.5)}q${n1(s * -3.4)} 4.4 ${n1(s * -1.4)} 11.6" fill="none" stroke="${css(shade)}" stroke-width="1.3" opacity=".8"/>` }
  const wrinkles = old > 0.05 ? `<g fill="none" stroke="${css(shade)}" stroke-linecap="round" stroke-width="1" opacity="${n1(old * 0.62)}"><path d="M${n1(fx - 18)} ${n1(line + 13)}q18 -3.6 36 0M${n1(fx - 21)} ${n1(line + 18.6)}q21 -3 42 .4"/><path d="M${n1(fx - 2.6)} ${n1(eyeY - 11)}v6M${n1(fx + 2.8)} ${n1(eyeY - 10)}v5"/></g>` : ''
  const fold = clamp(old * 1.1 + gaunt * 0.25 + (age > 30 ? 0.16 : 0))
  const bg = mix(rgb(p.cloth), [22, 26, 28], crop === 'bust' ? 0.82 : 0.5)
  const view = crop === 'bust' ? '12 16 176 211' : '36 22 128 146'

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" preserveAspectRatio="xMidYMid slice"><defs>`
    + `<clipPath id="h"><path d="${head(0)}"/></clipPath>`
    + [['b1', 1.2], ['b2', 2.4], ['b4', 4.5], ['b9', 9]].map(([id, s]) => `<filter id="${id}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${s}"/></filter>`).join('')
    + `<radialGradient id="air" cx=".28" cy=".3" r=".8"><stop stop-color="rgb(236 214 180)" stop-opacity=".17"/><stop offset="1" stop-color="rgb(236 214 180)" stop-opacity="0"/></radialGradient>`
    + `<filter id="rough" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="${[0.05, 0.06, 0.09, 0.22][kind]}" numOctaves="2" seed="${p.id % 97}"/><feDisplacementMap in="SourceGraphic" scale="${[3, 5, 9, 6][kind]}" xChannelSelector="R" yChannelSelector="G"/></filter>`
    + `<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 .95  0 0 0 0 .86  .5 .5 0 0 -.42"/></filter></defs>`
    + `<rect width="200" height="240" fill="${css(bg)}"/><rect width="200" height="240" fill="url(#air)"/>`
    // behind the head
    + `<g filter="url(#rough)"><path d="${back}" fill="${css(mix(hair0, hairD, 0.55))}"/></g><g fill="none" stroke-linecap="round" filter="url(#rough)">${backStrands.join('')}</g>`
    + `<clipPath id="n"><path d="${neckPath}"/></clipPath><path d="${neckPath}" fill="${css(mix(base, shade, 0.22))}"/><g clip-path="url(#n)">`
    + `<ellipse cx="${n1(106 + turn * 0.4)}" cy="${n1(chinY + 5)}" rx="${n1(neck + 6)}" ry="15" fill="${css(mix(shade, deep, 0.45))}" filter="url(#b4)" opacity=".85"/><path d="M${n1(100 + neck * 0.3)} ${n1(chinY + 8)}L${n1(100 + neck + 3)} ${n1(chinY)}V${n1(shY + 8)}H${n1(100 + neck * 0.5)}Z" fill="${css(shade)}" filter="url(#b4)" opacity=".5"/>`
    + (age > 15 ? `<path d="M${n1(100 - neck * 0.5)} ${n1(shY - 20)}Q${n1(100 - neck * 0.2)} ${n1(shY - 4)} 97 ${n1(shY + 6)}M${n1(100 + neck * 0.6)} ${n1(shY - 20)}Q${n1(100 + neck * 0.3)} ${n1(shY - 4)} 103 ${n1(shY + 6)}" fill="none" stroke="${css(shade)}" stroke-width="2.2" filter="url(#b1)" opacity="${n1(0.35 + gaunt * 0.4 + old * 0.2)}"/>` : '') + '</g>'
    + dress + `<path d="M${n1(100 + neck)} ${n1(shY - 16)}L${n1(R + 30)} ${n1(shY + 8)}V260H${n1(112)}Z" fill="#0a0606" opacity=".34" filter="url(#b9)"/>` + hood + beads + ear(-1) + ear(1)
    // face
    + `<path d="${head(0)}" fill="${css(base)}"/><g clip-path="url(#h)">`
    + `<ellipse cx="${n1(fx - 14)}" cy="${n1(eyeY - 24)}" rx="27" ry="19" fill="${css(light)}" filter="url(#b9)" ${lit}/>`
    + `<path d="M${n1(100 + w * 0.52)} 40C${n1(100 + w * 0.78)} 78 ${n1(100 + w * 0.42)} ${n1(eyeY + 24)} ${n1(100 + w * 0.5)} ${n1(chinY + 10)}H170V30Z" fill="${css(shade)}" filter="url(#b9)" opacity=".82"/>`
    + `<path d="M${n1(100 - w - 6)} 60C${n1(100 - w * 0.94)} 96 ${n1(100 - jaw)} ${n1(jawY)} ${n1(100 - chin)} ${n1(chinY + 3)}L40 170Z" fill="${css(shade)}" filter="url(#b4)" opacity=".42"/>`
    + `<ellipse cx="${n1(fx - gap * 0.98)}" cy="${n1(eyeY - 3)}" rx="13" ry="8.4" fill="${css(shade)}" filter="url(#b4)" opacity="${n1(0.5 + gaunt * 0.3 - kid * 0.2)}"/><ellipse cx="${n1(fx + gap * 0.98)}" cy="${n1(eyeY - 3)}" rx="13" ry="8.8" fill="${css(shade)}" filter="url(#b4)" opacity="${n1(0.66 + gaunt * 0.2 - kid * 0.2)}"/>`
    + `<ellipse cx="${n1(fx - w * 0.56)}" cy="${n1(noseY - 5)}" rx="11" ry="8" fill="${css(blush)}" filter="url(#b4)" opacity="${n1((0.5 + kid * 0.25) * clamp(p.health * 1.3))}"/><ellipse cx="${n1(fx + w * 0.54)}" cy="${n1(noseY - 4)}" rx="10" ry="8" fill="${css(blush)}" filter="url(#b4)" opacity="${n1((0.34 + kid * 0.2) * clamp(p.health * 1.3))}"/>`
    + `<ellipse cx="${n1(fx - w * 0.55)}" cy="${n1(noseY - 13)}" rx="10" ry="4.6" fill="${css(light)}" filter="url(#b4)" ${lit} transform="rotate(-14 ${n1(fx - w * 0.55)} ${n1(noseY - 13)})"/>`
    + (gaunt > 0.08 ? `<ellipse cx="${n1(100 - w * 0.66)}" cy="${n1(mouthY - 5)}" rx="8" ry="15" fill="${css(shade)}" filter="url(#b4)" opacity="${n1(clamp(gaunt * 0.85))}"/><ellipse cx="${n1(100 + w * 0.6)}" cy="${n1(mouthY - 5)}" rx="9" ry="16" fill="${css(mix(shade, deep, 0.3))}" filter="url(#b4)" opacity="${n1(clamp(gaunt * 0.85))}"/>` : '')
    // nose planes
    + `<path d="M${n1(fx + bridge)} ${n1(eyeY - 9)}C${n1(fx + bridge + 0.8)} ${n1(noseY - 16)} ${n1(fx + bridge + 1.4)} ${n1(noseY - 9)} ${n1(fx + nw * 0.92)} ${n1(noseY)}L${n1(fx + nw + 5)} ${n1(noseY + 1)}C${n1(fx + nw + 1)} ${n1(noseY - 12)} ${n1(fx + bridge + 6)} ${n1(eyeY + 3)} ${n1(fx + bridge + 7)} ${n1(eyeY - 7)}Z" fill="${css(shade)}" filter="url(#b2)" opacity=".74"/>`
    + `<path d="M${n1(fx - bridge)} ${n1(eyeY - 7)}C${n1(fx - bridge - 1)} ${n1(noseY - 16)} ${n1(fx - bridge - 1.4)} ${n1(noseY - 8)} ${n1(fx - nw)} ${n1(noseY - 1)}" fill="none" stroke="${css(shade)}" stroke-width="2.4" filter="url(#b1)" opacity=".34"/>`
    + `<ellipse cx="${n1(fx - 1)}" cy="${n1((eyeY + noseY) / 2 - 5)}" rx="${n1(bridge * 0.85)}" ry="${n1((noseY - eyeY) / 2)}" fill="${css(light)}" filter="url(#b1)" ${lit}/><ellipse cx="${n1(fx - 1)}" cy="${n1(noseY - 3.6)}" rx="${n1(nw * 0.42)}" ry="2.8" fill="${css(light)}" filter="url(#b1)" ${lit}/>`
    + `<ellipse cx="${n1(fx + 1)}" cy="${n1(noseY + 4.6)}" rx="${n1(nw * 0.95)}" ry="2.8" fill="${css(shade)}" filter="url(#b2)" opacity=".8"/>`
    + `<g fill="none" stroke="${css(mix(shade, deep, 0.35))}" stroke-width="1.15" stroke-linecap="round"><path d="M${n1(fx - nw + 0.6)} ${n1(noseY - 4)}C${n1(fx - nw - 1.8)} ${n1(noseY - 0.6)} ${n1(fx - nw - 0.6)} ${n1(noseY + 3)} ${n1(fx - nw + 2.8)} ${n1(noseY + 2.1)}" opacity=".62"/><path d="M${n1(fx + nw - 0.6)} ${n1(noseY - 4)}C${n1(fx + nw + 1.8)} ${n1(noseY - 0.6)} ${n1(fx + nw + 0.6)} ${n1(noseY + 3)} ${n1(fx + nw - 2.8)} ${n1(noseY + 2.1)}" opacity=".8"/></g>`
    + `<path d="M${n1(fx - nw * 0.72)} ${n1(noseY + 2.1)}q${n1(nw * 0.24)} -2 ${n1(nw * 0.5)} .3q${n1(-nw * 0.28)} 1.2 ${n1(-nw * 0.5)} -.3ZM${n1(fx + nw * 0.72)} ${n1(noseY + 2.1)}q${n1(-nw * 0.24)} -2 ${n1(-nw * 0.5)} .3q${n1(nw * 0.28)} 1.2 ${n1(nw * 0.5)} -.3Z" fill="${css(deep)}" opacity=".85"/>`
    // folds beside the mouth
    + `<path d="M${n1(fx - nw - 2)} ${n1(noseY + 1)}Q${n1(fx - mw - 4.5)} ${n1(mouthY - 5)} ${n1(fx - mw - 4)} ${n1(mouthY + 2)}M${n1(fx + nw + 2)} ${n1(noseY + 1)}Q${n1(fx + mw + 4.5)} ${n1(mouthY - 5)} ${n1(fx + mw + 4)} ${n1(mouthY + 2)}" fill="none" stroke="${css(shade)}" stroke-width="1.7" stroke-linecap="round" filter="url(#b1)" opacity="${n1(0.14 + fold * 0.8)}"/>`
    + `<ellipse cx="${n1(fx + 1)}" cy="${n1(mouthY + 9.4)}" rx="${n1(mw * 0.72)}" ry="2.6" fill="${css(shade)}" filter="url(#b2)" opacity=".7"/><ellipse cx="${n1(fx - 3)}" cy="${n1(chinY - 9)}" rx="8" ry="5" fill="${css(light)}" filter="url(#b4)" ${lit}/>`
    + (beard === 0.4 ? `<path d="${beardPath}" fill="${css(hairD)}" filter="url(#b2)" opacity=".26"/>` : '')
    + wrinkles + '</g>'
    // mouth
    + `<g transform="translate(${n1(fx)} ${n1(mouthY)})"><path d="M${n1(-mw)} ${n1(-mood * 0.5)}C${n1(-mw * 0.55)} ${n1(-2.6 * full)} -3.4 ${n1(-4.5 * full)} 0 ${n1(-3.1 * full)}C3.4 ${n1(-4.5 * full)} ${n1(mw * 0.55)} ${n1(-2.6 * full)} ${n1(mw)} ${n1(-mood * 0.5)}C${n1(mw * 0.5)} .9 ${n1(-mw * 0.5)} .9 ${n1(-mw)} ${n1(-mood * 0.5)}Z" fill="${css(mix(lip, shade, 0.42))}"/>`
    + `<path d="M${n1(-mw + 0.8)} ${n1(-mood * 0.4)}C${n1(-mw * 0.6)} ${n1(5.2 * full)} ${n1(-mw * 0.3)} ${n1(6.4 * full)} 0 ${n1(6.4 * full)}C${n1(mw * 0.3)} ${n1(6.4 * full)} ${n1(mw * 0.6)} ${n1(5.2 * full)} ${n1(mw - 0.8)} ${n1(-mood * 0.4)}C${n1(mw * 0.4)} 1 ${n1(-mw * 0.4)} 1 ${n1(-mw + 0.8)} ${n1(-mood * 0.4)}Z" fill="${css(lip)}"/>`
    + `<ellipse cx="-2" cy="${n1(3.2 * full)}" rx="${n1(mw * 0.42)}" ry="1.2" fill="${css(light)}" filter="url(#b1)" opacity=".55"/><path d="M${n1(-mw - 0.6)} ${n1(-mood * 0.7)}C${n1(-mw * 0.45)} 1.5 -3 -.1 0 .7C3 -.1 ${n1(mw * 0.45)} 1.5 ${n1(mw + 0.6)} ${n1(-mood * 0.7)}" fill="none" stroke="${css(deep)}" stroke-width="1.15" stroke-linecap="round" opacity=".82"/></g>`
    + eye(-1) + eye(1)
    + (beard >= 1 ? `<g filter="url(#rough)"><path d="${beardPath}M${n1(fx - mw - 1)} ${n1(mouthY)}Q${n1(fx)} ${n1(mouthY - 5)} ${n1(fx + mw + 1)} ${n1(mouthY)}Q${n1(fx)} ${n1(mouthY + 15)} ${n1(fx - mw - 1)} ${n1(mouthY)}Z" fill-rule="evenodd" fill="${css(mix(hair0, hairD, 0.3))}" opacity=".94"/></g><g fill="none" stroke-linecap="round">${beardStrands}</g>` : '')
    // hair over the forehead
    + `<g clip-path="url(#h)"><path d="${cap}" fill="none" stroke="${css(deep)}" stroke-width="7" filter="url(#b2)" opacity="${n1(0.42 * (1 - baby))}"/></g>`
    + locks + `<g opacity="${n1(1 - baby * 0.86)}"><g filter="url(#rough)"><path d="${cap}" fill="${css(hair0)}"/><g fill="none" stroke-linecap="round">${strands.join('')}</g></g>`
    + `<clipPath id="c"><path d="${cap}"/></clipPath><g clip-path="url(#c)"><ellipse cx="78" cy="${n1(crown + 9)}" rx="24" ry="8" transform="rotate(-24 78 ${n1(crown + 9)})" fill="${css(mix(hairL, [255, 240, 214], 0.25))}" filter="url(#b4)" opacity="${kind > 1 ? 0.3 : 0.5}"/><path d="M${n1(100 + w * 0.45)} 20H170V130H${n1(100 + w * 0.7)}Z" fill="#080505" filter="url(#b9)" opacity=".5"/></g></g>`
    + band
    + (crop === 'bust' ? '<rect width="200" height="240" filter="url(#grain)" opacity=".13"/>' : '')
    + '</svg>'
}

/** A plain outline for someone whose looks were not kept. It is the same for everybody, so it claims nothing about the person. */
export const silhouetteUrl = (crop: 'bust' | 'face' = 'bust'): string => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${crop === 'bust' ? '12 16 176 211' : '36 22 128 146'}" preserveAspectRatio="xMidYMid slice"><rect width="200" height="240" fill="rgb(38 41 42)"/>`
  + '<path d="M100 40C126 40 139 62 139 90C139 112 131 131 120 144V160C122 172 166 176 180 204L184 250H16L20 204C34 176 78 172 80 160V144C69 131 61 112 61 90C61 62 74 40 100 40Z" fill="rgb(74 77 76)"/></svg>',
)}`

const cache = new Map<string, string>()
/** Image source for a look. Kept for the last few hundred pictures. */
export function portraitUrl(p: Look, crop: 'bust' | 'face' = 'bust'): string {
  const key = [crop, p.id, p.sex, Math.floor(p.age * (p.age < 16 ? 2 : 0.5)), Math.round(p.health * 6), Math.round(p.fed * 6), Math.round(p.stress * 6), p.cloth, p.accent, Math.round(p.ornament * 10), p.garment, p.culture, p.leader, p.clergy, Array.from(p.traits).join('.')].join('|')
  let url = cache.get(key)
  if (!url) {
    url = `data:image/svg+xml,${encodeURIComponent(portraitSvg(p, crop))}`
    if (cache.size > 400) cache.delete(cache.keys().next().value!)
    cache.set(key, url)
  }
  return url
}
