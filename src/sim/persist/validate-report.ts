export type Report = (group: string, message: string) => void

const PER_GROUP = 8
export const MAX_PROBLEMS = 100
/** Rounding slack for values kept in 32-bit floats. */
const SLACK = 1e-3

export const inUnit = (x: number): boolean => x >= -SLACK && x <= 1 + SLACK
export const isAmount = (x: number): boolean => x >= -SLACK && x < Infinity

/** Collects problems and summarises repeats, so that one widespread fault cannot hide the others. */
export function collector(): { report: Report; result(): string[] } {
  const groups = new Map<string, { shown: string[]; more: number }>()
  return {
    report(group, message) {
      let g = groups.get(group)
      if (!g) groups.set(group, (g = { shown: [], more: 0 }))
      if (g.shown.length < PER_GROUP) g.shown.push(message)
      else g.more++
    },
    result: () => [...groups].flatMap(([name, g]) => (g.more ? [...g.shown, `${g.more} more problems with ${name}.`] : g.shown)).slice(0, MAX_PROBLEMS),
  }
}
