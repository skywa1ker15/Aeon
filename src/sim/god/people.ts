/** Owner powers over individual people and the number of people in a place. */
import { FLAG, N_PERSONALITY, N_SKILLS, OCCUPATIONS, PERSONALITY, SKILLS, TICKS_PER_YEAR, TRAITS } from '../constants.ts'
import { immunise } from '../systems/health/care.ts'
import { endSettlement } from '../systems/settlements.ts'
import type { Settlement, World } from '../types.ts'
import { shiftTrait } from './genes.ts'
import { ageOf, number, OWNER, pick, plural, Refusal, rowOf, select, settlementOf, text, words, type Act, type Power } from './power.ts'
import { createOne, createPeople, roomFor, WHO, type Who } from './spawn.ts'

const ADULT = 16
const importanceOf = (n: number): 1 | 2 | 3 | 4 => (n >= 500 ? 4 : n >= 50 ? 3 : n >= 5 ? 2 : 1)

/** Kills a random share of a settlement's residents and ends the settlement if nobody is left. */
export function strike(a: Act, s: Settlement, count: number, key: string): number {
  const rows = a.rng(key).shuffle(a.ctx.residents(s.id)).slice(0, count)
  for (const row of rows) a.ctx.kill(row, 'divine act', { causes: a.causes })
  const left = a.ctx.residents(s.id).length
  s.population = left
  if (left === 0) endSettlement(a.ctx, s, `Everyone in ${s.name} died by ${OWNER}`, a.causes, true)
  return rows.length
}

/** Where a person lives, for event links. */
function home(w: World, row: number): { cell?: number; settlements: number[]; civs: number[] } {
  const s = w.settlements.get(w.people.settlement[row]!)
  return s ? { cell: s.cell, settlements: [s.id], civs: s.civId ? [s.civId] : [] } : { settlements: [], civs: [] }
}
const about = (a: Act, row: number): { people: number[]; cell?: number; settlements: number[]; civs: number[] } => ({ people: [a.w.people.id[row]!], ...home(a.w, row) })

/** Oldest and youngest a person can be without contradicting their living parents and children. */
function ageLimits(w: World, row: number): { min: number; max: number } {
  const p = w.people
  const id = p.id[row]!
  let min = 0, max = 120
  for (const parent of [p.mother[row]!, p.father[row]!]) {
    const r = p.row(parent)
    if (r >= 0) max = Math.min(max, ageOf(w, r) - 13)
  }
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && (p.mother[r] === id || p.father[r] === id)) min = Math.max(min, ageOf(w, r) + 13)
  if (p.spouse[row]! > 0 || p.dueTick[row]! >= 0 || p.army[row]! > 0 || p.flags[row]! & FLAG.leader) min = Math.max(min, ADULT)
  return { min, max: Math.max(0, max) }
}

/** Ends an infection the way a recovery does: the body remembers the disease. */
function cure(w: World, row: number): boolean {
  const p = w.people
  const disease = p.infection[row]!
  if (disease === 0) return false
  p.infection[row] = 0
  p.infectedTick[row] = 0
  const d = w.diseases.get(disease)
  if (d) {
    if (d.immunity > 0) immunise(w, row, disease)
    d.cases = Math.max(0, d.cases - 1)
  }
  return true
}

function heal(w: World, row: number): boolean {
  const p = w.people
  const cured = cure(w, row)
  p.health[row] = 1
  p.stress[row] = Math.min(p.stress[row]!, 0.1)
  return cured
}

export const PEOPLE_POWERS: Power[] = [
  {
    spec: {
      kind: 'create_people', label: 'Create people', group: 'people', description: 'Brings new people into a settlement, either as whole families or as individuals of one kind.',
      params: [pick('settlement', 'Settlement'), number('count', 'How many', 1, 1000, 20, 1, 'people'), select('who', 'Who', WHO)],
    },
    check: (w, p) => roomFor(w, p['count'] as number),
    run(a) {
      const s = settlementOf(a.w, a.params)
      const n = a.num('count'), who = a.text('who') as Who
      const rows = createPeople(a, s, n, who, 'create')
      return {
        title: `${plural(rows.length, 'person', 'people')} appeared in ${s.name}`, importance: importanceOf(rows.length), cell: s.cell, settlements: [s.id], civs: [s.civId],
        people: rows.slice(0, 12).map((r) => a.w.people.id[r]!), data: { created: rows.length, population: s.population },
        result: `Created ${plural(rows.length, 'person', 'people')} (${who}) in ${s.name}, which now has ${plural(s.population, 'resident')}.`,
      }
    },
  },
  {
    spec: {
      kind: 'create_person', label: 'Create one person', group: 'people', description: 'Brings one person into a settlement with the age, sex and name you choose.',
      params: [pick('settlement', 'Settlement'), select('sex', 'Sex', ['female', 'male']), number('age', 'Age', 0, 100, 25, 1, 'years'), text('given', 'Given name', 24, true), text('family', 'Family name', 24, true)],
    },
    check: (w) => roomFor(w, 1),
    run(a) {
      const s = settlementOf(a.w, a.params)
      const row = createOne(a, a.rng('person'), s, { sex: a.text('sex') === 'male' ? 1 : 0, ageYears: a.num('age'), given: a.text('given'), family: a.text('family') })
      a.refresh()
      s.population++
      const name = a.w.people.fullName(row)
      return { title: `${name} appeared in ${s.name}`, result: `Created ${name}, aged ${a.num('age')}, in ${s.name}.`, importance: 1, ...about(a, row) }
    },
  },
  {
    spec: { kind: 'destroy_person', label: 'End a life', group: 'people', description: 'Kills one person at once. Their family remembers it.', params: [pick('person', 'Person')], destructive: true },
    run(a) {
      const row = rowOf(a.w, a.params)
      const link = about(a, row)
      const name = a.w.people.fullName(row), age = ageOf(a.w, row)
      a.ctx.kill(row, 'divine act', { causes: a.causes })
      return { title: `${name} was struck down`, result: `${name} died at the age of ${age}.`, importance: 1, ...link }
    },
  },
  {
    spec: {
      kind: 'destroy_population', label: 'Destroy part of a population', group: 'people', description: 'Kills a random share of everyone living in a settlement; at 100 percent the settlement ends.',
      params: [pick('settlement', 'Settlement'), number('percent', 'Share of residents', 1, 100, 25, 1, '%')], destructive: true,
    },
    run(a) {
      const s = settlementOf(a.w, a.params)
      const before = a.ctx.residents(s.id).length
      if (before === 0) throw new Refusal(`nobody lives in ${s.name}`)
      const dead = strike(a, s, Math.max(1, Math.round((before * a.num('percent')) / 100)), 'destroy')
      return {
        title: `${plural(dead, 'person', 'people')} died in ${s.name}`, result: `Killed ${dead} of the ${plural(before, 'resident')} of ${s.name}.`, importance: importanceOf(dead),
        cell: s.cell, settlements: [s.id], civs: [s.civId], data: { deaths: dead, before },
      }
    },
  },
  {
    spec: {
      kind: 'change_population', label: 'Set a settlement\'s population', group: 'people', description: 'Creates or removes real people until the settlement has the number you choose.',
      params: [pick('settlement', 'Settlement'), number('population', 'New population', 0, 5000, 200, 1, 'people')], destructive: true,
    },
    check(w, p) {
      const s = settlementOf(w, p)
      return roomFor(w, Math.max(0, (p['population'] as number) - s.population))
    },
    run(a) {
      const s = settlementOf(a.w, a.params)
      const before = a.ctx.residents(s.id).length, target = a.num('population')
      if (before === target) throw new Refusal(`${s.name} already has exactly ${plural(target, 'resident')}`)
      if (target > before) createPeople(a, s, target - before, 'families', 'raise')
      else strike(a, s, before - target, 'lower')
      const change = target - before
      return {
        title: `${plural(Math.abs(change), 'person', 'people')} ${change > 0 ? 'appeared' : 'died'} in ${s.name}`,
        result: `${s.name} went from ${before} to ${plural(target, 'resident')}: ${Math.abs(change)} ${change > 0 ? 'created' : 'died'}.`,
        importance: importanceOf(Math.abs(change)), cell: s.cell, settlements: [s.id], civs: [s.civId], data: { before, after: target },
      }
    },
  },
  {
    spec: { kind: 'heal_person', label: 'Heal a person', group: 'people', description: 'Restores one person to full health and ends any infection.', params: [pick('person', 'Person')] },
    run(a) {
      const row = rowOf(a.w, a.params)
      const before = Math.round(a.w.people.health[row]! * 100), cured = heal(a.w, row)
      const name = a.w.people.fullName(row)
      return { title: `${name} was healed`, result: `${name} went from ${before} to 100 percent health${cured ? ' and is free of infection' : ''}.`, importance: 1, ...about(a, row) }
    },
  },
  {
    spec: { kind: 'heal_settlement', label: 'Heal a settlement', group: 'people', description: 'Restores everyone in a settlement to full health and ends their infections.', params: [pick('settlement', 'Settlement')] },
    run(a) {
      const s = settlementOf(a.w, a.params)
      const rows = a.ctx.residents(s.id)
      if (rows.length === 0) throw new Refusal(`nobody lives in ${s.name}`)
      let cured = 0
      for (const row of rows) if (heal(a.w, row)) cured++
      return {
        title: `Everyone in ${s.name} was healed`, result: `Healed ${plural(rows.length, 'person', 'people')} in ${s.name}; ${cured} of them had an infection.`,
        importance: 2, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { healed: rows.length, cured },
      }
    },
  },
  {
    spec: { kind: 'set_age', label: 'Change a person\'s age', group: 'people', description: 'Makes a person younger or older, as far as their living parents and children allow.', params: [pick('person', 'Person'), number('age', 'New age', 0, 110, 25, 1, 'years')] },
    check(w, p) {
      const { min, max } = ageLimits(w, rowOf(w, p))
      const age = p['age'] as number
      return age >= min && age <= max ? null : min > max ? 'this person\'s family leaves no room to change their age' : `this person's family and duties only allow an age from ${min} to ${max}`
    },
    run(a) {
      const p = a.w.people, row = rowOf(a.w, a.params), age = a.num('age')
      const before = ageOf(a.w, row)
      p.bornTick[row] = a.w.tick - age * TICKS_PER_YEAR
      const child = OCCUPATIONS.indexOf('child')
      if (age < 14) p.occupation[row] = child
      else if (p.occupation[row] === child) p.occupation[row] = OCCUPATIONS.indexOf('none')
      const name = p.fullName(row)
      return { title: `${name} is now ${age} years old`, result: `${name} went from ${before} to ${age} years of age.`, importance: 1, ...about(a, row) }
    },
  },
  {
    spec: { kind: 'set_health', label: 'Change a person\'s health', group: 'people', description: 'Sets how healthy a person is; anyone near zero is in danger of dying.', params: [pick('person', 'Person'), number('health', 'Health', 1, 100, 100, 1, '%')] },
    run(a) {
      const p = a.w.people, row = rowOf(a.w, a.params)
      const before = Math.round(p.health[row]! * 100)
      p.health[row] = a.num('health') / 100
      return { title: `The health of ${p.fullName(row)} was changed`, result: `${p.fullName(row)} went from ${before} to ${a.num('health')} percent health.`, importance: 1, ...about(a, row) }
    },
  },
  {
    spec: {
      kind: 'set_personality', label: 'Change a person\'s personality', group: 'people', description: 'Sets one personality trait, where 128 is average; it changes what the person chooses to do.',
      params: [pick('person', 'Person'), select('trait', 'Trait', PERSONALITY), number('value', 'Strength', 0, 255, 200, 1)],
    },
    run(a) {
      const p = a.w.people, row = rowOf(a.w, a.params), trait = a.text('trait')
      const at = row * N_PERSONALITY + (PERSONALITY as readonly string[]).indexOf(trait), before = p.personality[at]!
      p.personality[at] = a.num('value')
      return { title: `The character of ${p.fullName(row)} was changed`, result: `The ${words(trait)} of ${p.fullName(row)} went from ${before} to ${a.num('value')} (average is 128).`, importance: 1, ...about(a, row) }
    },
  },
  {
    spec: {
      kind: 'set_skill', label: 'Change a person\'s skill', group: 'people', description: 'Sets how good a person is at one skill, from 0 (none) to 255 (master).',
      params: [pick('person', 'Person'), select('skill', 'Skill', SKILLS), number('value', 'Level', 0, 255, 200, 1)],
    },
    run(a) {
      const p = a.w.people, row = rowOf(a.w, a.params), skill = a.text('skill')
      const at = row * N_SKILLS + (SKILLS as readonly string[]).indexOf(skill), before = p.skills[at]!
      p.skills[at] = a.num('value')
      return { title: `${p.fullName(row)} was given a new level of ${skill}`, result: `The ${skill} skill of ${p.fullName(row)} went from ${before} to ${a.num('value')}.`, importance: 1, ...about(a, row) }
    },
  },
  {
    spec: { kind: 'set_fame', label: 'Change a person\'s fame', group: 'people', description: 'Sets how well known a person is: 1 is a local name, 10 or more is known across the world.', params: [pick('person', 'Person'), number('fame', 'Fame', 0, 100, 10, 0.5)] },
    run(a) {
      const p = a.w.people, row = rowOf(a.w, a.params)
      const before = Math.round(p.fame[row]! * 10) / 10
      p.fame[row] = a.num('fame')
      return { title: `The fame of ${p.fullName(row)} was changed`, result: `The fame of ${p.fullName(row)} went from ${before} to ${a.num('fame')}.`, importance: 1, ...about(a, row) }
    },
  },
  {
    spec: {
      kind: 'change_genes', label: 'Alter a person\'s genes', group: 'people', description: 'Rewrites the genes behind one inherited trait, so future children can inherit the change.',
      params: [pick('person', 'Person'), select('trait', 'Trait', TRAITS), select('mode', 'Change', ['set to', 'shift by']), number('value', 'Value (average is 128)', -255, 255, 180, 1)],
    },
    check: (_w, p) => (p['mode'] === 'set to' && (p['value'] as number) < 0 ? 'a trait can only be set to a value from 0 to 255' : null),
    run(a) {
      const row = rowOf(a.w, a.params), trait = a.text('trait'), name = a.w.people.fullName(row)
      const { before, after } = shiftTrait(a, [row], trait, a.text('mode') === 'shift by', a.num('value'))
      return {
        title: `The genes of ${name} were altered`, result: `The inherited ${words(trait)} of ${name} went from ${Math.round(before)} to ${Math.round(after)}. Children can inherit it.`,
        importance: 1, ...about(a, row), data: { trait, before: Math.round(before), after: Math.round(after) },
      }
    },
  },
  {
    spec: {
      kind: 'change_genes_settlement', label: 'Alter the genes of a settlement', group: 'people', description: 'Shifts one inherited trait in everyone living in a settlement, so the change passes down the generations.',
      params: [pick('settlement', 'Settlement'), select('trait', 'Trait', TRAITS), number('shift', 'Shift', -128, 128, 30, 1)],
    },
    run(a) {
      const s = settlementOf(a.w, a.params), trait = a.text('trait')
      const rows = a.ctx.residents(s.id)
      if (rows.length === 0) throw new Refusal(`nobody lives in ${s.name}`)
      const { before, after } = shiftTrait(a, rows, trait, true, a.num('shift'))
      return {
        title: `The people of ${s.name} were changed in their genes`, importance: 2, cell: s.cell, settlements: [s.id], civs: [s.civId],
        result: `Average inherited ${words(trait)} in ${s.name} went from ${before.toFixed(1)} to ${after.toFixed(1)} across ${plural(rows.length, 'person', 'people')}.`,
        data: { trait, before: Math.round(before * 10) / 10, after: Math.round(after * 10) / 10 },
      }
    },
  },
]
