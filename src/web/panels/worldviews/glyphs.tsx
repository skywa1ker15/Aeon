/**
 * Written signs for a language. The simulation records that a people writes, the kind of
 * script and since when, but no letter shapes. These are drawn from the id of the language that
 * first wrote the script, so they never change and daughter languages share them.
 */
import { useMemo } from 'react'
import { Rng, hashInts, hashString } from '../../../sim/core/rng.ts'
import type { Language, World } from '../../../sim/types.ts'

type Style = 'stave' | 'round' | 'wedge' | 'frame' | 'flow'
interface Sign { /** Stroked path. */ d: string; /** Filled path. */ f: string; w: number }
export interface Hand { style: Style; weight: number; slant: number; lead: number; sign(unit: string): Sign }

const n1 = (v: number): string => v.toFixed(1)
const dot = (x: number, y: number, r = 2.6): string => `M${n1(x - r)} ${n1(y)}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`
const ring = (x: number, y: number, r: number): string => `M${n1(x - r)} ${n1(y)}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`

/** Upright stems with twigs, as cut into wood. Signs stand in a box 48 high. */
function stave(r: Rng): Sign {
  const two = r.chance(0.35), a = two ? 7 : r.pick([8, 14, 20]), b = 25
  let d = `M${a} 4V44`
  if (two) {
    d += r.chance(0.6) ? `M${b} 4V44` : `M${b} ${r.pick([4, 24])}V${r.pick([24, 44])}`
    const y = r.pick([8, 16, 24, 32])
    d += r.pick([`M${a} ${y}H${b}`, `M${a} ${y}L${b} ${y + 10}`, `M${a} ${y + 10}L${b} ${y}`, `M${a} 6L${b} 42`, `M${a} ${y}L16 ${y + 9}L${b} ${y}`])
    if (r.chance(0.35)) d += `M${a} ${40 - (y > 20 ? 30 : 0)}H${b}`
    return { d, f: '', w: 32 }
  }
  const sides = a === 14 ? [1, -1] : a === 8 ? [1] : [-1]
  let y = r.pick([4, 10])
  for (let i = r.int(1, 3); i > 0 && y < 36; i--) {
    const s = r.pick(sides), L = s * r.pick([11, 14])
    d += r.pick([`M${a} ${y}L${a + L} ${y + 9}`, `M${a} ${y + 9}L${a + L} ${y}`, `M${a} ${y}L${a + L} ${y + 7}L${a} ${y + 14}`, `M${a + L} ${y}L${a} ${y + 8}`])
    y += r.pick([10, 15, 20])
  }
  if (r.chance(0.2)) d += `M${a - 7} 44H${a + 7}`
  return { d, f: '', w: a === 14 ? 30 : 30 }
}
/** Loops and bowls, as written with a soft pen on leaves. */
function round(r: Rng): Sign {
  const cx = 18
  let d = '', f = ''
  const big = r.int(0, 5), cy = r.pick([16, 24, 32])
  if (big === 0) d += ring(cx, cy, 11)
  else if (big === 1) d += `M${cx + 9} ${cy - 8}A12 12 0 1 0 ${cx + 9} ${cy + 8}`
  else if (big === 2) d += `M${cx - 9} ${cy - 8}A12 12 0 1 1 ${cx - 9} ${cy + 8}`
  else if (big === 3) d += `M6 18C6 2 30 2 30 18S6 28 6 38S24 46 30 38`
  else if (big === 4) d += `M6 12V26A12 12 0 0 0 30 26V12`
  else d += `M6 38V24A12 12 0 0 1 30 24V38`
  const second = r.int(0, 6)
  if (second === 0) d += ring(cx, cy < 24 ? 38 : 8, 5)
  else if (second === 1) d += `M${cx} ${cy}V${cy < 24 ? 45 : 4}`
  else if (second === 2) f += dot(cx, cy)
  else if (second === 3) d += `M5 ${cy < 24 ? 42 : 6}H31`
  else if (second === 4) d += `M${cx + 11} ${cy}C${cx + 14} ${cy + 14} ${cx + 4} 45 ${cx - 10} 44`
  else if (second === 5) d += `M${cx - 11} ${cy}C${cx - 12} ${cy - 14} ${cx} 3 ${cx + 11} 5`
  else d += `M${cx - 6} ${cy}A6 6 0 0 0 ${cx + 6} ${cy}`
  if (r.chance(0.25)) f += dot(r.pick([5, 31]), r.pick([5, 43]), 2.3)
  return { d, f, w: 36 }
}
/** Marks pressed with a cut reed into clay: a wide head and a thin tail. */
function wedge(r: Rng): Sign {
  let f = ''
  const down = (x: number, y: number, L: number): void => { f += `M${x - 5} ${y}H${x + 5}L${n1(x + 1)} ${y + 8}L${x} ${y + L}L${n1(x - 1)} ${y + 8}Z` }
  const across = (x: number, y: number, L: number): void => { f += `M${x} ${y - 5}V${y + 5}L${x + 8} ${n1(y + 1)}L${x + L} ${y}L${x + 8} ${n1(y - 1)}Z` }
  const hook = (x: number, y: number): void => { f += `M${x} ${y}L${x + 11} ${y - 10}L${x + 7} ${y}L${x + 11} ${y + 10}Z` }
  const plan = r.int(0, 5)
  if (plan === 0) for (let i = r.int(2, 3); i > 0; i--) down(i * 11 - 3, 5, 38)
  else if (plan === 1) for (let i = r.int(2, 3); i > 0; i--) across(3, i * 13 - 4, 32)
  else if (plan === 2) { across(3, 11, 32); down(12, 18, 27); if (r.chance(0.6)) down(26, 18, 27) }
  else if (plan === 3) { hook(2, r.pick([15, 24, 33])); down(25, 5, 38) }
  else if (plan === 4) { down(9, 5, 38); across(13, r.pick([14, 24]), 24); across(13, 35, 24) }
  else { hook(2, 14); hook(2, 35); if (r.chance(0.6)) across(15, 24, 22) }
  return { d: '', f, w: 38 }
}
/** Dense square signs that stand for whole words. */
function frame(r: Rng): Sign {
  const x0 = 6, x1 = 38, y0 = 6, y1 = 43, mx = 22
  let d = '', f = ''
  const shell = r.int(0, 5), my = r.pick([19, 25, 31])
  if (shell === 0) d += `M${x0} ${y0}H${x1}V${y1}H${x0}Z`
  else if (shell === 1) d += `M${x0} ${y1}V${y0 + 6}H${x1}V${y1}`
  else if (shell === 2) d += `M${mx} 3V10M3 10H41M${x0 + 3} 10V${y1}M${x1 - 3} 10V${y1}`
  else if (shell === 3) d += `M3 ${my}H41M${mx} 4V44`
  else if (shell === 4) d += `M${mx} 4L5 20M${mx} 4L39 20M10 20H34`
  else d += `M${x0 + 4} 5V44M${x0 + 4} 9H${x1}`
  const inner = shell === 4 ? 26 : 15
  for (let i = r.int(2, 3); i > 0; i--) d += r.pick([
    `M12 ${inner + i * 6}H32`, `M${10 + i * 6} ${inner}V${y1 - 5}`, `M14 ${inner + 2}L30 ${y1 - 5}`, `M30 ${inner + 2}L14 ${y1 - 5}`,
    `M15 ${inner + 3}H29V${inner + 14}H15Z`, `M${mx} ${inner + 4}C${mx} 34 14 38 9 40`, `M${mx} ${inner + 4}C${mx} 34 30 38 35 40`,
  ])
  if (r.chance(0.35)) f += dot(r.pick([14, 30]), y1 - 6, 2.4)
  return { d, f, w: 44 }
}
/** Letters that join along the baseline, told apart by bowls, stems and dots. */
function flow(r: Rng): Sign {
  const w = r.pick([18, 24, 28]), y = 30, m = w / 2
  let d = '', f = ''
  const body = r.int(0, 6)
  if (body === 0) d = `M0 ${y}H${m - 3}V${y - 9}V${y}H${w}`
  else if (body === 1) d = `M0 ${y}H${m}V4V${y}H${w}`
  else if (body === 2) d = `M0 ${y}H${m - 6}A6.5 6.5 0 1 1 ${m + 6} ${y}H${w}M${m - 6} ${y}H${m + 6}`
  else if (body === 3) d = `M0 ${y}C${m * 0.6} ${y} ${m * 0.5} ${y - 12} ${m} ${y - 12}S${w * 0.8} ${y} ${w} ${y}`
  else if (body === 4) d = `M0 ${y}H${w}M${w - 3} ${y}C${w - 2} 45 2 48 1 38`
  else if (body === 5) d = `M0 ${y}H3V${y - 7}V${y}H${m}V${y - 7}V${y}H${w - 3}V${y - 7}V${y}H${w}`
  else d = `M0 ${y}H${w}M${w - 4} ${y}L4 ${y - 20}L${w - 6} ${y - 24}`
  const dots = r.int(0, 3), above = body !== 1 && body !== 6 && r.chance(0.55), dy = above ? y - 19 : body === 4 ? 47 : y + 9
  for (let i = 0; i < dots; i++) f += dot(m + (i - (dots - 1) / 2) * 6, dy - (dots === 3 && i === 1 ? 5 : 0), 2)
  return { d, f, w }
}
const DRAW: Record<Style, (r: Rng) => Sign> = { stave, round, wedge, frame, flow }
const STYLES: Record<NonNullable<Language['script']>['kind'], Style[]> = { logographic: ['frame', 'frame', 'wedge'], syllabary: ['round', 'wedge', 'round'], alphabet: ['stave', 'round', 'stave'], abjad: ['flow'] }

/** The language that first wrote this script: the oldest ancestor using it under the same name. */
export function scriptOrigin(w: World, l: Language): Language {
  let x = l
  for (let up = w.languages.get(l.parentId); up?.script && up.script.name === l.script?.name && up.id !== x.id; up = w.languages.get(up.parentId)) x = up
  return x
}
/** The writing hand of a script. Signs are made on demand and kept distinct from each other. */
export function createHand(kind: NonNullable<Language['script']>['kind'], seed: number): Hand {
  const r = new Rng(hashInts(seed, 7151))
  const style = r.pick(STYLES[kind])
  const signs = new Map<string, Sign>(), used = new Set<string>()
  return {
    style, weight: r.range(2.2, 3.6), slant: style === 'round' || style === 'flow' ? r.range(-9, 0) : 0, lead: style === 'flow' ? 0 : 7,
    sign(unit) {
      const hit = signs.get(unit)
      if (hit) return hit
      let g: Sign, tries = 0
      do g = DRAW[style](new Rng(hashInts(seed, hashString(unit), tries))); while (used.has(g.d + g.f) && ++tries < 24)
      used.add(g.d + g.f)
      signs.set(unit, g)
      return g
    },
  }
}
/** Splits a romanised word into the sounds of the language, longest first. */
export function sounds(l: Language, word: string): { unit: string; vowel: boolean }[] {
  const text = word.toLowerCase(), out: { unit: string; vowel: boolean }[] = []
  const units = [...l.vowels.map((unit) => ({ unit, vowel: true })), ...l.consonants.map((unit) => ({ unit, vowel: false }))].filter((u) => u.unit !== '').sort((a, b) => b.unit.length - a.unit.length)
  for (let i = 0; i < text.length;) {
    const hit = units.find((u) => text.startsWith(u.unit, i))
    if (hit) out.push(hit)
    else if (/\p{L}/u.test(text[i]!)) out.push({ unit: text[i]!, vowel: /[aeiouy]/.test(text[i]!) })
    i += hit ? hit.unit.length : 1
  }
  return out
}
/** What gets one sign each: words, syllables, consonants or single sounds, depending on the script. */
export function spell(l: Language, word: string, concept: string): string[] {
  const kind = l.script?.kind, s = sounds(l, word)
  if (kind === 'logographic') return [`=${concept}`]
  if (kind === 'abjad') { const c = s.filter((x, i) => !x.vowel || i === 0); return (c.length ? c : s).map((x) => x.unit) }
  if (kind !== 'syllabary') return s.map((x) => x.unit)
  const out: string[] = []
  for (let i = 0; i < s.length; i++) {
    const next = s[i + 1]
    if (!s[i]!.vowel && next?.vowel) { out.push(s[i]!.unit + next.unit); i++ } else out.push(s[i]!.unit)
  }
  return out
}
/** One word in signs. The romanised word beside it carries the meaning for screen readers. */
export function Written({ hand, units, height = 40 }: { hand: Hand; units: string[]; height?: number }) {
  const { signs, width } = useMemo(() => {
    let x = 0
    const placed = units.map((u) => { const g = hand.sign(u), at = x; x += g.w + hand.lead; return { g, at } })
    return { signs: placed, width: Math.max(1, x - hand.lead) }
  }, [hand, units])
  return (
    <svg className="wv-written" viewBox={`-4 -1 ${width + 8} 52`} height={height} width={((width + 8) / 52) * height} aria-hidden="true">
      <g transform={`skewX(${hand.slant.toFixed(1)})`} strokeWidth={hand.weight}>
        {signs.map(({ g, at }, i) => <g key={i} transform={`translate(${at} 0)`}>{g.d && <path d={g.d} fill="none" stroke="currentColor" />}{g.f && <path d={g.f} fill="currentColor" stroke="none" />}</g>)}
      </g>
    </svg>
  )
}
