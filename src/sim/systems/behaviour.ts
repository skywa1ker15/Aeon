/**
 * What every living person feels, wants and does this season. No scripts: a settlement is surveyed once, then each
 * resident weighs its shortages against their own body, character, skills, family and goals. The sum of what they do is
 * settlement.labor, which economy turns into goods. A quarter of the people each season (by id) also spend time on
 * their relationships, goals and memories.
 */
import type { SimContext, System } from '../types.ts'
import { mingle } from './behaviour/bonds.ts'
import { feel } from './behaviour/feelings.ts'
import type { Discontent } from './behaviour/feelings.ts'
import { learnFromLife, pursue, reflect } from './behaviour/minds.ts'
import { troubleEvent } from './behaviour/notable.ts'
import { lookAround, survey } from './behaviour/survey.ts'
import type { Outlook, Survey } from './behaviour/survey.ts'
import { chooseAction, grow, settleOccupation, work } from './behaviour/work.ts'

function run(ctx: SimContext): void {
  const q = lookAround(ctx)
  for (const s of ctx.settlements()) {
    s.labor.fill(0)
    const rows = ctx.residents(s.id)
    if (rows.length) season(q, survey(q, s, rows))
  }
}

function season(q: Outlook, v: Survey): void {
  const { ctx } = q
  const { tick } = ctx
  const p = ctx.w.people
  const rng = ctx.rng(`behaviour:${v.s.id}`)
  const sum: Discontent = { hunger: 0, danger: 0 }
  for (let i = 0; i < v.rows.length; i++) {
    const r = v.rows[i]
    const age = (tick - p.bornTick[r]) / 4
    feel(q, v, r, age, sum)
    if (age < v.adultAge) grow(q, v, r, age, rng)
    else {
      settleOccupation(q, v, r, age, rng)
      p.action[r] = chooseAction(q, v, r, age, rng.u32())
      work(q, v, r, age, p.action[r], rng)
    }
    if (age >= 4 && (p.id[r] & 3) === (tick & 3)) {
      learnFromLife(q, r)
      reflect(q, v, r, age, mingle(q, v, r, i, age, rng))
      pursue(q, v, r, age, rng)
    }
  }
  complain(q, v, sum)
}

/** Dissatisfaction becomes reasons to leave, which settlements turns into moves. */
function complain(q: Outlook, v: Survey, sum: Discontent): void {
  const n = v.rows.length
  const hunger = sum.hunger / n, danger = sum.danger / n, crowding = 0.6 * v.crowding + 0.3 * q.density, oppression = v.oppression
  if (hunger + danger + crowding + oppression < 0.05) return
  const all = q.ctx.signals.pushFactors
  let push = all.get(v.s.id)
  if (!push) all.set(v.s.id, push = { hunger: 0, danger: 0, crowding: 0, oppression: 0, eventId: 0 })
  push.hunger += hunger
  push.danger += danger
  push.crowding += crowding
  push.oppression += oppression
  if (hunger > 0.15 || danger > 0.15) push.eventId ||= troubleEvent(q.ctx, v)
}

export const behaviourSystem: System = { name: 'behaviour', run }
