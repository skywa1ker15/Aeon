// Sound check: renders every bed, every voice and nine whole places offline at full volume in headless Chromium.
// Fails when one is silent, clips or contains a value that is not a number. Usage: node src/web/audio/check.mjs [seconds]
import { createRequire } from 'node:module'
import { createServer } from 'vite'
const { chromium } = createRequire(import.meta.url)('@playwright/test')
const seconds = Number(process.argv[2] ?? 12)
const server = await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false, watch: null }, cacheDir: `/tmp/vite-${process.pid}`, logLevel: 'error' })
await server.listen()
const browser = await chromium.launch()
let failed = 0
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.route('**/sound-check', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto(`${server.resolvedUrls.local[0]}sound-check`)
  const names = await page.evaluate(() => import('/src/web/audio/check.ts').then((m) => m.cases()))
  for (const name of names) {
    const m = await page.evaluate(([n, s]) => import('/src/web/audio/check.ts').then((c) => c.measure(n, s)), [name, seconds])
    const ok = m.broken === 0 && m.clipped === 0 && m.rms > -60
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(30)} loudness ${m.rms.toFixed(1).padStart(6)} dB  peak ${m.peak.toFixed(2)}  not-a-number ${m.broken}  rendered ${Math.round(1 / m.load)}x faster than played`)
  }
} finally { await browser.close(); await server.close() }
console.log(failed ? `${failed} failed` : 'all sounds are audible, finite and below clipping')
process.exit(failed ? 1 : 0)
