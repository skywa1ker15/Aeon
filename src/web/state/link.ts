import type { Selection, View } from './store.ts'

/** What a shared link points at: `#w=world&s=person:123&v=map&c=4021&t=1200`. Every part is optional. */
export interface Link {
  world?: string
  selection?: Selection
  view?: View
  /** Planet cell to look at from the ground. */
  cell?: number
  /** Tick of a published snapshot to replay. */
  tick?: number
}

const KINDS: readonly Selection['kind'][] = ['person', 'settlement', 'civ', 'species', 'religion', 'language', 'culture', 'war', 'event', 'disease', 'cell', 'ideology']
const VIEWS: readonly View[] = ['observe', 'map', 'peoples', 'history', 'measures', 'god', 'worlds']
const whole = (text: string | null | undefined): number | undefined => (text && /^\d{1,10}$/.test(text) ? Number(text) : undefined)

/** Reads a location hash. Anything malformed is dropped, never guessed. */
export function parseHash(hash: string): Link {
  const q = new URLSearchParams(hash.replace(/^#/, ''))
  const link: Link = {}
  const world = q.get('w')
  // The id becomes part of a file path, so only plain names pass.
  if (world && /^[A-Za-z0-9][\w.-]{0,79}$/.test(world) && !world.includes('..')) link.world = world
  const [kind, id, ...rest] = (q.get('s') ?? '').split(':')
  const known = KINDS.find((k) => k === kind)
  const n = whole(id)
  if (known && n !== undefined && rest.length === 0 && (n > 0 || known === 'cell')) link.selection = { kind: known, id: n }
  const view = VIEWS.find((v) => v === q.get('v'))
  if (view) link.view = view
  const cell = whole(q.get('c'))
  if (cell !== undefined) link.cell = cell
  const tick = whole(q.get('t'))
  if (tick !== undefined) link.tick = tick
  return link
}

/** The inverse of parseHash. The default view is left out; an empty link gives ''. */
export function formatHash(link: Link): string {
  const parts: string[] = []
  if (link.world) parts.push(`w=${encodeURIComponent(link.world)}`)
  if (link.selection) parts.push(`s=${link.selection.kind}:${link.selection.id}`)
  if (link.view && link.view !== 'observe') parts.push(`v=${link.view}`)
  if (link.cell !== undefined) parts.push(`c=${link.cell}`)
  if (link.tick !== undefined) parts.push(`t=${link.tick}`)
  return parts.length ? `#${parts.join('&')}` : ''
}
