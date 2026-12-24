// node tests/linx-latency.mjs
// Synthetic Chromium job → loopback HTTP relay v2 → receiving React DOM.
// Includes browser and Playwright routing overhead. Excludes notification
// parsing, Android process startup, public internet, paint and OS notices.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { buildAccountJob } from '../tools/build-account-job.mjs'
import { createRelay } from '../tools/online-relay/server.mjs'
import { makeFixture } from './account-background-fixture.mjs'
import { makeLinxFixture } from './linx-fixture.mjs'

const origin = 'https://localhost'
const setup = randomBytes(16).toString('hex')
const setupHash = createHash('sha256').update(setup).digest('base64url')
const html = await buildAccountJob()
const fixture = (await makeFixture()) + ';' + (await makeLinxFixture())
const relay = createRelay({ accountDb: ':memory:', setupHash, origins: [origin], pollMs: 300 })
const browser = await chromium.launch()
const errors = []
const replies = []
let disconnected = false

async function openClient(hasTouch) {
  const context = await browser.newContext({ hasTouch, serviceWorkers: 'block' })
  context.on('weberror', (error) => errors.push(error.error().name))
  // Satisfy the job's HTTPS-only policy in a closed test origin. Route all
  // allowed POSTs to the local HTTP server; never forward a caller's host.
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (
      url.origin === origin &&
      request.isNavigationRequest() &&
      ['/', '/account-sync.html'].includes(url.pathname)
    ) {
      return route.fulfill({ contentType: 'text/html', body: url.pathname === '/' ? '<!doctype html>' : html })
    }
    if (url.origin !== origin || !/^\/v2\/[a-z]+$/.test(url.pathname) || request.method() !== 'POST') {
      errors.push('unexpected request')
      return route.abort()
    }
    const watch = url.pathname === '/v2/watch'
    if (watch && disconnected) return route.abort('internetdisconnected')
    const response = await fetch('http://127.0.0.1:' + relay.address().port + url.pathname, {
      method: 'POST',
      redirect: 'error',
      body: request.postData(),
      headers: { origin, 'content-type': 'application/json', authorization: request.headers().authorization },
    })
    const body = await response.text()
    if (watch && response.ok) {
      const payload = JSON.parse(body)
      for (const { nonce } of payload.events ?? [payload]) if (nonce) replies.push(nonce)
    }
    return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body })
  })
  const page = await context.newPage()
  await page.goto(origin)
  await page.addScriptTag({ content: fixture })
  return page
}

const invoke = (page, method, ...args) =>
  page.evaluate(([method, args]) => window.diaryFixture[method](...args), [method, args])

function distribution(samples) {
  const sorted = samples.toSorted((a, b) => a - b)
  const n = sorted.length
  if (!n) return null
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2
  const round = (n) => Math.round(n * 10) / 10
  return { median: round(median), p95: round(sorted[Math.ceil(n * 0.95) - 1]), max: round(sorted.at(-1)) }
}

try {
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const pc = await openClient(false)
  const phone = await openClient(true)
  await invoke(pc, 'connect', origin, setup, true)
  const device = await invoke(phone, 'connect', origin, await invoke(pc, 'invite'), false)
  assert.equal(await invoke(phone, 'reconcile', true), 'done')
  const pair = await phone.evaluate(() => window.linxFixture.pair())
  const sender = phone.context()
  await phone.close()
  await pc.evaluate(() => window.linxFixture.view())
  await pc.locator('summary').click()
  await pc.getByText('Включить приём LinX', { exact: true }).click()
  await pc.getByText('Остановить приём LinX', { exact: true }).waitFor()
  await pc.evaluate(() => {
    // Capture DOM commits locally, before Playwright's next polling turn.
    // Each synthetic number is unique, so observing an earlier one again
    // would indicate duplicate presentation or a rollback.
    window.deliveries = []
    let previous = new Set()
    new MutationObserver(() => {
      const reading = document.querySelector('.linx-banner-value')?.innerText.match(/^(\d+)\s+мг\/дл$/)
      const warning = document.querySelector('.linx-banner')?.innerText.includes('потере сигнала')
      const visible = new Set([reading?.[1], warning && 'signal'].filter(Boolean))
      for (const key of visible) {
        if (!previous.has(key)) window.deliveries.push({ key, at: performance.timeOrigin + performance.now() })
      }
      previous = visible
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  const send = async (event) => {
    const job = await sender.newPage()
    try {
      await job.goto(origin + '/account-sync.html')
      const started = await job.evaluate(
        ([device, pair, event]) => {
          const now = performance.timeOrigin + performance.now()
          window.sendLinxEvent(device, pair, event)
          return now
        },
        [device, pair, event]
      )
      await job.waitForFunction(() => window.linxResult !== 'running')
      assert.equal(await job.evaluate(() => window.linxResult), 'sent')
      return started
    } finally {
      await job.close()
    }
  }
  function message(fields) {
    const now = Date.now()
    return {
      person: 'mock-person',
      postedAt: now,
      receivedAt: now,
      nonce: randomBytes(16).toString('base64url'),
      ...fields,
    }
  }
  const starts = new Map()
  const expected = new Set()
  const waitFor = async (keys) => {
    try {
      await pc.waitForFunction((ids) => ids.every((id) => window.deliveries.some((item) => item.key === id)), keys)
    } catch (error) {
      // The Playwright liveness watchdog is not a performance threshold.
      // Report losses on a failed run instead of only printing successes.
      if (error.name === 'TimeoutError') {
        const shown = await pc.evaluate(() => window.deliveries.map((row) => row.key))
        const unique = new Set(shown).size
        console.error(
          JSON.stringify({ sent: expected.size, lost: expected.size - unique, duplicates: shown.length - unique })
        )
      }
      throw error
    }
  }
  let first
  for (let value = 110; value < 134; value++) {
    const event = message({ value, unit: 'mg/dL', alert: 'none' })
    first ??= event
    expected.add(event.nonce)
    starts.set(String(value), await send(event))
    await waitFor([String(value)])
    if (value === 121) await send(first) // repeat a previously acknowledged reading
  }

  // Drop the next poll after the established cursor, wait for an actual
  // failed request, then publish an alert twice followed by a newer reading.
  // The recovered reading must not erase the warning in the same batch.
  await pc.exposeFunction('resumePoll', () => {
    disconnected = false
  })
  const failed = pc.waitForEvent('requestfailed', (req) => req.url() === origin + '/v2/watch')
  disconnected = true
  await failed
  const alarm = message({ alert: 'signal' })
  expected.add(alarm.nonce)
  await send(alarm)
  await send(alarm)
  const followup = message({ value: 134, unit: 'mg/dL', alert: 'none' })
  expected.add(followup.nonce)
  await send(followup)
  assert.ok(!replies.includes(alarm.nonce))
  assert.ok(!replies.includes(followup.nonce))
  const restored = await pc.evaluate(async () => {
    const now = performance.timeOrigin + performance.now()
    await window.resumePoll()
    window.dispatchEvent(new Event('online'))
    return now
  })
  await waitFor(['signal', '134'])
  const banner = await pc.locator('.linx-banner').innerText()
  assert.match(banner, /потере сигнала/)
  assert.match(banner, /134\s+мг\/дл/)
  const deliveries = await pc.evaluate(() => window.deliveries)
  const firstSeen = new Map()
  for (const { key, at } of deliveries) if (!firstSeen.has(key)) firstSeen.set(key, at)
  const samples = [...starts].filter(([key]) => firstSeen.has(key)).map(([key, at]) => firstSeen.get(key) - at)
  const keys = new Set([...starts.keys(), 'signal', '134'])
  const lost = [...keys].filter((key) => !firstSeen.has(key)).length
  const duplicates = deliveries.length - firstSeen.size
  const recoveryMs = (key) => Math.round((firstSeen.get(key) - restored) * 10) / 10
  const repeatedReplies = replies.length - new Set(replies).size
  console.log(
    JSON.stringify({
      path: 'Chromium job to React DOM over loopback HTTP v2',
      onlineReadings: samples.length,
      retries: 2,
      lost,
      duplicates,
      repeatedReplies,
      onlineMs: distribution(samples),
      afterReconnectMs: { alert: recoveryMs('signal'), reading: recoveryMs('134') },
    })
  )
  assert.equal(lost, 0)
  assert.equal(duplicates, 0)
  assert.equal(repeatedReplies, 0)
  assert.deepEqual(new Set(firstSeen.keys()), keys)
  assert.ok(replies.length === expected.size && replies.every((nonce) => expected.has(nonce)))
  assert.ok(
    samples.every((ms) => ms >= 0) && recoveryMs('signal') >= 0 && recoveryMs('134') >= 0,
    'inconsistent browser clocks'
  )
  assert.equal((await invoke(pc, 'inspect')).sensor, 1, 'notification leaked into sensor history')
  await invoke(pc, 'remove')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  relay.closeAllConnections()
  relay.close()
}
