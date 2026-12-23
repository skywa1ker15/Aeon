import { useMemo } from 'react'
import type { World } from '../../../sim/types.ts'
import { Button, Empty, Section } from '../../ui/kit.tsx'
import { openHistory } from '../historyReading.ts'
import { FamilyTree } from './FamilyTree.tsx'
import { descendants } from './kin.ts'
import type { Reader } from './kin.ts'
import type { Subject } from './model.ts'
import { PersonLink, Sentence } from './parts.tsx'
import { Portrait } from './Portrait.tsx'
import * as say from './words.ts'

/** "Husband, teacher": the family bond first, then what else they are to each other. */
function tie(s: Subject, o: Subject | null | undefined, kind: number): string {
  const word = (female: string, male: string): string => (o!.sex ? male : female)
  const bond = !o ? '' : o.id === s.mother ? 'Mother' : o.id === s.father ? 'Father' : o.id === s.spouse ? word('Wife', 'Husband') : o.mother === s.id || o.father === s.id ? word('Daughter', 'Son')
    : (o.mother > 0 && o.mother === s.mother) || (o.father > 0 && o.father === s.father) ? word('Sister', 'Brother') : ''
  const other = say.relation(kind)
  return !bond ? other : ['Relative', 'Acquaintance'].includes(other) ? bond : `${bond}, ${other.toLowerCase()}`
}

export function FamilyTab({ w, s, kin }: { w: World; s: Subject; kin: Reader }) {
  const line = useMemo(() => descendants(kin, s.id), [kin, s.id])
  const ties = s.inner ? [...s.inner.relations].sort((a, b) => Math.abs(b.affinity) - Math.abs(a.affinity)) : []
  const total = line.living + line.dead
  return (
    <>
      <Section title="Family tree"><FamilyTree key={s.id} w={w} kin={kin} home={s} /></Section>
      <Section title="Descendants">
        <p className="pp-lead">
          {total === 0 ? `${s.given} has no recorded descendants.` : `${say.plural(line.living, 'living descendant')}${line.dead > 0 ? ` and ${line.dead.toLocaleString('en')} who ${line.dead === 1 ? 'has' : 'have'} died` : ''}.`}
          {!line.complete && (kin.pending ? ' Still reading the archive of the dead.' : ' There may be more: some records of the dead were not found.')}
        </p>
        <Button className="pp-wide" onClick={() => openHistory({ kind: 'family', id: s.id })}>Read the chronicle of the family</Button>
      </Section>
      <Section title={s.now ? `People who matter to ${s.sex ? 'him' : 'her'}` : 'People who mattered'}>
        {!s.inner ? <Empty>Friendships and quarrels are kept after death only for people known beyond their village.{s.memories.length > 0 && ` The memories under Life name some of the people ${say.they(s)} knew.`}</Empty>
          : ties.length === 0 ? <Empty>No close ties are recorded for {s.given}{s.now ? ' yet' : ''}.</Empty>
            : <ul className="pp-ties">{ties.map((t) => {
              const o = kin.subject(t.id)
              return <li key={t.id}>{o ? <Portrait w={w} s={o} crop="face" className="pp-face" /> : <span className="pp-face" />}<div><p><Sentence text={say.affinity(s, t.affinity)} part={<PersonLink id={t.id} kin={kin} />} /></p><small>{tie(s, o, t.kind)}{o && o.died >= 0 ? `, died in ${say.yearText(o.died)}` : ''}</small></div></li>
            })}</ul>}
      </Section>
    </>
  )
}
