/**
 * The mixing desk. Works on any BaseAudioContext, so the same graph can be rendered offline and measured.
 *
 *   beds    loop -> filter -> gain ─┐
 *   shots   strip (filter, gain, pan) ─┴─> surface bus ─┐
 *                                      └─> room (reverb) ├─> volume -> floor, limiter -> output
 *   pad     soft sine chord, tones ──────> globe bus ───┘
 *
 * Cheap by design: a silent bed has no nodes at all, single sounds share a fixed pool of strips (when all are
 * busy the sound is dropped), and samples are synthesised once, elsewhere, when first needed. Whatever needs them
 * waits until they arrive.
 */
import { Rng } from '../../sim/core/rng.ts'
import { RATE, clamp01 } from './dsp.ts'
import type { LoopName } from './loops.ts'
import type { Job, Renderer } from './render.ts'
import { emptyScene } from './scene.ts'
import type { BedId, Caller, Scene, VoiceId } from './scene.ts'
import type { ShotName } from './shots.ts'

interface BedSpec { loop: LoopName; gain: number; type?: BiquadFilterType; q?: number; /** Filter frequency for a level. */ freq: (l: number) => number; rate?: number; /** Follows the gusts. */ gusty?: boolean }
const BEDS: Record<BedId, BedSpec> = {
  wind: { loop: 'air', gain: 1.1, freq: (l) => 240 + 900 * l * l, gusty: true },
  howl: { loop: 'air', gain: 1.5, type: 'bandpass', q: 12, freq: (l) => 430 + 330 * l, gusty: true },
  leaves: { loop: 'leaves', gain: 0.42, freq: () => 8500, gusty: true },
  patter: { loop: 'patter', gain: 0.55, freq: () => 9000 },
  downpour: { loop: 'downpour', gain: 0.95, freq: (l) => 2600 + 5200 * l },
  sea: { loop: 'sea', gain: 1.15, freq: (l) => 1400 + 5200 * l },
  lap: { loop: 'lap', gain: 0.55, freq: () => 2600 },
  brook: { loop: 'brook', gain: 0.42, freq: () => 6500 },
  river: { loop: 'brook', gain: 1.5, freq: (l) => 500 + 700 * l, rate: 0.6 },
  crickets: { loop: 'crickets', gain: 0.3, freq: () => 12000 },
  cicadas: { loop: 'cicadas', gain: 0.3, freq: () => 11000 },
  swarm: { loop: 'cicadas', gain: 0.9, freq: () => 3200, rate: 0.42 },
  fire: { loop: 'fire', gain: 0.6, freq: () => 7500 },
  blaze: { loop: 'fire', gain: 1.6, freq: () => 4200, rate: 0.62 },
  murmur: { loop: 'babble', gain: 0.55, freq: (l) => 750 + 1100 * l },
  crowd: { loop: 'babble', gain: 0.6, freq: () => 1300, rate: 1.09 },
  factory: { loop: 'factory', gain: 0.7, freq: () => 2400 },
  traffic: { loop: 'traffic', gain: 0.9, freq: () => 2600 },
  fray: { loop: 'babble', gain: 0.7, freq: () => 850, rate: 0.82 },
  magma: { loop: 'magma', gain: 1.9, freq: () => 900 },
  space: { loop: 'hum', gain: 0.2, freq: () => 160 },
}
/** The globe chord, Hz and share. The last two only sound while civilizations are at war. */
const CHORD = [[55, 0.4], [82.41, 0.28], [110, 0.34], [110.4, 0.22], [164.81, 0.24], [165.3, 0.17], [246.94, 0.13], [329.63, 0.07]] as const
const STRAIN = [[174.61, 0.2], [233.08, 0.12]] as const
/** Loops that come from one spot instead of all around. */
const CENTRED: ReadonlySet<LoopName> = new Set(['fire', 'factory'])
const SCALE = [0.5, 0.5612, 0.6674, 0.7492, 0.8909, 1]
const STRIPS = 16, SPOTLIGHT = 3, CACHE = 56, SLEEP = 9

interface Bed { source: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode; level: number; freq: number; idleSince: number }
interface Strip { filter: BiquadFilterNode; gain: GainNode; pan: StereoPannerNode; send: GainNode; busy: number }
/** Samples of one single sound, and who asked for them before they were ready. `waiting` is null once settled. */
interface Sound { buffer: AudioBuffer | null; waiting: { place: Placing; pool: Strip[] }[] | null }
interface Placing { at: number; gain: number; rate?: number; pan?: number; /** 0 beside you .. 1 at the edge of hearing. */ far?: number }

export class Mix {
  private readonly ctx: BaseAudioContext
  private readonly rng: Rng
  private readonly render: Renderer
  private readonly volume: GainNode
  private readonly surface: GainNode
  private readonly globe: GainNode
  /** What single sounds on the ground send to the room; fades with the ground. */
  private readonly echo: GainNode
  private readonly room: ConvolverNode
  private readonly nodes: AudioNode[]
  private readonly strips: Strip[]
  /** Reserved for the globe tones and the event chime, heard at both levels. */
  private readonly spotlight: Strip[]
  private readonly beds = new Map<BedId, Bed>()
  private readonly loops = new Map<string, AudioBuffer | null>()
  /** Least recently used first. */
  private readonly shots = new Map<string, Sound>()
  /** Progress of each voice toward its next burst, and the threshold it has to reach. */
  private readonly due = new Map<VoiceId, { sum: number; next: number }>()
  private pad: { stops: OscillatorNode[]; gains: GainNode[]; idleSince: number } | null = null
  private scene = emptyScene()

  constructor(ctx: BaseAudioContext, render: Renderer, seed: number) {
    this.ctx = ctx
    this.rng = new Rng(seed)
    this.render = render
    const gain = (v: number): GainNode => { const g = ctx.createGain(); g.gain.value = v; return g }
    this.volume = gain(0)
    this.surface = gain(0)
    this.globe = gain(0)
    this.echo = gain(0)
    this.room = ctx.createConvolver()
    // One channel in, one out: half the work. A 13 ms offset between the ears makes it wide again.
    this.room.channelCount = 1
    this.room.channelCountMode = 'explicit'
    this.room.buffer = this.impulse(1.3)
    const lag = ctx.createDelay(0.05), ears = ctx.createChannelMerger(2)
    lag.delayTime.value = 0.013
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -12
    limiter.knee.value = 10
    limiter.ratio.value = 14
    limiter.attack.value = 0.002
    limiter.release.value = 0.22
    const wet = gain(0.5)
    this.surface.connect(this.volume)
    this.globe.connect(this.volume)
    this.echo.connect(this.room)
    this.room.connect(ears, 0, 0)
    this.room.connect(lag).connect(ears, 0, 1)
    ears.connect(wet).connect(this.volume)
    // Speakers cannot play what lies below 38 Hz; it would only eat headroom.
    const floor = ctx.createBiquadFilter()
    floor.type = 'highpass'
    floor.frequency.value = 38
    this.volume.connect(floor).connect(limiter).connect(ctx.destination)
    this.strips = Array.from({ length: STRIPS }, () => this.strip(this.surface, this.echo))
    this.spotlight = Array.from({ length: SPOTLIGHT }, () => this.strip(this.volume, this.room))
    this.nodes = [this.volume, this.surface, this.globe, this.echo, this.room, lag, ears, wet, floor, limiter]
  }

  /** 0..1 as the slider shows it. The curve makes equal steps sound equal. */
  setVolume(v: number, at = this.ctx.currentTime): void { this.volume.gain.setTargetAtTime(1.1 * clamp01(v) ** 1.3, at, 0.12) }

  /** Glides every bed toward `scene` and places the single sounds that fall between two moments. */
  advance(scene: Scene, from: number, to: number): void {
    if (scene.level !== this.scene.level) {
      for (const g of [this.surface, this.echo]) g.gain.setTargetAtTime(scene.level === 'surface' ? 1 : 0, from, 0.9)
      this.globe.gain.setTargetAtTime(scene.level === 'globe' ? 1 : 0, from, 1.4)
    }
    this.scene = scene
    const gust = clamp01(0.5 + 0.3 * Math.sin(from * 0.41) + 0.2 * Math.sin(from * 0.97 + 1.3) + 0.14 * Math.sin(from * 1.83 + 4))
    for (const id of Object.keys(BEDS) as BedId[]) this.glide(id, scene.beds[id], gust, from)
    this.glidePad(scene, from)
    for (const id of Object.keys(scene.voices) as VoiceId[]) {
      const rate = scene.voices[id]
      let d = this.due.get(id)
      // The first burst comes early so a new place introduces itself.
      if (!d) this.due.set(id, d = { sum: 0, next: this.rng.range(0.03, 0.6) })
      if (rate <= 0) continue
      let t = from
      while (t < to) {
        const wait = ((d.next - d.sum) * 60) / rate
        if (t + wait >= to) { d.sum += ((to - t) * rate) / 60; break }
        t += wait
        d.sum = 0
        d.next = Math.min(3, 0.15 - 0.85 * Math.log(1 - this.rng.next()))
        this.fire(id, t)
      }
    }
  }

  /** Thunder from a stroke seen now, `metres` away: sound needs three seconds for every kilometre. */
  thunder(at: number, metres: number): void {
    const far = clamp01(metres / 7500)
    this.play(this.shot('thunder', metres < 1600 ? 0 : this.rng.int(1, 2)), { at: at + metres / 340, gain: 1 - 0.6 * far, rate: this.rng.range(0.85, 1.1), pan: this.rng.range(-0.6, 0.6), far })
  }
  /** Something of importance 4 or more has just happened somewhere in the world. */
  chime(at: number): void { this.play(this.shot('chime', 0), { at, gain: 0.32, far: 0.15 }, this.spotlight) }
  /** The call of the temple or the watch at sunrise, noon and sunset. */
  callHour(at: number): void {
    if (this.scene.voices.bell > 0) this.fire('bell', at)
    else if (this.scene.voices.horn > 0) this.fire('horn', at)
  }

  dispose(): void {
    for (const id of [...this.beds.keys()]) this.sleep(id)
    this.dropPad()
    for (const s of [...this.strips, ...this.spotlight]) for (const n of [s.filter, s.gain, s.pan, s.send]) n.disconnect()
    for (const n of this.nodes) n.disconnect()
    this.loops.clear()
    this.shots.clear()
  }

  // ───────── continuous sounds
  private glide(id: BedId, level: number, gust: number, at: number): void {
    const spec = BEDS[id]
    let bed = this.beds.get(id)
    if (level < 0.004) {
      if (!bed) return
      if (bed.level > 0) { bed.level = 0; bed.idleSince = at; bed.gain.gain.setTargetAtTime(0, at, 1.2) } else if (at - bed.idleSince > SLEEP) this.sleep(id)
      return
    }
    if (!bed) {
      const buffer = this.loop(spec.loop)
      if (!buffer) return
      const source = this.ctx.createBufferSource(), filter = this.ctx.createBiquadFilter(), gain = this.ctx.createGain()
      source.buffer = buffer
      source.loop = true
      source.playbackRate.value = spec.rate ?? 1
      filter.type = spec.type ?? 'lowpass'
      filter.Q.value = spec.q ?? 0.5
      filter.frequency.value = spec.freq(level)
      gain.gain.value = 0
      source.connect(filter).connect(gain).connect(id === 'space' ? this.globe : this.surface)
      source.start(at, this.rng.next() * buffer.duration)
      this.beds.set(id, bed = { source, filter, gain, level: 0, freq: spec.freq(level), idleSince: at })
    }
    const target = level * (spec.gusty ? 0.35 + 1.05 * gust : 1), freq = spec.freq(spec.gusty ? level * (0.55 + 0.7 * gust) : level)
    if (Math.abs(target - bed.level) > 0.015 * bed.level) { bed.gain.gain.setTargetAtTime(target * spec.gain, at, bed.level === 0 ? 1.4 : 0.9); bed.level = target }
    if (Math.abs(freq - bed.freq) > 0.02 * bed.freq) { bed.filter.frequency.setTargetAtTime(freq, at, 0.9); bed.freq = freq }
  }
  private sleep(id: BedId): void {
    const bed = this.beds.get(id)
    if (!bed) return
    bed.source.stop()
    for (const n of [bed.source, bed.filter, bed.gain]) n.disconnect()
    this.beds.delete(id)
  }
  private glidePad(scene: Scene, at: number): void {
    if (scene.level !== 'globe') {
      if (this.pad && this.pad.idleSince < 0) this.pad.idleSince = at
      if (this.pad && at - this.pad.idleSince > SLEEP) this.dropPad()
      return
    }
    const partials = [...CHORD, ...STRAIN]
    if (!this.pad) {
      const stops: OscillatorNode[] = [], gains: GainNode[] = []
      for (const [freq] of partials) {
        const osc = this.ctx.createOscillator(), gain = this.ctx.createGain()
        osc.frequency.value = freq
        gain.gain.value = 0
        osc.connect(gain).connect(this.globe)
        osc.start(at)
        stops.push(osc)
        gains.push(gain)
      }
      this.pad = { stops, gains, idleSince: -1 }
    }
    this.pad.idleSince = -1
    // Each partial breathes at its own slow pace, so the chord never repeats.
    partials.forEach(([, share], i) => this.pad!.gains[i]!.gain.setTargetAtTime(0.16 * share * (0.55 + 0.45 * Math.sin(at * (0.11 + 0.017 * i) + i * 2.1)) * (i < CHORD.length ? 1 : scene.tension), at, 1.6))
  }
  private dropPad(): void {
    if (!this.pad) return
    for (const o of this.pad.stops) { o.stop(); o.disconnect() }
    for (const g of this.pad.gains) g.disconnect()
    this.pad = null
  }

  // ───────── single sounds
  private fire(id: VoiceId, at: number): void {
    const r = this.rng, side = r.range(-0.85, 0.85), scene = this.scene
    switch (id) {
      case 'thunder': return this.thunder(at, 350 + 6500 * r.next() ** 1.3)
      case 'bird': {
        const sp = this.choose(scene.birds)
        if (!sp) return
        const far = r.range(0.05, 0.75), v = r.int(0, 2)
        this.play(this.call(sp, v), { at, gain: 0.5 * (1 - 0.6 * far), rate: r.range(0.97, 1.03), pan: side, far })
        // Often a neighbour of the same species answers from the other side.
        if (r.chance(0.35)) this.play(this.call(sp, v), { at: at + r.range(1.1, 2.6), gain: 0.22, rate: r.range(0.97, 1.03), pan: -side, far: Math.min(0.9, far + 0.3) })
        return
      }
      case 'animal': return this.play(this.call(this.choose(scene.animals), r.int(0, 1)), { at, gain: 0.42, rate: r.range(0.94, 1.06), pan: side, far: r.range(0.35, 0.95) })
      case 'livestock': return this.play(this.call(scene.livestock, r.int(0, 1)), { at, gain: 0.26, rate: r.range(0.9, 1.1), pan: side, far: r.range(0.15, 0.55) })
      case 'dog': return this.play(this.shot('bark', r.int(0, 2)), { at, gain: 0.26, rate: r.range(0.75, 1.25), pan: side, far: r.range(0.25, 0.85) })
      case 'maker': {
        const name: ShotName = scene.craft === 'metal' ? 'strikeMetal' : scene.craft === 'wood' ? 'strikeWood' : 'strikeStone'
        const beat = r.range(0.4, 0.66), far = r.range(0.15, 0.75), v = r.int(0, 2), rate = r.range(0.88, 1.14)
        for (let k = r.int(3, 9), t = at; k > 0; k--) { this.play(this.shot(name, v), { at: t, gain: 0.3 * r.range(0.6, 1) * (1 - 0.5 * far), rate: rate * r.range(0.985, 1.015), pan: side, far }); t += beat * r.range(0.93, 1.07) }
        return
      }
      case 'walker': {
        const pace = r.range(0.48, 0.62), far = r.range(0.05, 0.5), steps = r.int(6, 12), v = r.int(0, 3), end = r.range(-0.85, 0.85)
        for (let k = 0; k < steps; k++) this.play(this.shot('step', v), { at: at + k * pace * r.range(0.985, 1.015), gain: 0.26 * Math.sin((Math.PI * (k + 0.7)) / (steps + 0.4)), rate: r.range(0.92, 1.1), pan: side + ((end - side) * k) / steps, far })
        return
      }
      case 'bell': { const n = r.int(3, 5); for (let k = 0; k < n; k++) this.play(this.shot('bell', 0), { at: at + k * 2.7, gain: 0.3 * r.range(0.9, 1), pan: side * 0.6, far: 0.5 }); return }
      case 'horn': this.play(this.shot('horn', 0), { at, gain: 0.3, pan: side * 0.7, far: 0.6 }); if (r.chance(0.5)) this.play(this.shot('horn', 0), { at: at + 3.4, gain: 0.26, rate: 1.125, pan: side * 0.7, far: 0.6 }); return
      case 'whistle': return this.play(this.shot('whistle', 0), { at, gain: 0.3, rate: r.range(0.94, 1.02), pan: side, far: r.range(0.6, 0.9) })
      case 'clash': return this.play(this.shot('clash', r.int(0, 3)), { at, gain: 0.55, rate: r.range(0.8, 1.15), pan: side, far: r.range(0.45, 0.85) })
      case 'shout': return this.play(this.shot('shout', r.int(0, 3)), { at, gain: 0.26, rate: r.range(0.85, 1.15), pan: side, far: r.range(0.5, 0.95) })
      case 'volley': return this.play(this.shot('volley', r.int(0, 3)), { at, gain: 0.7, rate: r.range(0.85, 1.1), pan: side, far: r.range(0.45, 0.9) })
      case 'cannon': return this.play(this.shot('boom', r.int(0, 1)), { at, gain: 0.95, rate: r.range(0.85, 1.15), pan: side, far: r.range(0.5, 0.9) })
      case 'impact': return this.play(this.shot('boom', 0), { at, gain: 0.55, rate: r.range(1.25, 1.5), pan: side, far: r.range(0.5, 0.8) })
      case 'tremor': return this.play(this.shot('tremor', r.int(0, 1)), { at, gain: 1 - 0.5 * scene.far, rate: r.range(0.85, 1.1), far: 0.8 * scene.far })
      case 'blast': return this.play(this.shot('boom', r.int(0, 1)), { at, gain: 0.95 - 0.4 * scene.far, rate: r.range(0.4, 0.65), pan: side * 0.4, far: 0.35 + 0.6 * scene.far })
      case 'tone': return this.play(this.shot('tone', 0), { at, gain: 0.085, rate: r.pick(SCALE), pan: side, far: 0.35 }, this.spotlight.slice(1))
    }
  }
  private choose(from: Caller[]): Caller['species'] | null { return from[this.rng.weighted(from.map((c) => c.rate))]?.species ?? null }

  private play(sound: Sound | null, o: Placing, pool: Strip[] = this.strips): void {
    const buffer = sound?.buffer
    if (!buffer) { sound?.waiting?.push({ place: o, pool }); return }
    const strip = pool.find((s) => s.busy <= o.at)
    if (!strip) return
    const rate = o.rate ?? 1, far = o.far ?? 0, source = this.ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = rate
    strip.busy = o.at + buffer.duration / rate + 0.03
    // Distance takes the brightness first, then the loudness, and leaves more of the room.
    strip.filter.frequency.setValueAtTime(12000 * 0.055 ** far, o.at)
    strip.gain.gain.setValueAtTime(o.gain, o.at)
    strip.pan.pan.setValueAtTime(o.pan ?? 0, o.at)
    strip.send.gain.setValueAtTime(0.08 + 0.75 * far, o.at)
    source.onended = () => source.disconnect()
    source.connect(strip.filter)
    source.start(o.at)
  }
  private strip(bus: AudioNode, room: AudioNode): Strip {
    const filter = this.ctx.createBiquadFilter(), gain = this.ctx.createGain(), pan = this.ctx.createStereoPanner(), send = this.ctx.createGain()
    filter.type = 'lowpass'
    filter.connect(gain).connect(pan).connect(bus)
    pan.connect(send).connect(room)
    return { filter, gain, pan, send, busy: 0 }
  }

  // ───────── buffers
  private loop(loop: LoopName): AudioBuffer | null {
    if (!this.loops.has(loop)) {
      this.loops.set(loop, null)
      this.render({ loop }, (data) => {
        if (!data) return
        const centred = CENTRED.has(loop), buffer = this.ctx.createBuffer(centred ? 1 : 2, data.length, RATE)
        buffer.copyToChannel(data, 0)
        // The other ear hears the same loop from a different moment: wide, and still seamless.
        if (!centred) { const turn = Math.round(data.length * 0.39); buffer.copyToChannel(data.subarray(turn), 1); buffer.copyToChannel(data.subarray(0, turn), 1, data.length - turn) }
        this.loops.set(loop, buffer)
      })
    }
    return this.loops.get(loop) ?? null
  }
  private shot(shot: ShotName, variant: number): Sound { return this.cached(`${shot}:${variant}`, { shot, variant }) }
  private call(sp: Caller['species'] | null, variant: number): Sound | null {
    if (!sp) return null
    const { id, guild, marine, bodyMassKg, prey, look } = sp
    return this.cached(`species ${id}:${variant}`, { species: { id, guild, marine, bodyMassKg, prey, look }, variant })
  }
  private cached(key: string, job: Job): Sound {
    const hit = this.shots.get(key), sound: Sound = hit ?? { buffer: null, waiting: [] }
    this.shots.delete(key)
    this.shots.set(key, sound)
    if (hit) return hit
    if (this.shots.size > CACHE) this.shots.delete(this.shots.keys().next().value!)
    this.render(job, (data) => {
      const waiting = sound.waiting ?? []
      sound.waiting = null
      if (!data) return
      sound.buffer = this.ctx.createBuffer(1, data.length, RATE)
      sound.buffer.copyToChannel(data, 0)
      // Of a burst that should have begun already, only one member is still played, now.
      const now = this.ctx.currentTime + 0.03
      let late = false
      for (const { place, pool } of waiting) {
        if (place.at < now) { if (late) continue; late = true; place.at = now }
        this.play(sound, place, pool)
      }
    })
    return sound
  }
  /** Decaying noise that darkens as it fades: an open place with some trees and walls, not a hall. */
  private impulse(length: number): AudioBuffer {
    const n = Math.round(length * this.ctx.sampleRate), buffer = this.ctx.createBuffer(1, n, this.ctx.sampleRate), d = buffer.getChannelData(0)
    let low = 0
    for (let i = 0; i < n; i++) { const t = i / n; low += (this.rng.next() * 2 - 1 - low) * (0.5 - 0.42 * t); d[i] = low * (1 - t) ** 3.2 * Math.min(1, i / 400) }
    return buffer
  }
}
