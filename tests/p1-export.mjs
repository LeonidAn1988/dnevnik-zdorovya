/** F34/M13. Inspect the files a family actually downloads, including alarms. */
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { seed, settle, settleAny, goConceptRoute } from '../tools/visual.mjs'

const origin = process.env.URL ?? 'http://localhost:5199'
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw Error('Local test only')
const frozen = Date.parse('2026-08-15T10:30:00+03:00')
const errors = []

for (const [engine, width] of [[chromium, 360], [chromium, 1280], [webkit, 390]]) {
  const browser = await engine.launch()
  const page = await browser.newPage({ viewport: { width, height: 840 }, hasTouch: width < 600,
    locale: 'ru-RU', timezoneId: 'Europe/Moscow', serviceWorkers: 'block', reducedMotion: 'reduce' })
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(origin).origin
    ? route.continue() : route.abort())
  const button = name => page.getByRole('button', { name, exact: true })
  const pick = async (label, text) => {
    await page.getByRole('button', { name: new RegExp('^' + label + ':') }).click()
    await page.locator('dialog[open]').getByText(text, { exact: true }).click()
  }
  async function file(name) {
    const [download] = await Promise.all([page.waitForEvent('download'), button(name).click()])
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    return Buffer.concat(chunks).toString().replace(/\r\n /g, '')
  }
  async function checkLayout(name, selector) {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' overflow')
    if (process.env.P1_SHOTS) await page.locator(selector).screenshot({ path: process.env.P1_SHOTS + '/' + name + '-' + width + '.png' })
  }
  try {
    await page.clock.setFixedTime(new Date(frozen))
    await page.goto(origin)
    await settleAny(page)
    await seed(page, frozen)
    await page.evaluate(async width => {
      const db = await new Promise(resolve => {
        const request = indexedDB.open('omron-bp')
        request.onsuccess = () => resolve(request.result)
      })
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['meta', 'regimens', 'readings', 'medicines'], 'readwrite')
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
        const settings = tx.objectStore('meta'), read = settings.get('settings')
        read.onsuccess = () => settings.put({ ...read.result,
          people: [{ id: 'p1', name: 'Саша', deviceUser: 1 }, { id: 'p2', name: 'Саша', deviceUser: 2 },
            { id: 'empty', name: 'Все' }], activePerson: 'p1', interfaceStyle: 'orbit', startTab: 'overview',
          identityConfirmed: true, guideOffered: true, theme: width < 600 ? 'dark' : 'light',
          textScale: width === 360 ? 'xlarge' : 'normal' }, 'settings')
        const rows = tx.objectStore('readings')
        rows.clear()
        const bp = { kind: 'bp', sys: 110, dia: 77, bpm: null, ihb: false, mov: false, source: 'manual' }
        rows.put({ ...bp, id: '1', user: 2, person: 'p1', note: 'ONLY-A', ts: Date.now() - 80000 })
        rows.put({ ...bp, id: '2', user: 1, person: 'p2', note: 'ONLY-B', ts: Date.now() - 60000 })
        rows.put({ ...bp, id: '3', user: 1, person: 'missing', note: 'ORPHAN', ts: Date.now() - 40000 })
        rows.put({ kind: 'glucose', id: '4', user: 1, mmol: 8, context: 'unknown', source: 'device', note: 'LEGACY', ts: Date.now() })
        tx.objectStore('medicines').put({ id: 'm1', name: 'Общая коробка', dose: '5 мг', left: 22, note: 'PRIVATE-BOX', expires: null })
        const courses = tx.objectStore('regimens')
        courses.clear()
        for (const id of ['p1', 'p2']) courses.put({ id: 'rx-' + id, person: id, medicineId: 'm1', times: ['16:00'], perTime: 1 })
      })
      db.close()
    }, width)
    await page.reload()
    await settle(page)
    await goConceptRoute(page, 'settings')
    await page.locator('[data-tour=set-backup]').first().click()
    const section = page.getByText('Для таблиц и других программ', { exact: true })
    await section.click()
    const excel = 'Таблица для Excel', json = 'Файл с измерениями'
    await button(excel).waitFor()
    await checkLayout('csv', 'details[open]')
    const data = await file(excel)
    assert.match(data, /ONLY-A/)
    assert.match(data, /LEGACY/)
    assert.doesNotMatch(data, /ONLY-B|ORPHAN/)
    assert.deepEqual(JSON.parse(await file(json)).measurements.map(m => m.person), ['p1', 'p1'])
    await pick('Чьи измерения', 'Саша (кнопка 2)')
    const b = await file(excel)
    assert.match(b, /ONLY-B/)
    assert.doesNotMatch(b, /ONLY-A|LEGACY|ORPHAN/)
    await pick('Чьи измерения', 'Все (профиль 3)')
    assert(await button(excel).isDisabled() && await button(json).isDisabled())
    await pick('Чьи измерения', 'Все')
    const both = await file(excel)
    assert.match(both, /Саша \(кнопка 1\)/)
    assert.match(both, /Саша \(кнопка 2\)/)
    assert.doesNotMatch(both, /ORPHAN/)
    await section.click()
    await page.locator('details[open]').waitFor({ state: 'hidden' })
    await section.click()
    await button('Чьи измерения: Саша (кнопка 1)').waitFor()

    await goConceptRoute(page, 'cabinet')
    const calendar = button('Напоминания в календарь')
    await calendar.click()
    await button('Чей план: Выберите человека').waitFor()
    const one = 'Скачать календарь', all = 'Скачать общий календарь'
    assert.equal(await button(one).count() + await button(all).count(), 0)
    await pick('Чей план', 'Саша (кнопка 2)')
    const personal = await file(one)
    assert.equal(personal.match(/BEGIN:VEVENT/g)?.length, 1)
    assert.match(personal, /rx-p2/)
    assert.doesNotMatch(personal, /rx-p1|PRIVATE-BOX/)
    await pick('Чей план', 'Все')
    const inputs = page.locator('section[aria-label="Напоминания в календарь"] input')
    await inputs.first().fill('Борис')
    for (const value of ['', '  ', 'БОРИС', ' бо\u200bрис ']) {
      await inputs.last().fill(value)
      assert(await button(all).isDisabled())
    }
    await inputs.last().fill('А, Б')
    await checkLayout('ics', 'section[aria-label="Напоминания в календарь"]')
    const shared = await file(all)
    assert.doesNotMatch(shared, /Саша|PRIVATE-BOX/)
    assert.equal(shared.match(/BEGIN:VEVENT/g)?.length, 2)
    for (const name of ['Борис', 'А\\, Б']) {
      assert(shared.includes('SUMMARY:' + name + ' · Общая коробка'))
      assert(shared.includes('DESCRIPTION:' + name + ' · Общая коробка'))
    }
    await pick('Чьи лекарства', 'Саша (кнопка 1)')
    await calendar.click()
    const filtered = await file(one)
    assert.match(filtered, /rx-p1/)
    assert.doesNotMatch(filtered, /rx-p2|PRIVATE-BOX/)
    console.log('✓ CSV, JSON, ICS', engine.name(), width)
  } finally { await browser.close() }
}
assert.deepEqual(errors, [])
