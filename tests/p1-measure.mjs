/** D02, D13, L02, L03. A separate, synthetic IndexedDB for each input mode. */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { seed, settle, settleAny, goConceptRoute } from '../tools/visual.mjs'

const origin = process.env.URL ?? 'http://localhost:5199'
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Local test only')
const frozen = Date.parse('2026-08-15T10:30:00+03:00')
const browser = await chromium.launch()
const errors = []
try {
  for (const style of ['journal', 'orbit']) {
    const mobile = style === 'orbit'
    const p = await browser.newPage({
      viewport: { width: mobile ? 360 : 1280, height: 844 }, hasTouch: mobile,
      timezoneId: 'Europe/Moscow', locale: 'ru-RU', serviceWorkers: 'block', reducedMotion: 'reduce',
    })
    p.on('pageerror', e => errors.push(e.message))
    await p.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort())
    p.setDefaultTimeout(7500)
    await p.clock.setFixedTime(new Date(frozen))
    await p.goto(origin)
    await settleAny(p)
    await seed(p, frozen)
    await p.evaluate(async interfaceStyle => {
      const db = await import('/src/db/store.ts')
      const s = await db.loadSettings()
      const course = (await db.getAllRegimens()).find(row => row.id === 'r-m1')
      await db.putRegimen({ ...course, planFrom: Date.now(), plan: [
        { perTime: 0, days: 2 }, { perTime: 1, days: 5 },
      ] })
      await db.saveSettings({ ...s, interfaceStyle, startTab: 'bp', guideOffered: true, identityConfirmed: true,
        people: [{ id: 'p1', name: 'Один', deviceUser: 1 }, { id: 'p2', name: 'Два', deviceUser: 2 }],
        activePerson: 'p1', theme: interfaceStyle === 'orbit' ? 'dark' : 'light',
      })
    }, style)
    const read = () => p.evaluate(async () => {
      const db = await import('/src/db/store.ts')
      return { lab: (await db.getAllLabs()).find(l => l.id === 'l1'), settings: await db.loadSettings() }
    })
    const button = (name, root = p) => root.getByRole('button', { name, exact: true })
    await p.reload()
    await settle(p)
    await goConceptRoute(p, 'bp')
    const form = p.locator('form[data-measure-entry=bp]')
    if (mobile) {
      for (const key of '18555') await form.locator('[data-key="' + key + '"]').tap()
    } else {
      const [sys, dia] = [0, 1].map(i => form.locator('input.numfield__input').nth(i))
      for (const [upper, lower] of [['80', '120'], ['120', '120']]) {
        await sys.fill(upper)
        await dia.fill(lower)
        assert.equal(await form.locator('.badge').count(), 0)
        await button('Добавить', form).click()
        await form.getByText(/Нижнее должно быть меньше/).waitFor()
      }
      await sys.fill('185')
      await dia.fill('')
      assert.equal(await form.locator('.badge').count(), 0)
      await dia.fill('55')
    }
    await form.getByText(/Очень высокое/).waitFor()
    assert.match(await form.innerText(), /АГ 3 степени/)
    assert.doesNotMatch(await form.innerText(), /Пониженное|Нижнее должно быть меньше/)
    await form.locator('button[type=submit]').click()
    await p.getByText(/Записано.*185\/55/).first().waitFor()
    console.log(style, 'D02')
    await goConceptRoute(p, 'labs')
    const card = p.locator('li.pill').filter({ hasText: 'ТТГ' }).last()
    await button('Изменить', card).click()
    await p.getByPlaceholder('мкМЕ/мл', { exact: true }).fill('ед. теста')
    await button('Сохранить').first().click()
    await p.getByPlaceholder('мкМЕ/мл', { exact: true }).waitFor({ state: 'detached' })
    assert.match(await card.innerText(), /2,1 мкМЕ\/мл/)
    await button('Записать результат', card).click()
    const value = p.getByPlaceholder('2,1', { exact: true })
    const note = p.getByPlaceholder('Гемоглобин', { exact: false })
    await value.fill('2,1*')
    await note.fill('комментарий')
    await button('Записать').click()
    await p.getByText(/Проверьте число/).waitFor()
    assert.equal(await value.inputValue(), '2,1*')
    assert.equal(await note.inputValue(), 'комментарий')
    assert.equal((await read()).lab.results.length, 1)
    await value.fill('3,8')
    await button('Записать').click()
    await card.getByText(/3,8 ед. теста/).waitFor()
    await button('Записать результат', card).click()
    await value.fill('≤4')
    await note.fill('текст')
    await button('Записать').click()
    await button('Перенести в текст').click()
    assert.equal(await note.inputValue(), '≤4 ед. теста\nтекст')
    await button('Записать').click()
    await value.waitFor({ state: 'detached' })
    await p.reload()
    await settle(p)
    const { lab } = await read()
    assert.deepEqual(lab.results.map(r => [r.values, r.unit]), [[[2.1], 'мкМЕ/мл'], [[3.8], 'ед. теста'], [[], 'ед. теста']])
    assert.equal(lab.results[2].note, '≤4 ед. теста\nтекст')
    await goConceptRoute(p, 'report')
    const report = p.locator('tr').filter({ hasText: 'ТТГ' })
    await button('7 дней').first().click()
    await report.filter({ hasText: '3,8 ед. теста' }).waitFor()
    assert.equal(await report.filter({ hasText: '2,1 мкМЕ/мл' }).count(), 0)
    await button('Всё время').first().click()
    await p.emulateMedia({ media: 'print' })
    await p.locator('.report-drugs tr').filter({ hasText: 'Конкор' }).filter({ hasText: 'Перерыв' }).waitFor()
    for (const text of ['2,1 мкМЕ/мл', '3,8 ед. теста', '≤4 ед. теста']) await report.filter({ hasText: text }).waitFor()
    await p.emulateMedia({ media: 'screen' })
    console.log(style, 'L02 L03')
    await goConceptRoute(p, 'settings')
    await p.locator('[data-tour=set-targets]').click()
    const target = label => p.getByLabel(label, { exact: true })
    const save = button('Сохранить границы')
    await target('Норма натощак, ммоль/л').fill('5')
    await target('Порог низкого сахара').fill('5')
    assert(await save.isDisabled())
    assert.equal((await read()).settings.glucoseFastingMax, 7)
    await target('Норма натощак, ммоль/л').fill('6')
    await target('Через 2 часа после еды').fill('4,9')
    assert(await save.isDisabled())
    await target('Через 2 часа после еды').fill('8')
    await save.click()
    await save.waitFor({ state: 'detached' })
    await p.reload()
    await settle(p)
    const people = (await read()).settings.people
    assert.deepEqual(people[0].glucose, { fastingMax: 6, postMealMax: 8, low: 5 })
    assert.deepEqual(people[1].glucose, { fastingMax: 7, postMealMax: 10, low: 3.9 })
    // Копия с одним профилем и сохранившимися личными границами.
    await p.evaluate(async () => {
      const db = await import('/src/db/store.ts')
      const s = await db.loadSettings()
      const local = await new Promise(resolve => {
        const request = indexedDB.open('omron-bp')
        request.onsuccess = () => resolve(request.result)
      })
      await new Promise((resolve, reject) => {
        const tx = local.transaction('meta', 'readwrite')
        tx.objectStore('meta').put({ ...s, people: [{ ...s.people[0], glucose: s.people[1].glucose }] }, 'settings')
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
      })
      local.close()
    })
    await p.reload()
    await settle(p)
    await goConceptRoute(p, 'settings')
    await p.locator('[data-tour=set-targets]').click()
    await target('Норма натощак, ммоль/л').fill('18')
    await target('Через 2 часа после еды').fill('20')
    await target('Порог низкого сахара').fill('2')
    await save.click()
    await save.waitFor({ state: 'detached' })
    await p.reload()
    await settle(p)
    assert.deepEqual((await read()).settings.people[0].glucose, { fastingMax: 18, postMealMax: 20, low: 2 })
    await goConceptRoute(p, 'glucose')
    const sugar = p.locator('form[data-measure-entry=glucose]')
    for (const [text, alert] of [['2,8', /Очень низкий сахар/], ['17,0', /Очень высокий сахар/]]) {
      await button('Натощак', sugar).click()
      if (mobile) {
        for (const key of text) await sugar.locator('[data-key="' + key + '"]').tap()
      } else await sugar.getByPlaceholder('5,4').fill(text)
      await sugar.getByText(alert).waitFor()
      assert.doesNotMatch(await sugar.innerText(), /в норме|цель — ниже/i)
      await sugar.locator('button[type=submit]').click()
      const receipt = p.locator('.reading-receipt')
      await receipt.getByText(alert).waitFor()
      assert.doesNotMatch(await receipt.innerText(), /в норме|при вашей цели/i)
      assert.equal(await receipt.locator('.banner--good').count(), 0)
    }
    console.log(style, 'D13')
    await p.context().close()
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
