// npm run dev; ORBIT_INTRO_BROWSER=webkit ORBIT_INTRO_EVIDENCE=tools/out/dawn-068/devintro node tools/orbit-intro.mjs
// Дата контролируется отдельно от настоящих requestAnimationFrame и performance.now().
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, webkit } from 'playwright'
import { build } from 'esbuild'
import { settleAny } from './visual.mjs'

const url = new URL(process.env.URL || 'http://localhost:5199')
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)) {
  throw new Error('Loopback only')
}
const engine = process.env.ORBIT_INTRO_BROWSER || 'chromium'
if (engine !== 'chromium' && engine !== 'webkit') throw new Error('ORBIT_INTRO_BROWSER must be chromium or webkit')
const evidence = process.env.ORBIT_INTRO_EVIDENCE
if (evidence) mkdirSync(evidence, { recursive: true })
const midnight = Date.parse('2026-08-15T00:00:00+03:00')
const at = (minute, seconds = 0) => midnight + minute * 60_000 + seconds * 1000
const time = minute => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':')
const evening = 21 * 60 + 30
const morningDose = at(7 * 60), due = at(20 * 60 + 30)
const profiles = [
  { width: 390, height: 844, touch: true, theme: 'light', scale: 'normal' },
  { width: 1280, height: 820, touch: false, theme: 'dark', scale: 'normal' },
  { width: 320, height: 640, touch: true, theme: 'dark', scale: 'xlarge' },
]

// Пишем в чистую IndexedDB один раз, читаем её независимо от состояния React.
async function diary(page, seed) {
  return page.evaluate(async ({ seed, midnight, morningDose }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('omron-bp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const tx = db.transaction(['medicines', 'regimens', 'readings', 'meta'], seed ? 'readwrite' : 'readonly')
      if (seed) {
        tx.objectStore('meta').put({
          interfaceStyle: 'orbit', theme: seed.theme, textScale: seed.scale, startTab: 'overview',
          identityConfirmed: true, onboarded: true, guideOffered: true, trackGlucose: true, remindersOn: false,
          sections: { overview: true, bp: true, glucose: true, intake: true, cabinet: true },
          people: [{ id: 'p1', name: 'Анна', deviceUser: 1 }, { id: 'p2', name: 'Борис', deviceUser: 2 }],
          activePerson: 'p1',
        }, 'settings')
        tx.objectStore('medicines').put({
          id: 'box', name: 'Пример', dose: '5 мг', form: 'Таблетки', packSize: 20,
          left: 19, stockUnit: 'piece', doseUnit: 'piece', expires: null,
        })
        tx.objectStore('regimens').put({
          id: 'course', person: 'p1', medicineId: 'box', times: ['07:00', '20:30', '23:45'],
          perTime: 1, since: midnight, taken: [morningDose],
        })
      }
      const course = tx.objectStore('regimens').get('course')
      const box = tx.objectStore('medicines').get('box')
      const readings = tx.objectStore('readings').getAll()
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      return { taken: course.result.taken, left: box.result.left, readings: readings.result }
    } finally { db.close() }
  }, { seed, midnight, morningDose })
}

// Наблюдатель устанавливается до первой отрисовки. Успевает заметить и короткий
// ошибочный перезапуск, даже если его уже нет при проверке локатора.
function observeIntro() {
  const runs = window.introRuns = []
  let active
  new MutationObserver(() => {
    const scene = document.querySelector('[data-day-intro]')
    if (!scene) {
      if (active) active.end = performance.now()
      active = null
      return
    }
    const minute = Number(scene.dataset.dayIntro)
    if (!active) {
      active = { start: performance.now(), frames: [] }
      runs.push(active)
    }
    if (active.frames.at(-1)?.minute === minute) return
    const dial = document.querySelector('.day-dial')
    const sky = document.querySelector('.day-scene .sky')
    const center = dial.querySelector('.day-center')
    const marker = dial.querySelector('[data-clock-minute]')
    const task = document.querySelector('.oh-focus [data-action]')
    active.frames.push({
      minute, marker: Number(marker?.dataset.clockMinute), position: marker?.getAttribute('transform'),
      phase: sky?.dataset.phase, palette: sky?.style.getPropertyValue('--mid'),
      time: center?.querySelector('strong')?.textContent,
      label: center?.querySelector('span')?.textContent, accessible: center?.getAttribute('aria-label'),
      selected: dial.dataset.position, action: task?.dataset.doseAction, planned: task?.dataset.planned,
      blocked: task?.disabled || task?.getAttribute('aria-disabled') === 'true' ||
        Boolean(document.querySelector('.day-node:disabled, .day-preview, [data-watch]:disabled')),
    })
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-day-intro'] })
}

function checkAnimation({ start, end, frames }) {
  // Допуск на представление первого и последнего кадров под нагрузкой.
  const duration = Math.round(end - start)
  assert(duration >= 1800 && duration < 5000, 'Длительность ' + duration + ' мс')
  assert(frames.length >= 20, 'Слишком мало кадров ' + frames.length)
  assert.equal(frames[0].minute, 0)
  assert(frames.at(-1).minute > evening * .90, 'Скачок к текущему времени')
  assert.deepEqual([...new Set(frames.map(f => f.phase))], ['night', 'dawn', 'day', 'sunset'])
  assert.equal(frames.at(-1).phase, 'night')
  assert(new Set(frames.map(f => f.palette)).size >= 12, 'Пейзаж не меняется')
  assert(new Set(frames.map(f => f.position)).size >= 20, 'Маркер не движется')
  for (const [i, f] of frames.entries()) {
    const info = 'Кадр ' + i + ' · ' + JSON.stringify(f)
    assert(f.minute >= (frames[i - 1]?.minute ?? 0) && f.minute <= evening, info)
    assert.equal(f.marker, Math.floor(f.minute), info)
    assert.equal(f.time, time(Math.floor(f.minute)), info)
    assert.equal(f.label, 'Ход дня', info)
    assert(f.accessible?.includes(time(evening)), info)
    assert.equal(f.selected, '1', info)
    assert.equal(f.action, 'mark', info)
    assert.equal(f.planned, String(due), info)
    assert.equal(f.blocked, false, info)
  }
  return duration + ' мс, ' + frames.length + ' кадров'
}

// Файл релизной сборки не содержит тестовых API. Создаём архив тем же
// адаптером хранилища, который принимает импорт с прибора в приложении.
const sensorFixture = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import { webStorage } from './src/platform/web/storage'
    import { parseJugglucoStream } from './src/cgm/juggluco'
    window.seedSensor = text => webStorage.importCgmHistory('p1', parseJugglucoStream(text)[0])
  ` },
  format: 'iife', bundle: true, write: false,
})

async function exercise(browser, profile) {
  const { width, height, touch, theme, scale } = profile
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: touch, isMobile: touch, colorScheme: theme,
    timezoneId: 'Europe/Moscow', locale: 'ru-RU', reducedMotion: 'no-preference',
    serviceWorkers: 'block', ignoreHTTPSErrors: true,
  })
  await context.routeWebSocket('**/*', () => {})
  await context.route('**/*', route => new URL(route.request().url()).origin === url.origin
    ? route.continue() : route.fulfill({ contentType: 'application/json', body: '[]' }))
  await context.addInitScript(observeIntro)
  if (width === 390) await context.addInitScript({ content: sensorFixture.outputFiles[0].text })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (engine === 'webkit' && msg.text() === 'Viewport argument key "interactive-widget" not recognized and ignored.') return
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.setDefaultTimeout(7500)
  const hit = locator => touch ? locator.tap() : locator.click()
  const home = page.locator('.orbit-home')
  const intro = home.locator('[data-day-intro]')
  const center = home.locator('.day-center')
  const marker = home.locator('[data-clock-minute]')
  const action = home.locator('.oh-focus [data-regimen=course]')
  const count = () => page.evaluate(() => window.introRuns.length)
  const ticks = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const setTime = ts => page.clock.setFixedTime(new Date(ts))
  const capture = async name => {
    if (evidence) await page.screenshot({ path: join(evidence, engine + '-' + width + '-' + name + '.png') })
  }
  const reload = async (animate = true) => {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await center.waitFor()
    if (animate) await intro.waitFor()
  }
  const live = async (minute, runs = 1) => {
    await center.waitFor()
    await ticks()
    assert.equal(await intro.count(), 0, 'Вступление должно завершиться сразу')
    assert.equal(await count(), runs, 'Лишний или пропущенный запуск')
    assert.equal(await center.locator('span').first().textContent(), 'Сейчас')
    assert.equal(await center.locator('strong').textContent(), time(minute))
    assert.equal(await marker.getAttribute('data-clock-minute'), String(minute))
    assert.equal(await home.locator('.day-preview').count(), 0)
  }
  const who = name => page.getByRole('button', { name: 'Чей дневник: ' + name, exact: true }).first()
  const switchPerson = async (from, to) => {
    await hit(who(from))
    await hit(page.locator('dialog[open]').getByText(to, { exact: true }).last())
    await who(to).waitFor()
    await live(evening)
  }
  // Имитация жизненного цикла во вкладке Playwright. Меняются только события
  // страницы и настенные часы. В код приложения ничего не внедряется.
  const visibility = hidden => page.evaluate(hidden => {
    if (hidden) {
      Object.defineProperties(document, {
        hidden: { value: true, configurable: true },
        visibilityState: { value: 'hidden', configurable: true },
      })
    } else {
      delete document.hidden
      delete document.visibilityState
    }
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  const transition = type => page.evaluate(type =>
    window.dispatchEvent(new PageTransitionEvent(type, { persisted: true })), type)

  try {
    await setTime(at(evening))
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    await settleAny(page)
    const original = await diary(page, profile)
    await reload()
    assert.equal(await home.getAttribute('data-desktop'), String(!touch))
    // Ускоренный рассвет короче стандартного интервала опроса локатора.
    // Ищем кадр на каждом такте браузера, без пауз и заморозки анимации.
    if (evidence) for (const [phase, minute] of [['night', 0], ['dawn', 395], ['day', 650], ['sunset', 1010]]) {
      await page.waitForFunction(([name, from]) => {
        const scene = document.querySelector('[data-day-intro]')
        return scene?.querySelector('.sky')?.dataset.phase === name && Number(scene.dataset.dayIntro) >= from
      }, [phase, minute])
      await capture(phase)
    }
    await intro.waitFor({ state: 'detached' })
    await live(evening)
    const stats = checkAnimation(await page.evaluate(() => window.introRuns[0]))
    await capture('live')
    assert.deepEqual(await diary(page), original)

    await hit(page.locator('nav.orb-nav [data-group=cabinet]'))
    await home.waitFor({ state: 'detached' })
    await hit(page.locator('nav.orb-nav [data-group=today]'))
    await live(evening)
    await switchPerson('Анна', 'Борис')
    await switchPerson('Борис', 'Анна')

    await visibility(true)
    await setTime(at(evening + 14, 59))
    await visibility(false)
    await live(evening + 14)
    await visibility(true)
    await setTime(at(evening + 29, 59))
    await visibility(false)
    await intro.waitFor()
    assert.equal(await count(), 2)
    await page.keyboard.press('Tab')
    await live(evening + 29, 2)

    // Повторное открытие, отмена первым же нажатием и обычный ручной просмотр.
    await setTime(at(evening))
    await reload()
    await hit(home.locator('[data-watch]'))
    await home.locator('.day-preview').waitFor()
    assert.equal(await intro.count(), 0)
    await hit(home.locator('[data-preview-time="1050"]'))
    assert.equal(await marker.getAttribute('data-clock-minute'), '1050')
    assert.equal(await home.locator('[data-preview-value]').textContent(), '17:30')
    await hit(home.locator('[data-live]'))
    await live(evening)

    await reload()
    await hit(home.locator('[data-open-day]'))
    const sheet = page.locator('dialog.oh-sheet[open]')
    await sheet.locator('[data-orbit-day="2026-08-15"]').waitFor()
    assert.equal(await intro.count(), 0)
    await hit(sheet.getByRole('button', { name: 'Закрыть', exact: true }))
    await live(evening)

    await reload()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await live(evening)
    await reload(false)
    await live(evening, 0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await live(evening, 0)
    await setTime(at(0, 59))
    await reload(false)
    await live(0, 0)

    // Короткое отсутствие со сменой календарной даты. Для 00:01 уже есть ход.
    await setTime(at(1439))
    await reload()
    await transition('pagehide')
    await setTime(at(1441))
    await transition('pageshow')
    await intro.waitFor()
    assert.equal(await count(), 2)
    await page.keyboard.press('Tab')
    await live(1, 2)
    assert.deepEqual(await diary(page), original, 'Просмотр меняет дневник')

    // Реальная отметка в тестовом хранилище во время движения с полуночи.
    // Единственное намеренное изменение, должна записаться именно вечерняя доза.
    await setTime(at(evening))
    await reload()
    assert.equal(await action.getAttribute('data-planned'), String(due))
    assert.equal(await action.getAttribute('data-dose-action'), 'mark')
    await hit(action)
    await home.locator('.oh-focus [data-dose-action=undo]').waitFor()
    await live(evening)
    assert.deepEqual(await diary(page), { taken: [morningDose, due], left: 18, readings: [] })
    if (width === 390) {
      const t = at(evening - 10)
      const text = [
        'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmg/dL\tRate\tChangeLabel',
        ['INTRO-SYNTHETIC', 1, t / 1000, new Date(t).toISOString().slice(0, 19), 0, 61, 108, '+0', 'STABLE'].join('\t'),
      ].join('\n')
      await page.evaluate(text => window.seedSensor(text), text)
      await reload()
      const sensor = intro.locator('.day-center[data-source=archive]')
      await sensor.waitFor()
      const sample = await sensor.innerText()
      assert.match(sample, /6,0/)
      assert.equal(await sensor.locator('time').getAttribute('datetime'), new Date(t).toISOString())
      const prior = await marker.getAttribute('data-clock-minute')
      await page.waitForFunction(value => document.querySelector('[data-clock-minute]')?.dataset.clockMinute !== value, prior)
      assert.equal(await sensor.innerText(), sample)
      await capture('sensor')
      await hit(sensor)
      await page.locator('section[aria-label="Архив датчика"]').waitFor()
      assert.equal(await count(), 1)
    }
    assert.deepEqual(errors, [])
    console.log('✓ Орбита от полуночи', engine, width, height, theme, scale, stats)
  } catch (error) {
    console.error(profile, errors, await page.evaluate(() => window.introRuns?.map(r => ({
      start: r.start, end: r.end, first: r.frames[0], last: r.frames.at(-1), count: r.frames.length,
    }))))
    throw error
  } finally { await context.close() }
}

const browser = await (engine === 'webkit' ? webkit : chromium).launch()
try {
  for (const profile of profiles) await exercise(browser, profile)
} finally { await browser.close() }
