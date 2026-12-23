/** A future happening. `kind` selects the handler that a system registers. */
export interface ScheduledEvent {
  tick: number
  /** Lower runs first inside a tick. Default 100. */
  priority: number
  seq: number
  kind: string
  payload: Record<string, unknown>
}

/** Binary heap ordered by (tick, priority, seq): strict chronological processing. */
export class EventQueue {
  private heap: ScheduledEvent[] = []
  private seq = 0

  get size(): number { return this.heap.length }
  push(tick: number, kind: string, payload: Record<string, unknown> = {}, priority = 100): void {
    const h = this.heap
    h.push({ tick, priority, seq: this.seq++, kind, payload })
    let i = h.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (before(h[p]!, h[i]!)) break
      swap(h, i, p)
      i = p
    }
  }
  peek(): ScheduledEvent | undefined { return this.heap[0] }
  /** Removes and returns the next event due at or before `tick`. */
  popDue(tick: number): ScheduledEvent | undefined {
    const h = this.heap
    const top = h[0]
    if (!top || top.tick > tick) return undefined
    const last = h.pop()!
    if (h.length > 0) {
      h[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < h.length && before(h[l]!, h[m]!)) m = l
        if (r < h.length && before(h[r]!, h[m]!)) m = r
        if (m === i) break
        swap(h, i, m)
        i = m
      }
    }
    return top
  }
  /** Drops events that match, for example when their target no longer exists. */
  cancel(fn: (e: ScheduledEvent) => boolean): number {
    const keep = this.heap.filter((e) => !fn(e))
    const removed = this.heap.length - keep.length
    if (removed > 0) this.heap = keep.sort((a, b) => (before(a, b) ? -1 : 1))
    return removed
  }
  dump(): { seq: number; items: ScheduledEvent[] } {
    return { seq: this.seq, items: [...this.heap].sort((a, b) => (before(a, b) ? -1 : 1)) }
  }
  static load(data: { seq: number; items: ScheduledEvent[] }): EventQueue {
    const q = new EventQueue()
    q.seq = data.seq
    q.heap = [...data.items]
    return q
  }
}
const before = (a: ScheduledEvent, b: ScheduledEvent): boolean =>
  a.tick !== b.tick ? a.tick < b.tick : a.priority !== b.priority ? a.priority < b.priority : a.seq < b.seq
const swap = (h: ScheduledEvent[], i: number, j: number): void => {
  const t = h[i]!
  h[i] = h[j]!
  h[j] = t
}
