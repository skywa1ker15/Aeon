/**
 * The single sounds. Each function writes one short sound; the mixer plays it at different
 * pitches, places and distances, so a few variants are enough.
 *
 * song       birds under 250 g: whistled syllables (sweeps, trills, warbles) whose motif belongs to the species
 * squawk     larger birds: a buzzing voice through one or two beak resonances; gulls cry in accelerating rows
 * beast      mammals and reptiles: glottal buzz, pitch contour and throat resonances set by body plan and body mass
 * bark       dogs of a settlement that has tamed them: two or three very short, falling cries
 * thunder    low noise with several rumbling peaks and a falling brightness; the near variant opens with a tearing crack
 * tremor     ten seconds of very low noise swelling and shaking, with rattling loose things on top
 * boom       a falling low tone inside dark noise: cannon, siege stones, volcanic explosions
 * volley     a ragged handful of sharp dry cracks: muskets and rifles
 * clash      two blades: clusters of high, unrelated metal partials
 * shout      a single far voice with rising and falling pitch, no word
 * strike     one blow of a maker: knapped flint (dry clicks), wood (short low knock) or iron on an anvil (long ring)
 * step       one footfall: soft thud, then grit
 * bell       cast metal: the eight classic partials of a church bell, each with its own decay
 * horn       animal horn or trumpet: buzz through an opening resonance
 * whistle    steam whistle of a railway: three pipes and escaping steam
 * chime      glass-like fifth and octave with a slow attack, for events of importance 4 and above
 * tone       one long breath of three soft partials, the slow notes heard above the planet
 */
import { Rng } from '../../sim/core/rng.ts'
import { Filter, RATE, TAU, brown, puff, ring, saw, seconds, shot, wander } from './dsp.ts'
import type { Throat } from './render.ts'

type Shot = Float32Array<ArrayBuffer>
interface Cry {
  dur: number
  /** Hz at evenly spaced moments; eased between. */
  pitch: number[]
  /** Resonances of throat or beak, Hz. */
  formants: number[]
  q: number
  /** 0 pure tone .. 1 buzzing voice */
  buzz: number
  /** Share of breath noise. */
  breath: number
  /** 0..1 irregular beating, as in a growl */
  rough: number
  /** Bleating: [Hz, depth] */
  tremolo?: [number, number]
  attack?: number
  release?: number
}
/** One vocal model for every throat: source, contour, resonances. */
function cry(o: Shot, at: number, c: Cry, rng: Rng, gain = 1): void {
  const from = Math.round(at * RATE), n = Math.min(o.length - from, Math.round(c.dur * RATE))
  if (n <= 0) return
  const res = c.formants.map((f) => new Filter(f, c.q)), jitter = wander(n, 23, rng), growl = wander(n, 31, rng)
  let phase = 0, pitch = c.pitch[0]!
  for (let i = 0; i < n; i++) {
    const t = i / n
    if (i % 16 === 0) {
      const x = t * (c.pitch.length - 1), k = Math.min(c.pitch.length - 2, Math.floor(x)), e = x - k
      pitch = (c.pitch[k]! + (c.pitch[k + 1]! - c.pitch[k]!) * e * e * (3 - 2 * e)) * (1 + (jitter[i]! - 0.5) * 0.05)
    }
    const dt = pitch / RATE
    phase = (phase + dt) % 1
    const x = Math.sin(TAU * phase) * (1 - c.buzz) + saw(phase, dt) * c.buzz + (rng.next() * 2 - 1) * c.breath
    let v = x * (1 - c.buzz) * 0.6
    for (const f of res) v += f.run(x).band
    const beat = c.tremolo ? 1 - c.tremolo[1] * (0.5 + 0.5 * Math.sin((TAU * c.tremolo[0] * i) / RATE)) : 1
    const s = i / RATE, left = (n - i) / RATE
    o[from + i]! += v * gain * beat * (1 - c.rough * growl[i]!) * Math.min(1, s / (c.attack ?? 0.04)) * Math.min(1, left / (c.release ?? 0.1)) ** 1.5
  }
}

function song(sp: Throat, variant: number): Shot {
  const own = new Rng(sp.id * 977 + 5), rng = new Rng(sp.id * 977 + variant + 100), o = seconds(2.6)
  const base = 5200 - 6200 * Math.min(0.42, Math.sqrt(sp.bodyMassKg) * 0.75) + own.range(-350, 350)
  const motif = Array.from({ length: own.int(2, 5) }, () => ({ kind: own.int(0, 4), dur: own.range(0.06, 0.24), gap: own.range(0.025, 0.09), at: own.range(0.72, 1.3), bend: own.range(0.12, 0.4), trill: own.range(16, 34) }))
  let t = 0.02
  for (let r = 0; r < 1 + (variant % 3); r++) {
    for (const m of motif) {
      const n = Math.round(m.dur * RATE), from = Math.round(t * RATE)
      if (from + n >= o.length) break
      const f0 = base * m.at * rng.range(0.98, 1.02)
      let phase = 0
      for (let i = 0; i < n; i++) {
        const x = i / n
        const f = f0 * (m.kind === 0 ? 1 + m.bend * x : m.kind === 1 ? 1 + m.bend * (1 - x) : m.kind === 2 ? 1 + m.bend * 0.4 * Math.sin((TAU * m.trill * i) / RATE) : m.kind === 3 ? 1 : 1 + m.bend * Math.sin(Math.PI * x))
        phase += (TAU * f) / RATE
        const beat = m.kind === 3 ? 0.35 + 0.65 * Math.max(0, Math.sin((TAU * m.trill * i) / RATE)) : 1
        o[from + i]! += (Math.sin(phase) + 0.12 * Math.sin(phase * 2)) * Math.sin(Math.PI * x) ** 0.7 * beat
      }
      t += m.dur + m.gap
    }
    t += 0.12
  }
  return shot(o)
}

function squawk(sp: Throat, variant: number): Shot {
  const rng = new Rng(sp.id * 911 + variant), size = Math.min(1, sp.bodyMassKg / 9)
  if (sp.marine) {
    const o = seconds(3), count = 3 + variant
    for (let k = 0, t = 0.02; k < count; k++) { cry(o, t, { dur: 0.42 - k * 0.04, pitch: [820, 1420, 1180, 900], formants: [1500, 2900], q: 3, buzz: 0.8, breath: 0.08, rough: 0.15 }, rng, 1 - k * 0.12); t += 0.52 - k * 0.055 }
    return shot(o)
  }
  // Hunters scream downward; the rest croak or honk.
  if (sp.prey.length > 0) { const o = seconds(1.3); cry(o, 0.02, { dur: 1.1, pitch: [2900 - 900 * size, 3300 - 900 * size, 2500 - 800 * size, 1900 - 700 * size], formants: [3000 - 800 * size], q: 3, buzz: 0.5, breath: 0.09, rough: 0.25, release: 0.5 }, rng); return shot(o) }
  const o = seconds(1.9), f0 = 560 - 300 * size
  for (let k = 0, t = 0.02; k < 2 + (variant % 2); k++) { cry(o, t, { dur: 0.3 + 0.12 * size, pitch: [f0, f0 * 1.18, f0 * 0.86], formants: [1150 - 350 * size, 2300 - 600 * size], q: 4, buzz: 1, breath: 0.18, rough: 0.5 }, rng); t += 0.48 + rng.range(0, 0.08) }
  return shot(o)
}

/** Throat pitch falls with body mass, about one octave for every tenfold increase. */
const throat = (mass: number): number => 330 * (Math.max(0.05, mass) / 60) ** -0.3

function beast(sp: Throat, variant: number): Shot {
  const rng = new Rng(sp.id * 853 + variant), f = throat(sp.bodyMassKg) * rng.range(0.95, 1.05), hunts = sp.guild === 'predator' || sp.guild === 'apex'
  // A longer throat has lower resonances.
  const tube = Math.min(2.2, Math.max(0.55, (sp.bodyMassKg / 60) ** -0.16))
  const once = (dur: number, c: Omit<Cry, 'dur'>): Shot => { const o = seconds(dur + 0.1); cry(o, 0.02, { dur, ...c }, rng); return shot(o) }
  switch (sp.look.bodyPlan) {
    case 'cat': return once(1.7, { pitch: [f * 0.42, f * 0.62, f * 0.5, f * 0.3], formants: [480 * tube, 1050 * tube], q: 2.5, buzz: 1, breath: 0.45, rough: 0.75, attack: 0.18, release: 0.7 })
    case 'bear': return once(1.2, { pitch: [f * 0.4, f * 0.5, f * 0.32], formants: [340 * tube, 820 * tube], q: 2.5, buzz: 1, breath: 0.4, rough: 0.7, attack: 0.1, release: 0.5 })
    case 'reptile': { const o = seconds(1.3); puff(o, 0.02, 4200, 0.7, 1, 0.3, rng, 0.25); if (sp.bodyMassKg > 40) cry(o, 0.05, { dur: 1, pitch: [58, 66, 48], formants: [220, 520], q: 2, buzz: 1, breath: 0.3, rough: 0.8, attack: 0.2, release: 0.4 }, rng, 3); return shot(o) }
    case 'rodent': { const o = seconds(0.8); for (let k = 0; k < 2 + variant; k++) cry(o, 0.02 + k * 0.17, { dur: 0.07, pitch: [3400, 4300, 3500], formants: [4000], q: 2, buzz: 0.1, breath: 0.05, rough: 0.1, attack: 0.01, release: 0.04 }, rng); return shot(o) }
    // Heard from the shore only as a blow: breath leaving a wet cavity.
    case 'whale': { const o = seconds(2.2); puff(o, 0.02, 620, 0.6, 1, 0.34, rng, 0.12); puff(o, 0.1, 2400, 0.7, 0.35, 0.22, rng, 0.1); return shot(o) }
    default: break
  }
  // Pack hunters howl, a slow arch that is almost a pure tone.
  if (hunts) return once(3.2, { pitch: [f * 0.8, f * 1.45, f * 1.52, f * 1.4, f * 1.1, f * 0.85], formants: [560], q: 1.5, buzz: 0.22, breath: 0.03, rough: 0.05, attack: 0.35, release: 0.9 })
  if (sp.guild === 'omnivore' || sp.guild === 'scavenger') { const o = seconds(1.2); for (let k = 0, t = 0.02; k < 3 + variant; k++) { cry(o, t, { dur: 0.14, pitch: [f * 0.36, f * 0.42, f * 0.3], formants: [420 * tube, 980 * tube], q: 3, buzz: 1, breath: 0.35, rough: 0.6 }, rng); t += rng.range(0.18, 0.28) } return shot(o) }
  if (sp.bodyMassKg > 1500) return once(1.6, { pitch: [230, 420, 470, 380], formants: [700, 1500, 2300], q: 3, buzz: 1, breath: 0.25, rough: 0.35, attack: 0.08, release: 0.4 })
  if (sp.bodyMassKg > 250) return once(1.8, { pitch: [f * 0.55, f * 0.72, f * 0.7, f * 0.5], formants: [330 * tube * 1.3, 760 * tube * 1.3, 1500], q: 4, buzz: 1, breath: 0.08, rough: 0.2, attack: 0.16, release: 0.5 })
  // Antlered animals bell; the rest bleat.
  if (sp.look.horns > 0.4) return once(1.5, { pitch: [f * 0.5, f * 0.85, f * 0.95, f * 0.6], formants: [620 * tube, 1250 * tube], q: 4, buzz: 0.9, breath: 0.12, rough: 0.4, attack: 0.1, release: 0.45 })
  return once(0.75, { pitch: [f * 1.15, f * 1.3, f * 1.1], formants: [780, 1750], q: 4, buzz: 1, breath: 0.1, rough: 0.15, tremolo: [13, 0.6] })
}

const make = (dur: number, draw: (o: Shot, rng: Rng, variant: number) => void, tail = 0.05) => (variant: number): Shot => { const o = seconds(dur); draw(o, new Rng(dur * 1000 + variant * 7717), variant); return shot(o, 0.8, tail) }
const rumble = (o: Shot, rng: Rng, env: (t: number) => number, bright: (t: number) => number): void => {
  const x = brown(o.length, rng, 0.995), f = new Filter(300, 0.7)
  for (let i = 0; i < o.length; i++) { const t = i / RATE; if (i % 32 === 0) f.tune(bright(t), 0.7); o[i]! += f.run(x[i]!).low * env(t) }
}

export const SHOTS = {
  bark: make(1, (o, rng, v) => { for (let k = 0, t = 0.02; k < 2 + (v % 2); k++) { cry(o, t, { dur: 0.13, pitch: [430, 620, 340], formants: [720, 1550], q: 2.5, buzz: 1, breath: 0.35, rough: 0.35, attack: 0.008, release: 0.07 }, rng); t += rng.range(0.24, 0.36) } }),
  thunder: make(8, (o, rng, v) => {
    const peaks = Array.from({ length: 5 }, (_, k) => ({ at: k * 0.9 + rng.range(0, 0.8), size: rng.range(0.4, 1) * 0.86 ** k, fall: rng.range(0.35, 1) }))
    rumble(o, rng, (t) => { let e = 0; for (const p of peaks) if (t > p.at) e += p.size * Math.min(1, (t - p.at) / 0.06) * Math.exp(-(t - p.at) / p.fall); return e + 0.35 * Math.exp(-t / 2.4) }, (t) => 90 + 700 * Math.exp(-t / 1.1))
    if (v === 0) for (let k = 0; k < 14; k++) puff(o, 0.01 + k * rng.range(0.008, 0.03), rng.range(500, 2600), 0.6, rng.range(0.3, 0.9), 0.035, rng)
  }, 1.5),
  tremor: make(10, (o, rng) => {
    const shake = wander(o.length, 7, rng)
    rumble(o, rng, (t) => Math.min(1, t / 2) * Math.exp(-Math.max(0, t - 3.5) / 2.2) * (0.35 + shake[Math.min(o.length - 1, Math.round(t * RATE))]!), () => 95)
    for (let k = 0; k < 90; k++) { const t = 1 + rng.next() ** 1.4 * 6; puff(o, t, rng.range(500, 2400), 3, 0.05 * Math.exp(-Math.abs(t - 3.5) / 2), 0.014, rng) }
  }, 2),
  boom: make(3, (o, rng) => {
    let phase = 0
    for (let i = 0; i < o.length; i++) { const t = i / RATE; phase += (TAU * (34 + 62 * Math.exp(-t / 0.09))) / RATE; o[i] = Math.sin(phase) * Math.exp(-t / 0.38) * Math.min(1, t * 400) * 0.8 }
    rumble(o, rng, (t) => 1.3 * Math.min(1, t * 300) * Math.exp(-t / 0.55), (t) => 110 + 1500 * Math.exp(-t / 0.12))
  }, 0.5),
  volley: make(1.6, (o, rng) => { for (let k = rng.int(4, 9); k > 0; k--) { const t = 0.01 + rng.next() * 0.9, a = rng.range(0.4, 1); puff(o, t, 1500, 0.5, a, 0.018, rng, 0.0003); puff(o, t, 260, 0.7, a * 0.8, 0.07, rng) } }, 0.2),
  clash: make(0.9, (o, rng) => { for (let k = rng.int(1, 3), t = 0.005; k > 0; k--) { for (let p = 0; p < 6; p++) ring(o, t, rng.range(1700, 6400), rng.range(0.15, 0.5), rng.range(0.03, 0.13)); puff(o, t, 3500, 0.8, 0.6, 0.006, rng); t += rng.range(0.13, 0.3) } }),
  shout: make(0.8, (o, rng, v) => cry(o, 0.01, { dur: 0.62, pitch: [190 + 40 * v, 290 + 45 * v, 330 + 40 * v, 215 + 30 * v], formants: [790, 1250, 2700], q: 5, buzz: 1, breath: 0.12, rough: 0.3, release: 0.2 }, rng)),
  strikeStone: make(0.14, (o, rng, v) => { puff(o, 0.002, 2700 + 300 * v, 2, 1, 0.005, rng, 0.0002); ring(o, 0.002, 3150 + 260 * v, 0.4, 0.009); ring(o, 0.002, 4900 - 200 * v, 0.25, 0.006) }),
  strikeWood: make(0.3, (o, rng, v) => { ring(o, 0.002, 370 + 45 * v, 0.9, 0.03); ring(o, 0.002, 760 + 60 * v, 0.5, 0.018); ring(o, 0.002, 1320, 0.25, 0.01); puff(o, 0.002, 1000, 0.8, 0.7, 0.007, rng, 0.0003) }),
  strikeMetal: make(1.6, (o, rng, v) => { const f = 1980 + 120 * v; for (const [r, a, d] of [[1, 0.7, 0.2], [1.71, 0.5, 0.16], [2.63, 0.35, 0.11], [3.42, 0.2, 0.07], [0.43, 0.35, 0.05]] as const) ring(o, 0.002, f * r, a, d); puff(o, 0.002, 3000, 0.7, 0.6, 0.004, rng, 0.0002) }, 0.3),
  step: make(0.24, (o, rng, v) => { puff(o, 0.002, 130 + 15 * v, 1, 1, 0.022, rng, 0.004); puff(o, 0.022, 1700 + 250 * v, 0.7, 0.3, 0.016, rng, 0.012) }),
  bell: make(9, (o, rng) => { for (const [r, a, d] of [[0.5, 0.45, 2.6], [1, 0.6, 1.9], [1.19, 0.5, 1.5], [1.5, 0.28, 1.2], [2, 0.6, 1.1], [2.51, 0.25, 0.7], [3.01, 0.2, 0.5], [4.17, 0.13, 0.28]] as const) { ring(o, 0.004, 233 * r, a, d, 0.003); ring(o, 0.004, 233.9 * r, a * 0.4, d, 0.003) } puff(o, 0.002, 1900, 0.8, 0.4, 0.008, rng) }, 1.5),
  horn: make(3, (o, rng) => cry(o, 0.02, { dur: 2.8, pitch: [104, 146, 147, 146, 141], formants: [430, 880, 1500], q: 1.6, buzz: 1, breath: 0.05, rough: 0.12, attack: 0.16, release: 0.6 }, rng)),
  whistle: make(2.6, (o, rng) => { for (const f of [311, 392, 466]) cry(o, 0.02, { dur: 2.4, pitch: [f * 0.93, f, f, f, f * 0.95], formants: [f * 2], q: 2, buzz: 0.3, breath: 0.06, rough: 0.05, attack: 0.12, release: 0.35 }, rng) }),
  chime: make(5.5, (o) => { for (const [f, a, d, at] of [[523.3, 0.5, 1, 0], [784, 0.45, 0.9, 0.11], [1046.5, 0.3, 0.8, 0.22], [1568, 0.1, 0.45, 0.22], [2093, 0.05, 0.25, 0.22]] as const) ring(o, at, f, a, d, 0.018) }, 1),
  tone: make(9, (o) => { for (let i = 0; i < o.length; i++) { const t = i / RATE; o[i] = Math.sin(Math.PI * Math.min(1, t / 9)) ** 1.6 * (Math.sin(TAU * 440 * t) + 0.3 * Math.sin(TAU * 881.2 * t) + 0.12 * Math.sin(TAU * 1319 * t)) } }, 1),
} satisfies Record<string, (variant: number) => Shot>
export type ShotName = keyof typeof SHOTS

/** The voice of a species, or null when this kind of animal is not heard on land. */
export function renderCall(sp: Throat, variant: number): Shot | null {
  if (sp.look.bodyPlan === 'fish' || sp.look.bodyPlan === 'insect') return null
  if (sp.guild === 'bird' || sp.look.bodyPlan === 'bird') return sp.bodyMassKg < 0.25 && !sp.marine ? song(sp, variant) : squawk(sp, variant)
  return beast(sp, variant)
}
