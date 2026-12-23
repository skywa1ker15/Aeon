/** What a technology asks of the place where it is discovered, in words. */
import { RESOURCES, TECH_DEFS } from '../../sim/systems/techdefs.ts'
import type { Resource } from '../../sim/systems/techdefs.ts'

const WORDS: Partial<Record<Resource, string>> = {
  rare_earth: 'rare earths', coast: 'a coast', fresh_water: 'fresh water', wild_crops: 'wild crops', herd_animals: 'animals that can be herded', wild_predators: 'wild hunters that can be tamed', open_country: 'open country',
}
/** These lie at the place itself. Everything else can also arrive through trade. */
const LAND: ReadonlySet<Resource> = new Set(['coast', 'fresh_water', 'wild_crops', 'wild_predators', 'open_country'])
const bit = (r: Resource): number => 1 << RESOURCES.indexOf(r)
const join = (xs: string[], word: string): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs.at(-1)}`)

/** Groups of materials of which a place offers none. `offers` is the mask that discovery itself uses. */
export const lacking = (tech: number, offers: number): Resource[][] => (TECH_DEFS[tech]?.resources ?? []).filter((group) => !group.some((r) => bit(r) & offers))
/** "copper and tin, nearby or through trade". One material of each group is enough. */
export function materials(groups: readonly (readonly Resource[])[]): string {
  const say = (land: boolean): string => join(groups.filter((g) => g.every((r) => LAND.has(r)) === land).map((g) => join(g.map((r) => WORDS[r] ?? r), 'or')), 'and')
  const land = say(true), goods = say(false)
  return [land, goods && `${goods}${goods.includes(' and ') || goods.includes(' or ') ? ',' : ''} nearby or through trade`].filter(Boolean).join(' and ')
}
/** " The place must have ...", or '' when it can be worked out anywhere. */
export function placeNeeds(tech: number): string {
  const groups = TECH_DEFS[tech]?.resources ?? []
  return groups.length ? `The place must have ${materials(groups)}.` : ''
}
