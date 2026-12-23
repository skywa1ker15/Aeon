/** Helpers for fixed-width bitsets stored in Uint32Array (optionally strided). */
export const bitHas = (a: Uint32Array, bit: number, offset = 0): boolean =>
  (a[offset + (bit >>> 5)]! & (1 << (bit & 31))) !== 0
export const bitSet = (a: Uint32Array, bit: number, offset = 0): void => {
  a[offset + (bit >>> 5)]! |= 1 << (bit & 31)
}
export const bitClear = (a: Uint32Array, bit: number, offset = 0): void => {
  a[offset + (bit >>> 5)]! &= ~(1 << (bit & 31))
}
export const popcount32 = (v: number): number => {
  v -= (v >>> 1) & 0x55555555
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333)
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
}
export const bitCount = (a: Uint32Array, offset = 0, words = a.length): number => {
  let n = 0
  for (let i = 0; i < words; i++) n += popcount32(a[offset + i]!)
  return n
}
/** Calls fn for each set bit in ascending order. */
export const bitEach = (a: Uint32Array, fn: (bit: number) => void, offset = 0, words = a.length): void => {
  for (let i = 0; i < words; i++) {
    let v = a[offset + i]! >>> 0
    while (v !== 0) {
      const low = v & -v
      fn(i * 32 + (31 - Math.clz32(low)))
      v = (v & (v - 1)) >>> 0
    }
  }
}
export const bitUnion = (target: Uint32Array, source: Uint32Array, sourceOffset = 0): void => {
  for (let i = 0; i < target.length; i++) target[i]! |= source[sourceOffset + i]!
}
