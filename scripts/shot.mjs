// Screenshot of the workbench or any page. Usage:
//   node scripts/shot.mjs "dev.html?layer=surfacePeople&dist=40" out.png [width] [height] [waitMs]
// Prints console errors and renderer statistics. Starts and stops its own dev server.
import { createServer } from 'vite'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('@playwright/test')
const [path = 'dev.html', out = 'shot.png', width = '1280', height = '800', wait = '0'] = process.argv.slice(2)
const server = await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false, watch: null }, cacheDir: `/tmp/vite-${process.pid}`, logLevel: 'error' })
await server.listen()
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
try {
  const page = await browser.newPage({ viewport: { width: +width, height: +height } })
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('GPU stall')) console.log(`[${m.type()}]`, m.text().slice(0, 600)) })
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 600)))
  await page.goto(`${server.resolvedUrls.local[0]}${path}`)
  await page.waitForFunction('window.__READY__ === true', null, { timeout: 180000 }).catch(() => console.log('[timeout] __READY__ never became true'))
  if (+wait) await page.waitForTimeout(+wait)
  await page.screenshot({ path: out })
  console.log('info', JSON.stringify(await page.evaluate('window.__INFO__ ?? null')), '->', out)
} finally { await browser.close(); await server.close() }
process.exit(0)
