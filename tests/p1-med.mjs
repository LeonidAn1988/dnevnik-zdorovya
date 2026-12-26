import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { FROZEN, go, seed, settleAny, settle } from '../tools/visual.mjs'

const browser = await chromium.launch()
const origin = 'http://localhost:5199'
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const names = ['Анна (кнопка 1)', 'Анна (кнопка 2)']

try {
  for (const style of ['classic', 'orbit']) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', hasTouch: true, viewport: { width: 360, height: 800 } })
    const page = await context.newPage()
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.fulfill({ json: [] }))
    await page.clock.install({ time: new Date(FROZEN) })
    await page.goto(origin)
    await settleAny(page)
    await seed(page, FROZEN)
    await page.evaluate(async ({ style, now }) => {
      const db = await new Promise(resolve => {
        const r = indexedDB.open('omron-bp')
        r.onsuccess = () => resolve(r.result)
      })
      const old = await new Promise(resolve => {
        const r = db.transaction('meta').objectStore('meta').get('settings')
        r.onsuccess = () => resolve(r.result)
      })
      const tx = db.transaction(['medicines', 'regimens', 'meta'], 'readwrite')
      const boxes = tx.objectStore('medicines'), courses = tx.objectStore('regimens')
      boxes.clear()
      courses.clear()
      for (const [id, name] of [['shared', 'Общая'], ['archive', 'История'], ['new', 'Этапный']]) {
        boxes.put({ id, name, dose: '', stockUnit: 'piece', left: 80, leftAt: now, expires: null })
        if (id === 'new') continue
        const base = { medicineId: id, perTime: 1, since: now - 86400000 * 3 }
        courses.put({ ...base, id: id + '1', person: 'p1', times: ['08:00'], autoDeduct: true,
          rhythm: { onDays: 1, offDays: 1, from: base.since }, endsAt: id === 'archive' ? now - 86400000 : undefined })
        courses.put({ ...base, id: id + '2', person: 'p2', times: ['21:20'] })
      }
      tx.objectStore('meta').put({ ...old, interfaceStyle: style, textScale: 'xlarge', guideOffered: true,
        people: [1, 2].map(n => ({ id: 'p' + n, name: 'Анна', deviceUser: n })), activePerson: 'p1' }, 'settings')
      await new Promise((ok, fail) => { tx.oncomplete = ok; tx.onerror = fail })
      db.close()
    }, { style, now: FROZEN })
    await page.reload()
    await settle(page)
    await go(page, { tab: 'Аптечка' })
    const shared = page.locator('.pill__open').filter({ hasText: 'Общая' })
    const row = await shared.innerText()
    assert.match(row, /Несколько схем/)
    assert.match(row, /Общий остаток/)
    for (const name of names) assert.ok(row.includes(name))
    assert.doesNotMatch(await page.locator('.pill__open').filter({ hasText: 'История' }).innerText(), /через день|отмечать не нужно|Несколько схем/)
    if (style === 'classic') {
      await button(page, 'Чьи лекарства: Все').click()
      await button(page.getByRole('dialog'), names[1]).click()
      assert.doesNotMatch(await shared.innerText(), /через день|отмечать не нужно|Несколько схем|кнопка 1/)
      assert.match(await shared.innerText(), /Общий остаток 80/)
      await shared.click()
      const details = await page.locator('dl.detail').first().innerText()
      assert.match(details, /21:20/)
      assert.doesNotMatch(details, /08:00|через день|отмечать не нужно|кнопка 1/)
      await button(page, /Удалить из аптечки/).click()
      const deletion = await page.getByRole('alert').filter({ hasText: 'удалён из общей' }).innerText()
      for (const name of names) assert.ok(deletion.includes(name))
      await button(page, 'Отмена').click()
      assert.deepEqual(errors, [])
      await context.close()
      console.log('P1 / shared stock, twins, historical courses and deletion')
      continue
    }
    await button(page.getByRole('group', { name: 'Разделы аптечки' }), /^Курсы/).click()
    await button(page, 'Завести курс приёма').click()
    await page.getByRole('searchbox', { name: 'Найти препарат в аптечке' }).fill('Этапный')
    await button(page.getByRole('region', { name: 'Препараты в аптечке' }), /Этапный/).click()
    await page.locator('button.chip').filter({ hasText: '08:00' }).first().click()
    await page.locator('summary').filter({ hasText: 'Курс по этапам' }).click()
    const add = button(page, 'Добавить этап')
    await add.click()
    await add.click()
    const review = button(page, 'Проверить назначение')
    const dose = page.locator('[data-stage-dose="1"]'), days = page.locator('[data-stage-days="1"]')
    for (const raw of ['', '0', '-1', '0,', '0.0', '1e2', '1*', '1000']) {
      await dose.fill(raw)
      await review.click()
      assert.equal(await dose.inputValue(), raw)
      assert.equal(await dose.getAttribute('aria-invalid'), 'true')
      assert.ok(await dose.evaluate(e => e.getAttribute('aria-describedby').split(' ').every(id => document.getElementById(id))))
      assert.ok(await dose.evaluate(e => e === document.activeElement))
      assert.match(await page.getByRole('alert').filter({ hasText: 'Этап 2' }).innerText(), /дозу/)
    }
    await dose.fill('0,5')
    await days.fill('')
    await review.click()
    assert.ok(await days.evaluate(e => e === document.activeElement))
    await days.fill('2')
    const stage = page.locator('details .card.stack').nth(1)
    await button(stage, 'Перерыв').click()
    assert.equal(await dose.count(), 0)
    await button(stage, 'Приём').click()
    assert.equal(await dose.inputValue(), '0,5')
    await button(stage, 'Перерыв').click()
    await add.click()
    await page.locator('[data-stage-dose="2"]').fill('0,5')
    await page.locator('[data-stage-days="0"]').fill('1')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await review.click()
    const summary = await page.getByRole('form', { name: 'Проверка курса' }).innerText()
    assert.match(summary, /16 августа — 17 августа · Перерыв/)
    assert.match(summary, /18 августа.*0,5/)
    await button(page, 'Добавить в расписание').click()
    await button(page, 'Завести курс приёма').waitFor()
    const result = await page.evaluate(async () => {
      const { webStorage } = await import('/src/platform/web/storage.ts')
      const { dosesOn, perDayOf } = await import('/src/logic/medicines.ts')
      const course = (await webStorage.allRegimens()).find(c => c.medicineId === 'new')
      const now = course.planFrom
      return { amounts: course.plan.map(s => s.perTime),
        events: [0,1,2,3].map(d => dosesOn(course, now + 86400000 * d, now).map(s => s.time)),
        expense: perDayOf({ ...course, perDay: 3, plan: course.plan.map(s => ({ ...s, times: [] })) }, now + 86400000) }
    })
    assert.deepEqual(result, { amounts: [1,0,0.5], events: [['08:00'], [], [], ['08:00']], expense: 0 })
    assert.deepEqual(errors, [])
    console.log('P1 / stage validation, explicit break, review dates, stored dose and event resumption')
    await context.close()
  }
} finally { await browser.close() }
