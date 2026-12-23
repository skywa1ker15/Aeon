/** Names and texts of beliefs. Every sentence is assembled from the surroundings, the culture and recorded events. */
import { SEASONS } from '../../constants.ts'
import type { EventType } from '../../constants.ts'
import { distanceKm } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import type { Religion, World } from '../../types.ts'
import { placeName, word } from '../language.ts'
import { axis, knows, lower } from './surroundings.ts'
import type { Domain, Remembered, Surroundings } from './surroundings.ts'

export type Kind = Religion['kind']
export interface Temper { zeal: number; tolerance: number; hierarchy: number }
export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
/** How prose refers to a faith: "the House of Orun", "the Oru faith". */
export const faith = (r: Religion): string => (r.name.includes(' ') ? `the ${r.name}` : `the ${r.name} faith`)
const yearOf = (tick: number): number => Math.floor(tick / 4)

// ───────────────────────── who is worshipped
const CONCEPTS = ['balance', 'patience', 'measure', 'change', 'duty', 'emptiness', 'breath', 'return'] as const

/** A fresh name no other deity bears, as far as the language allows. */
export function deityName(w: World, languageId: number, rng: Rng, taken: readonly string[]): string {
  let name = ''
  for (let i = 0; i < 8; i++) {
    name = cap(placeName(w, languageId, rng.fork(`god${i}`), 'god'))
    if (!taken.includes(name) && !w.religions.find((r) => r.deities.some((d) => d.name === name))) break
  }
  return name
}

export function makeDeities(w: World, rng: Rng, kind: Kind, here: Surroundings, domains: Domain[], languageId: number): Religion['deities'] {
  if (kind === 'philosophy') return []
  const out: Religion['deities'] = []
  const add = (domain: string): void => { out.push({ name: deityName(w, languageId, rng, out.map((d) => d.name)), domain }) }
  if (kind === 'monotheism') add(`everything that lives, and above all ${domains[0].phrase}`)
  else if (kind === 'dualism') {
    const dark = domains.find((d) => /storm|drought|quake|volcano|hunter|winter|wildfire|dead|war|desert|sea|marsh/.test(d.key)) ?? domains[domains.length - 1]
    const light = domains.find((d) => d !== dark && !/dead|war|winter/.test(d.key)) ?? domains[0]
    add(`what is given: ${light.phrase}`)
    add(`what is taken: ${dark.phrase}`)
  } else if (kind === 'ancestor') {
    const lines = here.families.length ? here.families.slice(0, 4) : []
    for (const [i, f] of lines.entries()) add(i % 2 === 0 ? `first mother of the ${f} family` : `first father of the ${f} family`)
    if (!lines.length) add('first mother of everyone in the camp')
    add(domains[0].phrase)
  } else {
    const n = kind === 'polytheism' ? rng.int(4, 7) : rng.int(3, 5)
    const spirits = kind === 'nature' ? domains.filter((d) => !/forge|record|order|roads|war/.test(d.key)) : domains
    for (const d of spirits.slice(0, n)) add(d.phrase)
  }
  return out
}

// ───────────────────────── what they say about the beginning
/** Domains that are places and can therefore rise out of something. */
const LAND = /^(volcano|heights|forest|grass|desert|marsh)$/
export function creationStory(rng: Rng, kind: Kind, gods: Religion['deities'], here: Surroundings, domains: Domain[]): string {
  const [a, b = domains[0], c = b] = domains
  const beast = here.beasts[0] ? `the ${lower(here.beasts[0].name)}` : 'the birds'
  const ground = rng.pick([...domains.filter((d) => LAND.test(d.key)).slice(0, 2).map((d) => d.phrase), here.settlement ? `the ground under ${here.place}` : 'the first dry ground', 'the first piece of dry land'])
  if (kind === 'philosophy') {
    const idea = rng.pick(CONCEPTS)
    return [
      rng.pick([
        'The teaching makes no claim about who began the world.', `Asked who made ${a.phrase}, the first teachers answered that the question does not help anyone.`,
        `The teaching begins with ${a.phrase}, because everyone in ${here.place} can go and look at it.`, 'Nothing was made, the teachers say; things were arranged.',
      ]),
      rng.pick([
        `It points to ${a.phrase} and says ${idea} is already at work there.`, `It holds that ${b.phrase} and ${a.phrase} follow one rule, which it calls ${idea}.`,
        `It says that ${idea} came before ${a.phrase} and will outlast it.`, `What looks like chance in ${b.phrase} is ${idea}, seen from too close.`,
      ]),
      rng.pick([
        `A person is ${a.matter} that has learned to ask questions, and is expected to use that.`, `People are not its purpose; they are one more place where ${idea} can be practised or neglected.`,
        `The task of a life is to notice this before ${c.phrase} teaches it the hard way.`, `Whoever understands it stops asking that ${a.plea}, and builds accordingly.`,
      ]),
    ].join(' ')
  }
  const one = gods[0].name
  const two = gods[1]?.name ?? one
  const other = two !== one
  const opening = rng.pick([
    `Before there were people there was only ${a.before}.`, `The oldest tellers begin with ${b.before}.`, `At first the world was ${a.before}, and it stayed that way for longer than anyone can count.`,
    `${cap(b.before)}: that is all there was when ${one} woke.`, `No one saw the beginning, but the tellers describe ${a.before}.`, `${one} was alone with ${c.before}.`,
  ])
  const act = rng.pick([
    `${one} struck it with an open hand, and ${ground} rose where the fingers had landed.`, `${one} sang a single note for ninety nights until ${ground} came up to listen.`,
    `${one} drank until ${ground} lay dry.`, `${one} walked in circles, and the worn track became ${ground}.`, `${one} asked it for room, and it drew back as far as ${ground}.`,
    `${one} folded it in half, and along the crease lay ${ground}.`,
    ...(other ? [
      `${one} lost a wager to ${two} and had to make ${ground} as payment.`, `${one} and ${two} pulled at it from both sides until it tore, and the torn edge is ${ground}.`,
      `${one} wanted it kept as it was; ${two} waited for ${one} to sleep and laid out ${ground}.`, `${one} carried ${two} across it, and wherever they rested there was ${ground}.`,
    ] : []),
  ])
  const maker = other ? rng.pick([one, two]) : one
  const people = kind === 'ancestor'
    ? rng.pick([
        `The first person to stand there was ${one}, ${gods[0].domain}, who had walked in from a country nobody has found since.`, `${one}, ${gods[0].domain}, was born there from ${a.matter} and lived two hundred winters.`,
        `${one}, ${gods[0].domain}, dug the first grave and the first cooking pit there on the same day.`, `There ${one}, ${gods[0].domain}, bore nine children, and only the ones who shared their food had children of their own.`,
      ])
    : rng.pick([
        `${maker} shaped people from ${a.matter} and left the thumb marks on their throats.`, `People came last, made from what was left over: ${b.matter}.`, `${maker} warmed ${a.matter} in both hands until it began to complain, and that was the first child.`,
        `${cap(beast)} found the first two people asleep there, already made from ${a.matter}, and licked them awake.`, `${maker} made forty people from ${b.matter}; the ones who could not keep still became ${beast}.`,
        `The first people were ${a.matter} and could not speak until ${maker} breathed into them.`, `${maker} made one person from ${a.matter} and one from ${b.matter}, which is why no two people agree.`,
      ])
  const debt = rng.pick([
    `They were lent ${a.phrase}, not given it, and ${a.offering} is the interest.`, `Since then ${one} has been owed ${a.offering}.`, `${cap(beast)} remembers all of this, which is why it will not stand still near people.`,
    `When someone dies the body goes back to being ${a.matter}, and ${maker} counts it.`, `${maker} still walks past ${here.place} in ${rng.pick(SEASONS)} to see how it has been kept.`, `The tellers add that ${one} has not finished, and that ${b.phrase} is the unfinished part.`,
    `In return they promised ${b.offering}, and they have mostly kept the promise.`,
    ...(kind === 'dualism' ? [`${one} and ${two} have divided every day between them ever since, and neither has won one completely.`, `What ${one} gives, ${two} may collect; people are the ground they argue over.`] : []),
  ])
  return `${opening} ${act} ${people} ${debt}`
}

// ───────────────────────── stories about things that happened
type Theme = 'hunger' | 'water' | 'fire' | 'storm' | 'quake' | 'sickness' | 'war' | 'journey' | 'craft' | 'ending'
const THEME: Partial<Record<EventType, Theme>> = {
  famine: 'hunger', drought: 'hunger', blight: 'hunger', temperature_extreme: 'hunger', flood: 'water', tsunami: 'water', wildfire: 'fire', eruption: 'fire', storm: 'storm', hurricane: 'storm', earthquake: 'quake',
  epidemic: 'sickness', pandemic: 'sickness', battle: 'war', siege: 'war', raid: 'war', war_declared: 'war', occupation: 'war', migration: 'journey', settlement_founded: 'journey', exploration: 'journey', contact: 'journey', civ_founded: 'journey',
  discovery: 'craft', invention: 'craft', monument: 'craft', domestication: 'craft', settlement_abandoned: 'ending', settlement_destroyed: 'ending', civ_collapsed: 'ending', species_extinct: 'ending',
}
const REASON: Record<Theme, readonly string[]> = {
  hunger: ['{god} had closed one hand to see who would share', '{god} was owed {offering} and had waited three years for it', 'the stores had been counted aloud in front of strangers, and {god} heard', '{god} had gone to look at another people and forgot the way back', '{god} wanted to know which households kept stores in secret', '{phrase} had been boasted about, and {god} dislikes boasting'],
  water: ['{god} was looking for something lost upstream', 'the water had been asked to carry away a lie, and it came to the wrong door', '{god} washed the ground because blood had been left on it', 'someone had moved a boundary stone, and the water put it back', '{god} had been promised a crossing place and was given none', 'the river and the ground had exchanged places for one night'],
  fire: ['{god} had been asked for warmth by too many people at once', '{god} was burning old debts', 'a hearth had been left untended and {god} came to tend it', '{god} turned over in sleep and the blanket caught', '{god} was clearing room for something that has not arrived yet', 'a child had asked {god} what the inside of the earth looks like'],
  storm: ['{god} was calling a name and nobody answered to it', '{god} came to take back a roof that had been built without asking', 'two quarrelling families had each asked {god} for victory', '{god} was counting the houses and lost patience', '{god} had carried a grudge a long way and put it down there', 'somebody had whistled during the rites'],
  quake: ['{god} shifted the load from one shoulder to the other', 'the dead had been buried facing the wrong way', '{god} knocked, and no one opened', 'a promise made on that ground had been broken there', '{god} was trying to wake {beast}', 'too much had been taken out of the ground and nothing put back'],
  sickness: ['{god} had sent a guest and the guest was turned away', 'the sick had been left alone, and {god} sat down beside them', '{god} was gathering company for a long journey', 'the wells had been cursed by someone who later drank from them', '{god} had been asked for silence and gave it', 'the dead were lonely and called their relatives by name'],
  war: ['{god} stood on both sides and would not say why', 'the first blow had been struck during a festival', '{god} had offered both peoples the same valley as a test', 'the weapons had been blessed but not the hands', '{god} had asked both sides the same question and got the same answer', 'an insult three generations old had come of age'],
  journey: ['{god} walked ahead in the shape of {beast}', '{god} had marked the place long before with {offering}', 'the oldest among them dreamed the route three nights in a row', '{god} took away every other choice', '{god} had promised that {beast} would show them where to stop', 'they were running from a debt to {god} and found it waiting for them'],
  craft: ['{god} had left the answer lying in plain sight for years', '{god} had taught it once before, to people who forgot', 'the maker had fed {beast} the evening before', '{god} was tired of being asked for it', '{god} left it as payment for {offering}', 'the maker had dreamed of it and was laughed at for a year'],
  ending: ['{god} had stopped being thanked there', 'the last person to know the proper words had died', '{god} asked for the place back', 'everyone was waiting for someone else to make the offering', '{god} had warned them through {beast} and they ate the messenger', 'nothing lasts that is built with borrowed stone'],
}
const LESSON = [
  'Those who had given {offering} were spared, or so their children say.', 'Since then {offering} is never skipped.', 'The place where it began is left unused.', 'Children born that year were given the name {god} as a second name.',
  'It is told to anyone who boasts about {phrase}.', 'The priests use it to decide disputes about sharing.', 'One family still claims to know what was really asked, and will not say.', 'The older version blames {place}; the newer one blames nobody.',
  'It ends with a question the listener has to answer before eating.', 'Some tell it as a warning about {phrase}, others as a joke.',
]
const fill = (t: string, v: Record<string, string>): string => t.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? k)

/** A story about an event that is on record; the quoted title and the year are the record's own. A faith without gods treats it as a case to study. */
export function mythOf(rng: Rng, gods: Religion['deities'], here: Surroundings, domain: Domain, e: Remembered): string {
  const said = `${rng.pick(['Of the year', 'About the year', 'Concerning the year'])} ${yearOf(e.tick)}, when “${e.title}” was recorded,`
  const theme = THEME[e.type] ?? 'journey'
  if (!gods.length) {
    return `${said} the teachers ask what the people of ${here.place} could have known beforehand. ${rng.pick([
      `Their answer: they had watched ${domain.phrase} for years and drawn no conclusion.`, 'Their answer: enough to have saved half of what was lost.', 'Students must argue both that it was avoidable and that it was not.',
      `It is the standard example of what happens when people trust ${domain.phrase} to stay the same.`,
    ])}`
  }
  const v = { god: rng.pick(gods).name, offering: domain.offering, phrase: domain.phrase, place: here.place, beast: here.beasts[0] ? `a ${lower(here.beasts[0].name)}` : 'a bird' }
  return `${said} they say that ${fill(rng.pick(REASON[theme]), v)}. ${fill(rng.pick(LESSON), v)}`
}

/** A story about the surroundings, for communities with nothing on record yet. */
export function mythOfNature(rng: Rng, gods: Religion['deities'], here: Surroundings, d: Domain): string {
  const god = gods.length ? rng.pick(gods).name : 'an old teacher'
  const beast = here.beasts.length ? `the ${lower(rng.pick(here.beasts).name)}` : 'the crow'
  return cap(rng.pick([
    `${god} lost a bet to ${beast} and has had to warn it of hunters ever since.`, `${cap(beast)} taught the first child of ${here.place} to walk quietly, and regretted it.`,
    `A woman of ${here.place} followed ${beast} for ${rng.int(3, 40)} days, met ${god} at the end of the trail, and came back knowing one more word than anyone else.`,
    `${god} offered to answer one question about ${d.phrase}. The people argued so long over which question that ${god} left.`, `${cap(d.phrase)} was once a person who refused to share, and ${god} spread the body out so that everyone could use it.`,
    `Two brothers divided ${d.phrase} between them. ${god} gave the larger part to whichever spoke second, and both have been silent since.`, `${cap(beast)} asked ${god} for a longer life and was given a longer memory instead.`,
    `${god} came to ${here.place} as a beggar in ${rng.pick(SEASONS)} and was fed at exactly ${rng.int(2, 9)} fires; those families still sit nearest at gatherings.`,
  ]))
}

// ───────────────────────── what they do and what they hold
export function ritualOf(rng: Rng, kind: Kind, gods: Religion['deities'], here: Surroundings, d: Domain): string {
  const season = rng.pick(SEASONS)
  const when = rng.pick([
    `At the first full moon of ${season}`, `On the ${rng.pick(['third', 'seventh', 'ninth', 'twelfth', 'fortieth'])} day of ${season}`, `Every ${rng.pick(['nine', 'twelve', 'twenty', 'thirty'])} nights`, 'After every burial', 'Before any long journey',
    ...(knows(here.settlement, 'agriculture') ? ['On the evening after the last field is cut', 'Before the first seed goes into the ground'] : ['On the day before the camp moves', 'After the first large kill of the season']),
    ...(here.beasts[0] ? [`When the ${lower(here.beasts[0].name)} come back in ${season}`] : []),
  ])
  const who = rng.pick(['all adults', 'the oldest people of each family', 'the unmarried', 'the people', kind === 'philosophy' ? 'teachers and students' : 'the priests and whoever is in trouble', 'those who lost someone that year'])
  const god = gods.length ? rng.pick(gods).name : ''
  return `${when}, ${who} ${d.rite}${god ? `, and ask ${god} that ${d.plea}` : rng.pick([', without asking for anything', ' and afterwards say aloud what they noticed', ' in silence'])}.`
}

/** Rules a faith lives by: the most pronounced sides of its temper and culture first. */
export function tenetsOf(rng: Rng, kind: Kind, gods: Religion['deities'], t: Temper, axes: Float32Array | undefined, domains: Domain[]): string[] {
  const [d] = domains
  const god = gods[0]?.name ?? 'the first teacher'
  const rules: [number, string[]][] = [
    [t.tolerance - 0.5, [`The gods of a guest are the guest's own business.`, 'Nobody is to be questioned about prayers made at home.', `Other peoples know ${god} by other names; do not correct them.`]],
    [0.5 - t.tolerance, [`No one who eats with followers of another faith may touch ${d.offering}.`, `A child raised outside the rites is a debt owed to ${god}.`, 'Marry within the faith or bring the other family into it.']],
    [t.hierarchy - 0.5, ['Only the ordained may speak at a grave.', `Questions go to the priest, and from the priest to ${god}; there is no shorter way.`, 'A tenth of every surplus belongs to the shrine.']],
    [0.5 - t.hierarchy, ['Any adult may lead the rites, and everyone must do so once.', 'No one is paid for prayer.', 'Whoever wants to be called holy is to be given extra work.']],
    [t.zeal - 0.55, ['Missing three gatherings in a row counts as leaving.', `A traveller carries the teaching along with the goods.`, 'Better to lose a harvest than a rite.']],
    [axis(axes, 'austerity') - 0.5, ['Own nothing that could not be carried in a day.', 'Eat once on rest days, and before dark.', 'Ornament is for shrines and never for people.']],
    [axis(axes, 'nature_reverence') - 0.5, ['Take nothing from the wild without saying aloud what it is for.', 'Leave one tree in ten and one nest in two.', 'Killing for sport is the same as killing a neighbour.']],
    [axis(axes, 'martial') - 0.5, ['A death in defence of the hearth settles all earlier debts.', 'Weapons are blessed only once an enemy is in sight.', 'Do not strike anyone who has put a weapon down; do not turn your back either.']],
    [axis(axes, 'kinship') - 0.5, ['Know the names of your dead for four generations back.', 'A quarrel between relatives must be settled before the next gathering.', 'No old person eats alone.']],
    [axis(axes, 'learning') - 0.5, ['Teach what you know before you are asked twice.', 'An error admitted in public is forgiven in public.', 'Every household keeps one thing worth copying.']],
    [axis(axes, 'collectivism') - 0.5, ['Stores are opened to everyone in a hungry year.', 'What one household breaks, all of them mend.', 'Credit for good work goes to the settlement.']],
    [axis(axes, 'craft_pride') - 0.5, ['A badly made tool is a lie.', 'Sign your work where only the next repairer will see it.', 'The hands are washed before work as before prayer.']],
  ]
  const byKind: Record<Kind, string[]> = {
    animism: [`Ask leave of ${d.phrase} before taking anything.`, 'Everything that moves has a name; ask before you give it another.'],
    ancestor: ['The dead are to be told of every birth, marriage and theft.', 'No decision is final until a night has been spent beside the graves.'],
    nature: [`Whatever ${d.phrase} does is not a punishment; learn it and adapt.`, `Work begins when ${d.phrase} allows it and not before.`],
    polytheism: [`Do not ask ${god} for what belongs to another god.`, 'Every god is owed something; only the amounts differ.'],
    monotheism: [`There is no one to thank but ${god}, and no one else to blame.`, `Do not carve a face for ${god}.`],
    dualism: [`Every act feeds ${god} or ${gods[1]?.name ?? 'the other'}; there is no third.`, 'Misfortune is not proof of guilt. It is a side taken.'],
    philosophy: ['Test a saying on yourself before you repeat it.', 'What cannot be explained to a child has not been understood yet.'],
  }
  const chosen = rules.map(([s, options]) => ({ s: s + rng.range(0, 0.06), text: rng.pick(options) })).sort((x, y) => y.s - x.s).slice(0, rng.int(3, 4))
  return [rng.pick(byKind[kind]), ...chosen.map((x) => x.text)]
}

// ───────────────────────── names
const FORMS: Record<Kind, readonly string[]> = {
  animism: ['Voices of %', '% Watchers', 'Listeners of %', 'Trail of %'],
  ancestor: ['Line of %', 'Hearths of %', 'Elders of %', '% Remembrance'],
  nature: ['% Circle', 'Seasons of %', 'Keepers of %', 'Turning of %'],
  polytheism: ['Court of %', '% Assembly', 'Many Houses of %', 'Tables of %'],
  monotheism: ['House of %', '% Covenant', 'Servants of %', 'Word of %'],
  dualism: ['Two Hands of %', '% Reckoning', 'Divided House of %', 'Scales of %'],
  philosophy: ['School of %', '% Path', 'Discipline of %', '% Discourses'],
}
export function faithName(w: World, rng: Rng, kind: Kind, subject: string, place: string, qualifier = ''): string {
  const used = (n: string): boolean => !!w.religions.find((r) => r.name === n)
  const forms = rng.shuffle([...FORMS[kind]])
  for (const f of forms) {
    const n = `${qualifier ? `${qualifier} ` : ''}${f.replace('%', subject)}`
    if (!used(n)) return n
  }
  const base = `${qualifier ? `${qualifier} ` : ''}${forms[0].replace('%', subject)} at ${place}`
  let n = base
  for (let i = 2; used(n); i++) n = `${base} ${i}`
  return n
}
/** The word a philosophy is named after when no founder is known. */
export const principle = (w: World, languageId: number, rng: Rng): string => cap(word(w, languageId, rng.pick(CONCEPTS)))

/** "Northern", "Strict": what sets a branch apart from the faith it left. */
export function branchQualifier(w: World, rng: Rng, seat: number, cell: number, place: string, was: Temper, now: Temper): string {
  const options = [place]
  const { lat, lon } = w.planet.grid
  if (seat >= 0 && distanceKm(w.planet, seat, cell) > 60) {
    const dy = lat[cell] - lat[seat]
    let dx = lon[cell] - lon[seat]
    if (dx > 3.1416) dx -= 6.2832
    if (dx < -3.1416) dx += 6.2832
    options.push(Math.abs(dy) > Math.abs(dx) ? (dy > 0 ? 'Northern' : 'Southern') : (dx > 0 ? 'Eastern' : 'Western'))
  }
  if (now.tolerance < was.tolerance - 0.05) options.push('Strict')
  if (now.tolerance > was.tolerance + 0.05) options.push('Open')
  if (now.hierarchy < was.hierarchy - 0.05) options.push('Plain')
  if (now.hierarchy > was.hierarchy + 0.05) options.push('Ordained')
  return rng.pick(options)
}

export function institutionName(rng: Rng, r: Religion, seatName: string, templed: boolean): string {
  if (r.kind === 'philosophy') return `${rng.pick(['Academy', 'Readers', 'Fellowship'])} of ${seatName}`
  if (r.hierarchy > 0.7) return `${rng.pick(['High Seat', 'Synod', 'Throne of Keys', 'Archpriesthood'])} of ${seatName}`
  return `${rng.pick(templed ? ['Temple Council', 'Chapter', 'Temple Stewards'] : ['Circle of Elders', 'Shrine Keepers', 'Gathering'])} of ${seatName}`
}

// ───────────────────────── holy places
/** Real cells with a reason to be holy, best first. */
export function holyPlaces(w: World, rng: Rng, languageId: number, gods: Religion['deities'], here: Surroundings, domains: Domain[]): Religion['sacredCells'] {
  const out: Religion['sacredCells'] = []
  const god = gods[0]?.name ?? 'the first teacher'
  const from = (cell: number): string => {
    const km = Math.round(distanceKm(w.planet, here.cell, cell))
    return km < 5 ? `beside ${here.place}` : `${km} km from ${here.place}`
  }
  const add = (cell: number, kind: string, noun: string, why: string): void => {
    if (cell < 0 || w.planet.water[cell] === 1 || out.some((x) => x.cell === cell)) return
    out.push({ cell, name: `${cap(placeName(w, languageId, rng.fork(noun), kind))} ${noun}`, why })
  }
  for (const d of domains) {
    if (out.length === 3) break
    if (d.key === 'volcano') out.push({ cell: d.cell, name: here.volcano?.name === 'the mountain' ? 'The Smoking Mountain' : here.volcano!.name, why: `The volcano ${from(d.cell)}. Its smoke is read as the breath of ${god}.` })
    else if (d.key === 'river') add(d.cell, 'river', rng.pick(['Ford', 'Bend', 'Landing']), `The river runs strongest here, ${from(d.cell)}. ${cap(god)} is said to have crossed at this point.`)
    else if (d.key === 'heights') add(d.cell, 'mountains', rng.pick(['Height', 'Stair', 'Shoulder']), `The highest ground in sight, ${here.peakMetres} m above the sea and ${from(d.cell)}.`)
    else if (d.key === 'forest') add(d.cell, 'forest', rng.pick(['Grove', 'Wood']), `The oldest trees ${from(d.cell)}. Followers cut no wood here unless they are starving.`)
    else if (d.key === 'lake') add(d.cell, 'lake', rng.pick(['Shore', 'Mere']), `The lake ${from(d.cell)}, where ${d.offering} is given to the water.`)
  }
  if (!out.length) add(here.cell, 'settlement', rng.pick(['Ring', 'Stone', 'Hearth']), `The oldest gathering ground, ${from(here.cell)}. ${cap(domains[0].offering)} is brought here.`)
  return out
}
