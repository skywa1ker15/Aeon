import { getGrid } from '../core/grid.ts'
import { PeopleStore } from '../core/people.ts'
import { EventQueue } from '../core/queue.ts'
import { EntityTable } from '../core/table.ts'
import { crc32 } from './checksum.ts'
import { SaveError } from './error.ts'
import { fitPeople } from './migrate.ts'

/**
 * Structural binary container for plain data, typed arrays and the engine's own containers.
 *
 *   0  magic, 4 ASCII characters
 *   4  u32 CRC-32 of every byte from offset 8 to the end
 *   8  u32 container version
 *  12  u32 header length in bytes
 *  16  u32 total file length
 *  20  u32 zero
 *  24  header: JSON, UTF-8
 *   …  typed-array segments, little-endian, each aligned to 8 bytes
 *
 * What JSON cannot hold is written as { "$": [tag, ...] }:
 *   [dtype, at, length]  typed array; `at` counts 8-byte units from the first segment
 *   ["list", dtype, at, length]  long plain array of numbers, stored as a segment for speed
 *   ["num", text]        NaN, Infinity, -Infinity and -0
 *   ["undef"]            undefined inside an array (undefined properties are dropped)
 *   ["ref", n]           the n-th object of the walk again: objects shared by two owners stay shared
 *   ["raw", object]      a plain object that itself has a "$" property
 *   ["grid", level]      planet grid, rebuilt from its level
 *   ["table" | "queue" | "people", dump]
 */
export const CONTAINER_VERSION = 1
const PREAMBLE = 24
const MAX_GRID_LEVEL = 8
/** Plain number arrays of at least this length go into segments: printing and parsing digits is the slow part. */
const LONG_LIST = 24
const DTYPES = {
  Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array,
} as const
type Dtype = keyof typeof DTYPES

/** Stands in for a grid, which is a pure function of its level. */
export class GridRef {
  readonly level: number
  constructor(level: number) { this.level = level }
}

const align8 = (n: number): number => (n + 7) & ~7
const tag = (...parts: unknown[]): { $: unknown[] } => ({ $: parts })
const pathText = (path: readonly (string | number)[]): string =>
  path.map((k, i) => (typeof k === 'number' ? `[${k}]` : i === 0 ? k : `.${k}`)).join('') || 'the root'
/** The numbers of a long list as a typed array, or null when something else is among them. */
function packed(v: readonly unknown[]): Int32Array | Float64Array | null {
  if (v.length < LONG_LIST) return null
  let whole = true
  for (let i = 0; i < v.length; i++) {
    const x = v[i]
    if (typeof x !== 'number') return null
    if (whole && !Object.is(x | 0, x)) whole = false
  }
  return whole ? Int32Array.from(v as number[]) : Float64Array.from(v as number[])
}
const requireLittleEndian = (): void => {
  if (new Uint8Array(Uint32Array.of(1).buffer)[0] !== 1) throw new SaveError('AEON files need a little-endian processor.')
}

/** Objects are copied only where something inside must be written as a tag, so most state is walked without allocation. */
export function encodeContainer(magic: string, root: unknown): Uint8Array {
  requireLittleEndian()
  const segments: { at: number; view: ArrayBufferView }[] = []
  const seen = new Map<object, number>()
  const path: (string | number)[] = []
  let units = 0

  const fail = (what: string, key: string | number | null): never => {
    throw new SaveError(`Cannot save ${pathText(key === null ? path : [...path, key])}: ${what} is not plain data.`)
  }
  const value = (v: unknown, key: string | number | null): unknown => {
    switch (typeof v) {
      case 'string': case 'boolean': case 'undefined': return v
      case 'number': return Number.isFinite(v) && !Object.is(v, -0) ? v : tag('num', Object.is(v, -0) ? '-0' : String(v))
      case 'object': break
      default: return fail(`a ${typeof v}`, key)
    }
    if (v === null) return v
    const known = seen.get(v)
    if (known !== undefined) return tag('ref', known)
    seen.set(v, seen.size)
    if (key !== null) path.push(key)
    const out = object(v)
    if (key !== null) path.pop()
    return out
  }
  const object = (v: object): unknown => {
    if (Array.isArray(v)) return list(v)
    if (ArrayBuffer.isView(v)) return segment(v)
    if (v instanceof EntityTable) return tag('table', value(v.dump(), null))
    if (v instanceof EventQueue) return tag('queue', value(v.dump(), null))
    if (v instanceof PeopleStore) return tag('people', value(v.dump(), null))
    if (v instanceof GridRef) return tag('grid', v.level)
    const proto: unknown = Object.getPrototypeOf(v)
    if (proto !== Object.prototype && proto !== null) fail(`a ${v.constructor?.name || 'class instance'}`, null)
    return fields(v as Record<string, unknown>)
  }
  const list = (v: unknown[]): unknown => {
    const numbers = packed(v)
    if (numbers) return tag('list', ...segment(numbers).$)
    let out = v
    for (let i = 0; i < v.length; i++) {
      const x = v[i]
      const y = x === undefined ? tag('undef') : value(x, i)
      if (y === x) continue
      if (out === v) out = v.slice()
      out[i] = y
    }
    return out
  }
  const fields = (v: Record<string, unknown>): unknown => {
    let out = v
    for (const k of Object.keys(v)) {
      const x = v[k]
      const y = value(x, k)
      if (y === x) continue
      if (out === v) out = { ...v }
      out[k] = y
    }
    return Object.hasOwn(v, '$') ? tag('raw', out) : out
  }
  const segment = (view: ArrayBufferView): { $: unknown[] } => {
    const dtype = (view as Uint8Array)[Symbol.toStringTag] as string
    if (!Object.hasOwn(DTYPES, dtype)) fail(`a ${dtype}`, null)
    const at = units
    segments.push({ at, view })
    units += align8(view.byteLength) / 8
    return tag(dtype, at, (view as Uint8Array).length)
  }

  const header = new TextEncoder().encode(JSON.stringify(value(root, null)))
  const base = align8(PREAMBLE + header.length)
  const bytes = new Uint8Array(base + units * 8)
  for (let i = 0; i < 4; i++) bytes[i] = magic.charCodeAt(i)
  const head = new Uint32Array(bytes.buffer, 0, PREAMBLE / 4)
  head[2] = CONTAINER_VERSION
  head[3] = header.length
  head[4] = bytes.length
  bytes.set(header, PREAMBLE)
  for (const { at, view } of segments) bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), base + at * 8)
  head[1] = crc32(bytes.subarray(8))
  return bytes
}

export const hasMagic = (bytes: Uint8Array, magic: string): boolean =>
  bytes.length >= 4 && [0, 1, 2, 3].every((i) => bytes[i] === magic.charCodeAt(i))

/** Checks magic, version, length and checksum, then rebuilds the value. `what` names the file in messages. */
export function decodeContainer(magic: string, input: Uint8Array, what: string): unknown {
  requireLittleEndian()
  if (!hasMagic(input, magic)) throw new SaveError(`This is not ${what}: it does not start with "${magic}".`)
  if (input.length < PREAMBLE) throw new SaveError(`The file is cut off after ${input.length} bytes.`)
  // Node hands out buffers at any offset inside a pool; words need alignment.
  const bytes = input.byteOffset % 8 === 0 ? input : new Uint8Array(input)
  const [, crc, version, headerLength, total] = new Uint32Array(bytes.buffer, bytes.byteOffset, PREAMBLE / 4) as unknown as [number, number, number, number, number]
  if (version > CONTAINER_VERSION) throw new SaveError(`This file uses container version ${version}, but this engine reads versions up to ${CONTAINER_VERSION}. Update AEON to open it.`)
  if (bytes.length !== total) {
    throw new SaveError(bytes.length < total ? `The file is cut off: ${bytes.length} of ${total} bytes are present.` : `The file is damaged: it has ${bytes.length} bytes instead of ${total}.`)
  }
  if (crc32(bytes.subarray(8)) !== crc) throw new SaveError('The file is damaged: its checksum does not match its contents.')
  try {
    const header: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(PREAMBLE, PREAMBLE + headerLength)))
    return revive(header, bytes.subarray(align8(PREAMBLE + headerLength)))
  } catch (e) {
    if (e instanceof SaveError) throw e
    throw new SaveError(`The file has a valid checksum but its contents cannot be read: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** Mirror of the encoder's walk. It must number objects in the same order, because "ref" counts them. */
function revive(header: unknown, data: Uint8Array): unknown {
  const objects: unknown[] = []
  const keep = <T>(v: T): T => { objects.push(v); return v }
  const value = (v: unknown): unknown => {
    if (typeof v !== 'object' || v === null) return v
    if (Array.isArray(v)) {
      objects.push(v)
      for (let i = 0; i < v.length; i++) { const x: unknown = v[i]; if (typeof x === 'object' && x !== null) v[i] = value(x) }
      return v
    }
    const parts = (v as { $?: unknown[] }).$
    return parts === undefined ? fields(v as Record<string, unknown>) : tagged(parts)
  }
  const fields = (v: Record<string, unknown>): unknown => {
    objects.push(v)
    for (const k in v) { const x = v[k]; if (typeof x === 'object' && x !== null) v[k] = value(x) }
    return v
  }
  /** The container takes its number before its contents take theirs. */
  const container = <D>(dump: unknown, load: (d: D) => unknown): unknown => {
    const slot = objects.length
    objects.push(undefined)
    return (objects[slot] = load(value(dump) as D))
  }
  const tagged = ([kind, a, b, c]: unknown[]): unknown => {
    switch (kind) {
      case 'list': {
        const numbers = segment(a as Dtype, b as number, c as number), list: number[] = []
        for (let i = 0; i < numbers.length; i++) list.push(numbers[i]!)
        return keep(list)
      }
      case 'num': return Number(a)
      case 'undef': return undefined
      case 'raw': return fields(a as Record<string, unknown>)
      case 'table': return container(a, (d: ReturnType<EntityTable<{ id: number }>['dump']>) => EntityTable.load(d))
      case 'queue': return container(a, (d: ReturnType<EventQueue['dump']>) => EventQueue.load(d))
      case 'people': return container(a, (d: ReturnType<PeopleStore['dump']>) => PeopleStore.load(fitPeople(d)))
      case 'ref': {
        const target = objects[a as number]
        if (target === undefined) throw new SaveError(`The file refers to object ${String(a)}, which has not been read yet.`)
        return target
      }
      case 'grid': {
        if (!Number.isInteger(a) || (a as number) < 0 || (a as number) > MAX_GRID_LEVEL) throw new SaveError(`The file asks for an impossible planet grid (level ${String(a)}).`)
        return keep(getGrid(a as number))
      }
      // A copy: the world must own memory it can change, and must not keep the whole file alive.
      default: return keep(segment(kind as Dtype, a as number, b as number).slice())
    }
  }
  /** A view into the file. */
  const segment = (dtype: Dtype, at: number, length: number): InstanceType<(typeof DTYPES)[Dtype]> => {
    if (!Object.hasOwn(DTYPES, dtype)) throw new SaveError(`The file contains an unknown kind of data, "${String(dtype)}".`)
    const Ctor = DTYPES[dtype]
    if (!(at >= 0 && length >= 0 && at * 8 + length * Ctor.BYTES_PER_ELEMENT <= data.length)) throw new SaveError(`A ${dtype} of ${length} values lies outside the file.`)
    return new Ctor(data.buffer as ArrayBuffer, data.byteOffset + at * 8, length)
  }
  return value(header)
}
