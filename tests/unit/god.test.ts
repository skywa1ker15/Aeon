import { describe, expect, test } from 'vitest'
import { applyCommand, COMMANDS, namesIn, parseEnvelope, RUNNER_COMMANDS, validateCommand } from '../../src/sim/god/commands.ts'
import { godSystem } from '../../src/sim/god/system.ts'
import { createContext } from '../../src/sim/engine.ts'
import { GENOME_BYTES, N_TRAITS, TRAITS, type EventType } from '../../src/sim/constants.ts'
import { climateDrivers, environmentSystem } from '../../src/sim/systems/environment.ts'
import { fillDefaults } from '../../src/sim/persist/migrate.ts'
import type { InterventionLine } from '../../src/sim/persist/layout.ts'
import { loggedActs } from '../../src/web/panels/god/ownerLog.ts'
import { hasTech } from '../../src/sim/systems/technology.ts'
import { checkPeople } from '../../src/sim/persist/validate-people.ts'
import type { CommandSpec, GodCommand, HistoricalEvent, Intervention, ParamSpec, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

type Values = GodCommand['params']
const act = (w: World, kind: string, params: Values): Intervention => applyCommand(createContext(w), { kind, params: { ...defaults(w, spec(kind)), ...params } }, 'owner')
const spec = (kind: string): CommandSpec => COMMANDS.find((c) => c.kind === kind)!
const living = (w: World): number => { let n = 0; for (let r = 0; r < w.people.count; r++) if (!w.people.dead[r]) n++; return n }
const ledger = (w: World): number => w.ledger.founders + w.ledger.births + w.ledger.created - w.ledger.deaths - w.ledger.removed
const eventOf = (w: World, i: Intervention) => w.history.pending.find((e) => e.id === i.eventId)!
const problems = (w: World): string[] => { const out: string[] = []; checkPeople(w, (_kind, text) => { out.push(text) }); return out }
/** Everything that matters about a world, for comparing before and after. */
const fingerprint = (w: World): string => JSON.stringify([w.ledger, w.people.dump().columns, w.settlements.all(), w.civs.all(), [...w.planet.elevation], [...w.planet.water], w.rules, w.config, w.history, w.climate], (_k, v: unknown) => (ArrayBuffer.isView(v) ? Array.from(v as Uint8Array) : v))

/** What the form would send when only the pickers are filled in. */
function defaults(w: World, s: CommandSpec): Values {
  const land = freeLand(w)
  const value = (p: ParamSpec): number | string | boolean => {
    if (p.type === 'person') return w.people.id[w.people.count - 1]!
    if (p.type === 'settlement') return 1
    if (p.type === 'cell') return land
    if (p.type === 'species') return 1
    if (p.type === 'civ' || p.type === 'disease') return 0
    if (p.type === 'text') return p.default || 'Oru'
    return 'default' in p ? p.default : 0
  }
  return Object.fromEntries(s.params.filter((p) => !('optional' in p && p.optional)).map((p) => [p.name, value(p)]))
}
const freeLand = (w: World): number => w.planet.water.findIndex((x, c) => x === 0 && c > 200 && w.planet.settlementAt[c] === 0 && w.planet.grid.lat[c]! > 0.3)

describe('the list of commands', () => {
  test('has plain labels, and every form is valid as it opens when the world has what it needs', () => {
    expect(new Set(COMMANDS.map((c) => c.kind)).size).toBe(COMMANDS.length)
    for (const c of COMMANDS) {
      expect(c.kind).toMatch(/^[a-z0-9_]+$/)
      expect(c.label).toMatch(/^[A-Z]/)
      expect(c.description, c.kind).toMatch(/^[A-Z].*\.$/)
      expect(new Set(c.params.map((p) => p.name)).size).toBe(c.params.length)
    }
    expect([...RUNNER_COMMANDS].sort()).toEqual(['advance_years', 'archive_world', 'create_world', 'delete_snapshot', 'duplicate_world', 'rename_world', 'restore_snapshot', 'save_snapshot', 'set_active_world'])
    const w = bareWorld()
    for (const c of COMMANDS) {
      const params = defaults(w, c)
      if (c.params.some((p) => p.type === 'civ' && !p.optional) || c.params.some((p) => p.type === 'disease')) {
        expect(validateCommand(w, { kind: c.kind, params }).ok, c.kind).toBe(false) // this world has no civs or diseases yet
        continue
      }
      const v = validateCommand(w, { kind: c.kind, params })
      const expected = { remove_deposit: 'no copper', reset_rules: 'nothing has been changed', remove_technology: 'not practised', transfer_territory: 'already independent' }[c.kind]
      if (expected) expect(!v.ok && v.error, c.kind).toContain(expected)
      else expect(v.ok ? '' : v.error, c.kind).toBe('')
    }
  })
})

describe('validation', () => {
  test('rejects malformed, out of range and dangling input', () => {
    const w = bareWorld()
    const why = (kind: unknown, params: unknown, extra: object = {}): string => { const v = validateCommand(w, { kind, params, ...extra }); return v.ok ? 'accepted' : v.error }
    expect(validateCommand(w, null).ok).toBe(false)
    expect(validateCommand(w, [1]).ok).toBe(false)
    expect(why('no_such_command', {})).toContain('Unknown command')
    expect(why('constructor', {})).toContain('Unknown command')
    expect(why('destroy_person', { person: 1 }, { admin: true })).toContain('Unknown command field')
    expect(why('destroy_person', {})).toContain('missing')
    expect(why('destroy_person', { person: 999_999 })).toContain('does not exist')
    expect(why('destroy_person', { person: 0 })).toContain('must be chosen')
    expect(why('destroy_person', { person: 1.5 })).toContain('whole number')
    expect(why('destroy_person', { person: '1' })).toContain('whole number')
    expect(why('destroy_person', { person: 1, extra: 1 })).toContain('unknown parameter')
    expect(why('destroy_population', { settlement: 1, percent: NaN })).toContain('finite')
    expect(why('destroy_population', { settlement: 1, percent: 101 })).toContain('between 1 and 100')
    expect(why('destroy_population', { settlement: 1, percent: 2.5 })).toContain('steps of 1')
    expect(why('create_people', { settlement: 1, count: 5, who: 'giants' })).toContain('listed options')
    expect(why('create_people', { settlement: 1, count: 1000, who: 'toString' })).toContain('listed options')
    expect(why('trigger_flood', { cell: -1, severity: 50 })).toContain('must be a cell')
    expect(why('trigger_flood', { cell: w.planet.grid.count, severity: 50 })).toContain('must be a cell')
    expect(why('rename_world', { world: 'test', name: 'x'.repeat(61) })).toContain('longer than 60')
    expect(why('rename_world', { world: 'test', name: 'a\u0000b' })).toContain('control')
    expect(why('rename_world', { world: 'test', name: 'a\u202Eb' })).toContain('control')
    expect(why('rename_world', { world: '../../etc/passwd', name: 'x' })).toContain('may only use')
    // A snapshot is looked up in a list, so the labels that the runner writes itself must do.
    for (const label of ['Before "Destroy part of a population"', 'Before returning to year 1,200', 'Harvest (earlier timeline)']) expect(why('restore_snapshot', { snapshot: label }), label).toBe('accepted')
    expect(why('delete_snapshot', { snapshot: 'a\u0007b' })).toContain('control')
    w.config.maxPopulation = 130
    expect(why('create_people', { settlement: 1, count: 50, who: 'adults' })).toContain('population limit')
  })

  test('submissions are bounded, bound to a world and safe against prototype tricks', () => {
    const w = bareWorld()
    const heal = { kind: 'heal_settlement', params: { settlement: 1 } }
    const send = (x: object): ReturnType<typeof parseEnvelope> => parseEnvelope(w, JSON.stringify({ v: 1, worldId: 'test', commands: [heal], note: '', ...x }))
    const errors = (r: ReturnType<typeof parseEnvelope>): string => (r.ok ? 'accepted' : r.errors.join(' | '))
    const good = send({ note: ' for the sick ' })
    expect(good.ok && good.envelope).toEqual({ v: 1, worldId: 'test', commands: [heal], note: 'for the sick' })
    expect(errors(send({ v: 2 }))).toContain('"v" must be 1')
    expect(errors(send({ worldId: 'other' }))).toContain('not for this world')
    expect(errors(send({ commands: [] }))).toContain('at least one')
    expect(errors(send({ commands: new Array(51).fill(heal) }))).toContain('At most 50')
    expect(errors(send({ commands: [heal, { kind: 'heal_settlement', params: { settlement: 77 } }] }))).toContain('Command 2')
    expect(errors(parseEnvelope(w, '{'))).toContain('not valid JSON')
    expect(errors(parseEnvelope(w, `{"v":1,"note":"${'é'.repeat(33_000)}"}`))).toContain('64 KB')
    for (const json of [
      '{"v":1,"worldId":"test","note":"","commands":[{"kind":"heal_settlement","params":{"settlement":1,"__proto__":{"polluted":1}}}]}',
      '{"v":1,"worldId":"test","note":"","__proto__":{"polluted":1},"commands":[{"kind":"heal_settlement","params":{"settlement":1}}]}',
      '{"v":1,"worldId":"test","note":"","commands":[{"kind":"__proto__","params":{}}]}',
    ]) expect(parseEnvelope(w, json).ok).toBe(false)
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })

  test('only the first command of a list must fit the present; the others are judged in their turn', () => {
    const w = bareWorld()
    for (const settlement of [1, 2]) act(w, 'create_civilization', { settlement, name: `Land ${settlement}` })
    act(w, 'start_war', { attacker: 1, defender: 2 })
    const between = (kind: string): GodCommand => ({ kind, params: { ...defaults(w, spec(kind)), first: 1, second: 2 } }), peace = between('make_peace'), pact = between('form_alliance')
    const send = (...commands: unknown[]): string => { const r = parseEnvelope(w, JSON.stringify({ v: 1, worldId: 'test', commands })); return r.ok ? `accepted ${r.envelope.commands.length}` : r.errors.join(' | ') }
    expect(send(pact, peace)).toContain('Command 1: Form an alliance: ')
    expect(send(peace, pact)).toBe('accepted 2')
    expect([act(w, 'make_peace', peace.params).ok, act(w, 'form_alliance', pact.params).ok]).toEqual([true, true])
    // The guide's example: the value is the same today, but not after the return.
    act(w, 'set_rainfall', { value: 0.9 })
    const rain = { kind: 'set_rainfall', params: { value: 0.9 } }
    expect(send({ kind: 'restore_snapshot', params: { snapshot: '1200' } }, rain)).toBe('accepted 2')
    expect(act(w, 'set_rainfall', { value: 0.9 })).toMatchObject({ ok: false, command: rain })
    // Form, ranges and ids are checked for every command.
    expect(send(peace, { kind: 'set_rainfall', params: { value: 90 } })).toContain('Command 2')
    expect(send(peace, { kind: 'destroy_person', params: { person: 99_999 } })).toContain('Command 2')
  })

  test('a name that travels with an id keeps a command from hitting somebody else', () => {
    const w = bareWorld(), copy = bareWorld()
    const twin = (x: World): number => act(x, 'create_person', x === copy ? { given: 'Kausu', family: 'Nau' } : { given: 'Naiku', family: 'Oro' }).ok ? x.people.id[x.people.count - 1]! : 0
    const id = twin(copy)
    expect(twin(w)).toBe(id)
    const command = { kind: 'destroy_person', params: { person: id } }
    const named: GodCommand = { ...command, names: namesIn(copy, spec('destroy_person').params, command) }
    expect(named.names).toEqual({ person: 'Kausu Nau' })
    const sent = parseEnvelope(w, JSON.stringify({ v: 1, worldId: 'test', commands: [named] }))
    expect(!sent.ok && sent.errors[0]).toMatch(/person \d+, which is Naiku Oro in this world and not Kausu Nau/)
    // Also when its turn comes, for example after a return to a snapshot.
    expect(applyCommand(createContext(w), named, 'owner').ok).toBe(false)
    expect(w.people.isAlive(id)).toBe(true)
    expect(validateCommand(copy, named)).toEqual({ ok: true, command: named })
    expect(validateCommand(copy, { ...named, names: { person: 'Kausu Nau', cell: 'x' } }).ok).toBe(false)
    expect(applyCommand(createContext(copy), named, 'owner')).toMatchObject({ ok: true, command: named })
  })
})

describe('applying commands', () => {
  test('refuses runner commands and invalid ones without touching the world', () => {
    const w = bareWorld()
    const before = fingerprint(w)
    const later = applyCommand(createContext(w), { kind: 'advance_years', params: { years: 5 } }, 'owner')
    const wrong = applyCommand(createContext(w), { kind: 'destroy_person', params: { person: 4040 } }, 'owner')
    expect([later.ok, wrong.ok, later.eventId, wrong.eventId]).toEqual([false, false, 0, 0])
    expect(later.result).toContain('runner')
    expect(fingerprint(w)).toBe(before)
    expect(w.interventions.map((i) => i.id)).toEqual([1, 2])
  })

  test('a failure half-way puts everything back', () => {
    const w = bareWorld()
    const before = fingerprint(w), store = w.people
    // The food is already gone and the land stripped when the drought fails to start.
    w.hazards.create = () => { throw new Error('the sky is stuck') }
    const failed = act(w, 'trigger_famine', { severity: 100 })
    expect(failed).toMatchObject({ ok: false, eventId: 0, id: 1 })
    expect(failed.result).toContain('the sky is stuck')
    expect(fingerprint(w)).toBe(before)
    expect(w.people).toBe(store)
    expect(w.people.row(5)).toBe(4)
    expect(act(w, 'heal_settlement', {}).ok).toBe(true)
  })

  test('population changes use real people and keep the ledger balanced', () => {
    const w = bareWorld()
    const people = living(w), s = w.settlements.must(1)
    const created = act(w, 'create_people', { count: 40, who: 'families' })
    expect(created.result).toContain('Created 40 people')
    const p = w.people, born = Array.from({ length: 40 }, (_, i) => people + i)
    const children = born.filter((r) => p.row(p.mother[r]!) >= 0)
    expect(children.length).toBeGreaterThan(5)
    for (const r of children) expect(p.bornTick[p.row(p.mother[r]!)]!).toBeLessThan(p.bornTick[r]!)
    expect(living(w)).toBe(people + 40)
    expect(s.population).toBe(100)
    expect(act(w, 'destroy_population', { percent: 30 }).ok).toBe(true)
    expect(s.population).toBe(70)
    expect(act(w, 'change_population', { population: 150 }).ok).toBe(true)
    expect(s.population).toBe(150)
    expect(act(w, 'change_population', { population: 25 }).ok).toBe(true)
    expect(s.population).toBe(25)
    expect(ledger(w)).toBe(living(w))
    expect(w.ledger.created).toBe(40 + 80)
    expect(w.history.pendingDead).toHaveLength(w.ledger.deaths)
    // A civ counts its people at once, not only when time moves on.
    act(w, 'create_civilization', { settlement: 1, name: 'Oruland' })
    act(w, 'transfer_territory', { settlement: 2, civ: 1 })
    expect(act(w, 'change_population', { population: 90 }).ok).toBe(true)
    expect(w.civs.must(1).population).toBe(90 + w.settlements.must(2).population)
    w.people.sweep()
    expect(problems(w)).toEqual([])
  })

  test('a person can be changed in body, mind and genes, within what family ties allow', () => {
    const w = bareWorld()
    const p = w.people
    const mother = Array.from({ length: 60 }, (_, r) => r).find((r) => p.sex[r] === 0 && p.children[r]! > 0)!
    const refused = act(w, 'set_age', { person: p.id[mother]!, age: 3 })
    expect(refused.ok).toBe(false)
    expect(refused.result).toContain('only allow an age')
    const child = Array.from({ length: 60 }, (_, r) => r).find((r) => p.mother[r] === p.id[mother])!
    expect(act(w, 'set_age', { person: p.id[child]!, age: 1 }).ok).toBe(true)
    expect(p.ageYears(child, w.tick)).toBe(1)
    act(w, 'set_health', { person: p.id[mother]!, health: 5 })
    expect(p.health[mother]).toBeCloseTo(0.05)
    act(w, 'heal_person', { person: p.id[mother]! })
    expect(p.health[mother]).toBe(1)
    act(w, 'set_personality', { person: p.id[mother]!, trait: 'ambition', value: 250 })
    expect(p.person(mother, 5)).toBe(250)
    act(w, 'set_fame', { person: p.id[mother]!, fame: 12.5 })
    expect(p.fame[mother]).toBe(12.5)
    // Genes: the body follows the genome, and little else changes with it.
    const height = TRAITS.indexOf('height'), eyes = TRAITS.indexOf('eye_color')
    const genome = p.genome.slice(0, GENOME_BYTES), traits = p.traits.slice(0, N_TRAITS)
    expect(act(w, 'change_genes', { person: 1, trait: 'height', mode: 'shift by', value: 40 }).ok).toBe(true)
    expect(p.genome.slice(0, GENOME_BYTES)).not.toEqual(genome)
    expect(Math.abs(p.traits[height]! - traits[height]! - 40)).toBeLessThanOrEqual(2)
    const others = Array.from(traits, (x, k) => (k === height ? 0 : Math.abs(x - p.traits[k]!)))
    expect(others.reduce((x, y) => x + y, 0) / others.length).toBeLessThan(8)
    act(w, 'change_genes', { person: 1, trait: 'eye_color', mode: 'set to', value: 30 })
    const blue = p.traits[eyes]!
    act(w, 'change_genes', { person: 1, trait: 'eye_color', mode: 'set to', value: 200 })
    expect(p.traits[eyes]! - blue).toBeGreaterThan(60)
  })

  test('a death by the owner is the cause of what follows and leaves a widow', () => {
    const w = bareWorld()
    const p = w.people
    const victim = Array.from({ length: 60 }, (_, r) => r).find((r) => p.spouse[r]! > 0)!
    const id = p.id[victim]!, spouse = p.row(p.spouse[victim]!)
    const done = act(w, 'destroy_person', { person: id })
    const death = w.history.pending.find((e) => e.type === 'death' && e.people[0] === id)!
    expect(eventOf(w, done).type).toBe('intervention')
    expect(eventOf(w, done).cause).toContain('owner')
    expect(eventOf(w, done).data).toMatchObject({ imposedBy: 'owner', command: 'destroy_person', interventionId: done.id })
    expect(death.causes).toContain(done.eventId)
    expect(p.spouse[spouse]).toBe(0)
    expect(p.isAlive(id)).toBe(false)
  })

  test('civilizations rise, fight, make peace and fall, each step linked to the command', () => {
    const w = bareWorld()
    expect(act(w, 'create_civilization', { settlement: 1, name: 'Oruland', kind: 'kingdom' }).ok).toBe(true)
    expect(act(w, 'create_civilization', { settlement: 2, name: 'Tevaland' }).ok).toBe(true)
    const [a, b] = [w.civs.must(1), w.civs.must(2)]
    expect([a.name, a.government.kind, w.settlements.must(1).civId]).toEqual(['Oruland', 'monarchy', 1])
    const heir = w.people.id[Array.from({ length: 60 }, (_, r) => r).find((r) => w.people.ageYears(r, w.tick) > 20 && w.people.id[r] !== a.leaderId)!]!
    expect(act(w, 'appoint_leader', { civ: 1, person: heir }).ok).toBe(true)
    expect(a.leaderId).toBe(heir)
    expect(act(w, 'appoint_leader', { civ: 2, person: heir }).result).toContain('does not live in')
    const war = act(w, 'start_war', { attacker: 1, defender: 2 })
    expect(war.ok, war.result).toBe(true)
    expect(w.history.pending.find((e) => e.type === 'war_declared')!.causes).toContain(war.eventId)
    expect(act(w, 'start_war', { attacker: 1, defender: 1 }).ok).toBe(false)
    expect(act(w, 'make_peace', { first: 1, second: 2 }).ok).toBe(true)
    expect(w.wars.all().every((x) => x.endTick >= 0)).toBe(true)
    expect(act(w, 'transfer_territory', { settlement: 2, civ: 1 }).ok).toBe(true)
    expect([w.settlements.must(2).civId, b.endedTick]).toEqual([1, w.tick])
    expect(act(w, 'destroy_civilization', { civ: 1, mode: 'kill everyone' }).ok).toBe(true)
    expect([living(w), ledger(w), a.endedTick]).toEqual([0, 0, w.tick])
  })

  test('a disease and a technique arrive as chosen and can be taken away again', () => {
    const w = bareWorld()
    const plague = act(w, 'create_disease', { settlement: 1, name: 'red fever', transmission: 'water', lethality: 40, cases: 7 })
    expect(plague.ok, plague.result).toBe(true)
    const d = w.diseases.all()[0]!
    expect(d).toMatchObject({ name: 'red fever', transmission: 'water', lethality: 0.4 })
    const sick = (): number => w.people.infection.subarray(0, w.people.count).filter((x) => x === d.id).length
    expect(sick()).toBe(7)
    expect(act(w, 'eradicate_disease', { disease: d.id }).ok).toBe(true)
    expect(sick()).toBe(0)
    const s = w.settlements.must(1)
    expect(act(w, 'grant_technology', { technology: 'bronze' }).ok).toBe(true)
    expect([hasTech(s, 'bronze'), hasTech(s, 'copper_working'), hasTech(w.settlements.must(2), 'bronze')]).toEqual([true, true, false])
    expect(act(w, 'remove_technology', { technology: 'bronze', scope: 'the whole world' }).ok).toBe(true)
    expect(hasTech(s, 'bronze')).toBe(false)
    expect(act(w, 'grant_technology', { technology: 'wheel' }).result).toContain('practises the wheel')
    expect(act(w, 'remove_technology', { technology: 'wheel' }).result).toContain('lost the wheel')
  })
})

describe('land, climate and rules', () => {
  test('people whose ground goes under water move to dry land, rivers reach the water and mountains stand high', () => {
    const w = bareWorld()
    const s = w.settlements.must(1), home = s.cell
    const lake = act(w, 'create_lake', { cell: home, radius: 100, depth: 80 })
    expect(lake.ok, lake.result).toBe(true)
    expect(w.planet.water[home]).toBe(3)
    for (const x of w.settlements) if (x.endedTick < 0) {
      expect(w.planet.water[x.cell]).toBe(0)
      expect(w.planet.settlementAt[x.cell]).toBe(x.id)
    }
    expect(s.cell).not.toBe(home)
    expect(w.history.pending.some((e) => e.type === 'migration' && e.settlements.includes(1))).toBe(true)
    expect(ledger(w)).toBe(living(w))
    const cell = freeLand(w)
    const river = act(w, 'carve_river', { cell, flow: 50 })
    expect(river.ok, river.result).toBe(true)
    expect(w.planet.river[cell]).toBeGreaterThanOrEqual(50)
    let c = cell, steps = 0
    while (w.planet.water[c] === 0 && w.planet.downstream[c]! >= 0 && steps++ < 500) { c = w.planet.downstream[c]!; if (w.planet.water[c] === 0) expect(w.planet.river[c]).toBeGreaterThanOrEqual(50) }
    expect(w.planet.water[c]).toBeGreaterThan(0)
    const high = w.planet.elevation[cell]!
    expect(act(w, 'create_mountains', { cell, height: 4000 }).ok).toBe(true)
    expect(w.planet.elevation[cell]! - high).toBe(4000)
  })

  test('changed weather lowers the normals of a region and ends on time', () => {
    const w = bareWorld()
    const cell = freeLand(w), rain = w.planet.precip.slice(), temp = w.planet.tempMean.slice()
    const done = act(w, 'change_weather', { cell, radius: 300, rain: 40, warmer: 3, years: 5 })
    expect(done.ok, done.result).toBe(true)
    expect(w.planet.precip[cell]).toBe(Math.round(rain[cell]! * 0.4))
    expect(w.planet.tempMean[cell]).toBe(temp[cell]! + 300)
    // A drought that comes of it is traced back to the owner.
    w.tick += 19
    const ctx = createContext(w)
    const drought = ctx.emit({ type: 'drought', importance: 2, title: 'Drought', description: '', cause: 'Rain stayed away', cell })
    godSystem.run!(ctx)
    expect(w.history.pending.find((e) => e.id === drought)!.causes).toEqual([done.eventId])
    expect(eventOf(w, done).consequences).toContain('Drought')
    expect(w.planet.precip[cell]).not.toBe(rain[cell])
    w.tick += 1
    godSystem.run!(createContext(w))
    expect(w.planet.precip).toEqual(rain)
    expect(w.planet.tempMean).toEqual(temp)
    expect(w.history.pending.at(-1)!.causes).toEqual([done.eventId])
  })

  test('rule changes are recorded and can be taken back', () => {
    const w = bareWorld()
    const first = act(w, 'set_gravity', { value: 5 })
    act(w, 'set_rate', { rate: 'fertility', value: 2 })
    act(w, 'set_population_limit', { value: 4000 })
    expect(w.rules.gravity).toBe(5)
    expect(w.config.rates.fertility).toBe(2)
    expect(w.config.maxPopulation).toBe(4000)
    expect(w.rules.overrides[0]).toEqual({ rule: 'gravity', from: 9.81, to: 5, tick: w.tick, interventionId: first.id, version: 2 })
    expect(act(w, 'set_gravity', { value: 5 }).ok).toBe(false)
    expect(w.rules.version).toBe(4)
    // One command, one version, whatever it touches.
    const reset = act(w, 'reset_rules', {})
    expect(reset.ok).toBe(true)
    expect([w.rules.gravity, w.config.rates.fertility]).toEqual([9.81, 1])
    expect([w.rules.version, eventOf(w, reset).data['rulesVersion'], w.rules.overrides.at(-1)!.version, w.rules.overrides.at(-2)!.version]).toEqual([5, 5, 5, 5])
    // Worlds saved before changes were numbered get the same numbers.
    const numbers = w.rules.overrides.map((o) => o.version)
    for (const o of w.rules.overrides) delete o.version
    w.rules.version = 1
    fillDefaults(w)
    expect([w.rules.version, w.rules.overrides.map((o) => o.version)]).toEqual([5, numbers])
  })

  test('what a changed rule makes more likely goes back to the command that set it, and only that', () => {
    const w = bareWorld()
    const dry = act(w, 'set_rainfall', { value: 0.3 }), quakes = act(w, 'set_geological_activity', { value: 3 }), calm = act(w, 'set_rate', { rate: 'conflict', value: 0.5 })
    w.tick++
    const ctx = createContext(w), happen = (type: EventType, causes: number[] = []): HistoricalEvent => { const id = ctx.emit({ type, importance: 2, title: `${type} ${causes.length}`, description: '', cause: 'It came about', causes }); return w.history.pending.find((e) => e.id === id)! }
    const drought = happen('drought'), flood = happen('flood'), eruption = happen('eruption'), raid = happen('raid')
    const hunger = happen('famine'), after = happen('famine', [drought.id]), siege = happen('siege'), besieged = happen('famine', [siege.id])
    godSystem.run!(ctx)
    expect([drought, flood, eruption, raid, hunger, after, besieged].map((e) => e.causes)).toEqual([[dry.eventId], [], [quakes.eventId], [], [dry.eventId], [drought.id], [siege.id]])
    expect(eventOf(w, dry).consequences).toEqual(['drought 0', 'famine 0'])
    expect(eventOf(w, calm).consequences).toEqual([])
    // Nothing is laid at the owner's door once the rule is back where it was.
    act(w, 'set_rainfall', { value: 1 })
    w.tick++
    const later = createContext(w), id = later.emit({ type: 'drought', importance: 2, title: 'A dry year', description: '', cause: 'It came about' })
    godSystem.run!(later)
    expect(w.history.pending.find((e) => e.id === id)!.causes).toEqual([])
  })

  test('warming by a CO2 level or sensitivity that the owner set is never called natural', () => {
    const w = bareWorld()
    const warming = (): number => climateDrivers(w, 1).reduce((sum, d) => sum + d.warming, 0)
    const gas = act(w, 'set_co2', { ppm: 2000 }), natural = (): boolean => climateDrivers(w, 1).some((d) => d.cause.includes('natural CO2'))
    expect(climateDrivers(w, 1)[0]).toMatchObject({ causes: [gas.eventId] })
    expect(climateDrivers(w, 1)[0]!.cause).toContain('The owner set CO2 to 2000 ppm, which still adds 1720 ppm')
    expect(natural()).toBe(false)
    // The share fades with the excess itself, and the warming it brings names the command.
    for (let i = 0; i < 100; i++) { w.tick++; environmentSystem.run!(createContext(w)) }
    expect(w.climate.dynamics!.imposed!).toBeLessThanOrEqual(1720 * Math.pow(1 - 0.25 / 110, 100) + 1e-6)
    expect(w.climate.dynamics!.imposed!).toBeGreaterThan(w.climate.co2 - 300)
    expect(natural()).toBe(false)
    const shifts = w.history.pending.filter((e) => e.type === 'climate_shift' && e.data['stage'] !== undefined)
    expect(shifts.length).toBeGreaterThan(0)
    for (const e of shifts) expect([e.causes.includes(gas.eventId), e.cause]).toEqual([true, expect.stringContaining('The owner set CO2') as string])
    const before = warming(), more = act(w, 'set_climate_sensitivity', { value: 6 })
    expect(climateDrivers(w, 1).find((d) => d.cause.includes('climate sensitivity to 6'))).toMatchObject({ causes: [more.eventId] })
    expect(warming() - before).toBeCloseTo(3 * Math.log2(w.climate.co2 / 280), 4)
    // Taking CO2 out of the air is an act as well.
    act(w, 'set_co2', { ppm: 150 })
    expect(climateDrivers(w, -1).find((d) => d.cause.includes('takes away'))).toMatchObject({ causes: [w.interventions.at(-1)!.eventId] })
  })
})

describe('the record on the website', () => {
  const line = (w: World, i: number, at: string, note = ''): InterventionLine => { const x = w.interventions[i]!; return { at, tick: x.tick, by: x.by, kind: x.command.kind, params: x.command.params, ok: x.ok, result: x.result, note } }
  test('keeps what a return to a snapshot undid, marks it, and links only to events that are left', () => {
    const w = bareWorld()
    act(w, 'set_gravity', { value: 5 })
    act(w, 'heal_settlement', {})
    const lines = [line(w, 0, '2026-01-01', 'why not'), line(w, 1, '2026-01-02'), { ...line(w, 1, '2026-01-03'), kind: 'save_snapshot', result: 'Saved "x"' }]
    // The world went back to a moment after the first act, the second was repeated, and a third is too new to judge.
    const back = w.interventions[1]!
    lines.push({ ...line(w, 1, '2026-01-04'), kind: 'restore_snapshot', params: { snapshot: 'x' }, result: 'Returned' }, line(w, 1, '2026-01-05'), { ...line(w, 1, '2026-01-09'), result: 'Healed later' })
    w.interventions.splice(1, 1, { ...back, id: 2, command: { kind: 'restore_snapshot', params: { snapshot: 'x' } }, result: 'Returned', eventId: 77 }, { ...back, id: 3 })
    const acts = loggedActs(w, lines, '2026-01-06')
    expect(acts.map((x) => [x.at.slice(-2), x.command.kind, x.undone, x.eventId > 0])).toEqual([
      ['09', 'heal_settlement', false, false], ['05', 'heal_settlement', false, true], ['04', 'restore_snapshot', false, true], ['03', 'save_snapshot', false, false], ['02', 'heal_settlement', true, false], ['01', 'set_gravity', false, true],
    ])
    expect(acts.at(-1)!.note).toBe('why not')
    // A world from a file remembers acts that this log never saw.
    expect(loggedActs(w, lines.slice(4), '2026-01-06').map((x) => x.command.kind)).toEqual(['heal_settlement', 'heal_settlement', 'restore_snapshot', 'set_gravity'])
  })
})
