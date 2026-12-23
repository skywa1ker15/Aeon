/** Names and map colours of new polities. */
import type { Civ, Settlement, World } from '../../types.ts'
import type { Rng } from '../../core/rng.ts'
import { distanceKm } from '../../core/geo.ts'
import { placeName } from '../language.ts'

/** h, s, l in 0..1 to 0xRRGGBB. */
export function hslToRgb(h: number, s: number, l: number): number {
  const a = s * Math.min(l, 1 - l)
  const channel = (n: number): number => {
    const k = (n + h * 12) % 12
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return (channel(0) << 16) | (channel(8) << 8) | channel(4)
}
/** Muted earth tones: 30 hues, alternating between three tones so that neighbours on the wheel still differ. */
export const PALETTE: readonly number[] = Array.from({ length: 30 }, (_, i) => {
  const [s, l] = ([[0.5, 0.44], [0.36, 0.64], [0.56, 0.55]] as const)[i % 3]!
  return hslToRgb(i / 30, s, l)
})
/** Perceptually weighted squared distance between two colours, about 0..585,000. */
export function colorDistance(a: number, b: number): number {
  const dr = (a >> 16) - (b >> 16), dg = ((a >> 8) & 255) - ((b >> 8) & 255), db = (a & 255) - (b & 255)
  const red = ((a >> 16) + (b >> 16)) / 512
  return (2 + red) * dr * dr + 4 * dg * dg + (3 - red) * db * db
}
const NEAR_KM = 900
/** The palette colour furthest from those already in use, with nearby polities counting most. */
export function distinctColor(w: World, cell: number, rng: Rng): number {
  const used: { color: number; slack: number }[] = []
  for (const c of w.civs) {
    if (c.endedTick >= 0) continue
    const seat = w.settlements.get(c.capitalId)
    used.push({ color: c.color, slack: seat && distanceKm(w.planet, seat.cell, cell) > NEAR_KM ? 5 : 1 })
  }
  const start = rng.int(0, PALETTE.length - 1)
  let best = PALETTE[start]!, room = -1
  for (let i = 0; i < PALETTE.length; i++) {
    const color = PALETTE[(start + i) % PALETTE.length]!
    let d = Infinity
    for (const u of used) d = Math.min(d, colorDistance(color, u.color) * u.slack)
    if (d > room) { room = d; best = color }
  }
  return best
}

/** "Tarva" gives "Tarvi", "Orun" gives "Oruni". */
export function demonymOf(name: string): string {
  const stem = name.replace(/[aeiou]+$/, '')
  const word = `${stem.length >= 2 ? stem : name}i`
  return word === name ? `${name}n` : word
}
/** A name in the capital's language that no polity has used before. */
export function coinName(w: World, capital: Settlement, rng: Rng): string {
  const free = (name: string): boolean => !w.civs.find((c: Civ) => c.name === name)
  for (let i = 0; i < 8; i++) {
    const name = placeName(w, capital.languageId, rng, 'people')
    if (free(name)) return name
  }
  if (free(capital.name)) return capital.name
  let n = 2
  while (!free(`${capital.name} ${n}`)) n++
  return `${capital.name} ${n}`
}
