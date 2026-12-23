/** Forms for commands that act on whole worlds, files or time. The runner carries them out; the engine only checks them. */
import { number, select, text, toggle, type Power } from './power.ts'

const WORLD = text('world', 'World id', 64)
const SNAPSHOT = text('snapshot', 'Snapshot name', 128)

/** Grid levels of the planet sizes on offer. A seed grows another planet at another size. */
export const PLANET_SIZES: Readonly<Record<string, number>> = { full: 6, medium: 5, small: 4 }

export const WORLD_POWERS: Power[] = [
  {
    spec: { kind: 'advance_years', label: 'Advance time', group: 'time', description: 'Lets the world live on for a number of years right away.', params: [number('years', 'Years', 1, 1000, 25, 1, 'years')], runner: true },
    check: (w, p) => ((p['years'] as number) <= w.config.maxYearsPerRun ? null : `one run may advance at most ${w.config.maxYearsPerRun} years`),
  },
  { spec: { kind: 'save_snapshot', label: 'Save a snapshot', group: 'time', description: 'Keeps the world as it is now under a name, until you delete it.', params: [text('label', 'Name', 60)], runner: true } },
  { spec: { kind: 'restore_snapshot', label: 'Go back to a snapshot', group: 'time', description: 'Replaces the present with a saved moment; the years since then are undone.', params: [SNAPSHOT], runner: true, destructive: true } },
  { spec: { kind: 'delete_snapshot', label: 'Delete a snapshot', group: 'time', description: 'Removes a saved moment for good.', params: [SNAPSHOT], runner: true, destructive: true } },
  {
    spec: {
      kind: 'create_world', label: 'Create a world', group: 'worlds', description: 'Generates a new planet with its first people from a seed; the same seed gives the same world only at the same size.',
      params: [text('name', 'Name', 60), text('seed', 'Seed (empty = random)', 80, true), select('size', 'Planet size', Object.keys(PLANET_SIZES)), toggle('activate', 'Make it the active world', false)], runner: true,
    },
  },
  { spec: { kind: 'duplicate_world', label: 'Duplicate a world', group: 'worlds', description: 'Copies a world as it is now, so that both can go their own way.', params: [WORLD, text('name', 'Name of the copy', 60)], runner: true } },
  { spec: { kind: 'set_active_world', label: 'Choose the active world', group: 'worlds', description: 'Makes a world the one that visitors see and that time advances for.', params: [WORLD], runner: true } },
  { spec: { kind: 'archive_world', label: 'Archive a world', group: 'worlds', description: 'Freezes a world so that it no longer advances, or brings an archived world back.', params: [WORLD, toggle('archived', 'Archived', true)], runner: true } },
  { spec: { kind: 'rename_world', label: 'Rename a world', group: 'worlds', description: 'Gives a world a new name; its id and history stay the same.', params: [WORLD, text('name', 'New name', 60)], runner: true } },
]
