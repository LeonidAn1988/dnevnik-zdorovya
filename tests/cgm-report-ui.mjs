import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const harness = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './src/App'
import { DEFAULT_SETTINGS } from './src/db/store'
import { installPlatform } from './src/platform/ports'
import { webPlatform } from './src/platform/web'
const shared = {...webPlatform, files: {...webPlatform.files,
  save: async (name, body, mime) => { window.saved = {name, body, mime}; return true },
  print: async title => { window.printJob = title; return true },
}}
installPlatform(shared)
const sample = (minute, value, stamp) => ({minute, value, measuredAt: Date.parse(stamp), offsetMinutes: 180, rate: null, trend: 'STABLE'})
const seed = (person, sensor, unit, samples) => shared.storage.importCgmHistory(person, {sensor, unit, samples, source:'juggluco-tsv', format:1})
async function start() {
  if (!await shared.storage.loadSettings()) {
    await shared.storage.saveSettings({...DEFAULT_SETTINGS, onboarded:true, guideOffered:true, identityConfirmed:true,
    people:[{id:'a',name:'Анна'},{id:'b',name:'Борис'}], activePerson:'a', trackGlucose:true,
    startTab:'glucose', textScale:innerWidth < 400 ? 'xlarge' : 'normal', theme:innerWidth < 400 ? 'dark' : 'light', interfaceStyle:'journal'})
    await seed('a', 'PRIVATE-A-1001', 'mg/dL', [
      sample(1,151,'2026-03-26T14:00:00Z'), sample(2,170,'2026-03-29T13:00:00Z'),
      sample(3,110,'2026-03-29T13:01:00Z'), sample(4,240,'2026-03-29T22:00:00Z'),
    ])
    await seed('a', 'PRIVATE-A2-1001', 'mmol/L', [sample(1,6.1,'2026-03-28T07:25:00Z')])
    await seed('b', 'PRIVATE-B-9090', 'mg/dL', [sample(1,999,'2026-03-30T06:00:00Z')])
  }
  window.reassignSeries = async () => {
    await shared.storage.clearCgmHistory('a', await shared.storage.listCgmSeries('a'))
    await seed('b', 'PRIVATE-A-1001', 'mg/dL', [sample(4,240,'2026-03-29T22:00:00Z')])
  }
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

const output = process.env.CGM_REPORT_EVIDENCE
if (output) mkdirSync(output, { recursive: true })
const browser = await chromium.launch()
const serve = route => route.fulfill(route.request().isNavigationRequest()
  ? { contentType: 'text/html', body: doc } : { json: [] })
try {
  for (const width of [320, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 320, locale: 'ru-RU', timezoneId: 'Europe/Berlin' })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', serve)
    await page.goto('https://cgm-report.invalid')

    const disclosure = page.getByText('Архив датчика · график и выгрузка', { exact: true })
    await disclosure.click()
    const report = page.getByRole('region', { name: 'Архив датчика' })
    await report.getByText('Анна', { exact: true }).waitFor()
    await report.getByText('240 / 240 мг/дл', { exact: true }).waitFor()
    await report.getByText(/Интервал этого ряда требует проверки/).waitFor()
    const reference = (await report.getByText(/^Juggluco TSV · ряд /).innerText()).match(/[0-9a-f]{12}$/)[0]
    await report.getByLabel('Последний день периода').fill('2026-03-29')
    await report.getByText('110 / 170 мг/дл', { exact: true }).waitFor()
    await report.getByRole('button', { name: 'Сохранить CSV', exact: true }).click()
    await report.getByText('CSV сохранён.').waitFor()
    const csv = await page.evaluate(() => window.saved)
    assert.equal(csv.name, `cgm_${reference}_2026-03-29_2026-03-29.csv`)
    assert.equal(csv.mime, 'text/csv;charset=utf-8')
    assert.equal(csv.body.split('\r\n').length, 3)
    assert.ok(csv.body.includes('2026-03-29T13:00:00.000Z,180,2,170,mg/dL,juggluco-tsv,1,Анна'))
    assert.ok(csv.body.includes(`,${reference},2026-03-28T23:00:00.000Z,2026-03-29T22:00:00.000Z,Europe/Berlin`))
    assert.deepEqual(csv.body.split('\r\n').slice(1).map(row => row.split(',')[3]), ['170', '110'])
    assert.ok(!csv.body.includes('PRIVATE'))

    await report.getByLabel('Период', { exact: true }).selectOption('7')
    await report.getByText('3', { exact: true }).waitFor()
    await report.getByText('110 / 170 мг/дл', { exact: true }).waitFor()
    await report.getByText('Отсчёты списком', { exact: true }).click()
    const readings = report.getByRole('table')
    assert.equal(await readings.getByRole('row').count(), 4)
    assert.ok((await readings.locator('tbody').innerText()).includes('GMT+2'))
    await report.getByText('Отсчёты списком', { exact: true }).click()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
    if (output) await report.screenshot({path:`${output}/archive-${width}.png`})
    await report.getByRole('button', { name: 'Подготовить к печати' }).click()
    assert.equal(await page.locator('body > .cgm-print-copy').count(), 0)
    await report.getByRole('button', { name: 'Печать или PDF' }).click()
    await page.waitForFunction(() => window.printJob === 'Архив глюкозы с датчика')
    assert.equal(await page.evaluate(() => window.printJob), 'Архив глюкозы с датчика')
    await page.emulateMedia({media:'print'})
    const printed = page.locator('body > .cgm-print-copy')
    await printed.waitFor()
    assert.equal(await page.locator('#root').isVisible(), false, 'Print excludes the other diary blocks')
    assert.ok((await printed.innerText()).includes('Анна'))
    assert.ok(!(await printed.innerText()).includes('Борис'))
    const pdf = await page.pdf({format:'A4'})
    assert.equal(pdf.subarray(0,4).toString('ascii'), '%PDF')
    if (output && width === 320) writeFileSync(`${output}/archive-synthetic.pdf`, pdf)
    await page.emulateMedia({media:'screen'})

    await report.getByLabel('Датчик', { exact: true }).selectOption('1')
    await report.getByText('6,1 / 6,1 ммоль/л', { exact: true }).waitFor()
    assert.notEqual(await report.getByText(/^Juggluco TSV · ряд /).innerText(), `Juggluco TSV · ряд ${reference}`)
    await report.getByLabel('Датчик', { exact: true }).selectOption('0')
    await report.getByLabel('Последний день периода').fill('2026-03-27')
    await report.getByText('В выбранном периоде показаний нет.').waitFor()
    assert.equal(await report.getByRole('button', { name: 'Сохранить CSV' }).count(), 0)
    assert.equal(await page.locator('body > .cgm-print-copy').count(), 0)

    await report.getByLabel('Последний день периода').fill('2026-03-29')
    await report.getByText('110 / 170 мг/дл', { exact: true }).waitFor()
    const other = await context.newPage()
    await other.route('**/*', serve)
    await other.goto('https://cgm-report.invalid')
    await other.waitForFunction(() => typeof window.reassignSeries === 'function')
    await other.evaluate(() => window.reassignSeries())
    await page.evaluate(() => { window.saved = null })
    await report.getByRole('button', { name: 'Сохранить CSV' }).click()
    await report.getByText('Этот ряд больше недоступен. Откройте архив снова.').waitFor()
    assert.equal(await page.evaluate(() => window.saved), null)
    await other.close()

    await page.getByRole('button', { name: 'Чей дневник: Анна' }).click()
    await page.getByRole('dialog', { name: 'Чей дневник' }).getByRole('button', { name: 'Борис' }).click()
    await disclosure.click()
    await report.getByText('Борис', { exact: true }).waitFor()
    await report.getByText('999 / 999 мг/дл', { exact: true }).waitFor()
    assert.equal(await report.getByText('Анна', { exact: true }).count(), 0)
    assert.deepEqual(errors, [])
    console.log(`CGM archive at ${width}px: periods including DST, separate profiles and units, CSV, scoped print and empty date passed.`)
    await context.close()
  }
} finally {
  await browser.close()
}
