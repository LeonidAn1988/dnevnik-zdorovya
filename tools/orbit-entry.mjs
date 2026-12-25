/** URL=http://localhost:5199 node tools/orbit-entry.mjs
 * Disposable contexts only. Actions go through the running application.
 * The second writer in the conflict test uses webStorage directly.
 * IndexedDB is read independently of React, including after a hard reload.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium, webkit } from 'playwright'
import { goConceptRoute, seed, settleAny } from './visual.mjs'

const url = new URL(process.env.URL || 'http://localhost:5199')
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)) {
  throw new Error('Loopback only')
}
const now = Date.parse('2026-08-15T10:30:00+03:00')
const tenths = value => value.toFixed(1).replace('.', ',')
const evidence = process.env.ORBIT_ENTRY_EVIDENCE
if (evidence) mkdirSync(evidence, { recursive: true })
const fixture = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import { webStorage } from './src/platform/web/storage'
      window.entryFixture = webStorage
    `,
  },
  format: 'iife', bundle: true, write: false,
})
const browser = await (process.env.ORBIT_ENTRY_BROWSER === 'webkit' ? webkit : chromium).launch()
const profiles = [
  { width: 390, height: 844, touch: true, theme: 'light', scale: 'normal' },
  { width: 320, height: 640, touch: true, theme: 'dark', scale: 'xlarge' },
  { width: 1280, height: 820, touch: false, theme: 'dark', scale: 'normal' },
]

async function exercise({ width, height, touch, theme, scale }) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: touch, isMobile: touch, colorScheme: theme, locale: 'ru-RU',
    timezoneId: 'Europe/Moscow', serviceWorkers: 'block', reducedMotion: 'reduce', ignoreHTTPSErrors: true,
  })
  await context.addInitScript({ content: fixture.outputFiles[0].text })
  // Keep the run isolated from external sockets and Vite live reloads.
  await context.routeWebSocket('**/*', () => {})
  await context.route('**/*', route => new URL(route.request().url()).origin === url.origin
    ? route.continue() : route.fulfill({ contentType: 'application/json', body: '[]' }))
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.setDefaultTimeout(7500)
  const hit = locator => touch ? locator.tap() : locator.click()
  const button = (where, name) => where.getByRole('button', { name, exact: true })
  const capture = async name => {
    if (!evidence) return
    // Touch events can complete before the reduced-motion transition is painted.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.screenshot({ path: evidence + '/' + width + '-' + name + '.png', animations:'disabled' })
  }
  const bp = page.locator('form[data-measure-entry=bp]')
  const glucose = page.locator('form[data-measure-entry=glucose]')
  const receipt = page.locator('.reading-receipt')
  const editor = page.locator('dialog[open].oe-editor')
  const rows = () => page.evaluate(() => window.entryFixture.allMeasurements())
  const save = form => form.locator('button[type=submit]')
  const key = (k, form = bp) => hit(form.locator('button[data-key="' + k + '"]'))
  const digits = async (value, form = bp) => { for (const k of value) await key(k, form) }
  const ready = async (wanted, form = bp) => {
    assert.equal(await save(form).isEnabled(), wanted, width + ' · ' + await form.innerText())
  }
  const checkFit = async form => {
    // Chromium can widen the layout viewport for an overflowing child.
    // Always check against the actual emulated screen, not just innerWidth.
    const bad = await form.evaluate((node, screenWidth) => [node, ...node.querySelectorAll('.oe-grid,button')]
      .filter(el => el.offsetWidth && (el.getBoundingClientRect().left < -1 ||
        el.getBoundingClientRect().right > Math.min(screenWidth, innerWidth) + 1 || el.scrollWidth > el.clientWidth + 2))
      .map(el => [el.tagName, el.innerText.slice(0, 40), el.getBoundingClientRect().right, el.clientWidth, el.scrollWidth, innerWidth]), width)
    assert.deepEqual(bad, [], 'Cropped measurement or key at ' + width)
    const layout = await page.evaluate(() => innerWidth)
    assert(layout <= width + 1, 'Layout viewport expanded from ' + width + ' to ' + layout)
  }
  const checkValues = async (form, fields) => {
    const labels = fields.kind === 'bp'
      ? {sys: String(fields.sys), dia: String(fields.dia), bpm: String(fields.bpm ?? '—')}
      : {mmol: tenths(fields.mmol)}
    for (const [field, expected] of Object.entries(labels)) {
      const value = form.locator('button[data-field=' + field + '] strong')
      assert.equal(await value.textContent(), expected, field + ' display')
      const box = await value.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const button = el.closest('button')
        const bounds = button.getBoundingClientRect()
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
        const hit = document.elementFromPoint(x, y)
        const clipped = rect.width < 5 || rect.height < 10 || rect.left < bounds.left - 1 ||
          rect.right > bounds.right + 1 || rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1
        return {
          text: el.textContent, width: rect.width, height: rect.height, center: [x,y],
          clipped, hittable: button.contains(hit), target: hit?.className,
          visible: el.checkVisibility({opacityProperty:true,visibilityProperty:true}),
        }
      })
      assert(box.visible && !box.clipped, 'Clipped or hidden display ' + field + ' ' + JSON.stringify(box))
      assert(box.hittable, 'Obscured display ' + field + ' at ' + width + ' ' + JSON.stringify(box))
    }
  }
  const checkReach = async (form, stage) => {
    if (width !== 390) return
    const box = await save(form).evaluate(button => {
      const rect = button.getBoundingClientRect()
      const tabs = document.querySelector('.orb-nav').getBoundingClientRect()
      const lower = Math.min(tabs.top, innerHeight)
      const at = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return {
        scroll: scrollY, top: rect.top, bottom: rect.bottom, lower,
        hit: button.disabled || button.contains(at),
      }
    })
    assert(box.scroll < 1 && box.top >= 0 && box.bottom <= box.lower + 1 && box.hit,
      'Submit requires scrolling or is obscured ' + stage + ' ' + JSON.stringify(box))
  }
  const open = async (route, form) => {
    await goConceptRoute(page, route)
    await form.waitFor()
    await page.evaluate(() => document.fonts.ready)
    await checkFit(form)
  }
  const style = async (name, id) => {
    await hit(button(page, 'Настройки').first())
    await hit(page.locator('[data-tour=set-display] button'))
    await hit(page.getByRole('group', {name:'Оформление приложения'}).getByRole('button', {name:new RegExp('^' + name)}))
    await hit(button(page, 'Применить оформление'))
    await page.locator('html[data-interface=' + id + ']').waitFor()
    await hit(button(page, 'Назад').first())
    await hit(button(page, 'Назад').first())
  }
  const person = async (from, to) => {
    await hit(button(page, 'Чей дневник: ' + from).first())
    await hit(page.locator('dialog[open]').getByText(to, { exact: true }).last())
    await button(page, 'Чей дневник: ' + to).first().waitFor()
    await page.waitForFunction(async name => {
      const s = await window.entryFixture.loadSettings()
      return s.people.find(p => p.id === s.activePerson)?.name === name
    }, to)
    await bp.waitFor()
  }
  const expected = new Map()
  const meals = {
    'after-meal': ['2 часа после еды', '2 ч после еды'],
    'before-meal': ['До еды', 'До еды'],
    fasting: ['Натощак', 'Натощак'],
  }
  const checkReceipt = async row => {
    const owner = row.person === 'p2' ? 'Борис' : 'Анна'
    await receipt.filter({ hasText: owner }).waitFor()
    const text = await receipt.innerText()
    if (row.kind === 'bp') {
      assert(text.includes(row.sys + '/' + row.dia + ' мм'), text)
      if (row.bpm === null) assert.doesNotMatch(text, /пульс/i)
      else assert(text.includes('пульс ' + row.bpm), text)
    } else {
      assert(text.includes('Записано: ' + tenths(row.mmol) + ' ммоль/л'), text)
      assert(text.includes(meals[row.context][0]), text)
    }
  }
  const remember = async (form, fields, other = false) => {
    await ready(true, form)
    await checkFit(form)
    await checkValues(form, fields)
    const before = await rows()
    assert.equal(before.length, expected.size, 'A draft unexpectedly created a reading')
    await hit(save(form))
    await checkReceipt({ ...fields, person: other ? 'p2' : 'p1' })
    const after = await rows()
    const fresh = after.filter(r => !expected.has(r.id))
    assert.equal(fresh.length, 1, 'Expected one new measurement')
    const row = fresh[0]
    for (const [k,v] of Object.entries({ ...fields, person: other ? 'p2' : 'p1', user: other ? 2 : 1, source: 'manual' })) {
      assert.equal(row[k], v, 'Wrong ' + k + ' for ' + JSON.stringify(fields))
    }
    expected.set(row.id, row)
    await ready(false, form)
    return row
  }
  const pressure = (sys, dia, bpm = null, other = false) => remember(bp, { kind:'bp', sys, dia, bpm }, other)
  const persisted = async () => {
    const all = await rows()
    assert.equal(all.length, expected.size)
    for (const r of all) assert.deepEqual(r, expected.get(r.id), 'Unexpected change to ' + r.id)
  }
  const historyRow = row => page.locator('.readings-table tbody tr')
    .filter({ has: page.locator('td[data-col=note]').filter({ hasText: row.note }) })
  const checkHistory = async row => {
    const item = historyRow(row)
    assert.equal(await item.count(), 1, 'Expected one history row for ' + row.note)
    const cell = async column => (await item.locator('td[data-col=' + column + ']').textContent()).trim()
    const time = new Date(row.ts).toLocaleTimeString('ru-RU', { timeZone:'Europe/Moscow', hour:'2-digit', minute:'2-digit' })
    assert((await cell('when')).includes(time), 'History time did not update')
    if (row.kind === 'bp') {
      assert.equal(await cell('val'), row.sys + '/' + row.dia)
      assert.equal(await cell('bpm'), row.bpm === null ? '—' : row.bpm + ' уд/мин')
      assert.match(await cell('marks'), /правая рука/)
    } else {
      assert.equal(await cell('val'), tenths(row.mmol))
      assert.equal(await cell('bpm'), meals[row.context][1])
    }
  }
  const beginEdit = async (row, fromList = false) => {
    const action = fromList ? historyRow(row).locator('button.row-edit') : button(receipt, 'Исправить запись')
    if (fromList) await action.evaluate(el => el.scrollIntoView({ block:'center', behavior:'instant' }))
    await hit(action)
    await editor.locator('.oe-grid').waitFor()
    assert((await editor.innerText()).includes(row.person === 'p2' ? 'Борис' : 'Анна'), 'Wrong editor owner')
    await checkFit(editor)
    await checkValues(editor, row)
    if (width === 390) {
      const blocked = await editor.evaluate(dialog => [...dialog.querySelectorAll('button')]
        .filter(el => {
          if (!el.offsetWidth || el.disabled) return false
          const box = el.getBoundingClientRect()
          return box.top < 0 || box.bottom > innerHeight + 1 ||
            !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }).map(el => el.getAttribute('aria-label') || el.innerText))
      assert.deepEqual(blocked, [], 'Editor buttons require scrolling at 390×844')
    }
    if (row.kind === 'glucose') {
      assert.equal(await editor.locator('[data-meal][aria-pressed=true]').getAttribute('data-meal'), row.context)
    }
  }
  const cancelEdit = async row => {
    await hit(button(editor, 'Отмена'))
    await editor.waitFor({ state:'hidden' })
    await checkReceipt(row)
    await persisted()
  }
  const changeDetails = async (kind, time, note) => {
    await hit(editor.locator('button.oe-details'))
    const details = editor.locator('dialog[open].oe-dialog')
    const when = details.locator('input[type=datetime-local]')
    await when.fill('2026-08-16T10:01')
    assert(await button(details,'Готово').isDisabled(), 'Future measurement allowed')
    await when.fill('2026-08-15T' + time)
    if (kind === 'bp') await details.getByLabel('Рука').selectOption('right')
    await details.getByLabel('Примечание').fill(note)
    await hit(button(details, 'Готово'))
    await details.waitFor({ state:'hidden' })
    return { note, ts: Date.parse('2026-08-15T' + time + ':00+03:00') }
  }
  const applyEdit = async (row, patch) => {
    const next = { ...row, ...patch }
    await checkValues(editor, next)
    await ready(true, editor)
    const submit = editor.locator('button.oe-save[type=submit]')
    assert.match(await submit.innerText(), /Сохранить/)
    await hit(submit)
    await editor.waitFor({ state:'hidden' })
    const actual = (await rows()).find(r => r.id === row.id)
    assert(actual && actual.updatedAt >= row.updatedAt, 'Edited measurement lost its ID or revision')
    // Compare the entire record: owner, device user, source and all untouched
    // fields must survive both the receipt and list paths.
    assert.deepEqual(actual, { ...next, updatedAt:actual.updatedAt })
    expected.set(row.id, actual)
    await persisted()
    await checkReceipt(actual)
    if (actual.note) await checkHistory(actual)
    return actual
  }
  const removeAndUndo = async row => {
    await beginEdit(row, true)
    await hit(button(editor, 'Удалить запись'))
    await hit(button(editor, 'Да, удалить'))
    await editor.waitFor({ state:'hidden' })
    const undo = page.getByRole('status').filter({ hasText:'Запись удалена.' })
    await undo.waitFor()
    expected.delete(row.id)
    await persisted()
    assert.equal(await historyRow(row).count(), 0)
    await hit(button(undo, 'Вернуть'))
    await undo.waitFor({ state:'hidden' })
    // An undo intentionally uses a new ID so the old tombstone remains
    // valid for account sync. No second copy may reappear on reload.
    const id = 'restored:' + row.id
    const restored = (await rows()).find(r => r.id === id)
    assert(restored, 'Undo did not restore ' + row.kind)
    assert.deepEqual(restored, { ...row, id, updatedAt:restored.updatedAt })
    expected.set(id, restored)
    await persisted()
    await checkHistory(restored)
  }
  const secondWriter = async (before, patch) => {
    const after = { ...before, ...patch }
    await page.evaluate(({ before, after }) =>
      window.entryFixture.putMeasurements([after], false, true, before), { before, after })
    expected.set(after.id, after)
    return after
  }
  const reloadPressure = async () => {
    await page.reload()
    await page.locator('.app[data-style=orbit]').waitFor()
    await open('bp', bp)
    await persisted()
  }
  const meal = glucose.locator('[data-meal=after-meal]')
  const chooseMeal = async () => {
    await hit(meal)
    assert.equal(await meal.getAttribute('aria-pressed'), 'true')
  }
  const sugar = async (value, enabled = true) => {
    await ready(enabled, glucose)
    await checkValues(glucose, { kind:'glucose', mmol:value })
    if (enabled) assert.equal((await save(glucose).innerText()).trim(), 'Записать ' + tenths(value))
  }
  const sugarKey = k => key(k, glucose)
  const sugarDigits = async value => {
    if (!touch && (value === '123' || value.includes('.'))) {
      await glucose.locator('button[data-key="1"]').focus()
      await page.keyboard.type(value)
    } else await digits(value, glucose)
  }
  try {
    await page.clock.setFixedTime(new Date(now))
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    await settleAny(page)
    await seed(page, now)
    await page.evaluate(async ({ theme, scale }) => {
      const db = window.entryFixture
      const settings = await db.loadSettings()
      await db.saveSettings({
        ...settings, interfaceStyle:'orbit', theme, textScale:scale, identityConfirmed:true,
        guideOffered:true, trackGlucose:true, startTab:'overview', remindersOn:false,
        sections:{ bp:true, glucose:true, intake:true, cabinet:true, overview:true },
        people:[{ id:'p1', name:'Анна', deviceUser:1 }, { id:'p2', name:'Борис', deviceUser:2 }],
        activePerson:'p1',
      })
    }, { theme, scale })
    await page.reload()
    await page.locator('.orbit-home').waitFor()
    for (const row of await rows()) expected.set(row.id, row)
    const seeded = expected.size
    await open('bp', bp)
    await ready(false)
    await capture('empty')
    await checkReach(bp, 'before typing')
    await digits('9863')
    await ready(true)
    await capture('no-pulse')
    await checkReach(bp, 'without pulse')
    const emptyPulse = await pressure(98,63)
    await capture('receipt')
    await beginEdit(emptyPulse)
    await capture('editor-bp-empty-pulse')
    await key('clear', editor)
    await ready(false, editor)
    await hit(button(editor, 'Вернуть'))
    await checkValues(editor, emptyPulse)
    await hit(editor.locator('[data-field=bpm]'))
    await key('7', editor)
    await ready(false, editor)
    await cancelEdit(emptyPulse)

    await beginEdit(emptyPulse)
    await key('1', editor)
    await ready(false, editor)
    await hit(button(editor, 'Вернуть'))
    await checkValues(editor, emptyPulse)
    await hit(editor.locator('[data-field=sys]'))
    await digits('99', editor)
    await checkValues(editor, { ...emptyPulse, sys:99 })
    await hit(editor.locator('[data-field=bpm]'))
    await digits('105', editor)
    const bpDetails = await changeDetails('bp', '09:17', 'Утренний замер')
    await capture('editor-bp-single')
    const corrected = await applyEdit(emptyPulse, { sys:99, bpm:105, arm:'right', ...bpDetails })
    await beginEdit(corrected, true)
    await hit(button(editor, 'Удалить запись'))
    assert(await save(editor).evaluate(el => el.disabled || !!el.closest('[inert]')))
    await hit(button(editor, 'Оставить'))
    await checkValues(editor, corrected)
    await persisted()
    await digits('98104', editor)
    await ready(false, editor)
    await cancelEdit(corrected)

    await beginEdit(corrected, true)
    // Retyping both pressures must not silently erase the recorded pulse.
    await digits('166104', editor)
    await ready(false, editor)
    await capture('editor-bp-await-pulse')
    await hit(button(editor, 'Без пульса'))
    await ready(true, editor)
    await hit(button(editor, 'Вернуть'))
    await checkValues(editor, corrected)
    await digits('166104102', editor)
    await checkValues(editor, { kind:'bp', sys:166, dia:104, bpm:102 })
    await ready(true, editor)
    await capture('editor-bp-replace')
    await hit(button(editor, 'Без пульса'))
    const finalBp = await applyEdit(corrected, { sys:166, dia:104, bpm:null })
    await page.evaluate(() => window.scrollTo({ top:0, behavior:'instant' }))
    await digits('9864105')
    await pressure(98,64,105)
    await digits('1288272')
    await pressure(128,82,72)
    await digits('165104')
    await pressure(165,104)
    await digits('166104102')
    await ready(true)
    await capture('three-digits')
    await pressure(166,104,102)
    await digits('1288272')
    await hit(bp.locator('button[data-field=sys]'))
    await digits('98')
    await pressure(98,82,72)
    await digits('22020')
    await key('next')
    await digits('120')
    await ready(true)
    await key('edit')
    await hit(bp.locator('dialog[open] [data-edit=dia]'))
    await digits('104')
    await key('clear')
    await ready(false)
    await hit(button(bp, 'Вернуть'))
    await ready(true)
    await checkValues(bp, { kind:'bp', sys:220, dia:104, bpm:120 })
    await key('clear')
    await digits('12882')
    await ready(true)
    await key('7')
    await ready(false)
    await key('back')
    await ready(true)
    await key('back')
    await ready(false)
    await key('2')
    await pressure(128,82)
    for (const invalid of ['9898', '98104', '1288219', '12882251', '12882729']) {
      await digits(invalid)
      await ready(false)
      await key('clear')
    }
    await persisted()
    // The same eight digits describe two different legal readings. Until the
    // user chooses the boundary, neither a write nor a next digit is possible.
    for (const choice of ['first', 'third']) {
      const keyboard = !touch && choice === 'third'
      if (keyboard) {
        await bp.locator('button[data-key="2"]').focus()
        await page.keyboard.type('220201')
      } else await digits('220201')
      await ready(false)
      assert(await bp.locator('button[data-key="2"]').isDisabled())
      if (choice === 'first') await capture('boundary')
      await key(choice)
      if (keyboard) await page.keyboard.type('20')
      else await digits('20')
      if (choice === 'first') await pressure(220,20,120)
      else await pressure(220,201,20)
    }
    await digits('128')
    await hit(bp.locator('[data-hand=left]'))
    await open('glucose', glucose)
    await checkReach(glucose, 'before glucose')
    let finalGlucose
    // Independent expectations: a trailing zero is part of the display,
    // even though IndexedDB stores 5,0 as the number 5.
    for (const [typed, mmol] of [
      ['56',5.6], ['123',12.3], ['50',5], ['100',10], ['06',0.6], ['500',50],
      ['5,6',5.6], [touch ? '12,3' : '12.3',12.3], ['12',1.2],
    ]) {
      await sugarDigits(typed)
      assert.equal(await glucose.locator('[data-meal][aria-pressed=true]').count(), 0, 'Previous meal leaked')
      await sugar(mmol, false)
      await chooseMeal()
      await sugar(mmol)
      if (typed === '56') {
        await capture('glucose')
        await checkReach(glucose, 'with meal')
      }
      if (typed === '123') await capture('glucose-auto-123')
      if (typed === '12') {
        assert.equal(await glucose.locator('.oe-assessment').count(), 0)
        assert.doesNotMatch(await glucose.innerText(), /очень низкий сахар/i)
      }
      const saved = await remember(glucose, { kind:'glucose', mmol, context:'after-meal' })
      if (typed === '56') {
        await beginEdit(saved)
        await digits('501', editor)
        await ready(false, editor)
        await hit(editor.locator('[data-meal=night]'))
        await cancelEdit(saved)
        await beginEdit(saved)
        await digits('123', editor)
        await hit(editor.locator('[data-meal=before-meal]'))
        const details = await changeDetails('glucose', '09:19', 'Перед завтраком')
        await capture('editor-glucose-auto')
        const changed = await applyEdit(saved, { mmol:12.3, context:'before-meal', ...details })
        await beginEdit(changed, true)
        await hit(editor.locator('[data-field=mmol]'))
        await digits('5,8', editor)
        await hit(editor.locator('[data-meal=fasting]'))
        await capture('editor-glucose-manual')
        finalGlucose = await applyEdit(changed, { mmol:5.8, context:'fasting' })
        await page.evaluate(() => window.scrollTo({ top:0, behavior:'instant' }))
      }
      if (typed === '123') await capture('glucose-receipt')
      if (typed === '12') assert.match(await receipt.innerText(), /очень низкий сахар/i)
    }

    // The context is set before testing malformed input, otherwise its
    // absence would disable the submit button even for a broken parser.
    await chooseMeal()
    for (const invalid of ['5','05','056','501','1234','5,,6','5,6,','12,34']) {
      await sugarDigits(invalid)
      assert.equal(await meal.getAttribute('aria-pressed'), 'true')
      await ready(false, glucose)
      if (invalid === '501') await capture('glucose-invalid')
      await sugarKey('clear')
    }
    await persisted()
    // Backspace removes one typed key. An automatic separator moves with
    // the digits, an explicit one remains until it is deleted.
    await sugarDigits('123')
    await sugarKey('back')
    await sugar(1.2)
    await sugarKey('back')
    await ready(false, glucose)
    await sugarDigits('2,')
    await ready(false, glucose)
    await sugarKey('3')
    await sugar(12.3)
    await sugarKey('back')
    await ready(false, glucose)
    assert.equal(await glucose.locator('[data-field=mmol] strong').textContent(), '12,')
    await sugarKey('back')
    await sugar(1.2)
    await sugarKey('clear')
    await persisted()
    await open('bp', bp)
    await digits('82')
    await ready(true)
    await person('Анна','Борис')
    await ready(false)
    assert.equal(await receipt.count(), 0, 'Receipt exposed to another owner')
    await digits('9762')
    const otherOwner = await pressure(97,62,null,true)
    await beginEdit(otherOwner)
    await digits('966299', editor)
    await applyEdit(otherOwner, { sys:96, bpm:99 })
    await person('Борис','Анна')
    await ready(true)
    await hit(bp.locator('[data-hand=right]'))
    await digits('102')
    await pressure(128,82,102)
    await page.reload()
    await page.locator('.app[data-style=orbit]').waitFor()
    await persisted()
    await open('bp',bp)
    await ready(false)
    await checkHistory(finalBp)
    if (width === 390) {
      await digits('9863')
      await style('Ритм','rhythm')
      const pulseWheel = bp.getByRole('spinbutton',{name:'Пульс'})
      await pulseWheel.waitFor()
      await page.waitForTimeout(480)
      assert.equal(await pulseWheel.getAttribute('aria-valuenow'), null)
      await style('Орбита','orbit')
      await ready(true)
      await checkValues(bp,{kind:'bp',sys:98,dia:63,bpm:null})
      await persisted()
    }
    if (!touch) {
      // Changing styles cannot silently confirm a partial number or discard a digit.
      await digits('220201')
      await style('Ритм','rhythm')
      // The other styles still use text fields, including pasted fractions.
      await hit(historyRow(finalBp).locator('button.row-edit'))
      const legacy = page.locator('form.editrow')
      const pulse = legacy.getByLabel('Пульс', {exact:true})
      assert.equal(await pulse.inputValue(), '')
      await pulse.fill('7')
      await hit(button(legacy,'Сохранить'))
      await legacy.getByRole('alert').filter({ hasText:/пульс/i }).waitFor()
      await pulse.fill('')
      await legacy.getByLabel('Верхнее',{exact:true}).fill('168.4')
      await hit(button(legacy,'Сохранить'))
      await legacy.getByRole('alert').filter({ hasText:'целое число' }).waitFor()
      await hit(button(legacy,'Отмена'))
      await legacy.waitFor({ state:'hidden' })
      await page.evaluate(() => window.scrollTo({ top:0, behavior:'instant' }))
      await hit(save(bp))
      await bp.getByText(/незавершённое число/).first().waitFor()
      await persisted()
      await style('Орбита','orbit')
      await ready(false)
      await key('third')
      await ready(true)
      await hit(bp.locator('button[data-field=sys]'))
      await style('Ясно','clear')
      await hit(save(bp))
      await bp.getByText(/незавершённое число/).first().waitFor()
      await persisted()
      await style('Орбита','orbit')
      await digits('230')
      await checkValues(bp, {kind:'bp', sys:230, dia:201, bpm:null})
    }
    if (width === 390 || !touch) {
      await open('glucose',glucose)
      await chooseMeal()
      await sugarDigits('123')
      await sugar(12.3)
      await style('Ритм','rhythm')
      if (touch) {
        const wheel = glucose.getByRole('spinbutton',{name:'Сахар'})
        await wheel.waitFor()
        await page.waitForTimeout(480)
        assert.equal(await wheel.getAttribute('aria-valuenow'), '12.3')
      } else {
        assert.equal((await glucose.locator('input[inputmode=decimal]').inputValue()).replace('.', ','), '12,3')
      }
      await style('Орбита','orbit')
      await sugar(12.3)
      await sugarKey('back')
      await sugar(1.2)
      await sugarKey('clear')
      if (!touch) {
        await style('Ясно','clear')
        await glucose.locator('input[inputmode=decimal]').fill('12')
        await style('Орбита','orbit')
        await sugar(12)
        await sugarKey('clear')
        await style('Ясно','clear')
        await glucose.locator('input[inputmode=decimal]').fill('12345')
        await style('Орбита','orbit')
        for (let i=0; i<3; i++) {
          await ready(false,glucose)
          await sugarKey('back')
        }
        await sugar(12)
        await sugarKey('clear')
      }
      // Neither a single auto digit nor a manual trailing separator can
      // become a valid legacy whole number just by changing appearance.
      for (const partial of ['5','5,']) {
        await sugarDigits(partial)
        await ready(false, glucose)
        await style('Живой дневник','journal')
        assert.equal(await glucose.locator('.chip[aria-pressed=true]').count(), 1)
        if (await save(glucose).isEnabled()) {
          await hit(save(glucose))
          await glucose.getByRole('alert').filter({ hasText: /десят|незаверш|допиш|продолж/i }).first().waitFor()
        }
        await persisted()
        await style('Орбита','orbit')
        await ready(false, glucose)
        await sugarKey('6')
        await sugar(5.6)
        await sugarKey('clear')
      }
      await persisted()
    }
    // A competing edit in the same millisecond must survive a stale form.
    // The failed save must also leave the user's correction open for review.
    await reloadPressure()
    await beginEdit(finalBp, true)
    await hit(editor.locator('[data-field=sys]'))
    await digits('169', editor)
    await ready(true, editor)
    const remote = await secondWriter(finalBp, { sys:171, note:'Обновление на втором экране' })
    await hit(save(editor))
    await editor.getByRole('alert').filter({ hasText:/Измерение изменилось/i }).first().waitFor()
    await checkValues(editor, { ...finalBp, sys:169 })
    await capture('editor-conflict')
    await persisted()
    await hit(button(editor, 'Отмена'))
    await editor.waitFor({ state:'hidden' })
    await reloadPressure()
    await checkHistory(remote)
    await beginEdit(remote, true)
    await hit(button(editor, 'Удалить запись'))
    const newer = await secondWriter(remote, { sys:172, note:'Поправка перед удалением' })
    await hit(button(editor, 'Да, удалить'))
    const conflict = editor.getByRole('alert').filter({ hasText:/Удаление отменено/i }).first()
    await conflict.waitFor()
    assert(await conflict.evaluate(el => !el.closest('[inert]')), 'Deletion error hidden by inert')
    await capture('editor-delete-conflict')
    await persisted()
    await hit(button(editor, 'Отмена'))
    await editor.waitFor({ state:'hidden' })
    await reloadPressure()
    await checkHistory(newer)
    await removeAndUndo(newer)
    await open('glucose', glucose)
    await removeAndUndo(finalGlucose)
    await page.reload()
    await page.locator('.app[data-style=orbit]').waitFor()
    await persisted()
    assert.deepEqual(errors, [])
    const added = expected.size - seeded
    assert.equal(added, 20)
    console.log('OK · Orbit',width,theme,scale,touch?'touch':'mouse','·',added,'new readings, 5 receipt/list edits, stale edit/delete blocked, 2 delete/undo, auto/manual decimal, ambiguity, null pulse, profiles and IndexedDB reload')
  } catch (error) {
    await capture('error').catch(()=>{})
    console.error(width+' · '+page.url(), await page.locator('form[data-measure-entry],dialog[open].oe-editor').allInnerTexts().catch(()=>[]))
    throw error
  } finally { await context.close() }
}

try {
  const width = Number(process.env.ORBIT_ENTRY_WIDTH ?? 0)
  const selected = profiles.filter(p => !width || p.width === width)
  assert(selected.length, 'Unknown ORBIT_ENTRY_WIDTH')
  for (const profile of selected) await exercise(profile)
} finally { await browser.close() }
