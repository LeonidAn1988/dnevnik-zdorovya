// The foreground page and the headless job share an origin, never JS objects.
// Every reconciliation starts in a fresh page after the previous one is gone.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { chromium, webkit } from 'playwright'
import { buildAccountJob } from '../tools/build-account-job.mjs'
import { createRelay } from '../tools/online-relay/server.mjs'
import { makeFixture } from './account-background-fixture.mjs'

const html = await buildAccountJob()
import { makeLinxFixture } from './linx-fixture.mjs'
const fixture = (await makeFixture()) + ';' + (await makeLinxFixture())
const origin = 'https://localhost'
const endpoint = 'https://relay.example.test'
const setup = randomBytes(16).toString('hex')
const setupHash = createHash('sha256').update(setup).digest('base64url')
const server = createRelay({ accountDb: ':memory:', setupHash, origins: [origin], pollMs: 200 })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const backend = 'http://127.0.0.1:' + server.address().port
const engine = process.env.ACCOUNT_BROWSER === 'webkit' ? webkit : chromium
const sessions = []
const failures = []
let dropAck = false,
  blocked = false,
  calls = 0
async function session(phone) {
  const instance = await engine.launchPersistentContext('', { hasTouch: phone, serviceWorkers: 'block' })
  sessions.push(instance)
  instance.on('weberror', (err) => failures.push(err.error().name))
  await instance.route('**/*', async (route) => {
    const req = route.request()
    const { origin: site, pathname } = new URL(req.url())
    if (site === origin && req.isNavigationRequest()) {
      return route.fulfill({
        contentType: 'text/html',
        body: pathname === '/account-sync.html' ? html : '<!doctype html>',
      })
    }
    if (site !== endpoint || !pathname.startsWith('/v2/')) {
      failures.push('unexpected origin')
      return route.abort()
    }
    if (
      phone &&
      !['/v2/signal', '/v2/read', '/v2/get', '/v2/join', '/v2/pair', '/v2/watch'].includes(pathname)
    )
      failures.push('unexpected phone request ' + pathname)
    calls++
    if (phone && blocked) return route.abort('internetdisconnected')
    const body = req.postData()
    if (body && /Тестовая коробка|mock-person|Фоновая проверка/.test(body)) failures.push('plaintext')
    const response = await fetch(backend + pathname, {
      method: req.method(),
      body,
      headers: {
        origin,
        'content-type': 'application/json',
        authorization: req.headers().authorization ?? '',
      },
    })
    if (dropAck && pathname === '/v2/signal') {
      dropAck = false
      await response.text()
      return route.fulfill({ status: 409, contentType: 'text/html', body: 'Proxy busy' })
    }
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    })
  })
  for (const page of instance.pages()) await page.close()
  return instance
}
async function app(context) {
  const page = await context.newPage()
  await page.goto(origin)
  await page.addScriptTag({ content: fixture })
  return page
}
const invoke = (page, method, ...args) =>
  page.evaluate(([method, args]) => window.diaryFixture[method](...args), [method, args])

try {
  const phone = await session(true)
  const pc = await app(await session(false))
  await invoke(pc, 'connect', endpoint, setup, true)
  let ui = await app(phone)
  const device = await invoke(ui, 'connect', endpoint, await invoke(pc, 'invite'), false)
  await invoke(ui, 'reconcile', true)
  const pair = await ui.evaluate(() => window.linxFixture.pair())
  await ui.close()
  await pc.evaluate(() => window.linxFixture.view())
  await pc.locator('summary').click()
  await pc.getByText('Включить приём LinX', { exact: true }).click()
  await pc.getByText('Остановить приём LinX', { exact: true }).waitFor()
  const send = async (event, id = device, tag = pair) => {
    const page = await phone.newPage()
    try {
      await page.goto(origin + '/account-sync.html')
      await page.evaluate(
        ([id, tag, event]) => {
          if (window.Capacitor || window.diaryFixture) throw Error('unexpected bridge')
          window.sendLinxEvent(id, tag, event)
        },
        [id, tag, event]
      )
      await page.waitForFunction(() => window.linxResult !== 'running')
      return await page.evaluate(() => window.linxResult)
    } finally {
      await page.close()
    }
  }
  const reading = (patch = {}) => ({
    postedAt: Date.now(),
    receivedAt: Date.now(),
    person: 'mock-person',
    nonce: randomBytes(16).toString('base64url'),
    alert: 'none',
    unit: 'mmol/L',
    value: 5.8,
    ...patch,
  })
  const banner = pc.locator('.linx-banner')
  const visible = (text) => banner.filter({ hasText: text }).waitFor({ timeout: 15000 })
  const stale = Date.now() - 190000
  assert.equal(await send(reading({ postedAt: stale, receivedAt: stale })), 'expired')
  assert.equal(await send(reading({ alert: 'high' })), 'expired')
  assert.equal(await send(reading({ person: 'someone-else' })), 'disabled')
  assert.equal(await send(reading(), 'a'.repeat(43)), 'disabled')
  assert.equal(await banner.count(), 0)
  const first = reading()
  dropAck = true
  assert.equal(await send(first), 'retry')
  await visible('5,8')
  await visible('Время замера неизвестно')
  assert.equal(await send(first), 'sent')
  const alarm = reading({ alert: 'low', unit: undefined, value: undefined })
  blocked = true
  assert.equal(await send(alarm), 'retry')
  blocked = false
  assert.equal(await send(alarm), 'sent')
  await visible('низком сахаре')
  assert.equal(await send(first), 'sent')
  await visible('низком сахаре')
  await pc.evaluate(() => window.linxFixture.view('another'))
  await banner.waitFor({ state: 'detached' })
  await pc.getByText('Включены для другого профиля', { exact: true }).waitFor()
  await pc.evaluate(() => window.linxFixture.view())
  await visible('низком сахаре')
  assert.equal(await send(reading({ value: 115, unit: 'mg/dL' })), 'sent')
  await visible('115')
  await visible('низком сахаре')
  assert.equal(await banner.locator('.linx-row').count(), 2)
  await pc.getByRole('button', { name: 'Скрыть показание LinX' }).click()
  assert.equal(await banner.locator('.linx-banner-value').count(), 0)
  await visible('низком сахаре')
  await pc.reload()
  await pc.addScriptTag({ content: fixture })
  await pc.evaluate(() => window.linxFixture.view())
  await visible('низком сахаре')
  assert.equal(await banner.locator('.linx-banner-value').count(), 0)
  await pc.locator('summary').click()
  ui = await app(phone)
  const elapsed = await ui.evaluate(() => window.linxFixture.probe())
  assert(Number.isSafeInteger(elapsed) && elapsed >= 0)
  await visible('Сообщение с телефона получено')
  await visible('низком сахаре')
  const second = await ui.evaluate(() => window.linxFixture.probe())
  assert(Number.isSafeInteger(second), 'a second request ignores the first receipt')
  await pc.evaluate(() => window.linxFixture.view('another'))
  await banner.waitFor({ state: 'detached' })
  assert.equal(
    await ui.evaluate(() =>
      window.linxFixture.probe(900).then(
        () => true,
        () => false
      )
    ),
    false
  )
  await ui.close()
  await pc.evaluate(() => window.linxFixture.view())
  await visible('низком сахаре')
  console.log('Round trip to a matching profile confirmed. No answer from another profile.')
  assert.equal((await invoke(pc, 'inspect')).sensor, 1)
  await invoke(pc, 'revoke')
  await pc.getByText(/Связь устройств изменилась/).waitFor()
  await banner.waitFor({ state: 'detached' })
  assert.equal(await send(reading()), 'disabled')
  await invoke(pc, 'remove')
  assert.deepEqual(failures, [])
  console.log(
    'PASS',
    engine.name(),
    calls,
    'LinX notification to desktop, retained archive, profile, expiry, retry, lost ACK and revocation'
  )
} finally {
  for (const context of sessions) await context.close()
  server.closeAllConnections()
  server.close()
}
