// Real App and IndexedDB. Apply an account snapshot after render but before a
// user operation, as when a delayed React refresh follows a successful sync.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { goConceptRoute } from '../tools/visual.mjs'

const source = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import App from './src/App'
import {installPlatform} from './src/platform/ports'
import {webPlatform} from './src/platform/web'
import {captureAccount, commitAccount} from './src/platform/web/account'
import * as db from './src/db/store'
installPlatform(webPlatform)
window.db = db
window.revise = async mode => {
  const snapshot = await captureAccount()
  const data = structuredClone(snapshot.data)
  const lab = data.labs[0]
  if (mode === 'photo') data.photos[0].id = 'replacement'
  else if (mode === 'nested') lab.results[0].values[0] = 18
  else lab.results.push({id: 'remote' + lab.results.length, day: 2, values: [9]})
  // Intentionally reuse updatedAt. Timestamps alone cannot protect the result.
  if (!await commitAccount(snapshot, null, data)) throw Error('Fixture write failed')
}
void (async () => {
  await db.saveSettings({...db.DEFAULT_SETTINGS, onboarded:true, guideOffered:true, identityConfirmed:true,
    interfaceStyle:'journal', people:[{id:'p', name:'Тест'}], activePerson:'p'})
  await db.putLab({id:'lab', name:'Проверка', owner:'p', results:[], updatedAt:1}, false, true, null)
  await db.putLabPhoto({id:'original', labId:'lab', day:1, width:1, height:1, bytes:4,
    blob:new Blob(['demo'], {type:'image/png'})})
  createRoot(document.getElementById('root')).render(<App/>)
})()
`
const bundle = await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true,
  write: false,
  format: 'iife',
  jsx: 'automatic',
  loader: { '.md': 'text', '.webp': 'dataurl' },
  logLevel: 'error',
})
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }))
  const open = async () => {
    await page.goto('https://account-labs.invalid')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.locator('nav.tabs').waitFor()
    await goConceptRoute(page, 'labs')
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const apply = (mode) => page.evaluate((m) => window.revise(m), mode)
  const lab = () => page.evaluate(async () => (await window.db.getAllLabs())[0])
  const photos = () => page.evaluate(async () => (await window.db.getLabPhotos('lab')).map((p) => p.id))
  const graves = () => page.evaluate(async () => (await window.db.getAllTombstones()).map((t) => t.id))
  await open()

  assert(
    await page.evaluate(async () => {
      try {
        await window.db.putLab({ id: 'lab', name: 'Дубликат', owner: 'p', results: [] }, true, true, null)
      } catch (error) {
        return error.message.includes('изменился')
      }
      return false
    })
  )
  await button('Изменить').click()
  await field('Что сдаём').fill('Моя правка')
  await apply('append')
  await button('Сохранить').click()
  await page.getByText(/Не удалось сохранить.*Анализ изменился/).waitFor()
  assert.equal((await lab()).name, 'Проверка')
  assert.equal(await field('Что сдаём').inputValue(), 'Моя правка')
  assert(await button('Сохранить').isDisabled())
  await button('Оставить мой ввод').click()
  await button('Сохранить').click()
  await field('Что сдаём').waitFor({ state: 'detached' })
  assert.equal((await lab()).name, 'Моя правка')
  assert.deepEqual(
    (await lab()).results.map((r) => r.values),
    [[9]]
  )

  await button('Записать результат').click()
  await field('Число').fill('2,5')
  await apply('nested')
  await button('Записать').click()
  await page.getByText(/Не удалось сохранить.*Анализ изменился/).waitFor()
  assert.equal(await field('Число').inputValue(), '2,5')
  await button('Оставить мой ввод').click()
  await button('Записать').click()
  await field('Число').waitFor({ state: 'detached' })
  assert.deepEqual(
    (await lab()).results.map((r) => r.values),
    [[18], [2.5]]
  )

  await button('Изменить').click()
  for (const [mode, warning] of [
    ['photo', /Удаление отменено.*снимков изменился/],
    ['append', /Удаление отменено.*Анализ изменился/],
  ]) {
    await button('Удалить анализ').click()
    await button('Удалить').waitFor()
    await apply(mode)
    await button('Удалить').click()
    await page.getByText(warning).waitFor()
    assert.equal((await lab()).name, 'Моя правка')
    assert.deepEqual(await photos(), ['replacement'])
    assert.deepEqual(await graves(), [])
  }
  assert.equal((await lab()).results.length, 3)
  await button('Удалить анализ').click()
  await button('Удалить').waitFor()
  await page.evaluate(async () => {
    await window.db.deleteLabPhoto('replacement')
    window.dispatchEvent(new Event('diary-photos-changed'))
  })
  await page.getByText('Анализ или снимки изменились.', { exact: false }).waitFor()
  assert(await button('Удалить').isDisabled())
  await button('Оставить').click()
  await page.evaluate(() =>
    window.db.putLabPhoto({
      id: 'last',
      labId: 'lab',
      day: 2,
      width: 1,
      height: 1,
      bytes: 4,
      blob: new Blob(['demo'], { type: 'image/png' }),
    })
  )
  await button('Удалить анализ').click()
  await button('Удалить').click()
  await button('Добавить анализ').waitFor()
  assert.equal(await lab(), undefined)
  assert.deepEqual(await photos(), [])
  assert.deepEqual(await graves(), ['lab'])
  await button('Добавить анализ').click()
  await field('Что сдаём').fill('Новый анализ')
  await button('Сохранить').click()
  await button('Изменить').click()
  await field('Что сдаём').fill('Живой черновик')
  await page.evaluate(async () => window.db.deleteLab((await window.db.getAllLabs())[0].id))
  await button('Сохранить').click()
  await page.getByText(/Не удалось сохранить.*Анализ уже удалён/).waitFor()
  assert.equal(await field('Что сдаём').inputValue(), 'Живой черновик')
  assert(await button('Сохранить').isDisabled())
  assert.equal(await lab(), undefined)
  assert.deepEqual(errors, [])
  console.log(
    'OK · App, IndexedDB and account update races: lab, nested results, same-count photo swap, delete and tombstone'
  )
} finally {
  await browser.close()
}
