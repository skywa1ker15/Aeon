/**
 * The continuous sounds. Each function writes one seamless loop, sample by sample.
 *
 * air        pink noise without its deepest octaves; the mixer filters it live into wind and the howl of ridges
 * hum        the deepest octaves alone: the floor under the globe view
 * leaves     high-passed noise, flickering quickly and swelling slowly, like a canopy
 * patter     separate raindrops: thousands of 2 to 5 ms noise ticks and a few tuned plinks
 * downpour   the blur of drops too many to tell apart: broad noise with a slow swell
 * sea        noise whose brightness follows five breaking waves (slow rise, crash, long hissing retreat)
 * lap        small water: soft low slaps against a shore with a few bubbles
 * brook      three flickering noise bands plus rising bubble blips; slowed and darkened it is a great river
 * crickets   five insects, each a 4 to 5 kHz tone cut into chirps of three or four pulses
 * cicadas    two hissing resonances pulsed about 100 times a second; slowed down it is a locust swarm
 * fire       low flutter, faint hiss and random crackles, some with a woody pop
 * babble     five speakers: a buzzing voice source through moving vowel resonances, in phrases with
 *            pauses. No real words. Layered for crowds, darkened and slowed for a distant fray
 * factory    50 Hz hum with harmonics, belt noise, a piston stroke every 0.75 s and steam between strokes
 * traffic    low engine rumble with seven passing vehicles, each with tyre noise and a falling engine note
 * magma      very low noise in heavy surges, with tearing gas bursts
 */
import { Rng } from '../../sim/core/rng.ts'
import { Filter, RATE, TAU, brown, level, pink, puff, ring, saw, seamless, seconds, wander, white } from './dsp.ts'

const LOUDNESS = 0.12
const VOWELS = [[730, 1090], [270, 2290], [300, 870], [530, 1840], [570, 840], [490, 1350], [660, 1720]] as const
/** Distance between two positions on a loop of n samples, signed, in seconds. */
const around = (i: number, at: number, n: number): number => { let d = i - at * RATE; if (d > n / 2) d -= n; else if (d < -n / 2) d += n; return d / RATE }

type Loop = Float32Array<ArrayBuffer>
export const LOOPS = {
  air(rng: Rng): Loop {
    const o = pink(9 * RATE, rng), f = new Filter(130)
    for (let i = 0; i < o.length; i++) o[i] = f.run(o[i]!).high
    return seamless(o, 0.6)
  },

  hum(rng: Rng): Loop {
    const o = pink(9 * RATE, rng), f = new Filter(140, 0.6)
    for (let i = 0; i < o.length; i++) o[i] = f.run(o[i]!).low
    return seamless(o, 0.6)
  },

  leaves(rng: Rng): Loop {
    const o = white(10 * RATE, rng), quick = wander(o.length, 11, rng), slow = wander(o.length, 0.5, rng)
    const f = new Filter(2600, 0.6), top = new Filter(7000, 0.6)
    for (let i = 0; i < o.length; i++) o[i] = top.run(f.run(o[i]!).high).low * (0.25 + quick[i]! ** 2) * (0.3 + slow[i]!)
    return seamless(o, 0.5)
  },

  patter(rng: Rng): Loop {
    const o = seconds(8.5)
    for (let k = 0; k < 1300; k++) puff(o, rng.range(0, 8.4), rng.range(1800, 6500), 1.2, 0.15 + rng.next() ** 4, rng.range(0.001, 0.004), rng, 0.0004)
    for (let k = 0; k < 90; k++) ring(o, rng.range(0, 8.3), rng.range(900, 2600), 0.25 * rng.next() ** 2, rng.range(0.006, 0.02))
    return seamless(o, 0.4)
  },

  downpour(rng: Rng): Loop {
    const o = white(9 * RATE, rng), slow = wander(o.length, 0.6, rng), quick = wander(o.length, 24, rng)
    const hp = new Filter(500, 0.7), lp = new Filter(5200, 0.6)
    for (let i = 0; i < o.length; i++) o[i] = lp.run(hp.run(o[i]!).high).low * (0.7 + 0.35 * slow[i]! + 0.25 * quick[i]!)
    return seamless(o, 0.5)
  },

  sea(rng: Rng): Loop {
    const o = seamless(pink(29 * RATE, rng), 1), n = o.length, hiss = white(n, rng)
    const waves = Array.from({ length: 5 }, (_, k) => ({ at: ((k + rng.range(0.25, 0.75)) * n) / 5 / RATE, size: rng.range(0.55, 1) }))
    const body = new Filter(300), floor = new Filter(75), foam = new Filter(3800, 0.7)
    let swell = 0, wash = 0
    for (let i = 0; i < n; i++) {
      if (i % 16 === 0) {
        swell = 0; wash = 0
        for (const w of waves) {
          const t = around(i, w.at, n)
          swell += w.size * (t < 0 ? Math.exp(t / 0.9) ** 1.6 : Math.exp(-t / 1.5))
          if (t > 0) wash += w.size * Math.min(1, t / 0.4) * Math.exp(-t / 2.6)
        }
        body.tune(220 + 2600 * swell ** 1.3, 0.6)
      }
      o[i] = body.run(floor.run(o[i]!).high).low * (0.2 + 1.5 * swell) + foam.run(hiss[i]!).band * wash * 0.16
    }
    return o
  },

  lap(rng: Rng): Loop {
    const o = seconds(13)
    for (let t = 0.2; t < 12; t += rng.range(0.35, 1.3)) {
      puff(o, t, rng.range(260, 620), 1.1, rng.range(0.4, 1), rng.range(0.08, 0.18), rng, 0.13)
      if (rng.chance(0.5)) blip(o, t + rng.range(0.05, 0.25), rng.range(350, 800), 0.12 * rng.next(), 0.03)
    }
    return seamless(o, 0.8)
  },

  brook(rng: Rng): Loop {
    const o = seconds(10.5), n = o.length
    for (const [freq, amp, hz] of [[420, 1, 3], [1050, 0.75, 6], [2500, 0.4, 9]] as const) {
      const f = new Filter(freq, 1.1), flick = wander(n, hz, rng)
      for (let i = 0; i < n; i++) o[i]! += f.run(rng.next() * 2 - 1).band * amp * (0.35 + flick[i]!)
    }
    for (let k = 0; k < 620; k++) blip(o, rng.range(0, 10.4), rng.range(380, 1900), 0.55 * rng.next() ** 2, rng.range(0.008, 0.03))
    return seamless(o, 0.5)
  },

  crickets(rng: Rng): Loop {
    const o = seconds(10), n = o.length
    for (let k = 0; k < 5; k++) {
      const freq = rng.range(4100, 4950), chirps = rng.int(17, 27), pulses = rng.int(3, 4), gain = [1, 0.6, 0.45, 0.3, 0.22][k]!, start = rng.next() * 0.4
      for (let c = 0; c < chirps; c++) {
        if (rng.chance(0.12)) continue
        const at = start + (c * 10) / chirps + rng.range(-0.012, 0.012)
        for (let p = 0; p < pulses; p++) {
          const from = Math.round((at + p * 0.034) * RATE), len = Math.round(0.019 * RATE)
          for (let i = 0; i < len; i++) o[(from + i + n) % n]! += Math.sin((TAU * freq * i) / RATE) * Math.sin((Math.PI * i) / len) ** 1.4 * gain * (0.7 + 0.1 * p)
        }
      }
    }
    return o
  },

  cicadas(rng: Rng): Loop {
    const o = white(10.5 * RATE, rng), slow = wander(o.length, 0.35, rng), a = new Filter(5100, 7), b = new Filter(6900, 9)
    let phase = 0
    for (let i = 0; i < o.length; i++) {
      phase = (phase + (96 + 16 * slow[i]!) / RATE) % 1
      const x = o[i]!
      o[i] = (a.run(x).band + 0.7 * b.run(x).band) * (0.25 + 0.75 * Math.exp(-phase * 4)) * (0.35 + slow[i]!)
    }
    return seamless(o, 0.5)
  },

  fire(rng: Rng): Loop {
    const o = brown(9.5 * RATE, rng, 0.99), flutter = wander(o.length, 7, rng), low = new Filter(210), hiss = new Filter(3600, 0.6)
    for (let i = 0; i < o.length; i++) o[i] = low.run(o[i]!).low * (0.4 + flutter[i]!) * 0.6 + hiss.run(rng.next() * 2 - 1).band * 0.03 * (0.4 + flutter[i]!)
    for (let t = 0.05; t < 9.4; t += -Math.log(1 - rng.next()) * 0.085) {
      const size = rng.next() ** 5
      puff(o, t, rng.range(1100, 5200), 1.4, 0.16 + 2 * size, rng.range(0.0015, 0.007), rng, 0.0003)
      if (size > 0.35) ring(o, t, rng.range(280, 760), 0.35 * size, 0.012)
    }
    return seamless(o, 0.3)
  },

  babble(rng: Rng): Loop {
    const o = seconds(9.6), n = o.length
    for (let s = 0; s < 5; s++) {
      const female = s % 2, base = female ? rng.range(175, 225) : rng.range(98, 135), scale = female ? 1.17 : 1, gain = rng.range(0.55, 1)
      const f1 = new Filter(500, 7), f2 = new Filter(1500, 9), tilt = new Filter(1600, 0.6), sib = new Filter(4300, 1.2)
      let phase = 0, a = 500, b = 1500, i = Math.round(rng.next() * RATE)
      while (i < n) {
        const count = rng.int(5, 13), lift = rng.range(1.05, 1.3)
        for (let k = 0; k < count && i < n; k++) {
          const len = Math.round(rng.range(0.13, 0.27) * RATE), [va, vb] = rng.pick(VOWELS), amp = gain * rng.range(0.55, 1), pitch = base * (lift - (0.32 * k) / count) * rng.range(0.96, 1.05), breath = rng.chance(0.35) ? 0.35 : 0.03
          for (let j = 0; j < len && i < n; j++, i++) {
            if (j % 32 === 0) { a += (va * scale - a) * 0.09; b += (vb * scale - b) * 0.09; f1.tune(a, 7); f2.tune(b, 9) }
            const dt = pitch / RATE
            phase = (phase + dt) % 1
            const env = Math.sin((Math.PI * j) / len) ** 0.7, x = tilt.run(saw(phase, dt)).low
            o[i]! += amp * env * (f1.run(x).band * Math.min(1, a / 520) + 0.55 * f2.run(x).band + 0.08 * x) + (j < len * 0.3 ? sib.run(rng.next() * 2 - 1).band * breath * gain * 0.25 : 0)
          }
        }
        i += Math.round(rng.range(0.4, 1.8) * RATE)
      }
    }
    // Closed vowels are boomy; a crowd is heard by its upper voice.
    const thin = new Filter(280)
    for (let i = 0; i < n; i++) o[i] = thin.run(o[i]!).high
    return seamless(o, 0.4)
  },

  factory(rng: Rng): Loop {
    const o = seconds(6), n = o.length, belt = new Filter(900, 0.8), noise = seamless(pink(6.5 * RATE, rng), 0.5)
    for (let i = 0; i < n; i++) {
      const t = i / RATE
      let hum = 0
      for (const [h, a] of [[1, 1], [2, 0.7], [3, 0.35], [4, 0.28], [6, 0.12], [8, 0.07]] as const) hum += Math.sin(TAU * 50 * h * t + h) * a
      o[i] = hum * 0.1 + belt.run(noise[i]!).band * 0.4 * (0.75 + 0.25 * Math.sin(TAU * 4 * t))
    }
    for (let k = 0; k < 8; k++) {
      const t = k * 0.75
      ring(o, t, 61, 0.75, 0.09, 0.004)
      ring(o, t + 0.012, 740 + 30 * (k % 2), 0.09, 0.05)
      ring(o, t + 0.012, 1210, 0.06, 0.035)
      puff(o, t + 0.4, 3000, 0.8, k % 2 ? 0.16 : 0.28, 0.05, rng, 0.03)
    }
    return o
  },

  traffic(rng: Rng): Loop {
    const n = 18 * RATE, rumble = seamless(brown(n + RATE, rng), 1), hiss = seamless(pink(n + RATE, rng), 1), low = new Filter(170), tyre = new Filter(950, 0.6), motor = new Filter(420, 0.7)
    const o = new Float32Array(n)
    const cars = Array.from({ length: 7 }, (_, k) => ({ at: ((k + rng.range(0.1, 0.9)) * 18) / 7, width: rng.range(0.6, 1.3), size: rng.range(0.4, 1), note: rng.range(62, 105), phase: 0, env: 0, bend: 1 }))
    for (let i = 0; i < n; i++) {
      let near = 0, engine = 0
      for (const c of cars) {
        // The note bends down by about eight percent as the vehicle passes.
        if (i % 32 === 0) { const d = around(i, c.at, n) / c.width; c.env = c.size / (1 + d * d * 2.2) ** 2; c.bend = 1 - 0.04 * Math.tanh(d * 1.5) }
        const dt = (c.note * c.bend) / RATE
        c.phase = (c.phase + dt) % 1
        near += c.env
        engine += saw(c.phase, dt) * c.env
      }
      o[i] = low.run(rumble[i]!).low * 0.9 + tyre.run(hiss[i]!).band * near * 0.9 + motor.run(engine).low * 0.3
    }
    return o
  },

  magma(rng: Rng): Loop {
    const o = brown(13 * RATE, rng, 0.9985), surge = wander(o.length, 1.1, rng), tear = wander(o.length, 5, rng), low = new Filter(120, 0.8), gas = new Filter(750, 0.7)
    for (let i = 0; i < o.length; i++) o[i] = low.run(o[i]!).low * (0.25 + 1.2 * surge[i]! ** 2) + gas.run(rng.next() * 2 - 1).band * 0.12 * surge[i]! ** 2 * tear[i]! ** 2
    return seamless(o, 1)
  },
} satisfies Record<string, (rng: Rng) => Loop>
export type LoopName = keyof typeof LOOPS

/** Ready-to-play loop at the common loudness. */
export const renderLoop = (name: LoopName): Loop => level(LOOPS[name](new Rng(name.length * 7919 + name.charCodeAt(0) * 31 + name.charCodeAt(1))), LOUDNESS)

/** A bubble: a short tone that rises as the bubble shrinks. */
function blip(o: Loop, at: number, freq: number, amp: number, decay: number): void {
  const from = Math.round(at * RATE), to = Math.min(o.length, from + Math.round(decay * 6 * RATE))
  let phase = 0
  for (let i = from; i < to; i++) { const t = (i - from) / RATE; phase += (TAU * freq * (1 + t * 9)) / RATE; o[i]! += Math.sin(phase) * amp * Math.exp(-t / decay) * Math.min(1, t * 900) }
}
