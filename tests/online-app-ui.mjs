// Two isolated diaries on the local dev or release server, real encrypted relay, only synthetic records.
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { build } from 'esbuild'
import { seed, settleAny } from '../tools/visual.mjs'
import { createRelay } from '../tools/online-relay/server.mjs'

const origin = process.env.URL || 'http://localhost:5199'
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Loopback only')
// Use the project's own storage adapter as a fixture. The app under test can
// be an untouched release bundle with no source modules or test entry points.
const fixture = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    import { webStorage } from './src/platform/web/storage'
    import { parseJugglucoStream } from './src/cgm/juggluco'
    window.onlineTestData = { storage: webStorage, parseJugglucoStream }
  `,
  },
  format: 'iife',
  bundle: true,
  write: false,
})
const ownerKey = randomBytes(16).toString('hex')
const setupHash = createHash('sha256').update(ownerKey).digest('base64url')
const relay = createRelay({ setupHash, origins: [origin], pollMs: 3000 })
relay.listen(0, '127.0.0.1')
await once(relay, 'listening')
const endpoint = 'http://127.0.0.1:' + relay.address().port
const browser = await (process.env.ONLINE_BROWSER === 'webkit' ? webkit : chromium).launch()
const errors = []
const evidence = process.env.ONLINE_EVIDENCE
const shot = async (page, name) => {
  if (!evidence) return
  mkdirSync(evidence, { recursive: true })
  await page.screenshot({ path: evidence + '/' + name + '.png' })
}

async function setup(phone) {
  const context = await browser.newContext({
    hasTouch: phone,
    locale: 'ru-RU',
    viewport: phone ? { width: 360, height: 800 } : { width: 1280, height: 910 },
  })
  await context.addInitScript({ content: fixture.outputFiles[0].text })
  const page = await context.newPage()
  page.setDefaultTimeout(13000)
  page.on('pageerror', (err) => {
    errors.push(err.message)
    console.error(err.message)
  })
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin || url.origin === endpoint) return route.continue()
    return route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.goto(origin)
  await settleAny(page)
  await seed(page, Date.now())
  await page.evaluate(async (phone) => {
    const { storage } = window.onlineTestData
    const settings = await storage.loadSettings()
    await storage.saveSettings({
      ...settings,
      interfaceStyle: 'orbit',
      theme: phone ? 'light' : 'dark',
      textScale: phone ? 'xlarge' : 'normal',
      identityConfirmed: true,
      guideOffered: true,
      trackGlucose: true,
      sections: { bp: true, glucose: true, intake: true, cabinet: true, overview: true },
      startTab: 'overview',
      people: [
        { id: 'p1', name: phone ? 'Первый' : 'Местный', deviceUser: 1 },
        { id: 'p2', name: 'Второй', deviceUser: 2 },
      ],
      activePerson: 'p1',
    })
    if (!phone) return
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('omron-bp')
      request.onsuccess = () => resolve(request.result)
    })
    const tx = db.transaction('readings', 'readwrite')
    const ts = Date.now() - 600000
    for (const [person, sys] of [
      ['p1', 134],
      ['p2', 197],
    ])
      tx.objectStore('readings').put({
        id: 'test-' + person,
        person,
        kind: 'bp',
        ts,
        user: person === 'p1' ? 1 : 2,
        source: 'manual',
        note: 'SECRET-NOTE',
        sys,
        dia: 78,
        bpm: 66,
        mov: false,
        ihb: false,
      })
    await new Promise((resolve) => (tx.oncomplete = resolve))
    db.close()
    const { parseJugglucoStream } = window.onlineTestData
    const t = Math.floor(ts / 60000) * 60
    const text = [
      'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmg/dL\tRate\tChangeLabel',
      ['SYNTHETIC-X-1', 1, t, new Date(t * 1000).toISOString().slice(0, 19), 0, 61, 108, '+0', 'STABLE'].join(
        '\t'
      ),
    ].join('\n')
    await storage.importCgmHistory('p1', parseJugglucoStream(text)[0])
  }, phone)
  await page.reload()
  await page.locator('.orbit-home').waitFor()
  return page
}

const readLocal = (page) =>
  page.evaluate(async () => {
    const { storage } = window.onlineTestData
    return [await storage.allMeasurements(), await storage.countCgmSamples('p1')]
  })
async function panel(page) {
  await page.locator('.orb-nav [data-group=more]').click()
  await page.locator('.orb-map [data-section=online]').click()
  await page.locator('.online-panel').waitFor()
}
async function pair(phone, pc) {
  await phone.locator('.online-panel input[type=url]').fill(endpoint)
  await phone.locator('.online-panel button[type=submit]').click()
  await phone.getByText(/Сервер требует ключ владельца/).waitFor()
  const key = phone.getByLabel('Ключ владельца сервера')
  await key.fill(ownerKey)
  await phone.locator('.online-panel input[type=url]').fill(endpoint + '/')
  assert.equal(await key.inputValue(), '')
  await key.fill(ownerKey)
  await phone.locator('.online-panel button[type=submit]').click()
  await phone.getByText('Показать код', { exact: true }).waitFor()
  assert.equal(await phone.locator('.online-code').count(), 0)
  await phone.getByText('Показать код', { exact: true }).click()
  const code = await phone.locator('.online-code').innerText()
  assert.equal(
    await phone.evaluate(
      (k) => JSON.stringify([localStorage, sessionStorage, location.href]).includes(k),
      ownerKey
    ),
    false
  )
  assert.equal(code.length, 39)
  await phone.getByText('Скрыть код', { exact: true }).click()
  await pc.getByText('На компьютере', { exact: true }).click()
  await pc.locator('.online-panel input[type=url]').fill(endpoint)
  await pc.locator('.online-panel input[type=password]').fill(code)
  await pc.locator('.online-panel button[type=submit]').click()
  await pc.getByText(/134\/78 мм/).waitFor()
  await pc.getByText('108 мг/дл', { exact: true }).waitFor()
  assert.doesNotMatch(await pc.locator('.online-panel').innerText(), /197\/78|SECRET-NOTE|SYNTHETIC|Первый/)
  for (const page of [phone, pc]) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    assert.equal(
      await page.evaluate(
        (c) => JSON.stringify([localStorage, sessionStorage, location.href]).includes(c),
        code
      ),
      false
    )
  }
}
try {
  const [phone, pc] = await Promise.all([setup(true), setup(false)])
  const unchanged = await readLocal(pc)
  await phone.locator('[data-source=archive]').first().click()
  await phone.locator('section[aria-label="Архив датчика"]').waitFor()
  await panel(phone)
  await panel(pc)
  await shot(phone, 'setup')
  await pair(phone, pc)
  console.log('OK · one-time pairing, archive from IndexedDB, profile filtering')
  await phone.evaluate(() => scrollTo(0, 0))
  await shot(phone, 'phone')
  await phone.locator('.orb-nav [data-group=diary]').click()
  await phone.locator('.orb-sections [data-route=glucose]').click()
  const form = phone.locator('form[data-measure-entry=glucose]')
  const wheel = form.getByRole('spinbutton', { name: 'Сахар', exact: true })
  await wheel.press('ArrowUp')
  const expected = (await wheel.getAttribute('aria-valuenow')).replace('.', ',') + ' ммоль/л'
  await form.getByRole('button', { name: 'Натощак', exact: true }).click()
  const start = Date.now()
  await form.getByRole('button', { name: 'Добавить', exact: true }).click()
  await pc.getByText(expected, { exact: true }).first().waitFor()
  console.log('OK · save on touch to visible glucose on desktop, ms', Date.now() - start)
  await shot(pc, 'computer')
  await pc.context().setOffline(true)
  await pc.locator('.online-values').waitFor({ state: 'detached' })
  await pc.getByText(/Показания скрыты/).waitFor()
  const receipt = phone.locator('button').filter({ hasText: 'Исправить запись' }).first()
  await receipt.click()
  const editor = phone
    .locator('form')
    .filter({ has: phone.locator('input.numfield__input') })
    .first()
  await editor.locator('input.numfield__input').first().fill('6,2')
  await editor.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await pc.context().setOffline(false)
  await pc.getByText('6,2 ммоль/л', { exact: true }).waitFor()
  assert.equal(await pc.getByText(expected, { exact: true }).count(), 0)
  await pc.reload()
  await pc.locator('.online-summary').getByText('6,2 ммоль/л', { exact: true }).waitFor()
  await pc.locator('.online-summary').click()
  assert.deepEqual(await readLocal(pc), unchanged)
  console.log('OK · offline, correction, refresh, read-only viewer')
  await panel(phone)
  await phone.context().setOffline(true)
  await phone.getByText('Закрыть доступ', { exact: true }).click()
  await phone.getByText(/Ждём отзыва доступа/).waitFor()
  await phone.getByText(/Нет связи с сервером/).waitFor()
  await phone.context().setOffline(false)
  await pc.getByText(/Доступ к каналу закрыт/).waitFor()
  console.log('OK · revocation queued during network loss and confirmed after reconnect')
  assert.equal(await pc.locator('.online-values').count(), 0)
  await pair(phone, pc)
  await phone.locator('.orb-person .filterbtn').click()
  await phone.getByText('Второй', { exact: false }).filter({ visible: true }).last().click()
  await pc.getByText(/Доступ к каналу закрыт/).waitFor()
  assert.deepEqual(await readLocal(pc), unchanged)
  assert.deepEqual(errors, [])
  console.log('OK · explicit revocation, new code, automatic revocation on profile switch, no viewer writes')
  await phone.locator('.orb-person .filterbtn').click()
  await phone.getByText('Первый', { exact: false }).filter({ visible: true }).last().click()
  await pc.clock.install()
  await pair(phone, pc)
  await pc.clock.fastForward(76000)
  await pc.getByText(/Прошлые показания скрыты/).waitFor()
  assert.equal(await pc.locator('.online-values').count(), 0)
  await phone.reload()
  await pc.getByText(/Доступ к каналу закрыт/).waitFor()
  assert.deepEqual(errors, [])
  console.log('OK · viewer timer removes old readings, sender reload revokes channel')
} finally {
  await browser.close()
  relay.close()
  relay.closeAllConnections()
}
