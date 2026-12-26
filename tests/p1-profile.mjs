/** F01. A draft belongs to this screen only. Real app, isolated local IndexedDB. */
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { build } from 'esbuild'
import { go, settleAny } from '../tools/visual.mjs'

const origin = process.env.URL ?? 'http://localhost:5199'
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Local test only')
const fixture = await build({ stdin: { resolveDir: process.cwd(), contents: `
  import { webStorage } from './src/platform/web/storage'
  import { DEFAULT_SETTINGS } from './src/db/store'
  window.store = webStorage
  window.defaults = DEFAULT_SETTINGS
` }, bundle: true, write: false, format: 'iife' })
const initial = [{ id: 'p1', name: 'Анна Иванова', deviceUser: 1 }]
const failures = []
async function check(browser, style, width, scale) {
  const ctx = await browser.newContext({ hasTouch: width < 600, viewport: { width, height: 840 }, locale: 'ru-RU' })
  await ctx.addInitScript({ content: fixture.outputFiles[0].text })
  await ctx.routeWebSocket(/^wss?:\/\/(localhost|127\.0\.0\.1):\d+\/(?:\?|$)/, () => {})
  await ctx.route('**/*', route => new URL(route.request().url()).origin === new URL(origin).origin
    ? route.continue() : route.fulfill({ contentType: 'application/json', body: '[]' }))
  const page = await ctx.newPage()
  page.on('pageerror', e => failures.push(e.message))
  page.setDefaultTimeout(7500)
  const button = name => page.getByRole('button', { name, exact: true })
  const add = button('Добавить человека')
  const form = page.getByRole('form', { name: 'Новый профиль' })
  const name = form.getByLabel('Имя', { exact: true })
  const save = button('Создать профиль')
  const read = () => page.evaluate(async () => {
    const { people, activePerson, targetSys } = await store.loadSettings()
    return { people, activePerson, targetSys }
  })
  const open = async () => {
    await page.reload()
    await settleAny(page)
    await go(page, { tool: 'Настройки', open: ['Люди'] })
    await add.waitFor()
  }
  await page.goto(origin)
  await settleAny(page)
  await page.evaluate(async ({ initial, style, scale }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('omron-bp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction('meta', 'readwrite')
      tx.objectStore('meta').put({ ...defaults, onboarded: true, guideOffered: true, interfaceStyle: style,
        identityConfirmed: true, textScale: scale, theme: scale === 'xlarge' ? 'dark' : 'light',
        people: initial, activePerson: 'p1' }, 'settings')
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, { initial, style, scale })
  await open()
  const before = await read()
  for (const action of ['Назад', 'Отмена', 'history', 'reload']) {
    await add.click()
    assert.equal(await name.inputValue(), '')
    assert.equal(await save.isDisabled(), true)
    assert.equal(await button('Нет').getAttribute('aria-pressed'), 'true')
    assert.ok(await button('1').isDisabled())
    if (action !== 'Назад') {
      await name.fill('Тест Вера')
      await button('2').click()
      assert.equal(await button('2').getAttribute('aria-pressed'), 'true')
      assert.deepEqual(await read(), before)
    }
    if (action === 'history') await page.goBack()
    else if (action === 'reload') await open()
    else await button(action).click()
    await add.waitFor()
    assert.deepEqual(await read(), before)
  }
  await add.click()
  for (const invalid of ['   ', ' Я ', '  аНнА   ИВАНОВА ']) {
    await name.fill(invalid)
    assert.ok(await save.isDisabled())
    assert.equal(await form.getByRole('alert').count(), 1)
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
  if (process.env.P1_SHOTS) await page.screenshot({ path: process.env.P1_SHOTS + '/profile-' + style + '-' + width + '.png', fullPage: true })
  await name.fill('  Вера   И. ')
  await button('2').click()
  if (style === 'orbit') {
    // Another tab takes button 2 before this form submits.
    await page.evaluate(async () => {
      const current = await store.loadSettings()
      await store.saveSettings({ ...current, people: [...current.people, { id: 'p2', name: 'Борис', deviceUser: 2 }] })
    })
    await save.click()
    await form.getByText(/Кнопка уже занята/).waitFor()
    assert.equal((await read()).people.length, 2)
    assert.equal((await read()).activePerson, 'p1')
    assert.ok(await save.isDisabled())
    await button('Нет').click()
  }
  await page.evaluate(async () => {
    const current = await store.loadSettings()
    await store.saveSettings({ ...current, targetSys: 121 })
  })
  await form.evaluate(node => { node.requestSubmit(); node.requestSubmit() })
  await page.getByRole('heading', { name: 'Вера И.', exact: true }).waitFor()
  await button('Назад').click()
  await add.waitFor()
  const after = await read()
  assert.equal(after.targetSys, 121)
  assert.deepEqual(after.people[0], initial[0])
  assert.equal(after.people.length, style === 'orbit' ? 3 : 2)
  assert.equal(after.people.at(-1).name, 'Вера И.')
  assert.equal(after.people.at(-1).id, after.activePerson)
  assert.equal(after.people.at(-1).deviceUser, style === 'orbit' ? undefined : 2)
  await open()
  assert.deepEqual(await read(), after)
  await page.evaluate(async () => {
    const current = await store.loadSettings()
    const people = [...current.people]
    while (people.length < 8) people.push({ id: 'x' + people.length, name: 'Имя ' + people.length })
    await store.saveSettings({ ...current, people })
  })
  await open()
  assert.ok(await add.isDisabled())
  console.log('ok F01', style, width, scale)
  await ctx.close()
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const cases = engine === webkit ? ['orbit'] : ['orbit', 'classic', 'modern', 'journal', 'rhythm', 'clear']
    for (let i = 0; i < cases.length; i += 2) await Promise.all(cases.slice(i, i + 2).map(style =>
      style === 'orbit' ? check(browser, style, 360, 'xlarge')
        : check(browser, style, style === 'classic' ? 1280 : 390, 'normal')))
  } finally { await browser.close() }
}
assert.deepEqual(failures, [])
