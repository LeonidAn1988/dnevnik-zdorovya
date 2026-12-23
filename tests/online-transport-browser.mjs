/**
 * Two clean contexts on two distinct HTTP loopback origins. Only the transport
 * module and a tiny synthetic DOM fixture are used. No diary database is open.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { build } from 'esbuild'
import { chromium, webkit } from 'playwright'
import { createRelay } from '../tools/online-relay/server.mjs'

const js = (
  await build({
    entryPoints: ['src/online/transport.ts'],
    write: false,
    format: 'iife',
    globalName: 'transport',
    bundle: true,
    platform: 'browser',
  })
).outputFiles[0].contents
const servers = []
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  servers.push(server)
  return 'http://127.0.0.1:' + server.address().port
}

let endpoint
function fixture() {
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.url === '/transport.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' })
      res.end(js)
    } else if (req.url === '/') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; connect-src " + endpoint + "; base-uri 'none'"
      )
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><meta name="viewport" content="width=device-width"><output></output><script src="/transport.js"></script>'
      )
    } else {
      res.writeHead(404)
      res.end()
    }
  })
}

let browser
try {
  const [senderOrigin, receiverOrigin] = await Promise.all([listen(fixture()), listen(fixture())])
  const origins = [senderOrigin, receiverOrigin]
  const relay = createRelay({ origins })
  const preflights = new Set()
  relay.on('request', (req) => {
    if (req.method === 'OPTIONS') preflights.add(req.headers.origin)
  })
  endpoint = await listen(relay)
  browser = process.env.ONLINE_BROWSER === 'webkit'
    ? await webkit.launch()
    : await chromium.launch({ args: ['--disable-background-networking', '--mute-audio'] })
  const failures = []
  async function testPage(origin, phone) {
    const page = await browser.newPage({
      hasTouch: phone,
      isMobile: phone,
      serviceWorkers: 'block',
      acceptDownloads: false,
      viewport: phone ? { width: 360, height: 740 } : { width: 1280, height: 800 },
    })
    page.on('pageerror', () => failures.push('pageerror'))
    page.on('request', (req) => {
      if (![origin, endpoint].includes(new URL(req.url()).origin)) failures.push('non-loopback request')
    })
    await page.goto(origin)
    assert.ok(await page.evaluate(() => isSecureContext && !!crypto.subtle && !!window.transport))
    return page
  }
  const [phone, pc] = await Promise.all([testPage(senderOrigin, true), testPage(receiverOrigin, false)])
  const invite = await phone.evaluate(async (url) => {
    const { writer, code } = await transport.createChannel(url)
    sessionStorage.setItem('test-writer', JSON.stringify(writer))
    return code
  }, endpoint)
  await pc.evaluate(
    async ({ url, code }) => {
      const reader = await transport.joinChannel(url, code)
      if (sessionStorage.getItem('test-writer')) throw Error('Shared sender session')
      sessionStorage.setItem('test-reader', JSON.stringify(reader))
    },
    { url: endpoint, code: invite }
  )

  async function publish(index) {
    const sent = await phone.evaluate(async (i) => {
      const writer = transport.parseOnlineSession(JSON.parse(sessionStorage.getItem('test-writer')))
      const demo = Array.from({ length: i }, (_, j) => ({ index: j + 1, simulated: true }))
      const text = JSON.stringify({ demo, sentAt: Date.now() })
      const revision = await transport.publishSnapshot(writer, text)
      sessionStorage.setItem('test-writer', JSON.stringify(writer))
      return { revision, paired: writer.paired }
    }, index)
    assert.deepEqual(sent, { revision: index, paired: true })
  }
  async function read(after) {
    return pc.evaluate(async (cursor) => {
      const reader = transport.parseOnlineSession(JSON.parse(sessionStorage.getItem('test-reader')))
      try {
        const snapshot = await transport.readSnapshot(reader, cursor)
        if (!snapshot) throw Error('No snapshot')
        sessionStorage.setItem('test-reader', JSON.stringify(reader))
        const { demo, sentAt } = JSON.parse(snapshot.text)
        if (demo.some((point, index) => !point.simulated || point.index !== index + 1))
          throw Error('Gaps or duplicates')
        document.querySelector('output').textContent = String(demo.length)
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return {
          revision: snapshot.revision,
          count: Number(document.querySelector('output').textContent),
          ms: Date.now() - sentAt,
        }
      } catch (error) {
        if (!(error instanceof transport.OnlineError)) throw error
        return { problem: error.code }
      }
    }, after)
  }
  const times = []
  for (let i = 1; i <= 40; i++) {
    const receiving = read(i - 1)
    await publish(i)
    const row = await receiving
    assert.equal(row.revision, i)
    assert.equal(row.count, i)
    times.push(row.ms)
  }
  await pc.context().setOffline(true)
  assert.deepEqual(await read(40), { problem: 'network' })
  for (const i of [41, 42, 43]) await publish(i)
  await pc.context().setOffline(false)
  const afterGap = await read(40)
  assert.equal(afterGap.revision, 43)
  assert.equal(afterGap.count, 43)
  await pc.reload()
  assert.equal((await read(0)).count, 43)
  const waiting = read(43)
  await phone.evaluate(async () => {
    await transport.revokeChannel(transport.parseOnlineSession(JSON.parse(sessionStorage.getItem('test-writer'))))
  })
  assert.deepEqual(await waiting, { problem: 'revoked' })
  assert.deepEqual(await read(0), { problem: 'revoked' })
  assert.deepEqual(preflights, new Set(origins))
  assert.deepEqual(failures, [])
  times.sort((a, b) => a - b)
  console.log('Online browser transport OK, synthetic receiver DOM, loopback milliseconds', {
    updates: times.length,
    p50: times[19],
    p95: times[37],
    max: times[39],
    recovered: afterGap.count - 40,
    afterRevocation: 'closed',
  })
} finally {
  await browser?.close()
  await Promise.all(
    servers.map(async (server) => {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    })
  )
}
