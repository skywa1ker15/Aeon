import { ACTIONS, GOALS, MEMORY_KINDS, N_IMMUNITIES, N_MEMORIES, N_OCCUPATIONS, N_RELATIONS, RELATION_KINDS } from '../constants.ts'
import type { World } from '../types.ts'
import { inUnit, type Report } from './validate-report.ts'

/** Ledger, identity, families, references, bodies. One pass over the living. */
export function checkPeople(w: World, report: Report): void {
  const p = w.people, l = w.ledger
  let living = 0
  const who = (r: number): string => `${p.fullName(r) || 'Unnamed'} (person ${p.id[r]!})`
  const population = new Map<number, number>()
  const soldierOf = new Map<number, number>()
  const infected = new Map<number, number>()
  for (const a of w.armies) for (const id of a.soldiers) soldierOf.set(id, a.id)

  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    living++
    const id = p.id[r]!, sid = p.settlement[r]!, born = p.bornTick[r]!
    population.set(sid, (population.get(sid) ?? 0) + 1)
    if (id === 0 || id >= p.nextId) report('person ids', `${who(r)} has an id that was never issued (next is ${p.nextId}).`)
    else if (p.row(id) !== r) report('person ids', `Two people share the id ${id}: rows ${p.row(id)} and ${r}.`)
    if (born > w.tick) report('birth dates', `${who(r)} is born at tick ${born}, after the present tick ${w.tick}.`)

    const mother = p.mother[r]!, father = p.father[r]!
    if (mother === id || father === id) report('parents', `${who(r)} is their own parent.`)
    if (mother && mother === father) report('parents', `${who(r)} has person ${mother} as both mother and father.`)
    for (const [parent, role, sex] of [[mother, 'mother', 0], [father, 'father', 1]] as const) {
      if (!parent) continue
      if (parent >= p.nextId) { report('parents', `${who(r)} has a ${role}, person ${parent}, who never existed.`); continue }
      const pr = p.row(parent)
      if (pr < 0) continue
      if (p.bornTick[pr]! >= born) report('parents', `${who(r)} is not younger than their ${role} ${who(pr)}.`)
      if (p.sex[pr] !== sex) report('parents', `${who(pr)} is recorded as ${role} of ${who(r)} but has the other sex.`)
    }
    const spouse = p.spouse[r]!
    if (spouse) {
      const sr = p.row(spouse)
      if (spouse === id) report('marriages', `${who(r)} is married to themself.`)
      else if (sr < 0 || p.dead[sr]) report('marriages', `${who(r)} is married to person ${spouse}, who is not alive.`)
      else if (p.spouse[sr] !== id) report('marriages', `${who(r)} is married to ${who(sr)}, who is ${p.spouse[sr] ? `married to person ${p.spouse[sr]!}` : 'unmarried'}.`)
    }

    const s = w.settlements.get(sid)
    if (!s) report('homes', `${who(r)} lives in settlement ${sid}, which does not exist.`)
    else if (s.endedTick >= 0) report('homes', `${who(r)} lives in ${s.name}, which ended at tick ${s.endedTick}.`)
    if (!w.settlements.has(p.birthSettlement[r]!)) report('homes', `${who(r)} was born in settlement ${p.birthSettlement[r]!}, which does not exist.`)
    if (!w.cultures.has(p.culture[r]!)) report('person references', `${who(r)} belongs to culture ${p.culture[r]!}, which does not exist.`)
    if (!w.languages.has(p.language[r]!)) report('person references', `${who(r)} speaks language ${p.language[r]!}, which does not exist.`)
    if (p.religion[r] && !w.religions.has(p.religion[r]!)) report('person references', `${who(r)} follows religion ${p.religion[r]!}, which does not exist.`)
    if (p.ideology[r] && !w.ideologies.has(p.ideology[r]!)) report('person references', `${who(r)} holds ideology ${p.ideology[r]!}, which does not exist.`)
    if (p.infection[r]) infected.set(p.infection[r]!, (infected.get(p.infection[r]!) ?? 0) + 1)
    if (p.infection[r] && !w.diseases.has(p.infection[r]!)) report('person references', `${who(r)} is ill with disease ${p.infection[r]!}, which does not exist.`)
    for (let k = r * N_IMMUNITIES; k < (r + 1) * N_IMMUNITIES; k++) if (p.immune[k] && !w.diseases.has(p.immune[k]!)) report('person references', `${who(r)} is immune to disease ${p.immune[k]!}, which does not exist.`)
    if (p.army[r] !== (soldierOf.get(id) ?? 0)) {
      report('soldiers', p.army[r] ? `${who(r)} serves in army ${p.army[r]!}, which does not list them.` : `${who(r)} is listed as a soldier of army ${soldierOf.get(id)!} but serves in none.`)
    }

    if (p.sex[r]! > 1 || p.occupation[r]! >= N_OCCUPATIONS || p.action[r]! >= ACTIONS.length || p.goal[r]! >= GOALS.length) report('person codes', `${who(r)} has an unknown sex, occupation, action or goal code.`)
    for (let k = r * N_MEMORIES; k < (r + 1) * N_MEMORIES; k++) if (p.memKind[k]! >= MEMORY_KINDS.length) report('person codes', `${who(r)} has a memory of unknown kind ${p.memKind[k]!}.`)
    for (let k = r * N_RELATIONS; k < (r + 1) * N_RELATIONS; k++) {
      if (p.relKind[k]! >= RELATION_KINDS.length) report('person codes', `${who(r)} has a relationship of unknown kind ${p.relKind[k]!}.`)
      if (p.relId[k]! >= p.nextId) report('person references', `${who(r)} knows person ${p.relId[k]!}, who never existed.`)
    }
    const health = p.health[r]!
    if (!inUnit(health)) report('bodies', `${who(r)} is alive with health ${health}; it belongs between 0 and 1.`)
    if (!inUnit(p.stress[r]!) || !inUnit(p.status[r]!)) report('bodies', `${who(r)} has stress ${p.stress[r]!} and status ${p.status[r]!}; both belong between 0 and 1.`)
    if (!Number.isFinite(p.wealth[r]!) || !(p.fame[r]! >= 0 && p.fame[r]! < Infinity)) report('bodies', `${who(r)} has wealth ${p.wealth[r]!} and fame ${p.fame[r]!}.`)
  }

  // Cases are counted once a season. Patients who died later in the same season are still in that count; when their deaths have already been filed away, a tenth is allowed for them.
  const filed = w.history.pendingDead.filter((d) => d.died === w.tick).length
  for (const d of w.diseases) {
    const n = infected.get(d.id) ?? 0
    if (n > d.cases || d.cases - n > Math.max(filed, 10 + d.cases * 0.1)) report('diseases', `${d.name} (disease ${d.id}) is recorded with ${d.cases} cases, but ${n} living people carry it.`)
  }

  const expected = l.founders + l.births + l.created - l.deaths - l.removed
  if (expected !== living) report('ledger', `The population ledger expects ${expected} people (${l.founders} founders + ${l.births} births + ${l.created} created - ${l.deaths} deaths - ${l.removed} removed) but ${living} are alive.`)
  const byCause = l.deathsByCause.reduce((a, b) => a + b, 0)
  if (byCause !== l.deaths) report('ledger', `The ledger counts ${l.deaths} deaths but ${byCause} by cause.`)
  for (const s of w.settlements) {
    const n = s.endedTick < 0 ? population.get(s.id) ?? 0 : 0
    if (s.population !== n) report('populations', `${s.name} (settlement ${s.id}) is recorded with ${s.population} people but has ${n}.`)
    if (s.peakPopulation < s.population) report('populations', `${s.name} (settlement ${s.id}) has more people (${s.population}) than its recorded peak (${s.peakPopulation}).`)
  }
}
