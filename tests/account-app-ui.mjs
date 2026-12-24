// Two isolated diaries on the local dev or release server, real encrypted relay, only synthetic records.
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { build } from 'esbuild'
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
    import { activePair, sendEvent } from './src/account/transport'
    import { captureAccount, storedAccount } from './src/platform/web/account'
    import { DEFAULT_SETTINGS } from './src/db/store'
    import { markTakenAt, setLeft, undoTaken } from './src/logic/medicines'
    import { dosings } from './src/logic/regimen'
    window.fixture = { activePair, sendEvent, storage: webStorage, captureAccount, storedAccount, DEFAULT_SETTINGS, markTakenAt, setLeft, undoTaken, dosings }
  `,
  },
  format: 'iife',
  bundle: true,
  write: false,
})
const ownerKey = randomBytes(16).toString('hex')
const setupHash = createHash('sha256').update(ownerKey).digest('base64url')
const relay = createRelay({ accountDb: ':memory:', setupHash, origins: [origin], pollMs: 1500 })
relay.listen(0, '127.0.0.1')
await once(relay, 'listening')
const endpoint = 'http://127.0.0.1:' + relay.address().port
const engine = process.env.ACCOUNT_BROWSER === 'webkit' ? webkit : chromium
const contexts = []
const errors = []
const evidence = process.env.ACCOUNT_EVIDENCE
const shot = async (page, name) => {
  if (!evidence) return
  mkdirSync(evidence, { recursive: true })
  await page.screenshot({ path: evidence + '/' + name + '.png' })
}

async function setup(phone) {
  // WebKit's ephemeral store rejects photo Blobs. Use two temporary profiles.
  const context = await engine.launchPersistentContext('', {
    hasTouch: phone,
    locale: 'ru-RU',
    viewport: phone ? { width: 360, height: 800 } : { width: 1280, height: 910 },
  })
  contexts.push(context)
  await context.addInitScript({ content: fixture.outputFiles[0].text })
  const page = await context.newPage()
  page.setDefaultTimeout(18000)
  page.on('pageerror', (err) => {
    errors.push(err.message)
    console.error(err.message)
  })
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin || url.origin === endpoint) return route.continue()
    return route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.route(origin + '/fixture', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
  )
  await page.goto(origin + '/fixture')
  await page.evaluate(async (phone) => {
    let step = 'initial'
    try {
      const { storage, DEFAULT_SETTINGS } = window.fixture
      const person = (await storage.loadSettings())?.people?.[0]?.id ?? (phone ? 'person-A' : 'unused')
      step = 'saveSettings'
      await storage.saveSettings({
        ...DEFAULT_SETTINGS,
        onboarded: true,
        guideOffered: true,
        identityConfirmed: true,
        activePerson: person,
        people: [{ id: person, name: phone ? 'Тестовый профиль' : 'Я' }],
        interfaceStyle: 'orbit',
        theme: phone ? 'light' : 'dark',
        textScale: phone ? 'xlarge' : 'normal',
        trackGlucose: true,
        startTab: 'overview',
        sections: { bp: true, glucose: true, intake: true, cabinet: true, overview: true },
      })
      if (!phone) return
      const day = new Date().setHours(0, 0, 0, 0)
      step = 'putMedicine'
      await storage.putMedicine(
        {
          id: 'm',
          name: 'Пробный препарат',
          dose: '2',
          left: 10,
          expires: null,
          leftAt: day,
          stockUpdatedAt: day,
        },
        false
      )
      step = 'putRegimen'
      await storage.putRegimen(
        {
          id: 'r',
          person,
          medicineId: 'm',
          since: day,
          perTime: 1,
          times: ['08:00', '20:00'],
          scheduleUpdatedAt: day,
        },
        false
      )
      step = 'putLab'
      await storage.putLab({
        id: 'lab',
        owner: person,
        name: 'Показатель',
        results: [{ id: 'res', day, values: [9] }],
      })
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 8
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      step = 'putLabPhoto'
      await storage.putLabPhoto({
        id: 'photo',
        labId: 'lab',
        resultId: 'res',
        day,
        width: 8,
        height: 8,
        blob,
        bytes: blob.size,
      })
      step = 'importCgmHistory'
      await storage.importCgmHistory(person, {
        sensor: 'fixture',
        source: 'juggluco-tsv',
        format: 1,
        unit: 'mg/dL',
        samples: [{ minute: 5, measuredAt: day, offsetMinutes: 180, value: 100, rate: null, trend: 'Flat' }],
      })
    } catch (error) {
      throw new Error('Fixture ' + step + ' · ' + (error?.name ?? '') + ' ' + (error?.message ?? 'unknown'))
    }
  }, phone)
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.locator('.orbit-home').waitFor()
  await panel(page)
  assert.equal(await page.getByText(/Настройки изменились в другой вкладке/).count(), 0)
  return page
}

const area = (page) => page.locator('.account-panel')
const click = (page, name) => area(page).getByRole('button', { name, exact: true }).click()
const check = async (page, name) => {
  await area(page).scrollIntoViewIfNeeded()
  assert(
    await page.evaluate(() => {
      const root = document.documentElement
      return (
        root.scrollWidth <= root.clientWidth + 1 &&
        [
          ...document.querySelectorAll(
            '.account-panel, .account-panel .btn, .account-panel fieldset, .account-contents'
          ),
        ].every((item) => item.scrollWidth <= item.clientWidth + 1)
      )
    }),
    'Overflow on ' + name
  )
  await shot(page, name)
}
const data = (page) => page.evaluate(async () => (await window.fixture.captureAccount()).data)
const status = (page) => page.evaluate(async () => (await window.fixture.storedAccount())?.revision)
async function until(page, test, message) {
  const end = Date.now() + 18000
  while (Date.now() < end) {
    if (await test(await data(page))) return
    await page.waitForTimeout(100)
  }
  for (const p of [phone, pc])
    if (p) {
      const snapshot = await data(p)
      console.error(
        'revision, stock, marks',
        await status(p),
        snapshot.medicines[0]?.left,
        snapshot.regimens[0]?.taken?.length
      )
    }
  throw new Error(message)
}
async function panel(page) {
  await page.locator('.orb-nav [data-group=more]').click()
  await page.locator('.orb-map [data-section=online]').click()
  await area(page).waitFor()
}
async function enter(page, owner, secret) {
  await click(page, owner ? 'Создать аккаунт' : 'Подключить устройство')
  await area(page).getByLabel('Адрес сервера аккаунта').fill(endpoint)
  await area(page).locator('input[type=password]').fill(secret)
  await area(page).locator('button[type=submit]').click()
}
async function intake(page, cancel = false) {
  await page.evaluate(async (cancel) => {
    const { storage, markTakenAt, undoTaken, dosings, captureAccount } = window.fixture
    const { medicines, regimens } = (await captureAccount()).data
    const medicine = medicines[0],
      expected = regimens[0]
    const stamp = new Date().setHours(8, 0, 0, 0)
    if (cancel) return storage.putRegimen(undoTaken(expected, stamp, stamp + 500), false)
    const update = markTakenAt(medicine, expected, dosings(medicines, regimens), stamp, stamp + 100)
    await storage.putIntake(update.regimen, update.box, { medicine, expected })
  }, cancel)
}
async function stock(page, n) {
  await page.evaluate(async (n) => {
    const { storage, setLeft, captureAccount } = window.fixture
    const med = (await captureAccount()).data.medicines[0]
    await storage.putMedicine(setLeft(med, n, new Date().setHours(10, 0, 0, n)))
  }, n)
}
async function offline(page) {
  // WebKit's global offline emulator also intercepts IndexedDB Blob reads.
  // Drop only requests to the relay there. Keep Chromium fully offline.
  if (engine === webkit) await page.route(endpoint + '/**', (route) => route.abort('internetdisconnected'))
  else await page.context().setOffline(true)
}
async function sync(page) {
  if (engine === webkit) await page.unroute(endpoint + '/**')
  else await page.context().setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
}
let phone, pc
try {
  phone = await setup(true)
  pc = await setup(false)
  await check(phone, 'start')
  await enter(phone, true, ownerKey)
  await click(phone, 'Создать код подключения')
  const code = await phone.locator('.account-code').innerText()
  await enter(pc, false, code)
  await pc.locator('.account-review').waitFor()
  assert.equal((await data(pc)).medicines.length, 0)
  assert.match(await area(pc).innerText(), /Вместо пустого профиля/)
  await check(pc, 'preview')
  await phone.evaluate(async () => {
    const { storage, captureAccount } = window.fixture
    const person = (await captureAccount()).data.people[0].id
    await storage.putMeasurements([
      {
        id: 'reading',
        kind: 'bp',
        person,
        ts: Date.now() - 300000,
        user: 0,
        sys: 110,
        dia: 70,
        bpm: 60,
        ihb: false,
        mov: false,
        source: 'manual',
      },
    ])
  })
  await pc
    .locator('.account-contents')
    .last()
    .getByText(/Измерения 1/)
    .waitFor()
  assert.equal((await data(pc)).measurements.length, 0)
  await click(pc, 'Синхронизировать оба устройства')
  await until(pc, (d) => d.medicines.length === 1, 'Initial sync failed')
  const joined = await data(pc)
  assert.equal(joined.photos[0].data, (await data(phone)).photos[0].data)
  assert.equal(joined.cgmSamples.length, 1)
  assert.equal(joined.people.length, 1)
  assert.equal(await pc.evaluate(async () => (await window.fixture.storage.loadSettings()).theme), 'dark')
  await area(phone).getByText('Два устройства подключены').waitFor()
  assert.equal(await phone.locator('.account-code').count(), 0)
  await check(phone, 'paired')
  // An incoming message must also be visible in the actual day view,
  // outside the settings card and without writing a measurement.
  await area(pc).locator('.linx-settings summary').click()
  await click(pc, 'Включить приём LinX')
  await area(pc).getByText('Остановить приём LinX', { exact: true }).waitFor()
  await pc.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await pc.locator('.orbit-home').waitFor()
  await phone.evaluate(async (nonce) => {
    const { storedAccount, sendEvent, activePair } = window.fixture
    const { link, base } = await storedAccount()
    const pair = await activePair(link)
    const now = Date.now()
    await sendEvent(link, pair, nonce, {
      person: base.people[0].id,
      alert: 'low',
      postedAt: now,
      receivedAt: now,
      nonce,
    })
  }, randomBytes(16).toString('base64url'))
  await pc.locator('.linx-banner').getByText('LinX сообщает о низком сахаре').waitFor()
  await phone.evaluate(async (nonce) => {
    const { storedAccount, sendEvent, activePair } = window.fixture
    const { link, base } = await storedAccount()
    const pair = await activePair(link)
    const now = Date.now()
    await sendEvent(link, pair, nonce, {
      person: base.people[0].id,
      alert: 'none',
      postedAt: now,
      receivedAt: now,
      nonce,
      value: 5.8,
      unit: 'mmol/L',
    })
  }, randomBytes(16).toString('base64url'))
  await pc.locator('.linx-banner-value').filter({ hasText: '5,8' }).waitFor()
  assert.equal(await pc.locator('.linx-row').count(), 2)
  await shot(pc, 'linx-orbit')
  await pc.getByRole('button', { name: 'Скрыть показание LinX' }).click()
  await pc.locator('.linx-banner').getByText('LinX сообщает о низком сахаре').waitFor()
  await pc.getByRole('button', { name: 'Скрыть сообщение LinX' }).click()
  await panel(pc)
  await area(pc).locator('.linx-settings summary').click()
  await click(pc, 'Остановить приём LinX')
  await area(pc).getByText('Включить приём LinX', { exact: true }).waitFor()
  assert.equal((await data(pc)).cgmSamples.length, 1)
  await area(pc).locator('.linx-settings summary').click()
  await pc.evaluate(async () => {
    const { storage, captureAccount } = window.fixture
    const { medicines, regimens } = (await captureAccount()).data
    await storage.putMedicine({ ...medicines[0], name: 'Новый препарат' })
    await storage.putRegimen({ ...regimens[0], times: ['08:00', '18:00'], scheduleUpdatedAt: Date.now() })
  })
  await until(
    phone,
    (d) => d.regimens[0].times[1] === '18:00' && d.medicines[0].name === 'Новый препарат',
    'Reverse edit failed'
  )
  const pairedRevision = await status(phone)
  await Promise.all([pc, phone].map(offline))
  await Promise.all([intake(phone), intake(pc)])
  await phone.waitForTimeout(450)
  await Promise.all([sync(pc), sync(phone)])
  await until(
    pc,
    async (d) =>
      d.medicines[0].left === 9 &&
      (await status(pc)) > pairedRevision &&
      (await status(phone)) === (await status(pc)),
    'Unmerged double mark'
  )
  await pc.waitForTimeout(650)
  for (const p of [pc, phone]) {
    const snapshot = await data(p)
    assert.equal(snapshot.regimens[0].taken.length, 1)
    assert.equal(snapshot.medicines[0].left, 9)
  }
  await intake(phone, true)
  await until(pc, (d) => d.regimens[0].untaken?.length === 1, 'Undo did not reach desktop')
  await pc.reload()
  await pc.locator('.orbit-home').waitFor()
  await panel(pc)
  await area(pc).getByText('Два устройства подключены').waitFor()
  await offline(pc)
  await stock(pc, 7)
  const before = await status(phone)
  await stock(phone, 5)
  await until(phone, async () => (await status(phone)) > before, 'Phone recount failed')
  await sync(pc)
  await pc.locator('.account-review fieldset').waitFor()
  await check(pc, 'conflict')
  await pc.locator('.account-review input').nth(1).check()
  await click(pc, 'Сохранить на обоих устройствах')
  await until(pc, (d) => d.medicines[0].left === 5, 'Conflict choice not applied')
  await pc.evaluate(async () => {
    const { storage, captureAccount } = window.fixture
    const m = (await captureAccount()).data.measurements[0]
    await storage.deleteMeasurement(m.id, m)
  })
  await until(phone, (d) => !d.measurements.length, 'Removal did not arrive')
  // Real controls on both ends, with the same scheduled evening slot in focus.
  for (const page of [phone, pc]) {
    const evening = await page.evaluate(() => new Date().setHours(18, 3, 0, 0))
    await page.clock.setFixedTime(new Date(evening))
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await page.locator('.orbit-home').waitFor()
    await page.locator('.day-node[aria-label*="18:00"]').first().click()
    await page.locator('.oh-focus [data-regimen="r"][data-dose-action=mark]').first().waitFor()
  }
  const action = (p, value) =>
    p.locator('.oh-focus [data-regimen="r"][data-dose-action=' + value + ']').first()
  // Two tabs share IndexedDB. A write from one must refresh the other even
  // if its next exchange compares two identical snapshots.
  const mirror = await pc.context().newPage()
  mirror.setDefaultTimeout(18000)
  mirror.on('pageerror', (err) => errors.push(err.message))
  await mirror.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin || url.origin === endpoint) return route.continue()
    return route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await mirror.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await mirror.locator('.day-node[aria-label*="18:00"]').first().click()
  await action(mirror, 'mark').waitFor()
  await action(phone, 'mark').tap()
  await action(pc, 'undo').waitFor()
  await action(mirror, 'undo').waitFor()
  await pc.waitForTimeout(600)
  await action(pc, 'undo').click()
  await action(phone, 'mark').waitFor()
  await action(mirror, 'mark').waitFor()
  await mirror.close()
  assert.equal((await data(phone)).medicines[0].left, 4)
  await panel(phone)
  await panel(pc)
  await click(phone, 'Отключить второе устройство')
  await click(phone, 'Да, закрыть доступ')
  await area(pc)
    .getByText(/Второе устройство закрыло доступ/)
    .waitFor()
  assert.equal(await status(pc), undefined)
  assert.equal((await data(pc)).medicines[0].left, 4)
  await click(phone, 'Удалить аккаунт с сервера')
  await offline(phone)
  await click(phone, 'Да, удалить аккаунт')
  await area(phone)
    .getByText(/Ждём отключения от сервера/)
    .waitFor()
  await sync(phone)
  await area(phone)
    .getByText(/Обмен отключён/)
    .waitFor()
  assert.equal(await status(phone), undefined)
  assert.deepEqual(errors, [])
  console.log(
    'OK · touch 360 xlarge ↔ desktop 1280 · preview, archive, photos, edits, offline intake, UI mark and undo, second tab, reload, conflict, deletion, revocation'
  )
} catch (error) {
  for (const page of [phone, pc])
    if (page && (await area(page).count())) {
      console.error(
        (await area(page).innerText()).replace(/[A-Z2-9]{4}(-[A-Z2-9]{4}){7}/g, '…').slice(0, 470)
      )
    }
  throw error
} finally {
  await Promise.all(contexts.map((context) => context.close()))
  relay.closeAllConnections()
  relay.close()
}
