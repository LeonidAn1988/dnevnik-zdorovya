/** Loopback only. No account, phone, clinical history or system notification. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request as post } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { build } from 'esbuild'
import { createRelay } from '../tools/online-relay/server.mjs'

const compiled = await build({
  entryPoints: ['src/online/transport.ts'],
  write: false,
  format: 'esm',
  bundle: true,
  platform: 'node',
})
const {
  createChannel,
  joinChannel,
  publishSnapshot,
  readSnapshot,
  revokeChannel,
  normalizeOnlineEndpoint,
  parseOnlineSession,
  OnlineError,
  MAX_SNAPSHOT_BYTES,
} = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'))

const codeIs = (code) => (e) => e instanceof OnlineError && e.code === code
const abort = (e) => e.name === 'AbortError'
const nativeFetch = globalThis.fetch
const snapshot = JSON.stringify({ series: ['тестовая точка'], label: 'SYNTHETIC_01' })
const json = (value) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })

async function relay(options, run) {
  const server = createRelay(options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port
  try {
    await run(endpoint)
  } finally {
    globalThis.fetch = nativeFetch
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  }
}

function request(endpoint, action, token, body, origin) {
  return nativeFetch(endpoint + '/v1/' + action, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      ...(origin ? { Origin: origin } : {}),
    },
  })
}

assert.equal(normalizeOnlineEndpoint(' https://example.org/relay/ '), 'https://example.org/relay')
assert.equal(normalizeOnlineEndpoint('http://[::1]:5210/'), 'http://[::1]:5210')
assert.equal(normalizeOnlineEndpoint('http://localhost:5210/'), 'http://localhost:5210')
for (const value of [
  'http://192.168.1.1',
  'http://localhost.net',
  'https://example.org/?q=abc',
  'https://name:secret@example.org',
  'ftp://localhost',
  'https://example.org/#',
  'https://example.org/x y',
  '',
]) {
  assert.throws(() => normalizeOnlineEndpoint(value), codeIs('endpoint'))
}
assert.throws(() => createRelay({ origins: ['*'] }))
assert.throws(() => createRelay({ origins: ['http://example.org'] }))
assert.throws(() => createRelay({ origins: ['https://example.org/another'] }))
assert.throws(() => createRelay({ snapshotMs: 75_001 }))
assert.throws(() => createRelay({ snapshotMs: 0 }))
assert.throws(() => createRelay({ setupHash: '' }))
const setup = randomBytes(16).toString('hex')
const setupHash = createHash('sha256').update(setup).digest('base64url')
await relay({ setupHash }, async (endpoint) => {
  const { writer } = await createChannel(endpoint, undefined, setup)
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + writer.token }
  const partial = []
  try {
    for (let i = 0; i < 4; i++) {
      const req = post(endpoint + '/v1/publish', { method: 'POST', headers })
      partial.push(req)
      req.on('error', () => {})
      req.write('{')
      await new Promise((resolve, reject) => req.write(' ', (e) => e ? reject(e) : resolve()))
    }
    await sleep(50)
    await assert.rejects(publishSnapshot(writer, 'fifth'), codeIs('limit'))
  } finally {
    partial.forEach((req) => req.destroy())
  }
  await sleep(50)
  await publishSnapshot(writer, 'next')
  await revokeChannel(writer)
})
await relay({ setupHash, maxChannels: 1 }, async (endpoint) => {
  const info = await nativeFetch(endpoint + '/v1/healthz')
  assert.deepEqual(await info.json(), { version: 1, protected: true })
  await assert.rejects(createChannel(endpoint), codeIs('setup'))
  await assert.rejects(createChannel(endpoint, undefined, 'broken'), codeIs('setup'))
  await assert.rejects(createChannel(endpoint, undefined, randomBytes(16).toString('hex')), codeIs('setup'))
  const pair = await createChannel(endpoint, undefined, setup.toUpperCase().match(/.{4}/g).join('-'))
  assert.equal(JSON.stringify(pair).includes(setup), false)
  globalThis.fetch = (url, init) => {
    assert.equal(JSON.stringify([String(url), init]).includes(setup), false)
    return nativeFetch(url, init)
  }
  const reader = await joinChannel(endpoint, pair.code)
  await publishSnapshot(pair.writer, snapshot)
  assert.equal((await readSnapshot(reader, 0)).text, snapshot)
  await revokeChannel(pair.writer)
})
await assert.rejects(joinChannel('https://localhost', 'not-an-invite'), codeIs('invite'))

const origin = 'https://localhost:5199'
await relay({ origins: [origin], pollMs: 300 }, async (endpoint) => {
  const wire = []
  globalThis.fetch = async (url, init) => {
    assert.ok(url.startsWith(endpoint + '/v1/'))
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    wire.push({ url, headers: init.headers, body: init.body })
    return nativeFetch(url, init)
  }
  const start = Date.now()
  const { writer, code, expiresAt } = await createChannel(endpoint)
  assert.ok(expiresAt >= start + 300_000 && expiresAt <= Date.now() + 300_000)
  assert.match(code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){7}$/)
  assert.equal(await publishSnapshot(writer, snapshot), 1)
  assert.equal(writer.paired, false)
  const attempt = await Promise.allSettled([
    joinChannel(endpoint, code),
    joinChannel(endpoint, code.toLowerCase().replaceAll('-', ' ')),
  ])
  assert.equal(attempt.filter((x) => x.status === 'fulfilled').length, 1)
  assert.ok(codeIs('invite')(attempt.find((x) => x.status === 'rejected').reason))
  const reader = attempt.find((x) => x.status === 'fulfilled').value
  assert.notEqual(writer.token, reader.token)
  assert.equal(writer.id, reader.id)
  assert.deepEqual(await readSnapshot(reader, 0), { text: snapshot, revision: 1 })
  await assert.rejects(joinChannel(endpoint, code), codeIs('invite'))
  for (const record of wire) {
    const raw = JSON.stringify(record)
    for (const field of [code, code.replaceAll('-', ''), writer.key, 'SYNTHETIC_01', 'тестовая точка']) {
      assert.equal(raw.includes(field), false, 'A secret left the client')
    }
    assert.ok(!record.url.includes('?') && !record.url.includes(writer.id))
  }
  const sent = JSON.parse(wire.find((x) => x.url.endsWith('/publish')).body)
  globalThis.fetch = nativeFetch
  const opts = await nativeFetch(endpoint + '/v1/read', { method: 'OPTIONS', headers: { Origin: origin } })
  assert.equal(opts.status, 204)
  assert.equal(opts.headers.get('access-control-allow-origin'), origin)
  assert.equal(opts.headers.has('access-control-allow-credentials'), false)
  assert.equal((await nativeFetch(endpoint + '/v1/read')).status, 405)
  assert.equal((await nativeFetch(endpoint + '/v1/read', { method: 'POST' })).status, 401)
  assert.equal((await nativeFetch(endpoint + '/v1/read?debug', { method: 'POST' })).status, 404)
  const nonJson = await nativeFetch(endpoint + '/v1/read', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + reader.token },
    body: JSON.stringify({ id: reader.id, after: 0 }),
  })
  assert.equal(nonJson.status, 415)
  assert.equal((await request(endpoint, 'read', reader.token, { id: reader.id, after: -1 })).status, 400)
  assert.equal(
    (await request(endpoint, 'read', reader.token, { id: reader.id, after: 1, extra: 'x'.repeat(512) })).status,
    413
  )
  for (const bad of ['null', origin + '.example.org', 'https://unexpected.invalid']) {
    const response = await request(endpoint, 'revoke', writer.token, { id: writer.id }, bad)
    assert.equal(response.status, 403)
    assert.equal(response.headers.has('access-control-allow-origin'), false)
  }
  const good = await request(endpoint, 'read', reader.token, { id: reader.id, after: 0 }, origin)
  assert.equal(good.status, 200)
  assert.equal(good.headers.get('cache-control'), 'no-store')
  const envelope = await good.json()
  assert.deepEqual(Object.keys(envelope).sort(), ['data', 'iv', 'revision'])
  assert.equal(envelope.data, sent.data)
  assert.equal((await request(endpoint, 'publish', reader.token, { ...sent, revision: 2 })).status, 401)
  assert.equal((await request(endpoint, 'revoke', reader.token, { id: reader.id })).status, 401)
  assert.equal((await request(endpoint, 'read', writer.token, { id: writer.id, after: 0 })).status, 401)
  await assert.rejects(readSnapshot({ ...reader, token: writer.token }, 0), codeIs('invalid'))
  await assert.rejects(publishSnapshot(reader, snapshot), codeIs('invalid'))
  await assert.rejects(revokeChannel(reader), codeIs('invalid'))
  await assert.rejects(readSnapshot(writer, 0), codeIs('invalid'))
  for (const obj of [writer, reader]) {
    assert.deepEqual(parseOnlineSession(JSON.parse(JSON.stringify(obj))), obj)
    assert.deepEqual(parseOnlineSession({ ...obj, extra: code }), obj)
    for (const invalid of [
      { v: 2 },
      { key: 'secret' },
      { token: null },
      { id: [] },
      { revision: -1 },
      { revision: Infinity },
      { endpoint: 'http://example.org/' },
      { role: 'future' },
    ]) {
      assert.equal(parseOnlineSession({ ...obj, ...invalid }), null)
    }
  }
  assert.equal(parseOnlineSession({ ...writer, paired: false, lastReadAt: 12 }), null)
  assert.equal(parseOnlineSession(null), null)
  assert.equal(await readSnapshot(reader, 1), null)
  const second = await createChannel(endpoint)
  const other = await joinChannel(endpoint, second.code)
  await publishSnapshot(second.writer, 'another account')
  assert.equal((await request(endpoint, 'read', reader.token, { id: other.id, after: 0 })).status, 401)
  assert.equal((await request(endpoint, 'revoke', writer.token, { id: other.id })).status, 401)
  assert.equal((await readSnapshot(other, 0)).text, 'another account')
  await revokeChannel(second.writer)
  // No fallback to an old revision when the connection resumes.
  const staleWriter = structuredClone(writer)
  const pending = readSnapshot(reader, 1)
  await sleep(20)
  assert.equal(await publishSnapshot(writer, 'second'), 2)
  assert.deepEqual(await pending, { revision: 2, text: 'second' })
  assert.ok(writer.paired && writer.lastReadAt >= start && writer.lastReadAt <= Date.now())
  await assert.rejects(publishSnapshot(staleWriter, 'obsolete'), codeIs('conflict'))
  assert.equal(staleWriter.revision, 2)
  assert.equal((await readSnapshot(reader, 0)).text, 'second')
  await assert.rejects(readSnapshot(reader, 3), codeIs('conflict'))
  // Simulate a lost acknowledgement after a real, committed write.
  globalThis.fetch = async (...args) => {
    const response = await nativeFetch(...args)
    assert.equal(response.status, 200)
    await response.text()
    throw new TypeError('Simulated network interruption')
  }
  await assert.rejects(publishSnapshot(writer, 'third'), codeIs('network'))
  globalThis.fetch = nativeFetch
  await assert.rejects(publishSnapshot(writer, 'fourth'), codeIs('conflict'))
  assert.equal(writer.revision, 3)
  assert.equal((await readSnapshot(reader, 2)).text, 'third')
  const latest = JSON.stringify(['first', 'second', 'third', 'fourth'])
  assert.equal(await publishSnapshot(writer, latest), 4)
  assert.deepEqual(await readSnapshot(reader, 1), { revision: 4, text: latest })
  // An old but correctly encrypted snapshot, a changed sequence number, a
  // wrong channel and a different AES key must all fail before presentation.
  globalThis.fetch = async () => json(envelope)
  await assert.rejects(readSnapshot(reader, 0), codeIs('invalid'))
  globalThis.fetch = async () => json({ ...envelope, revision: 5 })
  await assert.rejects(readSnapshot(reader, 4), codeIs('invalid'))
  globalThis.fetch = async () => json({ ...envelope, data: 'x'.repeat(MAX_SNAPSHOT_BYTES * 2) })
  await assert.rejects(readSnapshot(reader, 4), codeIs('limit'))
  globalThis.fetch = async () => json(envelope)
  await assert.rejects(readSnapshot({ ...reader, id: other.id, revision: 0 }, 0), codeIs('invalid'))
  await assert.rejects(readSnapshot({ ...reader, key: other.key, revision: 0 }, 0), codeIs('invalid'))
  assert.equal(reader.revision, 4)
  globalThis.fetch = nativeFetch
  const cancelled = new AbortController()
  const pendingAbort = assert.rejects(readSnapshot(reader, 4, cancelled.signal), abort)
  await sleep(25)
  cancelled.abort()
  await pendingAbort
  await assert.rejects(publishSnapshot(writer, 'never written', cancelled.signal), abort)
  await assert.rejects(revokeChannel(writer, cancelled.signal), abort)
  const max = 'Я'.repeat(MAX_SNAPSHOT_BYTES / 2)
  await assert.rejects(publishSnapshot(writer, max + 'x'), codeIs('limit'))
  assert.equal(await publishSnapshot(writer, max), 5)
  assert.equal((await readSnapshot(reader, 4)).text === max, true)
  const revoked = assert.rejects(readSnapshot(reader, 5), codeIs('revoked'))
  await sleep(20)
  await revokeChannel(writer)
  await revoked
  await assert.rejects(readSnapshot(reader, 0), codeIs('revoked'))
  await assert.rejects(publishSnapshot(writer, 'no longer authorized'), codeIs('revoked'))
  await assert.rejects(joinChannel(endpoint, code), codeIs('invite'))
  await revokeChannel(writer)
})

await relay({ inviteMs: 150, maxChannels: 1 }, async (endpoint) => {
  const { code, writer } = await createChannel(endpoint)
  await publishSnapshot(writer, 'test')
  await assert.rejects(createChannel(endpoint), codeIs('limit'))
  await sleep(220)
  await assert.rejects(joinChannel(endpoint, code), codeIs('invite'))
  await assert.rejects(publishSnapshot(writer, 'late'), codeIs('revoked'))
})
await relay({ requestsPerMinute: 1 }, async (endpoint) => {
  const vite = await nativeFetch(endpoint + '/v1/create', {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:5199' },
  })
  assert.equal(vite.headers.get('access-control-allow-origin'), 'http://localhost:5199')
  const { writer } = await createChannel(endpoint)
  await assert.rejects(createChannel(endpoint), codeIs('limit'))
  await revokeChannel(writer)
})
await relay({ idleMs: 220, maxWaiters: 1 }, async (endpoint) => {
  const { code, writer } = await createChannel(endpoint)
  const reader = await joinChannel(endpoint, code)
  const expired = assert.rejects(readSnapshot(reader, 0), codeIs('revoked'))
  await sleep(30)
  await assert.rejects(readSnapshot(reader, 0), codeIs('limit'))
  await expired
  await assert.rejects(publishSnapshot(writer, 'timeout'), codeIs('revoked'))
})

// A stale encrypted body must disappear even when the reader keeps polling.
// The session and both sides' last accepted revisions survive independently.
// Give the async Web Crypto operation room on a busy CI runner. The expiry
// remains short and independent of the time the reader can wait for resumption.
await relay({ snapshotMs: 180, pollMs: 1500 }, async (endpoint) => {
  const { code, writer } = await createChannel(endpoint)
  const outdated = structuredClone(writer)
  const reader = await joinChannel(endpoint, code)
  await publishSnapshot(writer, 'initial')
  assert.equal((await readSnapshot(reader, 0)).text, 'initial')
  await sleep(235)
  await assert.rejects(publishSnapshot(outdated, 'late'), codeIs('conflict'))
  const start = performance.now()
  assert.equal(await readSnapshot(reader, 0), null)
  assert.ok(performance.now() - start >= 1450, 'Expired snapshot caused a poll loop')
  assert.equal(reader.revision, 1)
  const pending = readSnapshot(reader, 1)
  await sleep(25)
  assert.equal(await publishSnapshot(writer, 'resumed'), 2)
  assert.deepEqual(await pending, { revision: 2, text: 'resumed' })
  await revokeChannel(writer)
})

// An unused invitation outlives the first packet. The viewer must wait
// until a new package arrives instead of receiving expired medical data.
await relay({ snapshotMs: 100, pollMs: 100 }, async (endpoint) => {
  const { code, writer } = await createChannel(endpoint)
  await publishSnapshot(writer, 'old')
  await sleep(150)
  const reader = await joinChannel(endpoint, code)
  assert.equal(await readSnapshot(reader, 0), null)
  await publishSnapshot(writer, 'new')
  assert.deepEqual(await readSnapshot(reader, 0), { revision: 2, text: 'new' })
  await revokeChannel(writer)
})

// Optional real-time soak with the production 20s long poll and 75s packet
// lifetime. No mock clock, fake network or shortened server configuration.
if (process.argv.includes('--real-ttl'))
  await relay({}, async (endpoint) => {
    const { code, writer } = await createChannel(endpoint)
    const reader = await joinChannel(endpoint, code)
    await publishSnapshot(writer, 'keep briefly')
    const start = performance.now()
    assert.equal((await readSnapshot(reader, 0)).revision, 1)
    for (let i = 0; i < 3; i++) {
      const waiting = performance.now()
      assert.equal(await readSnapshot(reader, 1), null)
      assert.ok(performance.now() - waiting >= 19_500)
    }
    assert.equal((await readSnapshot(reader, 0)).revision, 1)
    await sleep(Math.max(0, 76_000 - (performance.now() - start)))
    const waiting = performance.now()
    assert.equal(await readSnapshot(reader, 0), null)
    assert.ok(performance.now() - waiting >= 19_500)
    const refresh = readSnapshot(reader, 1)
    await sleep(100)
    await publishSnapshot(writer, 'fresh')
    assert.deepEqual(await refresh, { revision: 2, text: 'fresh' })
    await revokeChannel(writer)
    console.log('Default timers OK, 20 s wait, 75 s packet expiry, same session resumed')
  })

// Timings start at the publishing client's call and end at authenticated
// decryption. They exclude UI rendering, the sensor and real network links.
await relay({}, async (endpoint) => {
  const { code, writer } = await createChannel(endpoint)
  const reader = await joinChannel(endpoint, code)
  const times = []
  const samples = []
  for (let i = 0; i < 50; i++) {
    const read = readSnapshot(reader, i)
    await sleep(8)
    samples.push({ index: i, synthetic: true })
    const text = JSON.stringify(samples)
    const start = performance.now()
    const revision = await publishSnapshot(writer, text)
    const response = await read
    times.push(performance.now() - start)
    assert.deepEqual(response, { revision, text })
    assert.equal(revision, i + 1)
  }
  await revokeChannel(writer)
  times.sort((a, b) => a - b)
  const ms = (x) => Number(x.toFixed(2))
  console.log('Online transport OK, loopback milliseconds', {
    messages: times.length,
    p50: ms(times[24]),
    p95: ms(times[47]),
    max: ms(times[49]),
  })
})
