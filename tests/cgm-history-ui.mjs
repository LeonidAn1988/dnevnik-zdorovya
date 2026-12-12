import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'esbuild'
import { mkdirSync, readFileSync } from 'node:fs'

const harness = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './src/App'
import { parseJugglucoStream } from './src/cgm/juggluco'
import { DEFAULT_SETTINGS } from './src/db/store'
import { installPlatform } from './src/platform/ports'
import { webPlatform } from './src/platform/web'
installPlatform(webPlatform)
async function start() {
  const saved = await webPlatform.storage.loadSettings()
  if (!saved) await webPlatform.storage.saveSettings({
    ...DEFAULT_SETTINGS,
    onboarded: true, guideOffered: true, identityConfirmed: true,
    people: [{ id: 'a', name: 'Анна' }, { id: 'b', name: 'Борис' }], activePerson: 'a',
    trackGlucose: true, startTab: 'glucose',
    textScale: innerWidth < 400 ? 'xlarge' : 'normal', theme: innerWidth < 400 ? 'dark' : 'light', interfaceStyle: 'journal',
  })
  window.append = text => webPlatform.storage.importCgmHistory('a', parseJugglucoStream(text)[0])
  window.checkCounts = async () => ({
    discrete: (await webPlatform.storage.allMeasurements()).length,
    cgm: await webPlatform.storage.countCgmSamples('a'),
    other: await webPlatform.storage.countCgmSamples('b'),
  })
  createRoot(document.querySelector('#root')).render(<App />)
}
void start()
`
const script = (await build({
  stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
  bundle: true, write: false, format: 'iife', jsx: 'automatic', logLevel: 'error',
  loader: { '.md': 'text', '.webp': 'dataurl' },
})).outputFiles[0].text
const css = ['src/app.css', 'src/modern.css', 'src/styles/appearance-colors.css', 'src/styles/appearance.css']
  .map(path => readFileSync(path, 'utf8').replace(/^@import.*$/gm, '')).join('\n')
const doc = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script>`
const file = [
  'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmg/dL\tRate\tChangeLabel',
  'SYNTHETIC-X-1\t1\t1764583200\t2025-12-01T13:00:00\t3\t61\t108\t+0\tSTABLE',
  'SYNTHETIC-X-1\t2\t1764583260\t2025-12-01T13:01:00\t3\t62\t111\t+nan\tNOT_DETERMINED',
].join('\n')
const payload = (buffer) => ({ name: 'stream.tsv', mimeType: 'text/tab-separated-values', buffer: Buffer.from(buffer) })
const [header, first, second] = file.split('\n')
const third = 'SYNTHETIC-X-1\t3\t1764583320\t2025-12-01T13:02:00\t3\t63\t114\t+1\tSTABLE'
const fourth = 'SYNTHETIC-X-1\t4\t1764583380\t2025-12-01T13:03:00\t3\t64\t118\t+1\tSTABLE'
const multi = [header, ...['X-1111', 'Y-1111'].map(id => first.replace('X-1', id))].join('\n')
const output = process.env.CGM_IMPORT_EVIDENCE
if (output) mkdirSync(output, { recursive: true })
const browser = await chromium.launch()
try {
  for (const width of [320, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 320, locale: 'ru-RU' })
    context.setDefaultTimeout(20_000)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await context.route('**/*', route => route.fulfill(route.request().isNavigationRequest()
      ? { contentType: 'text/html', body: doc } : { json: [] }))
    const url = 'https://cgm-history.invalid'
    await page.goto(url)
    const disclosure = page.getByText('Импорт CGM из Juggluco', { exact: true })
    const panel = page.getByRole('region', { name: 'Импорт истории CGM' })
    const button = name => panel.getByRole('button', { name, exact: true })
    const choose = text => panel.locator('input').setInputFiles(payload(text))
    const see = text => panel.getByText(text, { exact: typeof text === 'string' }).waitFor()
    const save = button('Сохранить историю')
    const noSave = async () => assert.equal(await save.count(), 0, 'No save action for an unresolved file')
    const check = async cgm => assert.deepEqual(await page.evaluate(() => window.checkCounts()), { discrete: 0, cgm, other: 0 })
    const fits = async state => {
      const bounds = await panel.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), state)
      assert.ok(!(await panel.innerText()).includes('SYNTHETIC'), 'No full sensor ID on screen')
      if (output) {
        await panel.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await panel.screenshot({path:`${output}/${state}-${width}.png`})
      }
    }
    await disclosure.click()
    await see('Сохранено показаний: 0')
    await choose('incompatible')
    await panel.getByRole('alert').filter({ hasText: /Stream/ }).waitFor()
    await choose(file + '\n' + first)
    await see('Добавится 2 показания.')
    await see('Повторы в файле (1) учтены один раз.')
    await see('Анна')
    await check(0)
    await fits('preview')
    await save.click()
    await see('Добавлено 2. Уже было 0.')
    await page.reload()
    await disclosure.click()
    await see('Сохранено показаний: 2')
    await choose(file)
    await see('Все показания уже в архиве.')
    await noSave()
    await check(2)
    await choose([header, first.replace('108','109'), second, third].join('\n'))
    await see('Расхождений с архивом — 1.')
    await noSave()
    await fits('conflict')
    await check(2)

    // Another tab interleaves an import after preview. No implicit partial write.
    const peer = await context.newPage()
    await peer.goto(url)
    await peer.waitForFunction(() => !!window.append)
    await choose([file, third, fourth].join('\n'))
    await see('Добавится 2 показания.')
    await see(/Уже в архиве 2/)
    await peer.evaluate(tsv => window.append(tsv), [header, third].join('\n'))
    await save.click()
    await see(/Архив изменился/)
    await noSave()
    await check(3)
    await button('Сверить заново').click()
    await see('Добавится 1 показание.')
    await save.click()
    await see('Добавлено 1. Уже было 3.')

    // Same suffix, same timestamps, same counts. Every sensor needs a choice.
    await choose(multi)
    const select = panel.getByRole('combobox', { name: /Выберите датчик/ })
    await select.waitFor()
    assert.equal(await select.inputValue(), '')
    assert.deepEqual(await select.locator('option').allTextContents(), ['Выбрать датчик', '…1111 · стр. 2', '…1111 · стр. 3'])
    await noSave()
    await select.selectOption('3')
    await see('Датчик …1111 · строка 3')
    await see('Добавится 1 показание.')
    await fits('selection')
    await save.click()
    await see('Добавлено 1. Уже было 0.')
    assert.equal(await select.inputValue(), '')
    await noSave()
    await check(5)
    await select.selectOption('2')
    await see('Добавится 1 показание.')
    await button('Закрыть файл').click()
    await noSave()
    await check(5)

    await button('Очистить импорт').click()
    await see(/Удалить 5 показаний из профиля/)
    await button('Отмена').click()
    await check(5)
    await button('Очистить импорт').click()
    await see(/Удалить 5 показаний из профиля/)
    await peer.evaluate(tsv => window.append(tsv), [header, first.replace('X-1', 'X-1111')].join('\n'))
    await button('Удалить историю').click()
    await see(/Архив изменился/)
    await see('Сохранено показаний: 6')
    await check(6)
    await button('Очистить импорт').click()
    await see(/Удалить 6 показаний из профиля/)
    await fits('clear')
    await button('Удалить историю').click()
    await see('Локальная история Juggluco удалена.')
    await check(0)

    // Real IndexedDB transaction with a simulated quota failure in batch two.
    const bulk = [header, ...Array.from({ length: 600 }, (_, n) =>
      ['SYNTHETIC-QUOTA', n + 1, 1764583200 + n * 60, new Date(1764583200000 + n * 60000).toISOString().slice(0, 19), 0, n, 108, '+0', 'STABLE'].join('\t'))].join('\n')
    await choose(bulk)
    await see('Добавится 600 показаний.')
    await page.evaluate(() => {
      let i = 0
      const add = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name === 'cgmSamples' && ++i === 550) {
          IDBObjectStore.prototype.add = add
          throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
        }
        return add.apply(this, args)
      }
    })
    await save.click()
    await see(/Не хватило места/)
    await noSave()
    await check(0)
    await button('Сверить заново').click()
    await see('Добавится 600 показаний.')
    await page.getByRole('button', { name: 'Чей дневник: Анна' }).filter({ visible:true }).first().click()
    await page.getByRole('dialog').getByText('Борис', { exact: true }).click()
    await disclosure.click()
    await see('Борис')
    await noSave()
    await check(0)
    await peer.evaluate(tsv => window.append(tsv), file)
    await choose(file)
    await see(/уже сохранён в другом профиле/)
    await noSave()
    await check(2)
    assert.deepEqual(errors, [])
    console.log(`CGM import ${width}px: preview, explicit save, reload, duplicate, conflict, concurrent append, fresh review, same suffix, cancel, concurrent clear, quota rollback, profile switch and owner checks passed.`)
    await context.close()
  }
} finally {
  await browser.close()
}
