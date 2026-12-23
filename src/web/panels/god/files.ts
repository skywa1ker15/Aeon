import { formatHash } from '../../state/link.ts'

/** Browser side effects (clipboard, downloads, repository address) and formats for real-world sizes and times. */

/** Binary units, as in the runner's own storage notes. */
export function formatBytes(n: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB']
  let u = 0
  while (n >= 1024 && u < 3) { n /= 1024; u++ }
  return `${u === 0 || n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[u]}`
}
const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
/** Local date and time, or '' when the text is not a date. */
export function formatWhen(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : when.format(d)
}
export function formatSeconds(s: number): string {
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`
}

/** True only when the browser really accepted the text. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const box = document.createElement('textarea')
    box.value = text
    box.style.cssText = 'position:fixed;opacity:0'
    document.body.append(box)
    box.select()
    const ok = document.execCommand('copy')
    box.remove()
    return ok
  }
}
export function download(name: string, content: Blob): void {
  const url = URL.createObjectURL(content)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
/** Safe file name part. */
export const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'world'

/** "owner/name" from the build, or from a github.io address. Null when neither tells us. */
export function repository(at: { hostname: string; pathname: string } = location, built: unknown = import.meta.env['VITE_REPOSITORY']): string | null {
  if (typeof built === 'string' && /^[\w.-]+\/[\w.-]+$/.test(built)) return built
  const owner = /^([a-z0-9-]+)\.github\.io$/i.exec(at.hostname)?.[1]
  if (!owner) return null
  const name = at.pathname.split('/').find((p) => p !== '' && !p.endsWith('.html'))
  return `${owner}/${name ?? `${owner}.github.io`}`
}
export const workflowUrl = (repo: string): string => `https://github.com/${repo}/actions/workflows/owner-command.yml`

/** Link that opens a published world at its newest state, or at the snapshot of the given tick. */
export const worldLink = (world: string, tick?: number): string => `${location.origin}${location.pathname}${formatHash({ world, ...(tick !== undefined && { tick }) })}`

export const errorText = (e: unknown): string => (e instanceof Error && e.message ? e.message : String(e))
