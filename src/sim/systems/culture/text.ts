/** Descriptions of a culture. Every noun in them is checked against what the people have (Means). */
import { BUILDINGS, CULTURE_AXES } from '../../constants.ts'
import type { CultureAxis } from '../../constants.ts'
import type { Culture } from '../../types.ts'
import { descentOf } from '../lifecycle-spawn.ts'
import type { Descent } from '../lifecycle-spawn.ts'
import { AXIS, listOf, variant, yearOf } from './means.ts'
import type { Means } from './means.ts'
import { buildingPlan, colorName, styleFor } from './style.ts'
import type { Wall } from './style.ts'

type Celebration = Culture['celebrations'][number]
const ax = (c: Culture, a: CultureAxis): number => c.axes[AXIS[a]]!
const BUILT = (name: (typeof BUILDINGS)[number]): number => BUILDINGS.indexOf(name)
const first = (...options: (string | false | '' | undefined)[]): string => options.find((x) => x) || ''
const join = (...parts: (string | false | '' | undefined)[]): string => parts.filter(Boolean).join(' ')
/** Most admired recorded work of one of the given forms. */
const bestWork = (c: Culture, music: boolean): string => {
  const w = (c.works ?? []).filter((x) => MUSICAL.has(x.form) === music && x.form !== 'teaching').sort((a, b) => b.merit - a.merit || a.tick - b.tick)[0]
  return w ? `The best-known ${w.form} is "${w.title}" by ${w.by}, from year ${yearOf(w.tick)}.` : ''
}
export const MUSICAL: ReadonlySet<string> = new Set(['song', 'symphony', 'recording'])

// ───────── architecture
const WALL_TEXT: Record<Wall, string> = {
  hide: 'hides stretched over poles', bark: 'bark sheets over a frame of bent saplings', brush: 'cut brush and grass', wattle: 'woven branches daubed with mud', earth: 'packed earth', timber: 'squared timber',
  mudbrick: 'sun-dried mud brick', fieldstone: 'stacked fieldstone', stone: 'cut stone', brick: 'fired brick', concrete: 'poured concrete',
}
function architecture(c: Culture, m: Means): string {
  const { wall, roof } = buildingPlan(m, c.axes)
  if (!m.has('shelter')) return 'People sleep behind windbreaks of cut brush and move on when the food runs out.'
  if (m.mobile) return `Homes are ${roof === 'conical' ? 'cone-shaped shelters' : 'low shelters'} of ${WALL_TEXT[wall]}, taken down and carried when the camp moves.`
  const cover = {
    thatch: `roofs thatched with ${m.crops.length ? 'straw' : m.land.biome === 'tropical_forest' ? 'palm leaves' : 'grass'}`, flat: 'flat roofs where families sleep on hot nights',
    gable: `steep gabled roofs${m.land.winterC < 1 ? ' that shed snow' : ' that throw off the rain'}`, dome: 'domed roofs that keep the rooms cool', tiered: 'tiered roofs, with more tiers for families of higher rank', conical: 'cone-shaped roofs around a central smoke hole',
  }[roof]
  if (roof === 'flat' && (m.land.tempC < 17 || wall === 'concrete')) return join(`Houses have walls of ${WALL_TEXT[wall]} and flat roofs.`, landmark(c, m))
  return join(
    `Houses have walls of ${WALL_TEXT[wall]} and ${cover}.`,
    c.style.ornament > 0.5 ? `Door frames are ${wall === 'stone' || wall === 'brick' ? 'carved' : 'painted and carved'} with the marks of the family inside.` : ax(c, 'austerity') > 0.6 && 'Walls are left bare, and decoration at the door is thought boastful.',
    landmark(c, m),
  )
}
const LANDMARKS = ['spaceport', 'palace', 'monument', 'temple', 'library', 'hall', 'wall', 'shrine'] as const
function landmark(_c: Culture, m: Means): string {
  for (const b of LANDMARKS) { const s = m.built(BUILT(b)); if (s) return `The ${b} at ${s.name} is the largest structure.` }
  return ''
}

// ───────── clothing
function clothing(c: Culture, m: Means): string {
  const animal = m.herds[0] ?? m.game[0]
  const cold = m.land.winterC < 2, hot = m.land.tempC > 21
  const cloth = first(m.has('factories') && m.has('weaving') && 'factory-made cloth', m.has('weaving') && (m.herds.length ? `cloth woven from ${m.herds[0]} wool and plant fibre` : 'cloth woven from plant fibre'))
  const base = cloth
    ? `People wear ${cloth}, ${hot ? 'cut loose for the heat' : cold ? 'layered against the cold' : 'belted at the waist'}.`
    : m.has('sewn_clothing')
      ? `People wear ${animal ? `sewn ${animal} hides` : 'sewn skins and bark fibre'}${cold ? ' with the fur turned inward and hooded in winter' : hot ? ', short and light' : ''}.`
      : `People wear ${animal ? `${animal} hides` : 'wraps of grass and bark'}${cold ? ' tied close with thongs' : ' tied at the waist'}.`
  const marks = first(
    ax(c, 'hierarchy') > 0.5 && m.owns('gold') && 'Leading families wear gold at the neck.', ax(c, 'hierarchy') > 0.5 && m.owns('copper') && m.has('copper_working') && 'Leading families wear copper bands.',
    m.has('dyeing') && `Festival clothes are dyed ${colorName(c.style.cloth)} with ${colorName(c.style.clothAccent)} edging.`,
    ax(c, 'austerity') > 0.62 && 'Ornament is kept for burials and marriages.', m.land.coastal && 'Shell beads show how many children a person has raised.', animal && `Strings of ${animal} teeth mark a grown hunter.`,
  )
  return join(base, marks)
}

// ───────── cuisine
function cuisine(_c: Culture, m: Means): string {
  const l = m.life
  const sources: [number, string][] = [
    [m.crops.length ? l.farm : 0, listOf(m.crops)], [m.herds.length ? l.herd : 0, `${m.herds[0]} meat${m.has('fermentation') ? ' and soured milk' : ' and milk'}`],
    [m.fish.length ? l.fish : 0, listOf(m.fish)], [m.game.length ? l.hunt : 0, `${m.game[0]} meat`], [Math.max(l.forage, 0.02), m.gathered],
  ]
  const eaten = sources.filter(([share]) => share > 0.015).sort((a, b) => b[0] - a[0]).map(([, name]) => name)
  const cooking = !m.has('fire') ? 'eaten raw' : m.has('pottery') ? 'stewed in clay pots' : 'roasted over open fires or baked on hot stones'
  const keep = first(
    m.has('refrigeration') && 'Fresh food is kept in cold stores all year.', m.owns('salt') && m.fish.length + m.game.length + m.herds.length > 0 && 'Meat and fish are salted for the lean months.',
    m.has('fermentation') && m.crops.length > 0 && `Beer brewed from ${m.crops[0]} is drunk at every gathering.`, m.has('food_drying') && 'Surplus is dried in the wind and stored for the lean months.',
  )
  return join(`The main food is ${eaten[0]}, ${cooking}${eaten.length > 1 ? `, with ${listOf(eaten.slice(1, 3))}` : ''}.`, keep)
}

// ───────── music
function music(c: Culture, m: Means): string {
  const animal = m.herds[0] ?? m.game[0]
  const played: string[] = []
  if (m.has('radio') || m.has('electricity')) played.push('amplified strings')
  if (m.has('mechanics') && m.has('masonry')) played.push('keyboard instruments')
  if (m.has('bronze')) played.push('bronze bells')
  if (m.has('music')) {
    if (m.has('cordage') && m.wood) played.push('plucked strings')
    if (m.hides) played.push('skin drums')
    if (animal) played.push(`${animal} bone flutes`)
    else if (m.land.river || m.land.biome === 'wetland') played.push('reed flutes')
    if (!played.length) played.push(m.wood ? 'hollow log drums' : 'stone clappers')
  }
  const theme = ax(c, 'martial') > 0.6 ? 'songs that count the dead and the victories' : ax(c, 'spirituality') > 0.6 ? (m.deity ? `long chants to ${m.deity}` : 'long chants for the dead') : ax(c, 'kinship') > 0.65 ? 'songs that recite family lines' : ax(c, 'collectivism') > 0.55 ? 'work songs sung in unison' : 'solo songs answered by the listeners'
  return join(played.length ? `Music is played on ${listOf(played.slice(0, 3))}.` : 'Music is voice, clapping and stamping, without instruments.', `People favour ${theme}.`, bestWork(c, true))
}

// ───────── art
function art(c: Culture, m: Means): string {
  const forms: string[] = []
  if (m.has('electronics')) forms.push('moving pictures')
  if (m.has('printing')) forms.push('printed books and pictures')
  if (m.has('bronze')) forms.push('cast bronze figures')
  if (m.has('masonry') && m.stone) forms.push('stone relief')
  if (m.has('weaving') && m.has('dyeing')) forms.push('patterned cloth')
  if (m.has('pottery')) forms.push('painted pottery')
  if (m.has('basketry')) forms.push('patterned baskets')
  if (m.has('cave_art')) forms.push(m.land.rugged > 0.1 || m.stone ? 'paintings on rock faces' : 'painting on hide and bark')
  if (m.has('stone_tools')) forms.push(m.wood ? 'carved wood' : 'carved bone')
  if (!forms.length) forms.push('body painting with ochre and ash')
  const animal = m.game[0] ?? m.herds[0] ?? m.fish[0]
  const motif = ax(c, 'martial') > 0.6 ? 'fighters and captured enemies' : ax(c, 'spirituality') > 0.58 && m.deity ? `scenes of ${m.deity}` : ax(c, 'nature_reverence') > 0.5 && animal ? `the ${animal}` : ax(c, 'hierarchy') > 0.55 ? 'rulers and their households' : ax(c, 'learning') > 0.5 ? 'maps, stars and measured patterns' : ['repeated bands and spirals', 'nested triangles', 'rows of handprints and dots'][variant(c, 1, 3)]!
  return join(`Makers are known for ${listOf(forms.slice(0, 3))}. The usual subject is ${motif}.`, bestWork(c, false))
}

// ───────── customs, morals, thought
/** The household rules that births and marriages really follow (lifecycle's descentRule). */
const HOUSEHOLD: Record<Descent, string> = {
  matrilineal: "Children take their mother's family name, and at marriage the husband moves to his wife's home.",
  patrilineal: "Children take their father's family name, and at marriage the wife moves to her husband's home.",
  parallel: "Girls take their mother's family name and boys their father's, and at marriage the wife moves to her husband's home.",
}
function customs(c: Culture, m: Means): string[] {
  const a = (k: CultureAxis): number => ax(c, k)
  const options: [number, string][] = [
    [a('hierarchy') - 0.5, 'At a meal the leading family is served first and others wait.'], [0.32 - a('hierarchy'), 'Anyone may interrupt a leader, and leaders eat last.'],
    [a('collectivism') - 0.5, m.crops.length ? 'Neighbours bring in each field together, one after another, whoever owns it.' : m.game.length ? 'A hunter hands over the whole kill, and an elder divides it.' : m.fish.length ? 'The catch is laid out on the shore and shared by household.' : 'Gathered food is pooled before anyone eats.'],
    [0.4 - a('collectivism'), 'Tools and stores belong to one person, and borrowing without asking is theft.'],
    [a('martial') - 0.5, m.has('hafting') ? 'Young people must pass a trial of endurance before they carry a spear.' : 'Quarrels are settled by wrestling in front of everyone.'],
    [0.28 - a('martial'), 'Weapons are left outside the place where people talk.'], [a('openness') - 0.5, 'A stranger is fed before being asked any question.'], [0.32 - a('openness'), 'A stranger waits outside until an elder speaks for them.'],
    [a('spirituality') - 0.52, m.has('burial_rites') ? 'The dead are buried with food and a tool they used.' : 'The first bite of every meal is set aside for the dead.'],
    [a('nature_reverence') - 0.5, m.game.length ? `A hunter thanks the ${m.game[0]} aloud before cutting it.` : m.land.forest > 0.25 ? 'A tree is asked for leave before it is felled.' : 'Springs are never fouled, and a person who does it is sent away for a season.'],
    [a('craft_pride') - 0.5, m.has('pottery') ? 'Makers sign their pots, and a cracked one is broken in public.' : 'A maker who trades away a bad tool must replace it with two.'],
    [a('learning') - 0.45, m.has('writing') ? 'A child who can read a full page aloud is given a feast.' : 'Children must recite the names of plants and stars before they are counted as grown.'],
    [a('austerity') - 0.52, 'Finishing a meal while others have nothing is shameful.'], [0.32 - a('austerity'), 'Hosts compete to serve more than their guests can eat.'],
  ]
  return [HOUSEHOLD[descentOf(c.axes)], ...options.filter(([s]) => s > 0).sort((x, y) => y[0] - x[0]).slice(0, 3).map(([, t]) => t)]
}

/** What each axis praises when high and when low. */
const VALUES: Record<CultureAxis, { high: string; low: string; teachHigh: string; teachLow: string }> = {
  collectivism: { high: 'sharing', low: 'self-reliance', teachHigh: 'a person who eats alone has already left the group', teachLow: 'each person answers for their own work and no one else\'s' },
  hierarchy: { high: 'obedience to rank', low: 'equal standing', teachHigh: 'order holds only when each person knows whom to obey', teachLow: 'no one is born with the right to command another' },
  martial: { high: 'courage in a fight', low: 'keeping the peace', teachHigh: 'a people that will not fight will be ruled by one that will', teachLow: 'a quarrel won by force has to be won again every year' },
  openness: { high: 'welcome to strangers', low: 'caution with strangers', teachHigh: 'strangers bring what a people cannot find in itself', teachLow: 'a people that copies its neighbours forgets itself' },
  spirituality: { high: 'devotion', low: 'plain sense', teachHigh: 'what can be seen is the smaller part of the world', teachLow: 'events have causes that can be found by looking' },
  nature_reverence: { high: 'respect for living things', low: 'making use of the land', teachHigh: 'the land owns the people and not the other way round', teachLow: 'land has no worth until someone works it' },
  craft_pride: { high: 'good workmanship', low: 'getting by without fuss', teachHigh: 'work done well is the only thing a person leaves behind', teachLow: 'a thing is good enough when it serves' },
  learning: { high: 'learning', low: 'practical experience', teachHigh: 'a question honestly asked is worth more than an old answer', teachLow: 'hands learn faster than ears' },
  kinship: { high: 'loyalty to family', low: 'fairness to people outside the family', teachHigh: 'duty to kin comes before every other duty', teachLow: 'the same rule must hold for a cousin and a stranger' },
  austerity: { high: 'restraint', low: 'generosity and display', teachHigh: 'wanting less is safer than having more', teachLow: 'food and wealth are worth nothing until they are given away' },
}
export const teaching = (axis: number, up: boolean): string => { const v = VALUES[CULTURE_AXES[axis]!]; return up ? v.teachHigh : v.teachLow }
export const valueName = (axis: number, up: boolean): string => { const v = VALUES[CULTURE_AXES[axis]!]; return up ? v.high : v.low }
/** Axis indices by distance from the middle, strongest first. */
const strongest = (c: Culture): number[] => [...c.axes.keys()].sort((a, b) => Math.abs(c.axes[b]! - 0.45) - Math.abs(c.axes[a]! - 0.45) || a - b)

function morals(c: Culture): string {
  const [a, b, d] = strongest(c) as [number, number, number]
  const praise = (i: number): string => valueName(i, c.axes[i]! > 0.45)
  return `People are judged first by ${praise(a)}, then by ${praise(b)}. ${praise(d).replace(/^./, (x) => x.toUpperCase())} is also expected of adults.`
}
function philosophy(c: Culture, m: Means): string {
  const taught = (c.works ?? []).filter((x) => x.form === 'teaching').sort((a, b) => b.merit - a.merit || a.tick - b.tick)[0]
  if (taught) return `Many follow ${taught.by}, who taught in year ${yearOf(taught.tick)} that ${taught.title}.`
  const i = strongest(c)[0]!
  return `${m.has('philosophy') ? 'Schools debate the claim' : m.has('writing') ? 'Old texts repeat' : 'Elders say'} that ${teaching(i, c.axes[i]! > 0.45)}.`
}

// ───────── celebrations
/** Yearly feasts that follow from how people live. Seasons are the world's tick seasons, so they flip south of the equator. */
function seasonal(c: Culture, m: Means): Celebration[] {
  const at = (local: number): number => (m.land.south ? (local + 2) % 4 : local)
  const l = m.life, out: [number, Celebration][] = []
  if (m.crops.length) out.push([l.farm, { name: 'Harvest Feast', season: at(2), about: `Held when the ${m.crops[0]} is in store.` }])
  if (m.herds.length) out.push([l.herd, { name: 'Herd Count', season: at(0), about: `Families gather to count the young of the ${m.herds[0]} and arrange marriages.` }])
  if (m.fish.length) out.push([l.fish, { name: 'First Catch', season: at(0), about: `The first ${m.fish[0]} of the year is cooked and shared by everyone.` }])
  if (m.game.length) out.push([l.hunt, { name: 'Long Hunt', season: at(2), about: `Bands hunt ${m.game[0]} together before the cold season and share the meat.` }])
  if (m.land.winterC < 1 && m.has('fire')) out.push([0.3, { name: 'Midwinter Fire', season: at(3), about: 'One fire is kept burning through the longest night and every hearth is relit from it.' }])
  if (!out.length) out.push([1, { name: 'Gathering', season: at(1), about: `Scattered families meet while ${m.gathered} are plentiful.` }])
  return out.sort((x, y) => y[0] - x[0]).slice(0, ax(c, 'austerity') > 0.7 ? 1 : 2).map(([, f]) => f)
}

/** Rewrites every description from current means. Returns seasonal feasts that are new since last time. */
export function describe(c: Culture, m: Means): Celebration[] {
  c.style = styleFor(c, m)
  c.architecture = architecture(c, m)
  c.clothing = clothing(c, m)
  c.cuisine = cuisine(c, m)
  c.music = music(c, m)
  c.art = art(c, m)
  c.customs = customs(c, m)
  c.morals = morals(c)
  c.philosophy = philosophy(c, m)
  const before = new Set(c.celebrations.map((f) => f.name))
  const feasts = seasonal(c, m)
  c.celebrations = [...feasts, ...c.celebrations.filter((f) => f.eventId)]
  return feasts.filter((f) => !before.has(f.name))
}
