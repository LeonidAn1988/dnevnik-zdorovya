/** Two tabs, two synthetic diaries. The cabinet filter is a view, not a transfer of ownership. */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { seed, settleAny, go, FROZEN } from '../tools/visual.mjs'

const origin = process.env.URL ?? 'http://localhost:5199'
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Local test only')
const fixture = await build({ stdin: { resolveDir: process.cwd(), contents: `
  import { webStorage } from './src/platform/web/storage'
  import { readingOwnerId } from './src/logic/people'
  window.store = webStorage
  window.snapshot = async () => {
    const s = await webStorage.loadSettings()
    const legacy = (await webStorage.allMeasurements()).find(m => m.id === 'legacy')
    return { owner: s.activePerson, buttons: s.people.map(p => p.deviceUser), target: s.targetSys,
      timers: s.glucoseTimers?.length ?? 0, legacyOwner: readingOwnerId(s.people, legacy), scale: s.textScale }
  }
` }, bundle: true, write: false, format: 'iife' })
const browser = await chromium.launch()
const errors = []
const control = (page, label) => page.getByRole('button', { name: label, exact: true }).first()
async function select(page, button, label) {
  await control(page, button).click()
  await page.locator('dialog[open]').getByText(label, { exact: true }).last().click()
}
async function fresh(style, width) {
  const ctx = await browser.newContext({ hasTouch: width < 600, locale: 'ru-RU', viewport: { width, height: 840 } })
  await ctx.addInitScript({ content: fixture.outputFiles[0].text })
  await ctx.route('**/*', route => new URL(route.request().url()).origin === new URL(origin).origin
    ? route.continue() : route.fulfill({ contentType: 'application/json', body: '[]' }))
  ctx.on('page', page => { page.setDefaultTimeout(9000); page.on('pageerror', e => errors.push(e.message)) })
  const a = await ctx.newPage()
  await a.goto(origin); await settleAny(a); await seed(a, FROZEN)
  await a.evaluate(async style => {
    const s = await store.loadSettings()
    await store.saveSettings({ ...s, interfaceStyle: style, guideOffered: true, startTab: 'overview',
      identityConfirmed: true, textScale: 'normal', people: [
        { id: 'p1', name: 'Анна', deviceUser: 1 }, { id: 'p2', name: 'Борис', deviceUser: 2 },
      ], activePerson: 'p1', targetSys: 120 })
    await store.putMeasurements([{ id: 'legacy', kind: 'bp', user: 1, source: 'omron', ts: Date.now() - 60000,
      sys: 124, dia: 78, bpm: 66 }], false, true)
    for (const id of ['p1', 'p2']) {
      const medicineId = 'box-' + id
      await store.putMedicine({ id: medicineId, name: 'Запас ' + id, dose: '', expires: null, left: 20 })
      await store.putRegimen({ id: 'course-' + id, medicineId, person: id, times: ['08:00'], perTime: 1 })
    }
  }, style)
  await a.reload(); await settleAny(a)
  return { ctx, a }
}
try {
  for (const style of ['orbit', 'classic', 'modern', 'journal', 'rhythm', 'clear']) {
    for (const width of [360, 1280]) {
      const { ctx, a } = await fresh(style, width)
      const b = await ctx.newPage()
      await b.goto(origin); await settleAny(b)
      await b.evaluate(async () => {
        const s = await store.loadSettings()
        await store.saveSettings({ ...s, people: s.people.map(p => ({ ...p, deviceUser: 3 - p.deviceUser })),
          glucoseTimers: [{ id: 'test', person: 'p1', startedAt: Date.now(), dueAt: Date.now() + 3600000 }], targetSys: 135 })
      })
      const before = await b.evaluate(() => snapshot())
      assert.equal(before.legacyOwner, 'p2')
      await a.bringToFront()
      await select(a, 'Чей дневник: Анна', 'Борис')
      await a.waitForFunction(async () => (await store.loadSettings()).activePerson === 'p2')
      const expected = { ...before, owner: 'p2' }
      assert.deepEqual(await a.evaluate(() => snapshot()), expected)
      await go(a, { tab: 'Аптечка' })
      await control(a, 'Чьи лекарства: Борис').waitFor()
      await a.getByText('Запас p2', { exact: true }).first().waitFor()
      assert.equal(await a.getByText('Запас p1', { exact: true }).count(), 0)
      await select(a, 'Чьи лекарства: Борис', 'Все')
      await a.getByText('Запас p1', { exact: true }).first().waitFor()
      await go(a, { tab: 'Обзор' })
      await control(a, 'Чей дневник: Борис').waitFor()
      assert.deepEqual(await a.evaluate(() => snapshot()), expected)
      await select(a, 'Чей дневник: Борис', 'Борис')
      await go(a, { tab: 'Аптечка' })
      await control(a, 'Чьи лекарства: Борис').waitFor()
      assert.equal(await a.getByText('Запас p1', { exact: true }).count(), 0)
      await go(a, { tab: 'Обзор' })
      await select(a, 'Чей дневник: Борис', 'Анна')
      await go(a, { tab: 'Аптечка' })
      await control(a, 'Чьи лекарства: Анна').waitFor()
      assert.equal(await a.getByText('Запас p2', { exact: true }).count(), 0)
      await a.reload(); await settleAny(a)
      assert.deepEqual(await a.evaluate(() => snapshot()), before)
      await ctx.close()
      console.log('OK', style, width, 'today → cabinet → all → today, stale tab and reload')
    }
  }
  const { ctx, a } = await fresh('modern', 360)
  await a.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === 'settings' && value.activePerson === 'p2') {
        IDBObjectStore.prototype.put = put
        throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
      }
      return put.apply(this, arguments)
    }
  })
  await select(a, 'Чей дневник: Анна', 'Борис')
  const retry = control(a, 'Повторить сохранение')
  await retry.waitFor()
  await select(a, 'Чей дневник: Борис', 'Анна')
  await retry.click()
  await retry.waitFor({ state: 'hidden' })
  await a.reload(); await settleAny(a)
  await control(a, 'Чей дневник: Анна').waitFor()
  assert.equal((await a.evaluate(() => snapshot())).owner, 'p1')
  console.log('OK retry cannot switch back to a superseded profile')
  await control(a, 'Добавить приём').click()
  await a.locator('.course-medicine-results button').filter({ hasText: 'Запас p1' }).click()
  await a.getByRole('group', { name: 'Кто принимает' }).getByRole('button', { name: 'Борис' }).click()
  await a.getByRole('button', { name: /Утром.*08:00/ }).click()
  await control(a, 'Проверить назначение').click()
  await control(a, 'Добавить в расписание').click()
  await a.locator('.course-saved').waitFor()
  await control(a, 'Чей дневник: Борис').waitFor()
  await go(a, { tab: 'Аптечка' })
  await control(a, 'Чьи лекарства: Борис').waitFor()
  await go(a, { tab: 'Обзор' })
  console.log('OK the new course owner is selected on Today and in the cabinet')
  for (const scale of ['xlarge', 'normal', 'xlarge', 'normal', 'xlarge']) {
    await go(a, { tool: 'Настройки', open: 'Текст и оформление' })
    await control(a, scale === 'xlarge' ? 'Очень крупный' : 'Обычный').click()
    await a.reload()
    await settleAny(a)
    assert.equal((await a.evaluate(() => snapshot())).scale, scale)
  }
  await ctx.close()
  assert.deepEqual(errors, [])
  console.log('OK five immediate reloads after text scale change')
} finally { await browser.close() }
