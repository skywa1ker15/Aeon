import { gunzip } from '../../sim/persist/compress.ts'
import { errorText } from './blocks.ts'

/** Reads published files from `./data/`, next to the page. */
export class MissingFile extends Error {}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
export const isGzip = (bytes: Uint8Array): boolean => bytes[0] === 0x1f && bytes[1] === 0x8b

export interface FetchOptions {
  /** Cache-busting tag: the manifest sequence, or a content hash. */
  version: string | number
  json?: boolean
  onProgress?: (received: number) => void
}

async function attempt(url: URL, o: FetchOptions): Promise<Uint8Array> {
  // Naming the type keeps development servers from answering a missing file with the start page.
  const res = await fetch(url, { headers: { Accept: o.json ? 'application/json' : 'application/octet-stream' } })
  if (res.status === 404) throw new MissingFile(`${url.pathname} does not exist`)
  if (!res.ok) throw new Error(`The server answered ${res.status} for ${url.pathname}`)
  if (!res.body || !o.onProgress) return new Uint8Array(await res.arrayBuffer())
  const parts: Uint8Array[] = []
  let size = 0
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
    o.onProgress(size)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const p of parts) { all.set(p, at); at += p.length }
  return all
}

/** Downloads one file with two retries. Throws MissingFile for a 404 and a readable error otherwise. */
export async function fetchBytes(path: string, o: FetchOptions): Promise<Uint8Array> {
  const url = new URL(`data/${path}`, document.baseURI)
  url.searchParams.set('v', String(o.version))
  for (let tries = 0; ; tries++) {
    try {
      const bytes = await attempt(url, o)
      if (bytes[0] === 0x3c) throw new MissingFile(`${url.pathname} does not exist`) // "<": a fallback page, not data
      return bytes
    } catch (e) {
      if (e instanceof MissingFile) throw e
      if (navigator.onLine === false) throw new Error('This device is offline')
      if (tries === 2) throw new Error(e instanceof TypeError ? `The data could not be reached (${errorText(e)})` : errorText(e))
      await wait(600 * 3 ** tries)
    }
  }
}
export const fetchJson = async <T>(path: string, version: string | number): Promise<T> => {
  const bytes = await gunzip(await fetchBytes(path, { version, json: !path.endsWith('.gz') }))
  return JSON.parse(new TextDecoder().decode(bytes)) as T
}

/** Unpacks a file the visitor chose, stopping when it grows past `limit` bytes. Files that are not gzipped pass through. */
export async function unpackFile(file: Blob, limit: number): Promise<Uint8Array> {
  const packed = isGzip(new Uint8Array(await file.slice(0, 2).arrayBuffer()))
  const stream = packed ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream()
  let size = 0
  const counted = stream.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, out) {
      size += chunk.length
      if (size > limit) out.error(new RangeError('too large'))
      else out.enqueue(chunk)
    },
  }))
  try { return new Uint8Array(await new Response(counted).arrayBuffer()) } catch {
    throw new Error(size > limit ? 'This file unpacks to more than a world can hold' : 'This file is damaged: it cannot be unpacked')
  }
}

/** Findings that make a world unsafe to run, the same line the runner draws in src/runner/simulate.ts. Lesser ones heal by themselves. */
export const BROKEN = /\bNaN\b|\bInfinity\b|\bundefined\b|\bledger\b|share the id|never issued|its own entry|Planet layer|not on the planet|In [^,]+, event \d+ (?:follows|is dated)|lives in settlement \d+, which does not exist|recorded as dead .* but is alive/

/** Compares a file with its published SHA-256. Without crypto.subtle (plain http) the checksum inside the save still protects the read. */
export async function matchesSha256(bytes: Uint8Array, expected: string): Promise<boolean> {
  if (!globalThis.crypto?.subtle) return true
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === expected.toLowerCase()
}
