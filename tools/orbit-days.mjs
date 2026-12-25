// URL=http://localhost:5199 ORBIT_DAY_EVIDENCE=tools/out/edit-067/devdays node tools/orbit-days.mjs
// Только временные контексты Playwright. Источником и контрольным слепком служит IndexedDB.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium, webkit } from 'playwright'
import { settleAny } from './visual.mjs'

const url = new URL(process.env.URL || 'http://localhost:5199')
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)) {
  throw new Error('Loopback only')
}
const evidence = process.env.ORBIT_DAY_EVIDENCE
if (evidence) mkdirSync(evidence, { recursive: true })
const today = '2027-01-01', yesterday = '2026-12-31', empty = '2026-12-30', leap = '2024-02-29'
const shared = '2026-12-29'
const cardDoses = ['5 мг', '10 мг', '5 мг', '']
const at = (date, time) => Date.parse(date + 'T' + time + '+03:00')
const now = at(today, '10:30')
const profiles = [
  { width: 390, height: 844, touch: true, theme: 'light', scale: 'normal' },
  { width: 320, height: 640, touch: true, theme: 'dark', scale: 'xlarge' },
  { width: 1280, height: 820, touch: false, theme: 'dark', scale: 'normal' },
  { width: 1024, height: 768, touch: false, theme: 'light', scale: 'xlarge' },
]

function fixtures({ theme, scale }) {
  const bp = (id, person, user, ts, sys, dia, bpm) =>
    ({ id, kind: 'bp', person, user, ts, source: 'manual', sys, dia, bpm, ihb: false, mov: false })
  const glucose = (id, person, user, ts, mmol) =>
    ({ id, kind: 'glucose', person, user, ts, source: 'manual', mmol, context: 'fasting' })
  return {
    settings: {
      interfaceStyle: 'orbit', theme, textScale: scale, startTab: 'overview',
      onboarded: true, identityConfirmed: true, guideOffered: true, trackGlucose: true, remindersOn: false,
      sections: { overview: true, bp: true, glucose: true, intake: true, cabinet: true },
      people: [
        { id: 'p1', name: 'Анна', deviceUser: 1 },
        { id: 'p2', name: 'Борис', deviceUser: 2 },
        { id: 'p3', name: 'Вера', deviceUser: null },
      ],
      activePerson: 'p1',
    },
    readings: [
      // Явный владелец важнее номера кнопки. Старые записи привязаны к кнопке.
      bp('a-now', 'p1', 2, at(today, '00:00'), 118, 76, 72),
      glucose('a-future', 'p1', 1, at(today, '11:00'), 7.3),
      glucose('a-last', 'p1', 1, at(yesterday, '23:59:59.999'), 6.7),
      { ...bp('a-bp', 'p1', 1, at(yesterday, '08:00'), 98, 63, null), arm: 'left', note: 'После прогулки' },
      glucose('a-gl', 'p1', 1, at(yesterday, '08:00'), 5.4),
      bp('a-legacy', undefined, 1, at(yesterday, '00:00'), 119, 78, 105),
      bp('a-leap', 'p1', 1, at(leap, '17:15'), 121, 82, 71),
      glucose('b-now', 'p2', 2, at(today, '09:15'), 5.8),
      bp('b-bp', 'p2', 1, at(yesterday, '08:00'), 127, 81, 69),
      glucose('b-legacy', undefined, 2, at(empty, '10:25'), 5.9),
    ],
    medicines: ['Альфа', 'Бета', 'Гамма', 'гамма', 'Гамма', 'Гамма'].map((name, i) => ({
      id: 'box-' + i, name, dose: i < 2 ? '5 мг' : cardDoses[i - 2], form: 'Таблетки', packSize: 20,
      stockUnit: 'piece', doseUnit: 'piece', left: 18, expires: null,
    })),
    // У Анны вечерняя доза без отметки, у Бориса всё отмечено, у Веры нет плана.
    regimens: ['p1', 'p2'].map((person, i) => ({
      id: 'course-' + i, medicineId: 'box-' + i, person, since: at(yesterday, '00:00'),
      times: i ? ['08:00'] : ['08:00', '19:00'], perTime: 1,
      taken: [at(yesterday, '08:00'), ...(i ? [] : [at(yesterday, '19:00')]), at(today, '08:00')],
      // Повторная проекция той же отметки и отмена поверх старой записи в taken.
      intakeState: i ? undefined : {
        [at(yesterday, '08:00')]: { at: at(yesterday, '08:10'), taken: true, day: yesterday },
        [at(yesterday, '19:00')]: { at: at(yesterday, '19:10'), taken: false, day: yesterday },
      },
    })).concat(cardDoses.map((_, i) => ({
      // На дату приёма дозировка и схема могли быть другими.
      id: 'extra-' + i, medicineId: 'box-' + (i + 2), person: 'p1',
      since: at(shared, '00:00'), endsAt: at(shared, '00:00'), scheduleUpdatedAt: now,
      times: ['09:00'], perTime: 3, taken: [at(shared, '09:00')],
    }))),
  }
}

async function diary(page, seed) {
  return page.evaluate(async data => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('omron-bp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const tables = ['medicines', 'regimens', 'readings', 'tombstones', 'labs']
      const tx = db.transaction([...tables, 'meta'], data ? 'readwrite' : 'readonly')
      if (data) {
        tx.objectStore('meta').put(data.settings, 'settings')
        for (const table of tables) for (const row of data[table] ?? []) tx.objectStore(table).put(row)
      }
      const reads = tables.map(table => tx.objectStore(table).getAll())
      const settings = tx.objectStore('meta').get('settings')
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      return {
        ...Object.fromEntries(tables.map((table, i) => [table, reads[i].result])),
        activePerson: settings.result.activePerson,
        people: settings.result.people,
        glucoseTimers: settings.result.glucoseTimers,
        mealTimers: settings.result.mealTimers,
      }
    } finally { db.close() }
  }, seed)
}

const annaToday = [
  ['pill-course-0-08:00', 'pill', '08:00', 'Альфа'],
  ['a-now', 'bp', '00:00', '118/76'],
]
const annaYesterday = [
  ['a-last', 'glucose', '23:59', '6,7'],
  ['a-bp', 'bp', '08:00', '98/63'],
  ['a-gl', 'glucose', '08:00', '5,4'],
  ['pill-course-0-08:00', 'pill', '08:00', 'Альфа'],
  ['a-legacy', 'bp', '00:00', '119/78'],
]

async function exercise(browser, profile) {
  const { width, height, theme, scale, touch } = profile
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: touch, isMobile: touch, colorScheme: theme,
    timezoneId: 'Europe/Moscow', locale: 'ru-RU', reducedMotion: 'reduce',
    serviceWorkers: 'block', ignoreHTTPSErrors: true,
  })
  await context.routeWebSocket('**/*', () => {})
  await context.route('**/*', route => new URL(route.request().url()).origin === url.origin
    ? route.continue() : route.fulfill({ contentType: 'application/json', body: '[]' }))
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    // WebKit считает неподдерживаемый параметр Android-клавиатуры в viewport ошибкой.
    if (browser.browserType() === webkit && msg.text() === 'Viewport argument key "interactive-widget" not recognized and ignored.') return
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.setDefaultTimeout(7500)
  const hit = locator => touch ? locator.tap() : locator.click()
  const button = (where, name) => where.getByRole('button', { name, exact: true })
  const home = page.locator('.orbit-home')
  const opener = home.locator('[data-open-day]')
  const sheet = page.locator('dialog.oh-sheet[open]')
  const prev = sheet.locator('[data-day-prev]')
  const next = sheet.locator('[data-day-next]')
  const date = sheet.locator('[data-day-date]')
  const back = sheet.locator('[data-day-today]')
  const editor = page.locator('dialog[open].oe-editor')
  const details = page.locator('dialog[open].oe-dialog')
  const timeField = details.locator('input[type=datetime-local]')
  const edit = async (id, time) => {
    await hit(sheet.locator('[data-day-edit="' + id + '"]'))
    if (id === 'a-bp') assert.equal(await editor.locator('[data-field=bpm] strong').textContent(), '—')
    await hit(editor.locator('button.oe-details'))
    assert.equal(await timeField.inputValue(), yesterday + 'T' + time)
  }
  const acceptDetails = async () => {
    await hit(button(details, 'Готово'))
    await details.waitFor({ state: 'detached' })
  }
  const capture = async name => {
    if (!evidence) return
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.screenshot({ path: evidence + '/' + width + '-' + name + '.png', animations: 'disabled' })
  }
  const fit = async where => {
    const issues = await where.evaluate((root, touch) => {
      const results = []
      const small = touch ? 44 : 24
      const selector = root.tagName === 'DIALOG'
        ? 'button, input[type=date], .oh-calendar, [data-day-item], .sheet__body'
        : '[data-open-day], [data-open-yesterday]'
      for (const el of root.querySelectorAll(selector)) {
        const { left, right, width, height } = el.getBoundingClientRect()
        if (!width || !height) continue
        if (left < -1 || right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 2 ||
            (el.matches('button,input') && Math.min(width, height) < small - 0.1)) {
          results.push([el.getAttribute('aria-label') || el.innerText.slice(0, 40), left, width, height, el.scrollWidth])
        }
        if (el.hasAttribute('data-open-day')) {
          const box = el.getBoundingClientRect()
          for (const other of root.querySelectorAll('.day-face text, .day-center, [data-orbit-event], [data-watch]')) {
            const r = other.getBoundingClientRect()
            if (r.width && r.height && r.right > left && r.left < right && r.top < box.bottom && r.bottom > box.top)
              results.push(['Наезжает на «Весь день»', other.getAttribute('aria-label') ?? other.textContent])
          }
        }
      }
      if (document.documentElement.scrollWidth > innerWidth + 1) results.push('Горизонтальная прокрутка')
      return results
    }, touch)
    assert.deepEqual(issues, [], 'Размер и границы кнопок на ширине ' + width)
  }
  const day = async (ymd, person = 'Анна') => {
    await sheet.locator('[data-orbit-day="' + ymd + '"]').waitFor()
    assert((await sheet.innerText()).includes(person), 'Нет имени ' + person)
    assert.equal(await date.inputValue(), ymd)
    assert((await sheet.locator('.oh-calendar > span').textContent()).includes(ymd.slice(0, 4)), 'Дата без года')
    assert.equal(await date.getAttribute('max'), today)
    assert.equal(await next.isDisabled(), ymd === today)
    assert.equal(await prev.isEnabled(), true)
    assert.equal(await prev.and(button(sheet, 'Предыдущий день')).count(), 1)
    assert.equal(await next.and(button(sheet, 'Следующий день')).count(), 1)
    assert.equal(await date.and(sheet.getByLabel('Выбрать дату', { exact: true })).count(), 1)
    if (ymd !== today) assert.equal(await back.and(button(sheet, 'Сегодня')).count(), 1)
    await fit(sheet)
  }
  const entries = async expected => {
    const items = await sheet.locator('[data-day-item]').evaluateAll(nodes => nodes.map(node => ({
      id: node.dataset.dayItem, kind: node.dataset.dayKind,
      time: node.querySelector('time')?.textContent, text: node.innerText.replace(/\s+/g, ' '),
    })))
    // Сравниваем и число строк, и точные ID. Совпадающая минута не объединяет события.
    assert.deepEqual(items.map(item => item.id).sort(), expected.map(row => row[0]).sort())
    assert.deepEqual(items.map(item => item.time), expected.map(row => row[2]))
    for (const [id, kind, time, value] of expected) {
      const item = items.find(row => row.id === id)
      assert.equal(item.kind, kind, id)
      assert(item.time === time && item.text.includes(value), id + ' · ' + item.text)
      if (id === 'a-bp') assert.doesNotMatch(item.text, /пульс/i)
      if (id === 'a-legacy') assert.match(item.text, /пульс 105/i)
    }
    const edits = await sheet.locator('[data-day-edit]').evaluateAll(nodes => nodes.map(node => node.dataset.dayEdit))
    assert.deepEqual(edits.sort(), expected.filter(row => row[1] !== 'pill').map(row => row[0]).sort())
    if (!expected.length) assert.match(await sheet.innerText(), /нет записей|записей.*нет|нет.*запис/i)
    await fit(sheet)
  }
  const open = async (person, keyboard = false) => {
    await opener.waitFor()
    await fit(home)
    assert.equal(await opener.and(button(home, 'Весь день')).count(), 1)
    assert.equal(await opener.getAttribute('aria-haspopup'), 'dialog')
    if (keyboard) await opener.press('Enter')
    else await hit(opener)
    await day(today, person)
    assert(await sheet.evaluate(el => el.contains(document.activeElement)), 'Фокус вне окна')
  }
  const close = async (escape = false) => {
    if (escape) await page.keyboard.press('Escape')
    else await hit(button(sheet, 'Закрыть'))
    await sheet.waitFor({ state: 'detached' })
    await opener.waitFor()
    if (escape) assert.equal(await opener.evaluate(el => el === document.activeElement), true, 'Фокус после Escape')
  }
  const records = async (expected, active = false) => {
    const tab = button(sheet, 'Записи · ' + expected.length)
    if (!active && await tab.getAttribute('aria-pressed') !== 'true') await hit(tab)
    assert.equal(await tab.getAttribute('aria-pressed'), 'true')
    await entries(expected)
  }
  const switchPerson = async (from, to) => {
    await hit(button(page, 'Чей дневник: ' + from).first())
    await hit(page.locator('dialog[open]').getByText(to, { exact: true }).last())
    await button(page, 'Чей дневник: ' + to).first().waitFor()
  }
  try {
    await page.clock.setFixedTime(new Date(now))
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    await settleAny(page)
    await diary(page, fixtures(profile))
    await page.reload()
    await home.locator('.day-dial').waitFor()
    await page.evaluate(() => document.fonts.ready)
    const original = await diary(page)
    assert.equal(original.activePerson, 'p1')
    assert.equal(await home.getAttribute('data-desktop'), String(!touch))
    await capture('home')
    await open('Анна', !touch)
    assert(await date.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return document.elementFromPoint(x + width / 2, y + height / 2) === el
    }), 'Подпись даты перехватывает нажатие')
    await records(annaToday)
    await capture('today')
    await hit(button(sheet, 'Расписание'))
    assert.equal(await button(sheet, 'Расписание').getAttribute('aria-pressed'), 'true')
    if (touch) await hit(prev)
    else await prev.press('Enter')
    await day(yesterday)
    await entries(annaYesterday)
    await capture('yesterday')
    // Два разных редактора открывают выбранную запись. Отмена сохраняет и дату, и данные.
    for (const [id, time] of [['a-bp', '08:00'], ['a-last', '23:59']]) {
      await edit(id, time)
      await acceptDetails()
      await hit(editor.locator('button[data-key=back]'))
      await hit(button(editor, 'Отмена'))
      await editor.waitFor({ state: 'detached' })
      await day(yesterday)
      await entries(annaYesterday)
    }
    await hit(prev)
    await day(empty)
    await entries([])
    await capture('empty')
    await hit(prev)
    await day(shared)
    await entries(cardDoses.map((_, i) => ['pill-extra-' + i + '-09:00', 'pill', '09:00', 'курс ' + (i + 1) + ' из 4']))
    for (const [i, dose] of cardDoses.entries()) {
      const item = sheet.locator('[data-day-item="pill-extra-' + i + '-09:00"]')
      const text = (await item.innerText()).replace(/\s+/g, ' ')
      if (dose) assert(text.includes('Дозировка в карточке сейчас — ' + dose), text)
      else assert.doesNotMatch(text, /дозировка|мг/i)
      assert.doesNotMatch(text, /3 шт|3 табл/i, 'Схема из текущей карточки попала в историю')
    }
    await capture('same-name')
    await hit(next)
    await day(empty)
    await entries([])
    await hit(next)
    await day(yesterday)
    await entries(annaYesterday)
    if (touch) await hit(next)
    else await next.press('Enter')
    await day(today)
    if (!touch) assert(await sheet.locator('.oh-owner:focus').count(), 'Фокус потерян после стрелки')
    await records(annaToday, true)
    // В браузере с ручным вводом будущую дату можно напечатать даже при max.
    await date.fill('2027-01-02')
    await prev.focus()
    await day(today)
    await records(annaToday, true)
    await date.fill(leap)
    await prev.focus()
    await day(leap)
    await entries([['a-leap', 'bp', '17:15', '121/82']])
    assert.equal(await sheet.locator('[data-day-intake]').count(), 0)
    await hit(next)
    await day('2024-03-01')
    await entries([])
    if (touch) await hit(back)
    else await back.press('Space')
    await day(today)
    if (!touch) assert(await sheet.locator('.oh-owner:focus').count(), 'Фокус потерян после кнопки Сегодня')
    await records(annaToday, true)
    await close(!touch)
    assert.deepEqual(await diary(page), original, 'Просмотр или отмена изменили дневник')
    await switchPerson('Анна', 'Борис')
    await open('Борис')
    await records([['b-now', 'glucose', '09:15', '5,8'], ['pill-course-1-08:00', 'pill', '08:00', 'Бета']])
    await hit(prev)
    await day(yesterday, 'Борис')
    await entries([['b-bp', 'bp', '08:00', '127/81'], ['pill-course-1-08:00', 'pill', '08:00', 'Бета']])
    await hit(prev)
    await day(empty, 'Борис')
    await entries([['b-legacy', 'glucose', '10:25', '5,9']])
    await close()
    await switchPerson('Борис', 'Вера')
    await open('Вера')
    await records([])
    await hit(prev)
    await day(yesterday, 'Вера')
    await entries([])
    await close()
    await switchPerson('Вера', 'Анна')
    if (touch) await hit(home.locator('[data-open-yesterday]'))
    else {
      await open('Анна')
      await hit(prev)
    }
    await day(yesterday)
    await entries(annaYesterday)
    await hit(sheet.locator('[data-day-intake]').and(button(sheet, 'Календарь приёма')))
    await sheet.waitFor({ state: 'detached' })
    const selected = page.locator('.daystrip [aria-selected=true]')
    assert.equal(await selected.getAttribute('data-day'), String(at(yesterday, '00:00')), 'Календарь открыл чужой день')
    await capture('intake')
    await hit(page.locator('nav.orb-nav [data-group=today]'))
    await opener.waitFor()
    await hit(button(home, 'Приёмы за день'))
    assert.equal(await selected.getAttribute('data-day'), String(at(today, '00:00')), 'Вчера сохранилось при обычном входе')
    await page.reload()
    await opener.waitFor()
    assert.deepEqual(await diary(page), original, 'Данные изменились после смены профиля или открытия календаря')

    // Реальная правка, отдельно от проверки, что простой просмотр ничего не меняет.
    // 00:01 по Москве относится к предыдущим суткам в UTC.
    await open('Анна')
    await hit(prev)
    await day(yesterday)
    await entries(annaYesterday)
    await edit('a-bp', '08:00')
    await timeField.fill(empty + 'T00:01')
    await acceptDetails()
    await hit(editor.locator('button.oe-save'))
    await editor.waitFor({ state: 'detached' })
    await day(yesterday)
    const remaining = annaYesterday.filter(([id]) => id !== 'a-bp')
    const moved = [['a-bp', 'bp', '00:01', '98/63']]
    await entries(remaining)
    await hit(prev)
    await day(empty)
    await entries(moved)
    await capture('moved')
    const corrected = {
      ...original,
      readings: original.readings.map(row => row.id === 'a-bp' ? { ...row, ts: at(empty, '00:01'), updatedAt: now } : row),
    }
    assert.deepEqual(await diary(page), corrected, 'Изменились другие поля, количество или владелец записей')
    await page.reload()
    await open('Анна')
    await hit(prev)
    await day(yesterday)
    await entries(remaining)
    await hit(prev)
    await day(empty)
    await entries(moved)
    await close()
    assert.deepEqual(await diary(page), corrected, 'Перенос записи не пережил перезапуск')
    assert.deepEqual(errors, [])
    console.log('✓ Весь день', width, height, theme, scale, touch ? 'touch' : 'mouse + keyboard')
  } catch (error) {
    console.error(profile, errors, await page.locator('body').innerText().then(s => s.slice(-650)))
    throw error
  } finally { await context.close() }
}

const browser = await (process.env.ORBIT_DAY_BROWSER === 'webkit' ? webkit : chromium).launch()
try {
  const failures = []
  for (const profile of profiles) {
    try { await exercise(browser, profile) }
    catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, 'Сбои проверки истории дней')
} finally { await browser.close() }
