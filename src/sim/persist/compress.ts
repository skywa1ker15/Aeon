/** gzip through the web-standard CompressionStream, present in browsers and in Node 18+. */
const pipe = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> => {
  const out = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>)
  return new Uint8Array(await new Response(out).arrayBuffer())
}
export const gzip = (bytes: Uint8Array): Promise<Uint8Array> => pipe(bytes, new CompressionStream('gzip'))
/** Accepts plain bytes too: some servers decode .gz files on their own. */
export const gunzip = async (bytes: Uint8Array): Promise<Uint8Array> =>
  bytes[0] === 0x1f && bytes[1] === 0x8b ? pipe(bytes, new DecompressionStream('gzip')) : bytes
export const gzipJson = (value: unknown): Promise<Uint8Array> => gzip(new TextEncoder().encode(JSON.stringify(value)))
export const gunzipJson = async <T>(bytes: Uint8Array): Promise<T> => JSON.parse(new TextDecoder().decode(await gunzip(bytes))) as T
