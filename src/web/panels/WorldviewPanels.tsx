/** Religion, language, culture and ideology profiles. */
import { useMemo } from 'react'
import type { ReactNode } from 'react'
import { BUILDINGS, IDEOLOGY_AXES, SEASONS } from '../../sim/constants.ts'
import { describeName } from '../../sim/systems/language/names.ts'
import type { Culture, Ideology, Language, Religion, World } from '../../sim/types.ts'
import { Empty, EntityLink, Note, Rows, Section, cssColor, formatPercent, formatYear, humanize } from '../ui/kit.tsx'
import { CivLink, Entries, Head, Lineage, Lookup, More, PersonLink, PlaceLine, Prose, Scale, Series, SettlementLink, SpreadBars, Swatch, inYear, lower, plural, sentence, useBranches, useEvents, useSpread } from './worldviews/shared.tsx'
import { Lexicon, Script, Sounds, grammarWords, syllableWords } from './worldviews/speech.tsx'
import { Making, roofWords } from './worldviews/making.tsx'

interface Body<T> { w: World; rev: number; x: T }
const life = (x: { foundedTick: number; endedTick: number }): { from: number; to: number } => ({ from: x.foundedTick, to: x.endedTick })

// ───────── religion
const FAITH: Record<Religion['kind'], string> = {
  animism: 'An animist faith: spirits live in animals, rivers and stones', ancestor: 'An ancestor faith: the dead watch over the living', polytheism: 'A faith of many gods',
  monotheism: 'A faith of one god', dualism: 'A faith of two opposed powers', philosophy: 'A teaching without gods', nature: 'A nature faith: the land itself is holy',
}
export function ReligionPanel({ id }: { id: number }) {
  return <Lookup find={(w) => w.religions.get(id)} missing="This faith is not part of the world that is open.">{(x, w, rev) => <ReligionBody key={id} x={x} w={w} rev={rev} />}</Lookup>
}
function ReligionBody({ w, rev, x: r }: Body<Religion>) {
  const spread = useSpread(w, rev, 'religion', r.id)
  const branches = useBranches(w.religions, rev, (x) => ({ ...life(x), size: x.adherents }))
  const events = useEvents(w, rev)
  const founding = r.eventId ? events.find((e) => e.id === r.eventId) : undefined
  const houses = useMemo(() => {
    const shrine = BUILDINGS.indexOf('shrine'), temple = BUILDINGS.indexOf('temple')
    let shrines = 0, temples = 0
    for (const s of w.settlements) if (s.endedTick < 0 && s.religionId === r.id) { shrines += s.buildings[shrine]!; temples += s.buildings[temple]! }
    return [temples && plural(temples, 'temple'), shrines && plural(shrines, 'shrine')].filter(Boolean).join(' and ')
  }, [w, rev, r.id])
  const parent = w.religions.get(r.parentId)
  return (
    <>
      <Head title={r.name}>
        {FAITH[r.kind]}. {r.endedTick >= 0 ? `Its last followers were gone by ${inYear(r.endedTick)}.` : spread.total > 0 ? `${plural(spread.total, 'person follows', 'people follow')} it.` : 'Nobody follows it now.'}
      </Head>
      <Rows rows={[
        ['Begun', <>{formatYear(r.foundedTick)}{r.founderId > 0 && <>, by <PersonLink w={w} id={r.founderId} /></>}</>],
        ['Split from', parent ? <EntityLink to={{ kind: 'religion', id: parent.id }}>{parent.name}</EntityLink> : null],
        ['Why it began', founding ? <>{sentence(founding.cause)} <EntityLink to={{ kind: 'event', id: founding.id }}>See the founding</EntityLink></> : null],
        ['Most followers', r.peakAdherents && r.peakAdherents > spread.total ? r.peakAdherents.toLocaleString('en') : null],
      ]} />
      <Section title="Character">
        <Scale name="Zeal" left="Quiet" right="Fervent" value={r.zeal} />
        <Scale name="Tolerance" left="Strict" right="Tolerant" value={r.tolerance} />
        <Scale name="Hierarchy" left="No clergy" right="Ranked clergy" value={r.hierarchy} />
      </Section>
      {r.deities.length > 0 && <Section title={r.deities.length === 1 ? 'The god' : r.kind === 'animism' || r.kind === 'nature' ? 'Spirits' : r.kind === 'ancestor' ? 'Honoured dead' : 'Gods'}>
        <More items={r.deities} first={8} noun="names" className="wv-pairs" render={(d) => <><strong>{d.name}</strong><span>{lower(d.domain)}</span></>} />
      </Section>}
      <Section title="How the world began">{r.creation ? <Prose>{r.creation}</Prose> : <Empty>No creation story has been recorded.</Empty>}</Section>
      {r.myths.length > 0 && <Section title="Myths"><More items={r.myths} first={3} noun="myths" className="wv-paras" render={sentence} /></Section>}
      {r.tenets.length > 0 && <Section title="What it teaches"><More items={r.tenets} first={6} noun="teachings" className="wv-ruled" render={sentence} /></Section>}
      {r.rituals.length > 0 && <Section title="Rituals"><More items={r.rituals} first={6} noun="rituals" className="wv-ruled" render={sentence} /></Section>}
      <Section title="Sacred places">
        {r.sacredCells.length === 0 ? <Empty>No place is sacred to this faith yet.</Empty>
          : <More items={r.sacredCells} first={5} noun="places" render={(p) => <PlaceLine w={w} cell={p.cell} name={p.name}>{sentence(humanize(p.why))}{p.visitors ? ` ${plural(p.visitors, 'follower')} went there last year.` : ''}</PlaceLine>} />}
      </Section>
      <Section title="Organisation">
        <Rows rows={[
          ['Led by', r.leaderId > 0 ? <PersonLink w={w} id={r.leaderId} /> : 'nobody in particular'],
          ['Body', r.institution ? humanize(r.institution) : null],
          ['Seat', r.seatId ? <SettlementLink w={w} id={r.seatId} /> : null],
          ['Houses of worship', houses || 'none built'],
        ]} />
      </Section>
      <Section title="Where its followers live"><SpreadBars spread={spread} noun="followers" none="Nobody alive follows this faith." /></Section>
      <Section title="Family of faiths">
        <Lineage items={branches} id={r.id} kind="religion" now={w.tick} sizeOf="followers at the last yearly count" alone={`${r.name} did not split from another faith, and none has split from it.`} />
      </Section>
    </>
  )
}

// ───────── language
export function LanguagePanel({ id }: { id: number }) {
  return <Lookup find={(w) => w.languages.get(id)} missing="This language is not part of the world that is open.">{(x, w, rev) => <LanguageBody key={id} x={x} w={w} rev={rev} />}</Lookup>
}
function LanguageBody({ w, rev, x: l }: Body<Language>) {
  const spread = useSpread(w, rev, 'language', l.id)
  const branches = useBranches(w.languages, rev, (x) => ({ ...life(x), size: x.speakers }))
  const parent = w.languages.get(l.parentId)
  const names = useMemo(() => {
    // The best-known living speakers show how names sound in practice.
    const p = w.people, best: number[] = []
    for (let r = 0; r < p.count; r++) {
      if (p.dead[r] || p.language[r] !== l.id) continue
      if (best.length < 8) best.push(r)
      else { let k = 0; for (let i = 1; i < 8; i++) if (p.fame[best[i]!]! < p.fame[best[k]!]!) k = i; if (p.fame[r]! > p.fame[best[k]!]!) best[k] = r }
    }
    const places = w.settlements.filter((s) => s.languageId === l.id && s.endedTick < 0).sort((a, b) => b.population - a.population).slice(0, 8)
    return {
      people: best.sort((a, b) => p.fame[b]! - p.fame[a]!).map((r) => ({ id: p.id[r]!, name: p.fullName(r), sex: p.sex[r] })), places,
      // Many places were named by speakers of an older or a neighbouring language.
      meaning: new Map(places.map((s) => [s.id, describeName(w, l.id, s.name)])),
    }
  }, [w, rev, l.id])
  return (
    <>
      <Head title={l.name}>
        {l.endedTick >= 0 ? `A dead language. Its last speakers were gone by ${inYear(l.endedTick)}.` : spread.total > 0 ? `Spoken by ${plural(spread.total, 'person', 'people')} in ${plural(spread.places.length, 'settlement')}.` : 'Nobody speaks it now.'}
        {parent && <> It grew out of <EntityLink to={{ kind: 'language', id: parent.id }}>{parent.name}</EntityLink> around {inYear(l.foundedTick)}.</>}
      </Head>
      {l.script && <Section title="Writing"><Script w={w} l={l} /></Section>}
      <Section title="Where it is spoken"><SpreadBars spread={spread} noun="speakers" none="Nobody alive speaks this language." /></Section>
      <Section title="Family of languages">
        <Lineage items={branches} id={l.id} kind="language" now={w.tick} sizeOf="speakers at the last yearly count" alone={`${l.name} has no known relatives.`} />
      </Section>
      <Section title="Words"><Lexicon w={w} l={l} /></Section>
      <Section title="Sounds"><Sounds l={l} />{l.syllables.length > 0 && <p className="wv-prose">{syllableWords(l.syllables)}</p>}</Section>
      <Section title={parent ? `Sound changes since ${parent.name}` : 'Sound changes'}>
        {l.changes.length === 0 ? <Empty>{parent ? 'No sound change is recorded.' : 'This is a root language, so there is no earlier form to compare it with.'}</Empty>
          : <More items={l.changes} first={6} noun="changes" className="wv-ruled" render={sentence} />}
      </Section>
      <Section title="Grammar"><p className="wv-prose">{grammarWords(l).join(' ')}</p></Section>
      {!l.script && <Section title="Writing"><Script w={w} l={l} /></Section>}
      <Section title="Names">
        {names.people.length + names.places.length === 0 ? <Empty>No living person or inhabited place has a name in this language.</Empty> : <Entries items={[
          ['People', names.people.length ? <Series items={names.people.map((p) => <EntityLink key={p.id} to={{ kind: 'person', id: p.id }}>{p.name}</EntityLink>)} /> : null],
          ['Places', names.places.length ? <Series items={names.places.map((s) => <span key={s.id}><EntityLink to={{ kind: 'settlement', id: s.id }}>{s.name}</EntityLink>{names.meaning.get(s.id) && ` (${names.meaning.get(s.id)})`}</span>)} /> : null],
        ]} />}
      </Section>
      <Section title="Dialects">
        {l.dialects.length === 0 ? <Empty>Everyone speaks it much the same way.</Empty> : (
          <>
            <More items={[...l.dialects].sort((a, b) => b.divergence - a.divergence)} first={6} noun="dialects" className="wv-dialects" render={(d) => (
              <><span>{d.name}</span><span><SettlementLink w={w} id={d.settlementId} /></span><i role="img" aria-label={`${formatPercent(d.divergence)} of the way to a separate language`}><b style={{ width: formatPercent(Math.min(1, d.divergence)) }} /></i></>
            )} />
            <Note>The bar shows how far a dialect has moved toward being a language of its own.</Note>
          </>
        )}
      </Section>
    </>
  )
}

// ───────── culture
/** Poles of CULTURE_AXES, same order. */
const VALUES: [name: string, low: string, high: string][] = [
  ['Collectivism', 'Each for themselves', 'All for the group'], ['Hierarchy', 'Equals', 'Ranks'], ['Martial spirit', 'Peaceful', 'Warlike'], ['Openness', 'Wary of strangers', 'Open to strangers'],
  ['Spirituality', 'Worldly', 'Spiritual'], ['Reverence for nature', 'Nature is used', 'Nature is revered'], ['Pride in craft', 'Plain work', 'Fine work'], ['Learning', 'Custom', 'Learning'],
  ['Kinship', 'Loose families', 'Close clans'], ['Austerity', 'Lavish', 'Austere'],
]
export function CulturePanel({ id }: { id: number }) {
  return <Lookup find={(w) => w.cultures.get(id)} missing="This culture is not part of the world that is open.">{(x, w, rev) => <CultureBody key={id} x={x} w={w} rev={rev} />}</Lookup>
}
function CultureBody({ w, rev, x: c }: Body<Culture>) {
  const spread = useSpread(w, rev, 'culture', c.id)
  const branches = useBranches(w.cultures, rev, (x) => ({ ...life(x), size: x.adherents }))
  const mean = useMemo(() => {
    const others = w.cultures.filter((x) => x.endedTick < 0 && x.adherents > 0)
    if (others.length < 2) return null
    const total = others.reduce((n, x) => n + x.adherents, 0)
    return VALUES.map((_, i) => others.reduce((n, x) => n + x.axes[i]! * x.adherents, 0) / total)
  }, [w, rev])
  const ties = useMemo(() => {
    const p = w.people, tongues = new Map<number, number>(), faiths = new Map<number, number>()
    for (let r = 0; r < p.count; r++) if (!p.dead[r] && p.culture[r] === c.id) { tongues.set(p.language[r]!, (tongues.get(p.language[r]!) ?? 0) + 1); faiths.set(p.religion[r]!, (faiths.get(p.religion[r]!) ?? 0) + 1) }
    const top = (m: Map<number, number>): [number, number][] => [...m].filter(([id]) => id > 0).sort((a, b) => b[1] - a[1]).slice(0, 3)
    return { tongues: top(tongues), faiths: top(faiths) }
  }, [w, rev, c.id])
  const share = (n: number): string => { const v = n / Math.max(1, spread.total); return v >= 1 ? '' : ` (${v > 0.99 ? 'over 99%' : v < 0.01 ? 'under 1%' : formatPercent(v)})` }
  const parent = w.cultures.get(c.parentId), age = c.goldenAge
  const craft: [string, ReactNode][] = [['Art', c.art], ['Music', c.music], ['Architecture', c.architecture], ['Food', c.cuisine], ['Clothing', c.clothing], ['Philosophy', c.philosophy], ['Morals', c.morals]].map(([k, t]) => [k!, t ? sentence(t) : ''])
  return (
    <>
      <Head title={c.name}>
        {c.endedTick >= 0 ? `A culture that ended in ${inYear(c.endedTick)}.` : spread.total > 0 ? `The way of life of ${plural(spread.total, 'person', 'people')} in ${plural(spread.places.length, 'settlement')}.` : 'Nobody lives this way now.'}
        {parent ? <> It grew apart from <EntityLink to={{ kind: 'culture', id: parent.id }}>{parent.name}</EntityLink> around {inYear(c.foundedTick)}.</> : ` It goes back to ${inYear(c.foundedTick)}.`}
        {age && <> {age.endTick < 0 ? 'It is in a' : 'It had a'} <EntityLink to={{ kind: 'event', id: age.eventId }}>golden age</EntityLink> {age.endTick < 0 ? `that began in ${inYear(age.sinceTick)}` : `from ${inYear(age.sinceTick)} to ${inYear(age.endTick)}`}.</>}
      </Head>
      <Rows rows={[
        ['Languages', ties.tongues.length ? <Series items={ties.tongues.map(([id, n]) => <span key={id}><EntityLink to={{ kind: 'language', id }}>{w.languages.get(id)?.name ?? 'unrecorded'}</EntityLink>{share(n)}</span>)} /> : null],
        ['Faiths', ties.faiths.length ? <Series items={ties.faiths.map(([id, n]) => <span key={id}><EntityLink to={{ kind: 'religion', id }}>{w.religions.get(id)?.name ?? 'unrecorded'}</EntityLink>{share(n)}</span>)} /> : null],
      ]} />
      <Section title="Values">
        {VALUES.map(([name, low, high], i) => <Scale key={name} name={name} left={low} right={high} value={c.axes[i] ?? 0.5} mark={mean?.[i]} />)}
        {mean && <Note>The thin line marks the average of everyone alive.</Note>}
      </Section>
      <Section title="Building and cloth">
        <Making c={c} />
        <p className="wv-swatches"><Swatch color={cssColor(c.style.wall)} label="Walls" /><Swatch color={cssColor(c.style.trim)} label="Trim" /><Swatch color={cssColor(c.style.cloth)} label="Cloth" /><Swatch color={cssColor(c.style.clothAccent)} label="Pattern" /></p>
        <Note>Drawn from the recorded colours, {roofWords(c.style)} and {c.style.ornament > 0.6 ? 'rich' : c.style.ornament > 0.3 ? 'some' : 'little'} ornament.</Note>
      </Section>
      <Section title="Way of life">{craft.some(([, t]) => t) ? <Entries items={craft} /> : <Empty>Nothing about the arts or habits of this people has been described yet.</Empty>}</Section>
      {c.customs.length > 0 && <Section title="Customs"><More items={c.customs} first={5} noun="customs" className="wv-ruled" render={sentence} /></Section>}
      {c.celebrations.length > 0 && <Section title="Celebrations"><More items={c.celebrations} first={5} noun="celebrations" className="wv-paras" render={(f) => (
        <><strong>{f.name}</strong>, every {SEASONS[f.season % 4]}. {sentence(f.about)}{f.eventId ? <> <EntityLink to={{ kind: 'event', id: f.eventId }}>See what it remembers</EntityLink></> : null}</>
      )} /></Section>}
      {c.works && c.works.length > 0 && <Section title="Best-known works"><More items={[...c.works].sort((a, b) => b.merit - a.merit)} first={5} noun="works" className="wv-paras" render={(x) => (
        <><EntityLink to={{ kind: 'event', id: x.eventId }}>{humanize(x.title)}</EntityLink>, {lower(x.form)} by <EntityLink to={{ kind: 'person', id: x.personId }}>{x.by}</EntityLink>, {inYear(x.tick)}</>
      )} /></Section>}
      <Section title="Where they live"><SpreadBars spread={spread} noun={`people of ${c.name} culture`} none="Nobody alive belongs to this culture." /></Section>
      <Section title="Ancestry">
        <Lineage items={branches} id={c.id} kind="culture" now={w.tick} sizeOf="people at the last yearly count" alone={`${c.name} did not split from another culture, and none has split from it.`} />
      </Section>
    </>
  )
}

// ───────── ideology
/** Poles of IDEOLOGY_AXES, same order. */
const STANCES: [name: string, low: string, high: string][] = [
  ['Authority', 'Free people', 'Firm rule'], ['Equality', 'Earned rank', 'Shared wealth'], ['Tradition', 'Change', 'Old customs'], ['Expansion', 'Own borders', 'Conquest'],
  ['Faith', 'Law from reason', 'Law from faith'], ['Market', 'Held in common', 'Free trade'], ['Ecology', 'Use the land', 'Protect the land'],
]
export function IdeologyPanel({ id }: { id: number }) {
  return <Lookup find={(w) => w.ideologies.get(id)} missing="This ideology is not part of the world that is open.">{(x, w, rev) => <IdeologyBody key={id} x={x} w={w} rev={rev} />}</Lookup>
}
function IdeologyBody({ w, rev, x: d }: Body<Ideology>) {
  const spread = useSpread(w, rev, 'ideology', d.id)
  const branches = useBranches(w.ideologies, rev, (x) => ({ ...life(x), size: x.adherents }))
  const parent = w.ideologies.get(d.parentId)
  const rulers = w.civs.filter((c) => c.endedTick < 0 && c.ideologyId === d.id)
  const factions = w.civs.all().flatMap((c) => (c.endedTick < 0 ? c.factions.filter((f) => f.ideologyId === d.id).map((f) => ({ c, f })) : [])).sort((a, b) => b.f.support - a.f.support)
  return (
    <>
      <Head title={d.name}>
        {d.endedTick >= 0 ? `A political idea, given up by ${inYear(d.endedTick)}.` : `A political idea held by ${plural(spread.total, 'person', 'people')}.`} It was first argued in {inYear(d.foundedTick)}{d.founderId > 0 && <> by <PersonLink w={w} id={d.founderId} /></>}{parent && <>, growing out of <EntityLink to={{ kind: 'ideology', id: parent.id }}>{parent.name}</EntityLink></>}.
      </Head>
      {d.summary && <Prose>{d.summary}</Prose>}
      <Section title="Where it stands">
        {IDEOLOGY_AXES.map((_, i) => <Scale key={i} name={STANCES[i]![0]} left={STANCES[i]![1]} right={STANCES[i]![2]} value={((d.axes[i] ?? 0) + 1) / 2} />)}
      </Section>
      <Section title="In power">
        {rulers.length === 0 ? <Empty>No polity is governed by this idea.</Empty>
          : <More items={rulers} first={8} noun="polities" className="wv-pairs" render={(c) => <><CivLink w={w} id={c.id} /><span>{lower(c.government.kind)}, {plural(c.population, 'person', 'people')}</span></>} />}
      </Section>
      {factions.length > 0 && <Section title="Factions that push for it"><More items={factions} first={6} noun="factions" className="wv-paras" render={({ c, f }) => (
        <><strong>{f.name}</strong> in <CivLink w={w} id={c.id} />, backed by {formatPercent(f.support)}{f.leaderId > 0 && <> and led by <PersonLink w={w} id={f.leaderId} /></>}.{f.aim && ` ${sentence(`Aim: ${lower(f.aim)}`)}`}</>
      )} /></Section>}
      <Section title="Where its supporters live"><SpreadBars spread={spread} noun="supporters" none="Nobody alive holds this idea." /></Section>
      <Section title="Family of ideas">
        <Lineage items={branches} id={d.id} kind="ideology" now={w.tick} sizeOf="supporters at the last yearly count" alone={`${d.name} did not grow out of another idea, and none has grown out of it.`} />
      </Section>
    </>
  )
}
