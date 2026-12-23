/** A building front and a strip of cloth in a people's recorded colours and roof form. */
import type { Culture } from '../../../sim/types.ts'
import { cssColor } from '../../ui/kit.tsx'

const ROOFS: Record<Culture['style']['roof'], { roof: string; ridge: string; words: string }> = {
  thatch: { roof: 'M22 62Q34 26 100 18Q166 26 178 62Q140 56 100 56T22 62Z', ridge: 'M66 24Q100 12 134 24', words: 'a deep thatched roof' },
  flat: { roof: 'M34 50H166V58H34Z', ridge: 'M34 50V44H44V50M72 50V44H82V50M118 50V44H128V50M156 50V44H166V50', words: 'a flat roof with a parapet' },
  gable: { roof: 'M24 60L100 18L176 60H160L100 28L40 60Z', ridge: 'M94 16L104 26M106 16L96 26', words: 'a gabled roof' },
  dome: { roof: 'M44 58C44 8 156 8 156 58Z', ridge: 'M100 21V8M94 58C94 34 96 24 100 21C104 24 106 34 106 58', words: 'a domed roof' },
  tiered: { roof: 'M20 60Q50 56 58 42H142Q150 56 180 60ZM52 42Q70 38 78 22H122Q130 38 148 42Z', ridge: 'M88 22L100 8L112 22', words: 'a roof in tiers' },
  conical: { roof: 'M34 62L100 8L166 62Q100 74 34 62Z', ridge: 'M92 18H108', words: 'a conical roof' },
}
export const roofWords = (s: Culture['style']): string => ROOFS[s.roof].words

export function Making({ c }: { c: Culture }) {
  const s = c.style, wall = cssColor(s.wall), trim = cssColor(s.trim), r = ROOFS[s.roof]
  const motifs = 1 + Math.round(Math.max(0, Math.min(1, s.ornament)) * 4)
  const roundWall = s.roof === 'conical'
  return (
    <figure className="wv-making">
      <svg viewBox="0 0 200 122" role="img" aria-label={`A ${c.name} building front with ${r.words}`}>
        <path d="M4 114H196" className="wv-ground" />
        {roundWall ? <path d="M48 62H152V110Q100 118 48 110Z" fill={wall} /> : <path d="M40 56H160V114H40Z" fill={wall} />}
        <path d={r.roof} fill={s.roof === 'flat' ? trim : s.roof === 'dome' ? wall : `color-mix(in oklab, ${trim} 72%, ${wall})`} />
        <path d={r.ridge} fill="none" stroke={trim} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M88 114V84A12 12 0 0 1 112 84V114Z" fill={trim} /><path d="M92 114V86A8 8 0 0 1 108 86V114Z" fill="#0a0c0d" />
        {[56, 134].map((x) => <path key={x} d={`M${x} 82H${x + 10}V94H${x}Z`} fill="#0a0c0d" stroke={trim} strokeWidth="2" />)}
        {s.ornament > 0.15 && Array.from({ length: motifs * 4 + 3 }, (_, i) => { const x = 46 + (108 * (i + 0.5)) / (motifs * 4 + 3); return <path key={i} d={`M${x - 2.6} 70L${x} 65.5L${x + 2.6} 70L${x} 74.5Z`} fill={cssColor(s.clothAccent)} /> })}
      </svg>
      <svg viewBox="0 0 90 122" role="img" aria-label={`${c.name} cloth`}>
        <path d="M12 8H78V108H12Z" fill={cssColor(s.cloth)} />
        {Array.from({ length: motifs }, (_, i) => {
          const y = 18 + i * (80 / motifs), h = Math.min(14, 54 / motifs), mark = cssColor(s.clothAccent)
          return i % 2 ? <path key={i} d={`M12 ${y}H78V${y + h * 0.45}H12Z`} fill={mark} />
            : <path key={i} d={`M12 ${y + h}${Array.from({ length: 6 }, (_, k) => `L${12 + k * 11 + 5.5} ${y}L${12 + (k + 1) * 11} ${y + h}`).join('')}`} fill="none" stroke={mark} strokeWidth="2.6" />
        })}
        {Array.from({ length: 17 }, (_, i) => <path key={i} d={`M${13 + i * 4} 108v7`} stroke={cssColor(s.cloth)} strokeWidth="1.6" />)}
      </svg>
    </figure>
  )
}
