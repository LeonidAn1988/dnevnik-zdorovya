// node tests/cabinet-spacing-ui.mjs [--before | --evidence]
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { openCabinet, styles } from './cabinet-layout-fixture.mjs'

const before = process.argv.includes('--before')
const capture = before || process.argv.includes('--evidence')
const folder = 'tools/out/fix-060/layout/' + (before ? 'before' : 'after')
if (capture) mkdirSync(folder, { recursive: true })
const browser = await chromium.launch()
const results = []
const failures = []
const profiles = []
for (const width of [360, 1280, 320]) {
  for (const theme of ['light', 'dark']) {
    for (const style of styles) profiles.push({ width, style, theme, scale: width === 320 ? 'xlarge' : 'normal' })
  }
}
async function check(profile) {
  const name = Object.values(profile).join('-')
  const { page, context, section, errors } = await openCabinet(browser, profile)
  try {
    for (const [tab, row] of [['Запасы','.pill__open'], ['Курсы','.pill__open'], ['Купить','.buy__open']]) {
      if (tab !== 'Запасы') await section(tab)
      const list = page.locator('.cabinet-view ' + row)
      await list.first().waitFor()
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      await page.waitForTimeout(100)
      const measured = await list.evaluateAll(items => items.map(button => {
        const name = button.querySelector('.pill__name, .buy__name')
        const icon = button.querySelector('.stock-row__icon')
        const first = icon?.getBoundingClientRect().width ? icon : name
        const rect = button.getBoundingClientRect()
        const text = first.getBoundingClientRect()
        const left = text.left - rect.left
        const numbers = [...button.querySelectorAll('.stock-row__fact strong, .stock-row__quantity, .buy__need')]
          .filter(el => el.getClientRects().length)
        return {
          left, pageWidth: document.documentElement.scrollWidth,
          clipped: button.scrollWidth > button.clientWidth + 1 || numbers.some(el => el.scrollWidth > el.clientWidth + 1),
          nameLeft: name.getBoundingClientRect().left,
        }
      }))
      results.push({ name, tab, measured })
      if (capture) await page.screenshot({ path: folder + '/' + name + '-' + tab + '.png', animations: 'disabled' })
      if (!before && tab === 'Запасы') {
        await list.last().evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
        const reachable = await page.locator('.cabinet__bar button').evaluateAll(buttons => buttons.every(button => {
          const r = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        }))
        assert(reachable, 'После прокрутки шапка закрывает переключатели аптечки')
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      }
      if (!before) for (const item of measured) {
        if (item.left < (profile.width === 320 ? 8 : 12) || item.pageWidth > profile.width || item.clipped) {
          failures.push({ name, tab, item })
        }
      }
    }
    assert.deepEqual(errors, [])
    console.log(name, 'ok')
  } catch (error) {
    failures.push({ name, error: String(error) })
    console.error(name, String(error).slice(0, 300))
  } finally { await context.close() }
}
try {
  let index = 0
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (index < profiles.length) await check(profiles[index++])
  }))
  if (capture) writeFileSync(folder + '/results.json', JSON.stringify({ results, failures }, null, 2))
  assert.equal(failures.length, 0, JSON.stringify(failures.slice(0, 5)))
  assert.equal(results.length, profiles.length * 3)
} finally { await browser.close() }
