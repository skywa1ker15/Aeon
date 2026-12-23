/** Eight lookup tables, so that the loop below handles eight bytes per step. */
const T = new Uint32Array(8 * 256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  T[i] = c
}
for (let i = 256; i < T.length; i++) { const c = T[i - 256]!; T[i] = (c >>> 8) ^ T[c & 255]! }

/** Standard CRC-32 (the one in gzip and PNG). Little-endian hosts only, like the container itself. */
export function crc32(bytes: Uint8Array): number {
  let c = -1
  let i = 0
  if (bytes.byteOffset % 4 === 0) {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, (bytes.length >>> 3) * 2)
    for (let k = 0; k < words.length; k += 2) {
      const a = words[k]! ^ c, b = words[k + 1]!
      c = T[1792 + (a & 255)]! ^ T[1536 + ((a >>> 8) & 255)]! ^ T[1280 + ((a >>> 16) & 255)]! ^ T[1024 + (a >>> 24)]!
        ^ T[768 + (b & 255)]! ^ T[512 + ((b >>> 8) & 255)]! ^ T[256 + ((b >>> 16) & 255)]! ^ T[b >>> 24]!
    }
    i = words.length * 4
  }
  for (; i < bytes.length; i++) c = (c >>> 8) ^ T[(c ^ bytes[i]!) & 255]!
  return (c ^ -1) >>> 0
}
