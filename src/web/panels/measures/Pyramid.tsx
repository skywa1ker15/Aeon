import { whole } from './lens.tsx'

export interface Band { from: number; to: number; women: number; men: number }
/** Age pyramid: one row per five years, women to the left of the ages and men to the right, one scale for both. */
export function Pyramid({ bands, active, onActive }: { bands: Band[]; active: number; onActive: (i: number) => void }) {
  const top = Math.max(1, ...bands.flatMap((b) => [b.women, b.men]))
  return (
    <div className="ms-pyramid">
      <p className="ms-pyramid-head"><span>Women, {whole(bands.reduce((n, b) => n + b.women, 0))}</span><span>Age</span><span>Men, {whole(bands.reduce((n, b) => n + b.men, 0))}</span></p>
      <div role="group" aria-label="People by age and sex, oldest first">
        {bands.map((b, i) => (
          <button key={b.from} type="button" aria-pressed={i === active} onClick={() => onActive(i)} onFocus={() => onActive(i)} onPointerEnter={() => onActive(i)}
            aria-label={`Ages ${b.from} to ${b.to}: ${whole(b.women)} women, ${whole(b.men)} men`}>
            <i><b style={{ width: `${(b.women / top) * 100}%`, background: 'var(--c1)' }} /></i>
            <span>{b.from % 10 === 0 ? b.from : ''}</span>
            <i><b style={{ width: `${(b.men / top) * 100}%`, background: 'var(--c2)' }} /></i>
          </button>
        )).reverse()}
      </div>
    </div>
  )
}
