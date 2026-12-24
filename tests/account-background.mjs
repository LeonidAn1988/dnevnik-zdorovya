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
const fixture = await makeFixture()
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
let blocked = false,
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
  const job = async (id = device, cancel = false, profile = phone) => {
    assert.equal(profile.pages().length, 0)
    const page = await profile.newPage()
    try {
      await page.goto(origin + '/account-sync.html')
      await page.evaluate(
        ([device, cancel]) => {
          if (window.Capacitor || window.diaryFixture) throw Error('unexpected bridge')
          window.runDiaryJob(device)
          window.runDiaryJob(device)
          if (cancel) window.cancelDiaryJob()
        },
        [id, cancel]
      )
      await page.waitForFunction(() => window.diaryJobResult !== 'running', null, { timeout: 15000 })
      return await page.evaluate(() => window.diaryJobResult)
    } finally {
      await page.close()
    }
  }
  await ui.close()
  const pending = calls
  assert.equal(await job(), 'disconnected')
  assert.equal(calls, pending, 'a pending invitation must not be approved in a job')
  ui = await app(phone)
  assert.equal(await invoke(ui, 'reconcile', true), 'done')
  assert.equal((await invoke(ui, 'inspect')).sensor, 1)
  await invoke(ui, 'edit', 'take')
  await ui.close()
  const before = calls
  assert.equal(await job('a'.repeat(43)), 'disconnected')
  assert.equal(await job(device, true), 'retry')
  assert.equal(calls, before)
  blocked = true
  assert.equal(await job(), 'retry')
  blocked = false
  await invoke(pc, 'edit', 'take')
  await invoke(pc, 'edit', 'slot', '19:00')
  assert.equal(await invoke(pc, 'reconcile'), 'done')
  assert.equal(await job(), 'done')
  ui = await app(phone)
  let current = await invoke(ui, 'inspect')
  assert.deepEqual([current.left, current.taken, current.slot, current.theme], [9, 1, '19:00', 'light'])
  await invoke(ui, 'edit', 'name', 'Обновлённая коробка')
  await ui.close()
  assert.equal(await job(), 'done')
  assert.equal(await invoke(pc, 'reconcile'), 'done')
  assert.equal((await invoke(pc, 'inspect')).name, 'Обновлённая коробка')
  const persisted = (await invoke(pc, 'inspect')).revision
  assert.equal(await job(), 'done')
  ui = await app(phone)
  assert.equal((await invoke(ui, 'inspect')).revision, persisted, 'idle jobs must not publish new revisions')
  await invoke(ui, 'edit', 'stock', 7)
  await ui.close()
  await invoke(pc, 'edit', 'stock', 5)
  await invoke(pc, 'reconcile')
  assert.equal(await job(), 'review')
  ui = await app(phone)
  assert.equal((await invoke(ui, 'inspect')).left, 7)
  assert.equal((await invoke(pc, 'inspect')).left, 5)
  assert.equal(await invoke(ui, 'reconcile', true), 'done')
  await ui.close()
  await invoke(pc, 'revoke')
  assert.equal(await job(), 'disconnected')
  ui = await app(phone)
  current = await invoke(ui, 'inspect')
  assert.deepEqual([current.revision, current.left, current.sensor], [null, 5, 1])
  await ui.close()

  const other = await session(true)
  const owner = await app(other)
  const id = await invoke(owner, 'connect', endpoint, setup, true)
  await invoke(owner, 'edit', 'revoke')
  await owner.close()
  assert.equal(await job(id, false, other), 'done')
  const last = await app(other)
  await invoke(last, 'edit', 'leave')
  await last.close()
  // The second account is the owner, so leaving deletes the test copy.
  assert.equal(await job(id, false, other), 'disconnected')
  const count = calls
  assert.equal(await job(id, false, other), 'disconnected')
  assert.equal(calls, count)
  await invoke(pc, 'remove')
  assert.deepEqual(failures, [])
  console.log(
    engine.name(),
    'job-only WebViews passed: pending, cancel, wrong device, offline, intake, course, stock, conflict, revoke'
  )
} finally {
  for (const context of sessions) await context.close()
  server.closeAllConnections()
  server.close()
}
