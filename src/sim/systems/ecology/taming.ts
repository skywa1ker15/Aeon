/** Wild kinds that people bring under their care. The craft belongs to technology; which animal it is depends on what lives nearby. */
import { N_SKILLS, SKILLS, TECH_INDEX } from '../../constants.ts'
import { bitHas } from '../../core/bitset.ts'
import { rateToChance } from '../../core/dmath.ts'
import type { Settlement, SimContext, Species } from '../../types.ts'
import { count, describeRegion, herd } from './words.ts'

/** Fewest animals in the region for people to keep catching young ones. */
const ENOUGH = 10
/** Yearly chance per place that its herders take in a further kind, once keeping animals is a known craft and the kind is easy to handle. */
const FURTHER = 0.002
const CRAFTS = [
  { tech: TECH_INDEX.dog_taming, suits: (x: Species) => x.guild === 'predator', skill: SKILLS.indexOf('hunting') },
  { tech: TECH_INDEX.animal_husbandry, suits: (x: Species) => x.guild !== 'predator', skill: SKILLS.indexOf('herding') },
] as const

/** 0..1: calm animals that breed quickly bear a life among people. */
const ease = (x: Species): number => (1 - x.aggression) * (1 - x.aggression) * Math.min(1, x.growth / 0.25)

/** Once a year per settlement. Whoever learns to keep animals starts with the easiest kind around; other kinds follow over centuries. */
export function domesticate(ctx: SimContext): void {
  const { w, tick } = ctx
  const wild = w.species.filter((x) => x.domesticable && x.domesticatedTick < 0 && x.extinctTick < 0)
  if (wild.length === 0) return
  for (const craft of CRAFTS) {
    const kinds = wild.filter(craft.suits)
    if (kinds.length === 0) continue
    const kept = w.species.find((x) => x.domesticatedTick >= 0 && craft.suits(x)) !== undefined
    for (const s of ctx.settlements()) {
      if ((s.id + tick) % 4 !== 0 || s.population === 0 || !bitHas(s.known, craft.tech)) continue
      const region = w.planet.region[s.cell]!
      const best = kinds.filter((x) => x.domesticatedTick < 0 && x.pop[region]! > ENOUGH).sort((a, b) => ease(b) - ease(a) || a.id - b.id)[0]
      if (!best || (kept && !ctx.rng(`ecology:tame:${s.id}:${craft.tech}`).chance(rateToChance(FURTHER * ease(best), 1)))) continue
      record(ctx, s, best, craft.tech, craft.skill, !kept)
      break
    }
  }
}

function record(ctx: SimContext, s: Settlement, x: Species, tech: number, skill: number, first: boolean): void {
  const { w } = ctx, p = w.people
  x.domesticatedTick = ctx.tick
  const find = w.tech.log.findLast((e) => e.tech === tech && e.settlementId === s.id && e.personId > 0)
  // The person who worked it out, or else the one who knows these animals best.
  let row = find && ctx.tick - find.tick <= 8 ? p.row(find.personId) : -1
  if (row < 0 || p.dead[row]) row = ctx.residents(s.id).reduce((a, r) => (p.ageYears(r, ctx.tick) >= 15 && (a < 0 || p.skills[r * N_SKILLS + skill]! > p.skills[a * N_SKILLS + skill]!) ? r : a), -1)
  const place = s.mobile ? `the ${s.name} band` : s.name, name = row >= 0 ? p.fullName(row) : 'Someone'
  const animals = herd(x.name), land = w.planet.regions[w.planet.region[s.cell]!]!, dogs = x.guild === 'predator'
  ctx.emit({
    type: 'domestication', importance: first ? 3 : 2, title: `${name} of ${place} tamed ${animals}`,
    description: `${name} raised young ${animals} from ${describeRegion(w, land)} among people, and their offspring stayed. ${dogs ? 'They hunt, warn and guard beside the people who feed them.' : 'It is the beginning of herds that belong to someone.'}`,
    cause: `${place.charAt(0).toUpperCase()}${place.slice(1)} knew how to ${dogs ? 'raise animals beside the fire' : 'keep and breed animals'}, and about ${count(x.pop[land.index]!)} ${animals} lived wild in the country around it`,
    causes: [find?.eventId ?? w.tech.first[tech]?.eventId ?? 0], cell: s.cell, people: row >= 0 ? [p.id[row]!] : [], settlements: [s.id], civs: [s.civId],
    consequences: [dogs ? `${animals} live beside people from now on` : `The ${animals} kept by people no longer depend on the wild ones`], data: { species: x.id, animals: Math.round(x.pop[land.index]!) },
  })
  if (row >= 0) p.fame[row] = p.fame[row]! + (first ? 3 : 1)
}
