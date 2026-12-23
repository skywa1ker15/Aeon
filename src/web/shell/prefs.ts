/** Small viewer preferences kept in this browser. Storage may be blocked; the defaults then apply. */
export function readPref(key: string): string | null {
  try { return localStorage.getItem(`aeon.${key}`) } catch { return null }
}
export function writePref(key: string, value: string): void {
  try { localStorage.setItem(`aeon.${key}`, value) } catch { /* private browsing */ }
}
