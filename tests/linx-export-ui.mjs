/** Real IndexedDB and archive/projection components. No LinX client, network or phone. */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium, webkit } from 'playwright'

const script = (await build({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import { createRoot } from 'react-dom/client'
    import { CgmArchive } from './src/ui/CgmArchive'
    import { applyTheme, applyDisplay } from './src/ui/theme'
    import { useArchive } from './src/online/useArchive'
    import { installPlatform } from './src/platform/ports'
    import { webStorage as storage } from './src/platform/web/storage'
    installPlatform({ storage, files: { save: async (name, body) => { window.saved = body; return true } } })
    const person = { id: 'a', name: 'Анна' }
    applyDisplay(innerWidth < 400 ? 'xlarge' : 'normal', 'normal', location.hash.slice(1))
    applyTheme(innerWidth < 400 ? 'dark' : 'light')
    window.counts = async () => [
      await storage.countCgmSamples('a'), await storage.countCgmSamples('b'),
      (await storage.allMeasurements()).length,
    ]
    function Projection() {
      const current = useArchive('a', 0)
      return <output hidden id="projection">{current ? JSON.stringify(current) : 'pending'}</output>
    }
    void storage.saveSettings({ people: [person, { id:'b', name:'Борис' }], activePerson: 'a' }).then(() => {
      createRoot(document.querySelector('#root')).render(<main className="stack">
        <CgmArchive key="a" person={person} profileName="Анна"/>
        <Projection/>
      </main>)
    })
  ` },
  format: 'iife', bundle: true, write: false, jsx: 'automatic', logLevel: 'error',
})).outputFiles[0].text
const css = ['src/app.css', 'src/modern.css', 'src/styles/appearance-colors.css', 'src/styles/appearance.css']
  .map(path => readFileSync(path, 'utf8').replace(/^@import.*$/gm, '')).join('\n')
const doc = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script>`
const table = [
  'Sensor ID;DateTime;Glucose (mg/dL);Note',
  'SECRET-SENSOR-1;2025-12-01T10:01:00Z;105;PRIVATE-NOTE',
  'SECRET-SENSOR-1;2025-12-01T10:02:00Z;110;PRIVATE-NOTE',
].join('\n')
const stream = [
  'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmg/dL\tRate\tChangeLabel',
  'SECRET-LEGACY\t1\t1764583200\t2025-12-01T13:00:00\t3\t61\t108\t+0\tSTABLE',
].join('\n')
const output = process.env.LINX_EXPORT_EVIDENCE
if (output) mkdirSync(output, { recursive: true })
const browser = await (process.env.ONLINE_BROWSER === 'webkit' ? webkit : chromium).launch()
try {
  for (const [width, style] of [[320, 'orbit'], [360, 'clear'], [390, 'rhythm'], [1280, 'journal']]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 400, locale: 'ru-RU' })
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', e => { if (e.type() === 'error') errors.push(e.text()) })
    await page.route('**/*', route => {
      if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: doc })
      if (['fetch', 'xhr', 'eventsource'].includes(route.request().resourceType())) errors.push('network request')
      return route.fulfill({ body: '' })
    })
    await page.goto('https://linx-test.invalid/#' + style)
    const open = page.getByText('Проверить файл LinX', { exact: true })
    const panel = page.getByRole('region', { name: 'Проверка файла LinX' })
    const button = name => panel.getByRole('button', { name, exact: true })
    const save = button('Сохранить историю')
    const pick = (text, target = panel) => target.locator('input[type=file]').setInputFiles({
      name: 'PRIVATE-FILE.csv', mimeType: 'text/csv', buffer: Buffer.from(text),
    })
    const see = text => panel.getByText(text).waitFor()
    const counts = async n => assert.deepEqual(await page.evaluate(() => window.counts()), [n,0,0])
    const fits = async state => {
      assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().right <= innerWidth + 1), true, state + ' ' + width)
      assert.doesNotMatch(await panel.innerText(), /PRIVATE|SECRET/)
      if (output) await panel.screenshot({path:`${output}/${state}-${width}.png`})
    }
    const projection = async values => {
      await page.waitForFunction(() => document.getElementById('projection').textContent !== 'pending')
      const data = JSON.parse(await page.locator('#projection').textContent())
      assert.equal(data.error, undefined)
      assert.deepEqual(data.points.map(p => p.value), values)
    }
    await open.click()
    await see('Сохранено показаний: 0')
    await pick('%PDF-1.6')
    await see(/Это PDF/)
    await pick(table.replace('10:02:00Z', '10:02:00'))
    await button('Сверить с архивом').click()
    await see(/смещения UTC/)
    await fits('error')
    await pick(table.replace('Note', 'Glucose (mmol/L)'))
    assert.equal(await button('Сверить с архивом').isDisabled(), true)
    await panel.getByRole('combobox').selectOption('2')
    await fits('columns')
    await button('Сверить с архивом').click()
    await see('Добавится 2 показания.')
    await counts(0)
    await button('Проверить столбцы').click()
    assert.equal(await save.count(), 0)
    await open.click()
    await panel.waitFor({state:'detached'})
    await open.click()
    assert.equal(await button('Сверить с архивом').count(), 0)
    await pick(table)
    await button('Сверить с архивом').click()
    await see('Добавится 2 показания.')
    await fits('preview')
    await save.click()
    await see('Добавлено 2. Уже было 0.')
    await counts(2)
    await projection([])
    await page.reload()
    await open.click()
    await see('Сохранено показаний: 2')
    await pick(table)
    await button('Сверить с архивом').click()
    await see('Все показания уже в архиве.')
    assert.equal(await save.count(), 0)
    await pick(table.replace('105', '107'))
    await button('Сверить с архивом').click()
    await see(/Расхождений с архивом/)
    assert.equal(await save.count(), 0)
    await button('Закрыть файл').click()
    await page.getByText('Архив датчика · график и выгрузка', { exact: true }).click()
    const archive = page.getByRole('region', { name: 'Архив датчика' })
    await archive.getByText(/Таблица пользователя · ряд/).waitFor()
    await archive.getByRole('button', {name:'Сохранить CSV'}).click()
    await archive.getByText('CSV сохранён.').waitFor()
    const csv = await page.evaluate(() => window.saved)
    assert.match(csv, /,0,,105,mg\/dL,mapped-cgm,1,/)
    assert.doesNotMatch(csv, /PRIVATE|SECRET/)
    await page.getByText('Импорт CGM из Juggluco', { exact: true }).click()
    const legacy = page.getByRole('region', {name:'Импорт истории CGM'})
    await pick(stream, legacy)
    await legacy.getByRole('button', {name:'Сохранить историю'}).click()
    await legacy.getByText('Добавлено 1. Уже было 0.').waitFor()
    await counts(3)
    await projection([108])
    await button('Очистить импорт').click()
    await see(/Удалить 2 показания/)
    await button('Отмена').click()
    await counts(3)
    await button('Очистить импорт').click()
    await button('Удалить историю').click()
    await see('Импортированные таблицы удалены.')
    await counts(1)
    await projection([108])
    assert.deepEqual(errors, [])
    await page.close()
    console.log('PASS LinX local review, confirmation, archive, online isolation, ' + style + ' ' + width)
  }
} finally { await browser.close() }
