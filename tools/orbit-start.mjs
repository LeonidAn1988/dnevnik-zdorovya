// URL=http://localhost:5199 ORBIT_START_BROWSER=webkit node tools/orbit-start.mjs
// Каждый запуск проходит знакомство с чистой базой. Записей напрямую в базу нет.
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'

const base = new URL(process.env.URL || 'http://localhost:5199')
assert.ok(['localhost', '127.0.0.1'].includes(base.hostname) && ['http:', 'https:'].includes(base.protocol))
const engine = process.env.ORBIT_START_BROWSER || 'chromium'
assert.ok(['chromium', 'webkit'].includes(engine))
const button = (where, name) => where.getByRole('button', { name, exact: true })
const choice = (page, style) => page.locator('.appearance-choice:has([data-style="' + style + '"])')
const names = [/^Давление/, /^Лекарства/, /^Сахар крови/]
const has = (mask, index) => !!(mask & (1 << index))
const profiles = [
  { width: 390, height: 844, touch: true, theme: 'light' },
  { width: 320, height: 640, touch: true, theme: 'dark' },
  { width: 1280, height: 820, touch: false, theme: 'dark' },
]

// Дождаться именно сохраняемой настройки, а не только оптимистичного ответа React.
async function saved(page, startTab, style, mask) {
  const snapshot = await page.waitForFunction(async start => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(indexedDB.open('omron-bp'))
    try {
      const settings = await read(db.transaction('meta').objectStore('meta').get('settings'))
      if (!settings?.onboarded || settings.startTab !== start) return false
      const { interfaceStyle, sections, trackGlucose } = settings
      return { interfaceStyle, sections, trackGlucose }
    } finally { db.close() }
  }, startTab, { polling: 50 })
  const settings = await snapshot.jsonValue()
  await snapshot.dispose()
  assert.equal(settings.interfaceStyle, style)
  const bp = has(mask, 0), meds = has(mask, 1), glucose = has(mask, 2)
  assert.equal(settings.trackGlucose, glucose)
  assert.deepEqual(settings.sections, { overview: style === 'orbit' || bp, bp, glucose, intake: meds, cabinet: meds })
}

// Фиксируем первый кадр с помощью наблюдателя, чтобы пропуск вступления нельзя
// было спутать с медленной доставкой запроса к странице на нагруженном стенде.
function observeOpening() {
  const observer = new MutationObserver(() => {
    const scene = document.querySelector('[data-day-intro]')
    if (!scene) return
    window.firstOrbitMinute = Number(scene.dataset.dayIntro)
    observer.disconnect()
  })
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-day-intro'] })
}

async function today(page, mask, opening = true) {
  const dial = page.locator('.app[data-style=orbit][data-nav=overview] .day-dial')
  await dial.waitFor()
  // Проверяем до действий, которые сами прокрутили бы страницу к нужному элементу.
  const bounds = await dial.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { top: r.top, bottom: r.bottom, viewport: innerHeight, scrollY }
  })
  assert.ok(bounds.top >= -1 && bounds.bottom <= bounds.viewport + 1,
    'Циферблат за границей окна ' + JSON.stringify(bounds))
  assert.equal(await page.evaluate(() => window.firstOrbitMinute), opening ? 0 : undefined,
    'Ход дня начинается с полуночи при первом открытии, но не при смене вкладки')
  const nav = page.locator('nav.orb-nav')
  assert.equal(await button(nav, 'Сегодня').getAttribute('aria-current'), 'page')
  const actions = page.locator('.orbit-home .oh-actions')
  await actions.locator('button').first().waitFor()
  for (const [i, title] of ['Записать давление', 'Приёмы за день', 'Записать сахар'].entries()) {
    assert.equal(await button(actions, title).isVisible(), has(mask, i), title)
  }
  // При смене вкладки тело «Орбиты» входит со сдвигом на 12 px.
  const width = await page.evaluate(async () => {
    const body = document.querySelector('.orbit-body')
    if (body) await Promise.all(body.getAnimations().map(anim => anim.finished))
    return { content: document.documentElement.scrollWidth, viewport: innerWidth }
  })
  assert.ok(width.content <= width.viewport + 1, JSON.stringify(width))
}

async function display(page, hit) {
  await hit(page.locator('nav.orb-nav [data-group=more]'))
  const map = page.locator('.orb-map[open]')
  await map.locator('[data-route=overview]').waitFor()
  await hit(map.locator('[data-section=display]'))
  const chips = page.locator('[role=group][aria-label="Стартовый экран"]')
  await chips.waitFor({ state: 'attached' })
  if (!await chips.isVisible()) await hit(page.locator('details').filter({ has: chips }).locator('summary'))
  await chips.waitFor()
  return chips
}

async function switchStart(page, mask, hit) {
  const [route, label] = mask === 2 ? ['intake', 'Приём лекарств'] : ['glucose', 'Сахар']
  const chips = await display(page, hit)
  assert.equal(await button(chips, 'Сегодня').getAttribute('aria-pressed'), 'true')
  assert.equal(await button(chips, 'Давление').count(), 0)
  // В настройках просмотр другой карточки по-прежнему можно отменить.
  await hit(choice(page, 'clear'))
  assert.ok(await button(page, 'Применить оформление').isEnabled())
  await hit(button(page, 'Отменить просмотр'))
  assert.equal(await choice(page, 'orbit').getAttribute('aria-pressed'), 'true')
  await hit(button(chips, label))
  await saved(page, route, 'orbit', mask)
  await page.reload()
  await page.locator('.app[data-style=orbit][data-nav=' + route + ']').waitFor()
  await hit(button(page.locator('nav.orb-nav'), 'Сегодня'))
  await today(page, mask, false)
  await hit(button(await display(page, hit), 'Сегодня'))
  await saved(page, 'overview', 'orbit', mask)
  if (mask === 4 && page.viewportSize().width === 390) await reloadWithPendingImage(page)
  else await page.reload()
  await today(page, mask)
}

// Если круг отрисуется до load, Chromium ещё может перенести на него
// прокрутку из настроек. Удерживаем ресурс до появления круга без таймеров.
async function reloadWithPendingImage(page) {
  const offset = await page.evaluate(() => { scrollTo(0, 350); return scrollY })
  assert.ok(offset > 100, 'Настройки прокручены перед перезагрузкой')
  const url = new URL('orbit-reload-test.png', page.url()).href
  let release
  const ready = new Promise(resolve => { release = resolve })
  await page.route(url, async route => {
    await ready
    await route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') })
  })
  await page.addInitScript(src => document.addEventListener('DOMContentLoaded', () => {
    const img = new Image()
    img.hidden = true
    img.src = src
    document.body.append(img)
  }), url)
  try {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('.day-dial').waitFor()
    assert.equal(await page.evaluate(() => document.readyState), 'interactive')
  } finally { release() }
  await page.waitForLoadState('load')
  await page.waitForFunction(() => history.scrollRestoration === 'auto')
  assert.equal(await page.evaluate(() => scrollY), 0, 'Прокрутка настроек не переходит на «Сегодня»')
}

async function exercise(browser, { width, height, theme, touch }, mask, quick = false) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: touch, isMobile: touch, colorScheme: theme,
    locale: 'ru-RU', timezoneId: 'Europe/Moscow', serviceWorkers: 'block', ignoreHTTPSErrors: true,
    reducedMotion: 'no-preference',
  })
  const errors = []
  const hit = locator => touch ? locator.tap() : locator.click()
  try {
    await context.routeWebSocket('**/*', () => {})
    await context.route('**/*', route => new URL(route.request().url()).origin === base.origin
      ? route.continue() : route.fulfill({ json: [] }))
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(observeOpening)
    await page.clock.setFixedTime(new Date('2026-08-15T10:30:00+03:00'))
    await page.goto(base.href)
    const inputs = names.map(name => page.getByRole('checkbox', { name }))
    for (const [i, item] of inputs.entries()) await item.setChecked(has(mask, i))
    const next = button(page, 'Дальше')
    if (quick) {
      if (!mask) assert.ok(await next.isDisabled())
      await hit(button(page, mask ? 'Начать' : 'Оставить стандартный набор'))
      const route = mask ? 'glucose' : 'overview'
      const home = page.locator('.app[data-style=rhythm][data-nav=' + route + ']')
      await home.waitFor()
      await saved(page, route, 'rhythm', mask || 3)
      await page.reload()
      await home.waitFor()
    } else {
      await hit(next)
      await hit(choice(page, 'clear'))
      await hit(choice(page, 'orbit'))
      assert.equal(await button(page, 'Применить оформление').count(), 0)
      if (mask === 4) {
        await hit(button(page, 'Назад'))
        for (const [i, item] of inputs.entries()) assert.equal(await item.isChecked(), has(mask, i))
        await hit(next)
      }
      assert.equal(await choice(page, 'orbit').getAttribute('aria-pressed'), 'true')
      await hit(button(page, 'Готово · Орбита'))
      await today(page, mask)
      await saved(page, 'overview', 'orbit', mask)
      await page.reload()
      await today(page, mask)
      if (mask === 2 || mask === 4) await switchStart(page, mask, hit)
      else {
        await hit(page.locator('nav.orb-nav [data-group=more]'))
        await page.locator('.orb-map[open] [data-route=overview]').waitFor()
      }
    }
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error({ engine, width, mask, quick, errors })
    throw error
  } finally { await context.close() }
}

const browser = await (engine === 'webkit' ? webkit : chromium).launch()
try {
  for (const profile of profiles) {
    for (let mask = 1; mask <= 7; mask++) await exercise(browser, profile, mask)
    for (const mask of [4, 0]) await exercise(browser, profile, mask, true)
    console.log('✓ Первый запуск', engine, profile.width, '7 наборов, старт с нужного раздела, возврат, быстрый вход и пустой выбор')
  }
} finally { await browser.close() }
