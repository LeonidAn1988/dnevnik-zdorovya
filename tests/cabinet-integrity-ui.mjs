/** Локальный dev-сервер. node tests/cabinet-integrity-ui.mjs [chromium|webkit] [orbit|modern|...] */
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { mkdir } from 'node:fs/promises'

const origin = 'http://localhost:5199'
const engine = process.argv[2] ?? 'chromium'
const style = process.argv[3] ?? 'orbit'
const now = new Date('2026-08-15T10:30:00+03:00').getTime()
const out = 'tools/out/fix-060/cabinet'
await mkdir(out, { recursive: true })
const browser = await ({ chromium, webkit })[engine].launch()
const context = await browser.newContext({
  hasTouch: true, locale: 'ru-RU', timezoneId: 'Europe/Moscow', serviceWorkers: 'block',
  viewport: { width: 360, height: 830 },
})
context.setDefaultTimeout(7500)
const exceptions = []
await context.route('**/*', route => {
  const url = new URL(route.request().url())
  if (url.origin !== origin) return route.abort()
  if (url.pathname === '/_cabinet') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html></html>' })
  return route.continue()
})
async function newPage() {
  const page = await context.newPage()
  page.on('pageerror', error => exceptions.push(error.message))
  await page.clock.install({ time: new Date(now) })
  return page
}
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const text = (page, value) => page.getByText(value, { exact: true })
const title = (page, name) => page.locator('.pill__name').filter({ hasText: name }).first()
async function shelf(page) {
  await page.goto(origin)
  await page.waitForFunction(() => document.querySelector('.pill__name') || document.body.innerText.includes('Аптечка'))
  if (!await page.locator('.pill__name').count()) await text(page, 'Аптечка').last().click()
  await title(page, 'Истёкший').waitFor()
}
async function open(page, name = 'Общий') {
  await title(page, name).click()
  await text(page, 'Пополнить запас').waitFor()
}
async function inspect(page, id = 'shared') {
  return page.evaluate(async key => {
    const { webStorage: db } = await import('/src/platform/web/storage.ts')
    return {
      box: (await db.allMedicines()).find(item => item.id === key),
      courses: (await db.allRegimens()).filter(item => item.medicineId === key),
      graves: (await db.allTombstones()).map(item => item.id).sort(),
    }
  }, id)
}
async function screen(page, label) {
  await page.evaluate(async () => {
    const transitions = document.getAnimations().filter(a => (a.effect?.getComputedTiming().endTime ?? Infinity) < 1200)
    await Promise.allSettled(transitions.map(a => a.finished))
  })
  await page.screenshot({ path: `${out}/integrity-${engine}-${style}-${label}.png`, fullPage: true })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Горизонтальная прокрутка ' + label)
}
const p = await newPage()
try {
  await p.goto(origin + '/_cabinet')
  await p.evaluate(async ({ now, style }) => {
    const { webStorage: db } = await import('/src/platform/web/storage.ts')
    const { DEFAULT_SETTINGS } = await import('/src/db/store.ts')
    const people = [{ id: 'a', name: 'Алла', deviceUser: 1 }, { id: 'b', name: 'Борис', deviceUser: 2 }]
    await db.saveSettings({ ...DEFAULT_SETTINGS, people, activePerson: 'a', onboarded: true, guideOffered: true,
      identityConfirmed: true, interfaceStyle: style, textScale: 'xlarge', theme: 'light', startTab: 'cabinet',
      sections: { bp: true, glucose: true, intake: true, cabinet: true, overview: true } })
    const base = { leftAt: now, stockUnit: 'piece', doseUnit: 'piece', packSize: 30, left: 4, form: 'Таблетки', dose: '5 мг', expires: null, updatedAt: now - 1000 }
    await db.putMedicine({ ...base, id: 'shared', name: 'Общий' }, false, true)
    await db.putMedicine({ ...base, id: 'old', name: 'Истёкший', expires: new Date(2026, 6, 31).getTime(), left: 12 }, false, true)
    const regimen = { times: ['11:00'], perTime: 1, since: now - 3 * 86400000, updatedAt: now - 1000 }
    for (const person of ['a', 'b']) await db.putRegimen({
      ...regimen, medicineId: 'shared', id: 'course-' + person, person, taken: [now - 86400000 + 1800000],
    }, false, true)
    await db.putRegimen({ ...regimen, person: 'a', medicineId: 'old', id: 'course-old', endsAt: now + 3 * 86400000 }, false, true)
  }, { now, style })
  const q = await newPage()
  await shelf(p)
  await shelf(q)
  await open(p)
  await open(q)
  await button(p, 'Изменить').click()
  await text(q, 'Пополнить запас').click()
  await button(q, /Купил упаковку/).click()
  await q.getByText(/^34 шт\.$/).first().waitFor()
  const dose = p.locator('input[placeholder="50 мг"]')
  if (!await dose.isVisible()) await p.locator('details.medicine-extra-details summary').first().click()
  await dose.fill('10 мг')
  await button(p, 'Сохранить').click()
  await text(p, 'Пополнить запас').waitFor()
  await shelf(p)
  const { box } = await inspect(p)
  assert.equal(box.left, 34)
  assert.equal(box.dose, '10 мг')
  await open(p)
  await button(p, 'Поправить остаток').click()
  await p.locator('form.pill__left-edit input').fill('12')
  await button(q, /Купил упаковку/).click()
  await q.getByText(/^64 шт\.$/).first().waitFor()
  await button(p, 'Сохранить').click()
  await p.getByText(/Запас изменился в другом окне/).first().waitFor()
  assert.equal((await inspect(p)).box.left, 64)
  await q.close()
  console.log('  ok   две вкладки, сохранение независимой правки и отказ от перезаписи запаса')

  await shelf(p)
  await open(p)
  await button(p, 'Скрыть из запасов').click()
  await button(p, /Показать скрытые/).waitFor()
  await shelf(p)
  assert.equal(await title(p, 'Общий').count(), 0)
  assert.equal((await inspect(p)).courses.length, 2)
  await button(p, /Показать скрытые/).click()
  await open(p)
  await button(p, 'Вернуть в запасы').click()
  await open(p)
  await button(p, 'Удалить из аптечки').click()
  await p.getByText(/Алла · курс \d · отметок 1/).waitFor()
  await p.getByText(/Борис · курс \d · отметок 1/).waitFor()
  await screen(p, 'delete')
  await p.evaluate(() => {
    const original = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (...args) {
      const request = original.apply(this, args)
      if (this.name === 'medicines') request.addEventListener('success', () => this.transaction.abort())
      return request
    }
  })
  await button(p, 'Удалить насовсем').click()
  await button(p, 'Удалить из аптечки').waitFor()
  await shelf(p)
  const saved = await inspect(p)
  assert.equal(saved.box.left, 64)
  assert.equal(saved.courses.length, 2)
  assert.deepEqual(saved.graves, [])
  await open(p)
  await button(p, 'Удалить из аптечки').click()
  await button(p, 'Удалить насовсем').click()
  await title(p, 'Истёкший').waitFor()
  await shelf(p)
  assert.deepEqual(await inspect(p), { box: undefined, courses: [], graves: ['course-a', 'course-b', 'shared'] })
  console.log('  ok   обратимое скрытие, состав удаления, откат при отказе и полное удаление')

  await open(p, 'Истёкший')
  assert.equal(await text(p, 'Хватит до конца курса').count(), 0)
  await p.getByText(/Доступно сегодня 0/).first().waitFor()
  await text(p, 'Пополнить запас').click()
  await button(p, 'Другая упаковка').click()
  const amount = p.locator('form.pill__left-edit input')
  for (const value of ['0', '501', '']) {
    await amount.fill(value)
    await button(p, 'Добавить').click()
    await p.getByText(/Укажите от 0,1 до 500/).waitFor()
    assert.equal(await amount.getAttribute('aria-invalid'), 'true')
    assert.equal((await inspect(p, 'old')).box.left, 12)
  }
  await screen(p, 'pack-error')
  await p.getByLabel('Годен до · новая упаковка').fill('2027-02')
  await amount.fill('5')
  await button(p, 'Добавить').click()
  await text(p, 'Хватит до конца курса').waitFor()
  await shelf(p)
  await open(p, 'Истёкший')
  await p.getByText(/Доступно сегодня 5/).first().waitFor()
  const refill = (await inspect(p, 'old')).box
  assert.equal(refill.left, 17)
  assert.deepEqual(refill.stockLots.map(lot => lot.quantity), [12, 5])
  await text(p, 'Проверить запас на дату').click()
  await p.getByLabel('Дата проверки').fill('2026-08-17')
  await p.getByText('Всего 15 шт. · доступно 3 шт.').waitFor()
  await screen(p, 'lots')
  await button(p, 'Поправить остаток').click()
  await p.locator('.medicine-remaining input').first().fill('0')
  await button(p, 'Сохранить').click()
  await p.locator('.pill__left-edit').waitFor({ state: 'detached' })
  const recount = (await inspect(p, 'old')).box
  assert.equal(recount.left, 5)
  assert.equal(recount.expires, refill.stockLots[1].expires)
  console.log('  ok   валидация покупки, раздельные партии, сохранение после перезапуска, пересчёт')

  await shelf(p)
  await button(p, 'Добавить препарат').click()
  await p.locator('input[placeholder="Лозартан"]').fill('Тестовый образец')
  await button(p, 'Продолжить с этим названием вручную').click()
  await p.locator('details.medicine-extra-details summary').first().click()
  const form = p.locator('input[placeholder="Таблетки"]')
  await form.fill('Таблетки')
  const pack = p.locator('input[placeholder="30"]').first()
  const left = p.locator('.medicine-remaining input')
  await pack.fill('30')
  await left.fill('18')
  await form.fill('Капли глазные')
  assert.equal(await p.getByLabel('Запас измеряется в', { exact: true }).inputValue(), 'ml')
  assert.equal(await left.inputValue(), '')
  assert.equal(await pack.inputValue(), '')
  assert.deepEqual(exceptions, [])
  console.log('  ok   переход от таблеток к каплям очищает количество и размер упаковки')
} catch (error) {
  await screen(p, 'failure')
  throw error
} finally {
  await browser.close()
}
