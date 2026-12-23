import { useMemo, useState } from 'react'
import { N_TECHS, PERSONALITY, SKILLS, TECHS } from '../../../sim/constants.ts'
import { bitCount, bitEach } from '../../../sim/core/bitset.ts'
import { TECH_DEFS } from '../../../sim/systems/technology.ts'
import type { World } from '../../../sim/types.ts'
import { Button, Empty, EntityLink, Note, Rows, Section, humanize } from '../../ui/kit.tsx'
import { ageOf, isFlag } from './model.ts'
import type { Subject } from './model.ts'
import { Gauge, Poles } from './parts.tsx'
import * as say from './words.ts'

const FAITH: Record<string, string> = { animism: 'a belief in spirits in all things', ancestor: 'a reverence for ancestors', polytheism: 'a faith in many gods', monotheism: 'a faith in one god', dualism: 'a faith in two opposed powers', philosophy: 'a teaching without gods', nature: 'a reverence for nature' }

export function MindTab({ w, s }: { w: World; s: Subject }) {
  const alive = s.died < 0
  const [all, setAll] = useState(false)
  const skills = useMemo(() => SKILLS.map((_, i) => ({ i, v: s.skills[i]! })).sort((a, b) => b.v - a.v), [s])
  const shown = all ? skills : skills.filter((x) => x.v >= 26).slice(0, 6)
  const faith = w.religions.get(s.religion), culture = w.cultures.get(s.culture), idea = s.inner ? w.ideologies.get(s.inner.ideology) : undefined
  return (
    <>
      {!s.detail && <Section title="Character and skills"><Empty>{say.unkept(s, 'character or skills')}</Empty></Section>}
      {s.detail && <Section title="Character">
        {ageOf(s, w.tick) >= 3 && <p className="pp-lead">{say.character(s)}</p>}
        {PERSONALITY.map((k, i) => <Poles key={k} low={say.POLES[k][0]} high={say.POLES[k][1]} value={s.personality[i]! / 255} words={say.lean(s.personality[i]!)} />)}
        <Note>The middle of each line is the average of the first people in this world.</Note>
      </Section>}
      <Section title="Beliefs">
        <div className="pp-story">
          {faith ? <p>{s.given} {alive ? 'follows' : 'followed'} <EntityLink to={{ kind: 'religion', id: faith.id }}>{faith.name}</EntityLink>, {FAITH[faith.kind]}.{faith.deities.length > 0 && ` It honours ${say.list(faith.deities.slice(0, 3).map((d) => d.name))}.`}{faith.tenets[0] && ` It teaches: ${faith.tenets[0].replace(/\.$/, '')}.`}</p> : <p>{s.given} {alive ? 'follows' : 'followed'} no recorded faith.</p>}
          {culture?.morals && <p>What the <EntityLink to={{ kind: 'culture', id: culture.id }}>{culture.name}</EntityLink> hold to be right: {culture.morals}</p>}
          {s.inner ? idea ? <p>In politics {say.they(s)} {alive ? 'holds' : 'held'} to <EntityLink to={{ kind: 'ideology', id: idea.id }}>{idea.name}</EntityLink>. {idea.summary}</p> : <p>{say.They(s)} {alive ? 'holds' : 'held'} to no named political idea.</p> : null}
        </div>
      </Section>
      {s.detail && <Section title="Skills">
        {shown.length === 0 ? <Empty>{s.given} {alive ? 'has not learned a trade yet' : 'had not learned a trade'}.</Empty> : shown.map(({ i, v }) => <Gauge key={i} label={say.skillName(i)} value={v / 255} words={say.skillWords(v)} />)}
        <Button tone="quiet" className="pp-wide" onClick={() => setAll(!all)}>{all ? 'Show the strongest skills' : `Show all ${SKILLS.length} skills`}</Button>
      </Section>}
      <Section title="Knowledge">{s.inner ? <Known known={s.inner.knowledge} s={s} /> : <Empty>What {s.given} knew was not archived. {isFlag(s, 'literate') ? `${say.They(s)} could read and write.` : ''}</Empty>}</Section>
    </>
  )
}

function Known({ known, s }: { known: Uint32Array; s: Subject }) {
  const groups = useMemo(() => {
    const g = new Map<string, string[]>()
    bitEach(known, (t) => {
      if (t >= N_TECHS) return
      const def = TECH_DEFS[t]
      const domain = def ? humanize(def.domain) : 'Crafts', name = (def?.name ?? humanize(TECHS[t]!)).toLowerCase()
      g.set(domain, [...(g.get(domain) ?? []), name])
    })
    return [...g]
  }, [known])
  const n = bitCount(known), alive = s.died < 0
  return (
    <>
      <p className="pp-lead">{n === 0 ? `${s.given} ${alive ? 'practises no craft yet' : 'practised no craft'}.` : `${s.given} ${alive ? 'can' : 'could'} practise and teach ${say.plural(n, 'craft')}.`} {isFlag(s, 'literate') ? `${say.They(s)} ${alive ? 'can' : 'could'} read and write.` : ''}</p>
      {groups.length > 0 && <Rows rows={groups.map(([d, xs]) => [d, say.cap(xs.join(', '))])} />}
    </>
  )
}
