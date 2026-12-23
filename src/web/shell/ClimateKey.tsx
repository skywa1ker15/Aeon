import { useMemo } from 'react'
import { BIOMES } from '../../sim/constants.ts'
import { BIOME_COLORS, CLIMATE_SCALES, valueAt, type ClimateMode } from '../three/globe/climateScales.ts'
import { useStore } from '../state/store.ts'
import { cssColor, humanize } from '../ui/kit.tsx'

const UNIT = { temperature: '°C, average of this season', rain: 'mm, this season', vegetation: 'percent of the ground under plants' } as const
const STOPS = [0, 0.25, 0.5, 0.75, 1]

/** What the colours on the planet mean: the same scales the globe is painted from, or the biomes that exist on this planet's land now. */
export function ClimateKey({ mode }: { mode: ClimateMode }) {
  return mode === 'biome' ? <Biomes /> : <Scale mode={mode} />
}

function Scale({ mode }: { mode: Exclude<ClimateMode, 'biome'> }) {
  const { colors } = CLIMATE_SCALES[mode], say = (v: number): string => (mode === 'vegetation' ? Math.round(v * 100) : Math.round(v)).toString().replace('-', '−')
  return (
    <figure className="sh-scale">
      <div style={{ background: `linear-gradient(in oklab to right, ${colors.map(cssColor).join(', ')})` }} />
      <ol>{STOPS.map((t) => <li key={t}>{say(valueAt(mode, t))}</li>)}</ol>
      <figcaption>{UNIT[mode]}</figcaption>
    </figure>
  )
}

function Biomes() {
  const world = useStore((s) => s.world), rev = useStore((s) => s.rev)
  const present = useMemo(() => {
    const p = world?.planet, cells = BIOMES.map(() => 0)
    if (p) for (let c = 0; c < p.grid.count; c++) if (p.water[c] === 0) cells[p.biome[c]!]!++
    return BIOMES.filter((_, i) => cells[i]! > 0)
  }, [world, rev])
  return <ul className="sh-swatches">{present.map((b) => <li key={b}><i style={{ background: cssColor(BIOME_COLORS[b]) }} />{humanize(b)}</li>)}</ul>
}
