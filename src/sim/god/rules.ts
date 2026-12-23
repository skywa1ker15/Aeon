/** Owner powers over the constants of the world and over how fast and how far it runs. */
import type { PhysicalRules, SimConfig, World } from '../types.ts'
import { livingCount, number, Refusal, select, type Act, type Outcome, type Power } from './power.ts'

type RuleName = Exclude<keyof PhysicalRules, 'version' | 'overrides'>
type RateName = keyof SimConfig['rates']

/** Logs a change of a rule or setting. Systems compare the first `from` with the present value to know how far a rule has moved. One command makes one new version, however many rules it touches. */
function record(a: Act, rule: string, from: number, to: number): void {
  const { rules } = a.w
  if (rules.overrides.at(-1)?.interventionId !== a.interventionId) rules.version++
  rules.overrides.push({ rule, from, to, tick: a.w.tick, interventionId: a.interventionId, version: rules.version })
}
const tidy = (x: number): string => String(Math.round(x * 1000) / 1000)

interface Dial { kind: string; rule: RuleName; label: string; group: 'climate' | 'rules'; description: string; min: number; max: number; default: number; step: number; unit?: string; name: string; effect: string }
const DIALS: Dial[] = [
  { kind: 'set_temperature_offset', rule: 'temperatureOffset', label: 'Shift the global temperature', group: 'climate', description: 'Warms or cools the whole planet by a fixed amount on top of every other influence.', min: -15, max: 15, default: 1, step: 0.1, unit: 'C', name: 'Temperature offset', effect: 'Climate, crops and wildlife will follow' },
  { kind: 'set_rainfall', rule: 'rainfall', label: 'Change global rainfall', group: 'climate', description: 'Multiplies rain everywhere; 1 is the amount this world began with.', min: 0.1, max: 3, default: 1.1, step: 0.05, unit: 'x', name: 'Rainfall', effect: 'Rivers, soils and harvests will follow' },
  { kind: 'set_sunlight', rule: 'solarConstant', label: 'Change the sunlight', group: 'climate', description: 'Sets how bright the sun is compared with ours; one percent is worth about one degree.', min: 0.7, max: 1.3, default: 1.01, step: 0.005, unit: 'x', name: 'Sunlight', effect: 'The planet will warm or cool accordingly' },
  { kind: 'set_climate_sensitivity', rule: 'climateSensitivity', label: 'Change climate sensitivity', group: 'climate', description: 'Sets how much the planet warms each time carbon dioxide doubles.', min: 0, max: 10, default: 4, step: 0.1, unit: 'C per doubling', name: 'Climate sensitivity', effect: 'The same emissions now have a different effect' },
  { kind: 'set_gravity', rule: 'gravity', label: 'Change gravity', group: 'rules', description: 'Sets the pull of the planet, which affects bodies, building, flight and accidents.', min: 1, max: 30, default: 8, step: 0.01, unit: 'm/s2', name: 'Gravity', effect: 'Bodies and buildings feel it from now on' },
  { kind: 'set_axial_tilt', rule: 'axialTilt', label: 'Change the axial tilt', group: 'rules', description: 'Sets how far the planet leans; more tilt means harsher seasons.', min: 0, max: 80, default: 30, step: 0.5, unit: 'degrees', name: 'Axial tilt', effect: 'Summers and winters change from now on' },
  { kind: 'set_photosynthesis', rule: 'photosynthesis', label: 'Change photosynthesis', group: 'rules', description: 'Multiplies how well plants grow in the same light, water and soil.', min: 0, max: 3, default: 1.2, step: 0.05, unit: 'x', name: 'Photosynthesis', effect: 'Plants, grazers and harvests will follow' },
  { kind: 'set_geological_activity', rule: 'geologicalActivity', label: 'Change geological activity', group: 'rules', description: 'Multiplies how often volcanoes erupt and the ground shakes.', min: 0, max: 10, default: 1.5, step: 0.1, unit: 'x', name: 'Geological activity', effect: 'Eruptions and earthquakes become more or less frequent' },
]

const dialPower = (d: Dial): Power => ({
  spec: { kind: d.kind, label: d.label, group: d.group, description: d.description, params: [number('value', d.name, d.min, d.max, d.default, d.step, d.unit)] },
  check: (w, p) => (w.rules[d.rule] === p['value'] ? 'it already has that value' : null),
  run(a): Outcome {
    const from = a.w.rules[d.rule], to = a.num('value')
    a.w.rules[d.rule] = to
    record(a, d.rule, from, to)
    const unit = d.unit === 'x' ? ' times normal' : ` ${d.unit!}`
    return { title: `${d.name} went from ${tidy(from)} to ${tidy(to)}${unit}`, result: `${d.name} changed from ${tidy(from)} to ${tidy(to)}${unit}. ${d.effect}.`, importance: 4, data: { rule: d.rule, from, to, rulesVersion: a.w.rules.version } }
  },
})

const RATES: Record<RateName, string> = {
  discovery: 'Discoveries', mutation: 'Genetic mutations', fertility: 'Births', mortality: 'Deaths', hazards: 'Natural disasters', disease: 'Diseases', conflict: 'Conflicts',
  migration: 'Migration', culturalDrift: 'Cultural drift', ecology: 'Growth of wildlife and plants',
}
const RATE_NAMES = Object.keys(RATES) as RateName[]

interface Setting { kind: string; key: 'yearsPerCycle' | 'maxPopulation'; label: string; description: string; name: string; min: number; max: number; default: number; step: number; unit: string; check(w: World, value: number): string | null }
const SETTINGS: Setting[] = [
  {
    kind: 'set_years_per_cycle', key: 'yearsPerCycle', label: 'Change the pace of time', description: 'Sets how many years pass in each scheduled run of the shared world.', name: 'Years per run', min: 1, max: 400, default: 50, step: 1, unit: 'years',
    check: (w, v) => (v <= w.config.maxYearsPerRun ? null : `one run may advance at most ${w.config.maxYearsPerRun} years`),
  },
  {
    kind: 'set_population_limit', key: 'maxPopulation', label: 'Change the population limit', description: 'Sets the number of people near which crowding slows births, so that the world stays fast enough to run.', name: 'Population limit', min: 200, max: 20000, default: 10000, step: 100, unit: 'people',
    check: () => null,
  },
]
const settingPower = (s: Setting): Power => ({
  spec: { kind: s.kind, label: s.label, group: 'rules', description: s.description, params: [number('value', s.name, s.min, s.max, s.default, s.step, s.unit)] },
  check: (w, p) => (w.config[s.key] === p['value'] ? 'it already has that value' : s.check(w, p['value'] as number)),
  run(a): Outcome {
    const from = a.w.config[s.key], to = a.num('value')
    a.w.config[s.key] = to
    record(a, s.key, from, to)
    const now = s.key === 'maxPopulation' ? ` ${livingCount(a.w)} people are alive now.` : ''
    return { title: `${s.name} went from ${from} to ${to}`, result: `${s.name} changed from ${from} to ${to}.${now}`, importance: 2, data: { rule: s.key, from, to, rulesVersion: a.w.rules.version } }
  },
})

export const RULE_POWERS: Power[] = [
  ...DIALS.map(dialPower),
  {
    spec: {
      kind: 'set_rate', label: 'Change how often things happen', group: 'rules', description: 'Multiplies one kind of happening everywhere; 1 is normal and 0 stops it.',
      params: [select('rate', 'What', RATE_NAMES), number('value', 'Multiplier', 0, 10, 1.5, 0.05, 'x')],
    },
    check: (w, p) => (w.config.rates[p['rate'] as RateName] === p['value'] ? 'it already has that value' : null),
    run(a) {
      const rate = a.text('rate') as RateName, from = a.w.config.rates[rate], to = a.num('value')
      a.w.config.rates[rate] = to
      record(a, `rates.${rate}`, from, to)
      return { title: `${RATES[rate]} now happen at ${tidy(to)} times the normal rate`, result: `${RATES[rate]}: the rate went from ${tidy(from)} to ${tidy(to)} times normal.`, importance: 3, data: { rule: `rates.${rate}`, from, to, rulesVersion: a.w.rules.version } }
    },
  },
  ...SETTINGS.map(settingPower),
  {
    spec: { kind: 'reset_rules', label: 'Restore the original rules', group: 'rules', description: 'Puts every physical rule and rate back to the value it had before the owner first changed it.', params: [] },
    check: (w) => (moved(w).length === 0 ? 'nothing has been changed' : null),
    run(a) {
      const changes = moved(a.w)
      if (changes.length === 0) throw new Refusal('nothing has been changed')
      for (const { rule, now, original } of changes) {
        if (rule.startsWith('rates.')) a.w.config.rates[rule.slice(6) as RateName] = original
        else a.w.rules[rule as RuleName] = original
        record(a, rule, now, original)
      }
      return { title: 'The original rules of the world were restored', result: `Restored ${changes.map((c) => `${c.rule} to ${tidy(c.original)}`).join(', ')}.`, importance: 4, data: { rulesVersion: a.w.rules.version } }
    },
  },
]

/** Rules and rates that differ from the value before their first change. */
export function moved(w: World): { rule: string; now: number; original: number }[] {
  const first = new Map<string, number>()
  for (const o of w.rules.overrides) if (!first.has(o.rule)) first.set(o.rule, o.from)
  const out: { rule: string; now: number; original: number }[] = []
  for (const [rule, original] of first) {
    const now = rule.startsWith('rates.') ? w.config.rates[rule.slice(6) as RateName] : w.rules[rule as RuleName] as number | undefined
    if (now !== undefined && now !== original) out.push({ rule, now, original })
  }
  return out
}
