/** The active basics tour must use the same navigation mode as its guide list. */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { FROZEN, go, seed, settle, settleAny } from '../tools/visual.mjs'

const base = process.env.URL ?? 'http://127.0.0.1:5199'
const browser = await chromium.launch()
const errors = []

async function setSettings(page, interfaceStyle, patch = {}) {
  await page.evaluate(async ({ style, patch }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('omron-bp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const settings = await new Promise((resolve, reject) => {
      const request = db.transaction('meta').objectStore('meta').get('settings')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('meta', 'readwrite')
      transaction.objectStore('meta').put({ ...settings, interfaceStyle: style, guideOffered: true, ...patch }, 'settings')
      transaction.oncomplete = resolve
      transaction.onerror = () => reject(transaction.error)
    })
    db.close()
  }, { style: interfaceStyle, patch })
}

async function orbitTour(width, overview, family) {
  const context = await browser.newContext({
    viewport: { width, height: width === 320 ? 568 : 844 }, hasTouch: width < 600, locale: 'ru-RU',
    colorScheme: width === 320 ? 'dark' : 'light', reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7500)
  page.on('pageerror', error => errors.push('Орбита ' + width + ': ' + error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('https://api.github.com/**', route => route.fulfill({ json: [] }))
  await page.clock.install({ time: new Date(FROZEN) })
  await page.goto(base)
  await settleAny(page)
  await seed(page, FROZEN)
  await setSettings(page, 'orbit', {
    sections: { overview, bp: true, intake: true, cabinet: true },
    textScale: width === 320 ? 'xlarge' : 'normal', density: width === 320 ? 'roomy' : 'normal',
    ...(family && { people: [{ id: 'p1', name: 'Виктор', deviceUser: 1 }, { id: 'p2', name: 'Родитель', deviceUser: 2 }] }),
  })
  await page.reload()
  await page.locator('.app[data-style=orbit]').waitFor()
  await page.locator('.orb-bar').getByRole('button', { name: 'Настройки', exact: true }).click()
  await page.locator('[data-tour=set-guide] button').click()
  const steps = [
    ...(overview ? [['orbit', 'Круг суток'], ['orbit-action', 'Выбранное дело']] : []),
    ...(family ? [['person', 'Чей это дневник']] : []),
    ['concept-navigation', 'Разделы дневника'],
    ['set-display', 'Как сменить оформление'],
    ['set-guide', 'Как повторить подсказки'],
  ]
  const launch = () => page.locator('.pill__open', { hasText: 'С чего начать' }).click()
  const dialog = page.getByRole('dialog')
  const check = async i => {
    const [target, title] = steps[i]
    await dialog.getByRole('heading', { name: title, exact: true }).waitFor()
    // A heading alone doesn't prove the intended button was actually highlighted.
    await page.waitForFunction(target => {
      const el = document.querySelector('[data-tour="' + target + '"]')
      const r = el?.getBoundingClientRect()
      const frame = document.querySelector('.tour__hole')?.getBoundingClientRect()
      const card = document.querySelector('.tour__card')
      return el?.closest('[inert]') && card?.scrollTop === 0 && frame && r && frame.height > 15 &&
        Math.abs(Math.max(0, r.top - 6) - frame.top) < 2 &&
        r.right > frame.left && r.left < frame.right && r.bottom > frame.top && r.top < frame.bottom
    }, target)
    assert.equal(await dialog.locator('.tour__of').innerText(), 'Шаг ' + (i + 1) + ' из ' + steps.length)
    assert.equal(await dialog.evaluate(el => el.contains(document.activeElement) && el.scrollWidth <= el.clientWidth + 1), true)
    const path = await page.locator('.app').getAttribute('data-nav')
    assert.equal(path.split('/').at(-1), overview && !target.startsWith('set-') ? 'overview' : 'settings')
  }
  await launch()
  await check(0)
  await dialog.getByRole('button', { name: 'Дальше' }).click()
  await check(1)
  await dialog.getByRole('button', { name: 'Назад' }).click()
  for (let i = 0; i < steps.length; i++) {
    await check(i)
    await dialog.getByRole('button', { name: i + 1 === steps.length ? 'Готово' : 'Дальше' }).click()
  }
  await dialog.waitFor({ state: 'detached' })
  await page.locator('[data-tour=set-guide] button').click()
  await launch()
  await check(0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.orb-nav').evaluate(nav => !nav.closest('[inert]')), true)
  await context.close()
  console.log('ok Орбита ' + width + ' · ' + steps.length + ' подсказок · вперёд, назад, повтор, Escape')
}

try {
  for (const mode of ['classic', 'modern']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'ru-RU', colorScheme: 'light' })
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', error => errors.push(`${mode}: ${error.message}`))
    page.on('console', message => { if (message.type() === 'error') errors.push(`${mode}: ${message.text()}`) })
    await page.route('https://api.github.com/**', route => route.fulfill({ contentType: 'application/json', body: '[]' }))
    await page.clock.install({ time: new Date(FROZEN) })
    await page.goto(base, { waitUntil: 'domcontentloaded' })
    await settleAny(page)
    await seed(page, FROZEN)
    await setSettings(page, mode)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await settle(page)

    await go(page, { tool: 'Настройки', open: 'Как пользоваться' })
    await page.getByRole('heading', { name: 'Как пользоваться', exact: true }).waitFor()
    await page.locator('.pill__open', { hasText: 'С чего начать' }).click()
    await page.getByRole('heading', { name: 'Разделы внизу', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Дальше', exact: true }).click()

    const title = mode === 'modern' ? 'Меню «Ещё»' : 'Кнопки сверху'
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
    const visibleText = await page.locator('.tour__text').innerText()
    if (mode === 'modern') {
      assert.match(visibleText, /Нажмите «Ещё»/)
      assert.match(visibleText, /прибор, отчёты, настройки и справку/)
      assert.match(await page.locator('header .modern-tools__trigger').getAttribute('aria-label'), /^Ещё(?:\.|$)/)
    } else {
      assert.match(visibleText, /«Прибор».*«Отчёт».*«Настройки».*«Справка»/)
      assert.equal(await page.locator('header button', { hasText: 'Настройки' }).count(), 1)
    }

    await page.getByRole('button', { name: 'Дальше', exact: true }).click()
    await page.getByRole('heading', { name: 'Размер текста и тема', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Дальше', exact: true }).click()
    await page.getByRole('heading', { name: 'Если что-то забудется', exact: true }).waitFor()
    const finalText = await page.locator('.tour__text').innerText()
    if (mode === 'modern') {
      assert.match(finalText, /«Ещё».*«Справка»/)
      assert.match(finalText, /в любой момент заново пройти подсказки/)
      assert.equal(await page.locator('[data-tour="tools"]').count(), 1, 'the final modern step points to the existing More navigation')
    } else {
      assert.equal(finalText, 'Эта кнопка есть на любом экране. В ней — все подсказки, и пройти их можно сколько угодно раз: про давление, про лекарства и про то, где что настроить.')
      assert.equal(await page.locator('[data-tour="tool-guide"]').count(), 1, 'the classic final step keeps its existing Help anchor')
    }
    await page.getByRole('button', { name: 'Готово', exact: true }).click()
    await page.locator('.tour').waitFor({ state: 'detached' })
    console.log(`ok ${mode}: launched basics tour shows the matching navigation guidance`)
    await context.close()
  }
  await orbitTour(320, true, true)
  await orbitTour(1280, true, false)
  await orbitTour(390, false, false)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
