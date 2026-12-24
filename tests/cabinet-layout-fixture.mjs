// Только локальный Vite, новые контексты и синтетическая IndexedDB.
import { FROZEN, seed, settleAny, goConceptRoute } from '../tools/visual.mjs'

const origin = 'http://localhost:5199'
export const styles = ['classic', 'modern', 'journal', 'rhythm', 'clear', 'orbit']

export async function openCabinet(browser, { width, style, theme, scale }) {
  const touch = width < 600
  const context = await browser.newContext({
    hasTouch: touch, viewport: { width, height: width === 320 ? 640 : width === 360 ? 780 : 840 },
    locale: 'ru-RU', timezoneId: 'Europe/Moscow', colorScheme: theme, serviceWorkers: 'block',
  })
  const page = await context.newPage()
  // Параллельная работа в Vite не должна перезагружать уже открытый сценарий.
  await page.routeWebSocket(/^wss?:\/\/localhost:5199\/(?:\?|$)/, () => {})
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(9000)
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (/\/(drugs|supplements)\.json$/.test(url.pathname)) {
      return route.fulfill({ json: { date: '2026-03-01', forms: [], makers: [], items: [] } })
    }
    return route.continue()
  })
  await page.clock.setFixedTime(new Date(FROZEN))
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await settleAny(page)
  await seed(page, FROZEN)
  await page.evaluate(async ({ style, scale, theme }) => {
    const db = await new Promise(resolve => {
      const open = indexedDB.open('omron-bp')
      open.onsuccess = () => resolve(open.result)
    })
    const tx = db.transaction(['meta', 'medicines'], 'readwrite')
    const meta = tx.objectStore('meta')
    const settings = meta.get('settings')
    settings.onsuccess = () => meta.put({
      ...settings.result, interfaceStyle: style, theme, textScale: scale, startTab: 'cabinet',
      onboarded: true, guideOffered: true, identityConfirmed: true, remindersOn: false,
    }, 'settings')
    for (let i = 0; i < 8; i++) tx.objectStore('medicines').put({
      id: 'test-layout-' + i, name: 'Синтетический препарат с длинным названием в форме капсул ' + i,
      dose: '1000 мг + 200 мг', form: 'Таблетки, покрытые плёночной оболочкой',
      maker: 'Тестовая производственная организация', packSize: 1250, left: 12345.67, expires: null,
    })
    await new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = no })
    db.close()
    localStorage.setItem('interfaceStyle', style)
    localStorage.setItem('theme', theme)
    localStorage.setItem('textScale', scale)
  }, { style, scale, theme })
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.locator('.app[data-style=' + style + ']').waitFor()
  if (!await page.locator('.cabinet__add').isVisible()) {
    if (style === 'modern' || style === 'classic') {
      await page.locator('nav.tabs button').filter({ hasText: 'Аптечка' }).first().click()
    } else await goConceptRoute(page, 'cabinet')
  }
  await page.locator('.cabinet__add').waitFor()
  await page.evaluate(() => document.fonts.ready)
  const press = locator => touch ? locator.tap() : locator.click()
  const section = name => press(page.locator('[aria-label="Разделы аптечки"] button').filter({ hasText: name }))
  return { page, context, press, section, errors }
}
