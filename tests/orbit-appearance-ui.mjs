/** Local, disposable profiles. URL=http://localhost:5199 node tests/orbit-appearance-ui.mjs */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { FROZEN, seed, settleAny } from '../tools/visual.mjs'

const base = new URL(process.env.URL ?? 'http://localhost:5199')
assert.ok(['localhost', '127.0.0.1'].includes(base.hostname))
const browser = await chromium.launch()
const errors = []
const titles = { journal: 'Живой дневник', rhythm: 'Ритм', clear: 'Ясно', orbit: 'Орбита' }

async function open(width) {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    hasTouch: width < 600,
    locale: 'ru-RU',
    colorScheme: 'light',
  })
  page.setDefaultTimeout(7500)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === base.origin ? route.continue() : route.fulfill({ json: [] })
  )
  await page.clock.install({ time: new Date(FROZEN) })
  await page.goto(base.href)
  await settleAny(page)
  return page
}

async function diary(page, patch) {
  return page.evaluate(async (patch) => {
    function read(request) {
      return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    const db = await read(indexedDB.open('omron-bp'))
    try {
      const settings = await read(db.transaction('meta').objectStore('meta').get('settings'))
      if (patch) {
        const tx = db.transaction('meta', 'readwrite')
        tx.objectStore('meta').put({ ...settings, ...patch }, 'settings')
        return await new Promise((resolve, reject) => {
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
      }
      const rows = {}
      for (const table of ['readings', 'regimens', 'medicines', 'labs']) {
        rows[table] = await read(db.transaction(table).objectStore(table).getAll())
      }
      const { interfaceStyle, activePerson, textScale, density, theme, trackGlucose, remindersOn } = settings
      return { rows, interfaceStyle, activePerson, textScale, density, theme, trackGlucose, remindersOn,
        sections:settings.sections, startTab:settings.startTab }
    } finally {
      db.close()
    }
  }, patch)
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const choice = (page, style) =>
  page
    .getByRole('group', { name: 'Оформление приложения' })
    .getByRole('button', { name: new RegExp('^' + titles[style]) })

async function apply(page, style) {
  await choice(page, style).click()
  await button(page, 'Применить оформление').click()
  await page.locator('html[data-interface=' + style + ']').waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('interfaceStyle')), style)
}

async function checkDraft(page) {
  await page.locator('.orb-nav [data-group=more]').click()
  await page.locator('.orb-map [data-route=labs]').click()
  await button(page, 'Добавить анализ').click()
  const field = page.getByLabel('Что сдаём')
  await field.fill('Контрольный образец')
  const path = await page.locator('.app').getAttribute('data-nav')
  for (const style of ['rhythm', 'orbit']) {
    await button(page, 'Настройки').first().click()
    await page.locator('[data-tour=set-display] button').click()
    await apply(page, style)
    await button(page, 'Назад').first().click()
    await button(page, 'Назад').first().click()
    assert.equal(await page.locator('.app').getAttribute('data-nav'), path)
    assert.equal(await field.inputValue(), 'Контрольный образец')
  }
}

async function checkChoices(page, selected, onboarding = false) {
  await page.evaluate(() => document.fonts.ready)
  assert.deepEqual(await page.locator('.appearance-choice strong').allTextContents(), Object.values(titles))
  assert.equal(await page.locator('.appearance-choice[aria-pressed=true]').count(), 1)
  assert.equal(await choice(page, selected).getAttribute('aria-pressed'), 'true')
  if (onboarding) assert.equal(await button(page, 'Применить оформление').count(), 0)
  else assert.ok(await button(page, 'Применить оформление').isDisabled())
  const problems = await page.locator('.appearance-choice').evaluateAll((cards) =>
    cards.flatMap((card) => {
      const box = card.getBoundingClientRect()
      const heading = card.querySelector('strong').getBoundingClientRect()
      const preview = card.querySelector('.appearance-preview').getBoundingClientRect()
      const spill =
        box.left < -1 ||
        box.right > innerWidth + 1 ||
        box.height < 48 ||
        [...card.querySelectorAll('span, strong')].some((el) => el.scrollWidth > el.clientWidth + 1)
      const overlap = heading.left < preview.right - 1 && heading.top < preview.bottom - 1
      return spill || overlap ? [{ title: card.querySelector('strong').textContent, spill, overlap }] : []
    })
  )
  assert.deepEqual(problems, [])
}

async function checkPalette(page, theme, auto) {
  const state = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement)
    const token = (name) =>
      css
        .getPropertyValue('--' + name)
        .trim()
        .toUpperCase()
    const chrome = [...document.querySelectorAll('meta[name=theme-color]')].map((tag) => tag.content.toUpperCase())
    const lightness = (role) =>
      token(role)
        .slice(1)
        .match(/../g)
        .reduce((sum, hex, i) => {
          const v = parseInt(hex, 16) / 255
          return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        }, 0)
    const pairs = [
      ['ink', 'paper'],
      ['muted', 'panel'],
      ['accent', 'panel'],
      ['on-accent', 'accent'],
      ['placeholder', 'field'],
      ['warning', 'panel'],
      ['edge', 'panel', 3],
      ['appearance-focus', 'page', 3],
    ]
    const lowContrast = pairs.filter(([fg, bg, minimum = 4.5]) => {
      const a = lightness(fg),
        b = lightness(bg)
      return !((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= minimum)
    })
    return {
      chrome: chrome.sort(),
      page: token('page'),
      paper: token('paper'),
      scheme: css.colorScheme,
      lowContrast,
    }
  })
  const pageColor = theme === 'dark' ? '#10132B' : '#FFFAF1'
  assert.deepEqual(state, {
    chrome: auto ? ['#10132B', '#FFFAF1'] : [pageColor, pageColor],
    page: pageColor,
    paper: pageColor,
    scheme: theme,
    lowContrast: [],
  })
}

try {
  const fresh = await open(390)
  await button(fresh, 'Дальше').click()
  await checkChoices(fresh, 'rhythm', true)
  const cached = await fresh.evaluate(() => localStorage.getItem('interfaceStyle'))
  await choice(fresh, 'orbit').click()
  await fresh.locator('html[data-interface=orbit]').waitFor()
  assert.equal(await fresh.evaluate(() => localStorage.getItem('interfaceStyle')), cached)
  await button(fresh, 'Готово · Орбита').click()
  await fresh.locator('.app[data-style=orbit]').waitFor()
  await fresh.waitForFunction(() => localStorage.getItem('interfaceStyle') === 'orbit')
  assert.equal((await diary(fresh)).interfaceStyle, 'orbit')
  await fresh.close()
  console.log('ok onboarding · Ритм по умолчанию, Орбита по выбору')

  for (const [width, original] of [
    [320, 'journal'],
    [390, 'rhythm'],
    [1280, 'clear'],
  ]) {
    const page = await open(width)
    await seed(page, FROZEN)
    await diary(page, {
      interfaceStyle: original,
      theme: 'auto',
      guideOffered: true,
      textScale: width === 320 ? 'xlarge' : 'normal',
      density: width === 320 ? 'roomy' : 'normal',
    })
    await page.reload()
    await settleAny(page)
    await button(page, 'Настройки').first().click()
    await page.locator('.pill__open').filter({ hasText: 'Текст и оформление' }).click()
    await checkChoices(page, original)
    const before = await diary(page)
    await choice(page, 'orbit').press('Space')
    assert.equal(await choice(page, 'orbit').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await diary(page), before)
    await button(page, 'Отменить просмотр').click()
    await checkChoices(page, original)
    await apply(page, 'orbit')
    await checkChoices(page, 'orbit')
    if (width === 320) {
      await page.evaluate(() => (document.documentElement.style.fontSize = '32px'))
      await checkChoices(page, 'orbit')
      await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
    }
    await checkPalette(page, 'light', true)
    await page.emulateMedia({ colorScheme: 'dark' })
    await checkPalette(page, 'dark', true)
    await button(page, 'Светлая').click()
    await checkPalette(page, 'light', false)
    await button(page, 'Тёмная').click()
    await page.emulateMedia({ colorScheme: 'light' })
    await checkPalette(page, 'dark', false)
    await button(page, 'Как в системе').click()
    await apply(page, original)
    await checkChoices(page, original)
    assert.deepEqual(await diary(page), before)
    await apply(page, 'orbit')
    await page.reload()
    await page.locator('.app[data-style=orbit]').waitFor()
    if (width === 390) await checkDraft(page)
    assert.deepEqual(await diary(page), { ...before, interfaceStyle: 'orbit' })
    await page.close()
    console.log(
      'ok ' + width + ' · ' + titles[original] + ' ↔ Орбита · просмотр, темы, контраст, данные, перезапуск'
    )
  }
  // Switching appearance must respect a hidden overview and offer a way to restore it.
  const hidden = await open(320)
  await seed(hidden, FROZEN)
  const originalSettings = await diary(hidden)
  await diary(hidden, { interfaceStyle: 'orbit', guideOffered: true, textScale:'xlarge', startTab:'intake',
    sections: { ...originalSettings.sections, overview:false, intake:true, bp:false } })
  await hidden.reload()
  await settleAny(hidden)
  assert.equal(await hidden.locator('.orb-nav [data-group=today]').first().innerText(), 'Приём')
  await button(hidden, 'Настройки').first().click()
  await hidden.locator('.pill__open').filter({ hasText: 'Текст и оформление' }).click()
  await button(hidden, 'Показать «Сегодня»').click()
  await hidden.locator('.orb-nav [data-group=today]').filter({hasText:'Сегодня'}).first().click()
  await button(hidden, 'Весь день').click()
  await hidden.locator('[data-orbit-day]').waitFor()
  const restored = await diary(hidden)
  assert.equal(restored.sections.overview, true)
  assert.equal(restored.sections.bp, false)
  assert.equal(restored.startTab, 'intake')
  await hidden.close()
  console.log('ok 320 · скрытый раздел «Сегодня» и возврат календаря')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
