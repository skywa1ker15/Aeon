import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'

/** Fails the test on any script error, failed request or attempt to write anywhere. */
function watch(page: Page): string[] {
  const bad: string[] = []
  page.on('pageerror', (e) => bad.push(`script error: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') bad.push(`console: ${m.text()}`) })
  page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`) })
  page.on('request', (r) => { if (!['GET', 'HEAD'].includes(r.method())) bad.push(`${r.method()} ${r.url()}`) })
  return bad
}
const PAGES = { map: 'Whole planet', peoples: 'Civilizations', history: 'The history of', measures: 'people live in', god: 'God mode', worlds: 'Worlds' } as const

test('shows the shared world on a drawn planet', async ({ page }) => {
  const bad = watch(page)
  await page.goto('./')
  await expect(page.getByText('Test World').first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText('year 40').first()).toBeVisible()
  await page.waitForFunction('window.__SCENE_READY__ === true', null, { timeout: 120_000 })
  const view = await page.evaluate(() => (window as unknown as { __AEON_VIEW__: { level: string; triangles: number; layers: Record<string, string> } }).__AEON_VIEW__)
  expect(view.level).toBe('globe')
  expect(view.triangles).toBeGreaterThan(10_000)
  for (const [name, state] of Object.entries(view.layers)) expect(state, name).toBe('ready')
  expect(bad).toEqual([])
})

for (const [view, text] of Object.entries(PAGES)) {
  test(`opens ${view} from a direct link`, async ({ page }) => {
    const bad = watch(page)
    await page.goto(`./#v=${view}`)
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 60_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    expect(bad).toEqual([])
  })
}

test('opens a real person from the directory', async ({ page }) => {
  const bad = watch(page)
  await page.goto('./#v=peoples')
  await page.getByRole('button', { name: /^People\s*[\d,]+/ }).first().click({ timeout: 60_000 })
  const row = page.getByRole('row').nth(1).getByRole('button').first()
  const name = (await row.innerText()).trim()
  await row.click()
  await expect(page.getByRole('complementary').getByRole('heading', { name }).first()).toBeVisible()
  await page.getByRole('tab', { name: 'Family' }).click()
  await expect(page.getByRole('tab', { name: 'Family' })).toHaveAttribute('aria-selected', 'true')
  expect(bad).toEqual([])
})

test('flies down to a settlement and draws it', async ({ page }) => {
  // Both scenes are drawn without a graphics card here, which takes minutes on a busy machine.
  test.setTimeout(480_000)
  const bad = watch(page)
  await page.goto('./#v=peoples')
  await page.getByRole('button', { name: /^Settlements\s*[\d,]+/ }).first().click({ timeout: 60_000 })
  await page.getByRole('row').nth(1).getByRole('button').first().click()
  await page.getByRole('button', { name: 'Show on planet' }).click()
  await page.waitForFunction(() => {
    const v = (window as unknown as { __AEON_VIEW__?: { level: string; moving: boolean } }).__AEON_VIEW__
    return v?.level === 'surface' && !v.moving
  }, null, { timeout: 400_000 })
  const view = await page.evaluate(() => (window as unknown as { __AEON_VIEW__: { settlement: number; triangles: number; layers: Record<string, string> } }).__AEON_VIEW__)
  expect(view.settlement).toBeGreaterThan(0)
  expect(view.triangles).toBeGreaterThan(10_000)
  expect(Object.keys(view.layers)).toEqual(expect.arrayContaining(['surfaceTerrain', 'surfaceBuildings', 'surfacePeople']))
  for (const [name, state] of Object.entries(view.layers)) expect(state, name).toBe('ready')
  expect(bad).toEqual([])
})

test('runs a private copy without touching the shared world', async ({ page }) => {
  // Starting a private copy decodes a whole world and runs a season, which takes minutes on a loaded machine.
  test.setTimeout(420_000)
  const bad = watch(page)
  await page.goto('./#v=measures')
  await page.getByRole('button', { name: 'Step' }).click({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Start and step one season' }).click()
  await expect(page.getByText('Private copy').first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText('Summer, year 40').first()).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Return to live' }).first().click()
  await page.getByRole('dialog', { name: 'Keep this private world?' }).getByRole('button', { name: 'Go back' }).click()
  await expect(page.getByText('Summer, year 40').first()).toBeVisible()
  await page.getByRole('button', { name: 'Return to live' }).first().click()
  await page.getByRole('button', { name: 'Continue without saving' }).click()
  await expect(page.getByText('Spring, year 40').first()).toBeVisible({ timeout: 60_000 })
  expect(bad).toEqual([])
})

test('works on a phone', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const bad = watch(page)
  await page.goto('http://127.0.0.1:4173/#v=measures')
  await expect(page.getByText(PAGES.measures).first()).toBeVisible({ timeout: 60_000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  expect(bad).toEqual([])
  await page.close()
})

test('says so when no world is published', async ({ page }) => {
  await page.route('**/data/**', (r) => r.fulfill({ status: 404, body: '' }))
  await page.goto('./')
  await expect(page.getByLabel(/seed/i).first()).toBeVisible({ timeout: 60_000 })
})

test('ships no credentials and calls no AI service', () => {
  for (const f of readdirSync('dist/assets').filter((x) => x.endsWith('.js'))) {
    const text = readFileSync(`dist/assets/${f}`, 'utf8')
    expect(text, f).not.toMatch(/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis/)
  }
})
