/**
 * Ordered entity container. Ids start at 1, are unique inside a table and are
 * never reused; 0 always means "none". Iteration follows insertion order, which
 * keeps the simulation deterministic. Entities that end stay in the table with
 * `endedTick >= 0` when history needs them (civilizations, settlements, wars,
 * religions ...) until the chronicle forgets the least important old ones, so an
 * id from the past may no longer resolve; short-lived ones (caravans, armies)
 * may be removed.
 */
export class EntityTable<T extends { id: number }> {
  nextId = 1
  private items: T[] = []
  private index = new Map<number, T>()
  /** Id of each item. While nothing was removed, item k has id k + 1 and is found without the index. */
  private ids: number[] = []

  /** Creates an entity with the next id. */
  create(build: (id: number) => T): T {
    const item = build(this.nextId++)
    this.items.push(item)
    this.ids.push(item.id)
    this.index.set(item.id, item)
    return item
  }
  get(id: number): T | undefined { return id > 0 && id <= this.ids.length && this.ids[id - 1] === id ? this.items[id - 1] : this.index.get(id) }
  /** Like get, but throws: use when a missing entity is a bug. */
  must(id: number): T {
    const item = this.get(id)
    if (!item) throw new Error(`EntityTable: no entity ${id}`)
    return item
  }
  has(id: number): boolean { return this.index.has(id) }
  remove(id: number): void {
    if (!this.index.delete(id)) return
    this.items = this.items.filter((x) => x.id !== id)
    this.ids = this.ids.filter((x) => x !== id)
  }
  get size(): number { return this.items.length }
  /** Live array: do not mutate. Safe to iterate while creating (new items are visited). */
  all(): readonly T[] { return this.items }
  filter(fn: (x: T) => boolean): T[] { return this.items.filter(fn) }
  find(fn: (x: T) => boolean): T | undefined { return this.items.find(fn) }
  [Symbol.iterator](): Iterator<T> { return this.items[Symbol.iterator]() }

  /** Used by the persistence codec. */
  dump(): { nextId: number; items: T[] } { return { nextId: this.nextId, items: this.items } }
  static load<T extends { id: number }>(data: { nextId: number; items: T[] }): EntityTable<T> {
    const t = new EntityTable<T>()
    t.nextId = data.nextId
    t.items = data.items
    t.ids = data.items.map((x) => x.id)
    for (const x of data.items) t.index.set(x.id, x)
    return t
  }
}
