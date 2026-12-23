import { useMemo } from 'react'
import { GENOME_BYTES, N_TRAITS, TRAITS } from '../../../sim/constants.ts'
import { hereditaryConditions } from '../../../sim/systems/genetics.ts'
import type { World } from '../../../sim/types.ts'
import { Empty, EntityLink, Note, Section, formatDate } from '../../ui/kit.tsx'
import type { Reader } from './kin.ts'
import { ageOf } from './model.ts'
import type { Subject } from './model.ts'
import { Gauge, PersonLink } from './parts.tsx'
import { greyShare } from './portrait.ts'
import * as say from './words.ts'

const GROUPS: { title: string; traits: (typeof TRAITS)[number][] }[] = [
  { title: 'Strength and mind', traits: ['strength', 'endurance', 'cognition', 'creativity'] },
  { title: 'Fitness for the place', traits: ['cold_adapt', 'heat_adapt', 'altitude_adapt', 'dairy_digestion'] },
  { title: 'Life course', traits: ['immunity', 'metabolism', 'fertility', 'longevity'] },
  { title: 'Looks', traits: ['height', 'build', 'skin_tone', 'hair_color', 'hair_form', 'eye_color', 'face_shape', 'nose_shape'] },
]
/** What a high value means where the trait name alone does not say it. */
const HIGH: Partial<Record<(typeof TRAITS)[number], string>> = { skin_tone: 'Skin, darker', hair_color: 'Hair, darker', hair_form: 'Hair, curlier', eye_color: 'Eyes, darker', face_shape: 'Face, broader', nose_shape: 'Nose, broader', build: 'Build, heavier' }

export function BodyTab({ w, rev, s, kin }: { w: World; rev: number; s: Subject; kin: Reader }) {
  const n = s.now
  const stats = useMemo(() => traitStats(w, s.sex), [w, rev, s.sex])
  const conditions = useMemo(() => (n ? hereditaryConditions(w.people.genome.subarray(n.row * GENOME_BYTES, (n.row + 1) * GENOME_BYTES)) : []), [w, rev, n])
  const illness = n && n.infection ? w.diseases.get(n.infection) : undefined
  return (
    <>
      <Section title="Health">
        {n ? <>
          <Gauge label="Health" value={n.health} words={say.healthWords(n.health)} low={n.health < 0.35} />
          <Gauge label="Stress" value={n.stress} words={say.stressWords(n.stress)} low={n.stress >= 0.6} />
          <div className="pp-story pp-after">
            {illness ? <p>{say.They(s)} is ill with <EntityLink to={{ kind: 'disease', id: illness.id }}>{illness.name}</EntityLink>, caught in {formatDate(n.infectedTick).toLowerCase()}.</p> : <p>{say.They(s)} carries no infection.</p>}
            {n.dueTick >= 0 && <p>{say.They(s)} is expecting a child in {formatDate(n.dueTick).toLowerCase()}{n.unbornFather > 0 && <>, with <PersonLink id={n.unbornFather} kin={kin} /> as the father</>}.</p>}
            {n.immune.length > 0 && <p>{say.They(s)} is immune to {n.immune.map((d, i) => <span key={d}>{i > 0 && (i === n.immune.length - 1 ? ' and ' : ', ')}{w.diseases.has(d) ? <EntityLink to={{ kind: 'disease', id: d }}>{w.diseases.get(d)!.name}</EntityLink> : 'a forgotten illness'}</span>)}.</p>}
            {conditions.length > 0 && <p>{say.They(s)} was born with {say.list(conditions)}, inherited from both parents.</p>}
          </div>
        </> : <p className="pp-lead">{s.given} {say.deathWords(s.cause)}, {say.ageWords(s, w.tick)}.</p>}
      </Section>
      {n && <Section title="Needs">{say.needNames.map((label, i) => <Gauge key={label} label={label} value={n.needs[i]! / 255} words={say.met(n.needs[i]!)} low={n.needs[i]! < 77} />)}</Section>}
      <Section title="Inherited traits">
        {!s.detail ? <Empty>{say.unkept(s, 'looks or body')}</Empty> : <><p className="pp-lead">{say.appearance(s, greyShare(s.id, ageOf(s, w.tick)))}</p>
        {stats.count < 8 ? <Note>Too few {s.sex ? 'men' : 'women'} are alive to compare with.</Note> : <>
          <Note>Compared with the {say.plural(stats.count, s.sex ? 'living man or boy' : 'living woman or girl', s.sex ? 'men and boys alive' : 'women and girls alive')}. The tick is their average and the band holds the middle 80%. “Above 78%” means higher than 78% of them.</Note>
          {GROUPS.map((g) => <div key={g.title} className="pp-traits"><h4>{g.title}</h4>{g.traits.map((t) => <TraitRow key={t} name={HIGH[t] ?? say.TRAIT[t]} v={s.traits[TRAITS.indexOf(t)]!} at={stats} k={TRAITS.indexOf(t)} />)}</div>)}
        </>}</>}
      </Section>
      <Section title="Lineage"><Lineage w={w} s={s} /></Section>
    </>
  )
}

interface Stats { count: number; mean: number[]; low: number[]; high: number[]; /** Cumulative counts per trait and value. */ below: Uint32Array }
function traitStats(w: World, sex: number): Stats {
  const p = w.people, hist = new Uint32Array(N_TRAITS * 256)
  let count = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r] || p.sex[r] !== sex) continue
    count++
    for (let k = 0; k < N_TRAITS; k++) hist[k * 256 + p.traits[r * N_TRAITS + k]!]!++
  }
  const mean: number[] = [], low: number[] = [], high: number[] = [], below = new Uint32Array(N_TRAITS * 257)
  for (let k = 0; k < N_TRAITS; k++) {
    let sum = 0, run = 0, lo = -1, hi = 255
    for (let v = 0; v < 256; v++) {
      const h = hist[k * 256 + v]!
      sum += h * v
      run += h
      below[k * 257 + v + 1] = run
      if (lo < 0 && run >= count * 0.1) lo = v
      if (hi === 255 && run >= count * 0.9) hi = v
    }
    mean.push(count ? sum / count : 128); low.push(Math.max(0, lo)); high.push(hi)
  }
  return { count, mean, low, high, below }
}
function TraitRow({ name, v, at, k }: { name: string; v: number; at: Stats; k: number }) {
  const under = at.below[k * 257 + v]! / at.count, over = 1 - at.below[k * 257 + v + 1]! / at.count
  const words = Math.max(under, over) < 0.55 ? 'average' : under >= over ? `above ${Math.min(99, Math.round(under * 100))}%` : `below ${Math.min(99, Math.round(over * 100))}%`
  const pc = (x: number): string => `${(x / 255) * 100}%`
  return (
    <div className="pp-trait" role="img" aria-label={`${name}: ${words}`}>
      <span>{name}</span><i><u style={{ left: pc(at.low[k]!), right: pc(255 - at.high[k]!) }} /><s style={{ left: pc(at.mean[k]!) }} /><b style={{ left: pc(v) }} /></i><span>{words}</span>
    </div>
  )
}

function Lineage({ w, s }: { w: World; s: Subject }) {
  const n = s.now
  const shared = useMemo(() => {
    if (!n) return null
    const p = w.people
    let mt = 0, y = 0
    for (let r = 0; r < p.count; r++) if (!p.dead[r] && r !== n.row) { if (p.mtLine[r] === n.mtLine) mt++; if (n.yLine > 0 && p.yLine[r] === n.yLine) y++ }
    return { mt, y }
  }, [w, n])
  if (!n || !shared) return <Note>Lineage markers are only held for the living.</Note>
  const others = (k: number): string => (k === 0 ? 'nobody else alive' : `${say.plural(k, 'other living person', 'other living people')}`)
  return (
    <div className="pp-story">
      <p>Through mothers only, {s.given} descends from maternal line {n.mtLine}, shared with {others(shared.mt)}.</p>
      {n.yLine > 0 ? <p>Through fathers only, he descends from paternal line {n.yLine}, shared with {others(shared.y)}.</p> : <p>The paternal marker passes from father to son, so {say.they(s)} carries none.</p>}
    </div>
  )
}
