/** The parts of the simulation the runner needs, behind one interface so tests can supply a small stand-in. */
import type { AdvanceOptions } from '../sim/engine.ts'
import type { InterventionLine } from '../sim/persist/layout.ts'
import type { CreateWorldOptions } from '../sim/world.ts'
import type { CommandEnvelope, CommandSpec, GodCommand, HistoricalEvent, Intervention, PersonRecord, World } from '../sim/types.ts'

export interface History { events: readonly HistoricalEvent[]; people: readonly PersonRecord[] }
export interface Engine {
  create(o: CreateWorldOptions): World
  encode(w: World): Uint8Array
  /** Throws when the bytes are damaged or from a newer version. */
  decode(bytes: Uint8Array): World
  validate(w: World): string[]
  advance(w: World, ticks: number, o?: AdvanceOptions): number
  commands: readonly CommandSpec[]
  parseEnvelope(w: World, json: string): { ok: true; envelope: CommandEnvelope } | { ok: false; errors: string[] }
  /** Changes the world at once and records the intervention. */
  apply(w: World, command: GodCommand, by: string): Intervention
  /** An independent copy under a new id that remembers its parent. */
  duplicate(w: World, newId: string, newName: string): World
  packBundle(o: { world: World; exportedAt: string; log: readonly InterventionLine[] } & History): Promise<Uint8Array>
  /** Accepts a bundle or a plain world file. Throws when either is damaged. */
  openBundle(bytes: Uint8Array): Promise<{ world: World; problems: string[]; log: readonly InterventionLine[] } & History>
}

/** Loaded on demand: commands such as `status` and `publish` then start without the simulation. */
export async function loadEngine(): Promise<Engine> {
  const [{ createWorld }, engine, codec, { validateWorld }, god, bundle] = await Promise.all([
    import('../sim/world.ts'), import('../sim/engine.ts'), import('../sim/persist/codec.ts'), import('../sim/persist/validate.ts'), import('../sim/god/commands.ts'),
    import('../sim/persist/bundle.ts'),
  ])
  return {
    create: createWorld, encode: codec.encodeWorld, decode: codec.decodeWorld, validate: validateWorld, advance: engine.advance,
    commands: god.COMMANDS, parseEnvelope: god.parseEnvelope,
    apply(w, command, by) {
      const done = god.applyCommand(engine.createContext(w), command, by)
      // Between ticks nobody else removes the people a command killed or recounts the places it filled.
      w.people.sweep()
      engine.recount(w)
      return done
    },
    duplicate: bundle.duplicateWorld, packBundle: bundle.packBundle, openBundle: bundle.openBundle,
  }
}
