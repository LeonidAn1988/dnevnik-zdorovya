/** Synthetic encrypted packets only. Uses a new loopback relay and isolated SQLite database. */
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as turn, setTimeout as sleep } from 'node:timers/promises'
import { build } from 'esbuild'
import { createRelay } from '../tools/online-relay/server.mjs'

const compiled = await build({
  entryPoints: ['src/account/transport.ts'], write: false, format: 'esm', bundle: true, platform: 'node',
})
const { activePair, sendEvent, watchEvent, watchRecent, createAccount, inviteDevice, joinAccount, leaveAccount } =
  await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'))
const random = size => randomBytes(size).toString('base64url')
const digest = value => createHash('sha256').update(value).digest('base64url')
const setup = randomBytes(16).toString('hex')
const origin = 'https://localhost'
const dir = mkdtempSync(join(tmpdir(), 'diary-signals-'))
const accountDb = join(dir, 'test.sqlite')
const options = { accountDb, setupHash: digest(setup), pollMs: 5_000, maxWaiters: 2 }
let server
let url
async function start(extra) {
  server = createRelay({ ...options, ...extra })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + server.address().port
}
async function stop() {
  if (!server?.listening) return
  server.closeAllConnections()
  server.close()
  await once(server, 'close')
}
async function request(device, action, body = {}, status = 200, signal, source = origin) {
  const response = await fetch(url + '/v2/' + action, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + device.token, origin: source, 'content-type': 'application/json' },
    body: JSON.stringify({ id: device.id, ...body }),
    signal,
  })
  assert.equal(response.status, status, action + ': HTTP ' + response.status)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('access-control-allow-origin'), source === origin ? origin : null)
  const data = await response.json()
  if (status >= 400) assert.deepEqual(data, {})
  return data
}
async function owner() {
  const device = { id: random(32), token: random(32) }
  await request(device, 'create', { setup }, 201)
  return device
}
async function pair(owner) {
  const invite = random(32)
  const peer = { id: owner.id, token: random(32) }
  await request(owner, 'invite', { invite: digest(invite), envelope: random(114) })
  await request({ token: invite, id: digest(invite) }, 'join', { device: digest(peer.token) })
  const binding = await request(owner, 'pair')
  assert.deepEqual(binding, await request(peer, 'pair'))
  assert.match(binding.pair, /^[\w-]{43}$/)
  assert.notEqual(binding.pair, owner.id)
  return { peer, binding }
}
const event = (bytes = 80) => ({ nonce: random(16), packet: random(bytes) })
async function publish(sender, binding, payload) {
  assert.deepEqual(await request(sender, 'signal', { ...binding, ...payload }), { nonce: payload.nonce })
}
const read = (reader, binding, after = '') => request(reader, 'watch', { ...binding, after, wait: false })
const recent = (reader, binding, after = '') => request(reader, 'watch', { ...binding, after, wait: false, recent: true })
// Start a long poll and wait until the relay has consumed its full request body.
// No fixed delay for subscribing, including on slow CI hosts.
async function waitingFor(subscribe) {
  let closed
  const arrived = new Promise(resolve => server.once('request', (req, res) => {
    closed = new Promise(done => res.once('close', done))
    req.once('end', resolve)
  }))
  const result = subscribe()
  await Promise.race([arrived, result.then(() => undefined)])
  await turn()
  return { result, closed }
}
function subscribe(device, binding, after, status = 200, signal) {
  return waitingFor(() => request(device, 'watch', { ...binding, after, wait: true }, status, signal))
}

async function encryptedRoundTrip() {
  const sender = await createAccount(url, setup)
  const reader = await joinAccount(url, await inviteDevice(sender))
  const pair = await activePair(sender)
  assert.equal(await activePair(reader), pair)
  let cursor = ''
  const timings = []
  const expected = []
  for (let i = 0; i < 32; i++) {
    const poll = await waitingFor(() => watchEvent(reader, pair, cursor))
    const packet = i % 2 ? { alert: 'signal' } : { alert: 'none', unit: 'mmol/L', value: 5.2 }
    const nonce = random(16)
    const now = Date.now()
    const event = { person: 'synthetic-person', nonce, postedAt: now, receivedAt: now, ...packet }
    const before = performance.now()
    const [, result] = await Promise.all([sendEvent(sender, pair, nonce, event), poll.result])
    timings.push(performance.now() - before)
    assert.deepEqual(result, { nonce, event })
    expected.push({ nonce, event })
    cursor = nonce
    if (i < 2) {
      const sealed = await read(reader, { pair })
      assert.equal(Buffer.from(sealed.packet, 'base64url').length, 1024 + 28)
      assert(!JSON.stringify(sealed).includes(event.person))
      await sendEvent(sender, pair, nonce, event)
      assert.deepEqual(await read(reader, { pair }), sealed)
    }
  }
  await checkWindow(sender, reader, pair, expected)
  timings.sort((a, b) => a - b)
  const ms = index => Math.round(timings[index] * 100) / 100
  console.log('OK · encrypted v2 loopback with two clients (ms)', {
    events: timings.length, p50: ms(15), p95: ms(30), max: ms(31),
  })
}
async function checkWindow(sender, reader, pair, expected) {
  assert.deepEqual(await watchRecent(reader, pair, ''), expected)
  assert.deepEqual(await watchRecent(reader, pair, expected[29].nonce), expected.slice(-2))
  assert.deepEqual(await watchRecent(reader, pair, random(16)), expected)
  // One old and one new tab subscribe concurrently. Lost ACKs and later
  // readings must not hide the warning when another tab reopens.
  const previous = expected.at(-1).nonce
  const olderTab = await waitingFor(() => watchEvent(reader, pair, previous))
  const newerTab = await waitingFor(() => watchRecent(reader, pair, previous))
  const sent = []
  const now = Date.now()
  for (const fields of [{ alert: 'low' }, { alert: 'none', unit: 'mmol/L', value: 5.3 }]) {
    const nonce = random(16)
    const entry = { person: 'synthetic-person', nonce, postedAt: now, receivedAt: now, ...fields }
    await sendEvent(sender, pair, nonce, entry)
    await sendEvent(sender, pair, nonce, entry)
    sent.push({ nonce, event: entry })
  }
  assert.deepEqual(await olderTab.result, sent[0])
  assert.deepEqual(await newerTab.result, sent.slice(0, 1))
  assert.deepEqual(await watchRecent(reader, pair, previous), sent)
  assert.deepEqual(await watchRecent(reader, pair, expected[0].nonce), [...expected.slice(2), ...sent])
  assert.deepEqual(await watchEvent(reader, pair, ''), sent[1])
  await olderRelay(reader, pair, sent[1])

  // Exercise the full server packet budget. An unreadable envelope with
  // a valid nonce is skipped and cannot block the next encrypted warning.
  const damaged = []
  for (let i = 0; i < 31; i++) {
    const bad = event(i === 0 ? 1052 : 4096)
    await publish(sender, { pair }, bad)
    damaged.push({ nonce: bad.nonce, event: null })
  }
  const last = { ...sent[0].event, nonce: random(16), alert: 'signal' }
  await sendEvent(sender, pair, last.nonce, last)
  const restored = await watchRecent(reader, pair, '')
  assert.deepEqual(restored, [...damaged, { nonce: last.nonce, event: last }])
  assert.deepEqual(await watchRecent(reader, pair, damaged.at(-1).nonce), restored.slice(-1))
  const pending = await waitingFor(() => watchRecent(reader, pair, last.nonce))
  const stopped = assert.rejects(pending.result, { code: 'revoked' })
  await leaveAccount(sender)
  await stopped
  console.log('OK · encrypted backlog, concurrent old/new tabs, same-ms warning + number, unreadable packets, revocation')
}

async function olderRelay(reader, pair, expected) {
  const packet = await read(reader, { pair })
  const original = globalThis.fetch
  const response = body => {
    globalThis.fetch = async (_, options) => {
      assert.equal(JSON.parse(options.body).recent, true)
      return Response.json(body)
    }
    return watchRecent(reader, pair, '')
  }
  try {
    assert.deepEqual(await response(packet), [expected])
    assert.deepEqual(await response({}), [])
    for (const events of [null, {}, [null], [packet, packet], [{ ...packet, nonce: 'bad' }],
      Array.from({ length: 33 }, () => event())]) {
      await assert.rejects(response({ events }), { code: 'invalid' })
    }
    await assert.rejects(response({ events: [{ ...packet, packet: 'a'.repeat(200 * 1024) }] }), { code: 'limit' })
  } finally { globalThis.fetch = original }
}

try {
  assert.throws(() => createRelay({ ...options, signalMs: 180_001 }))
  await start()
  await encryptedRoundTrip()
  const a = await owner()
  const first = event(4096)
  await request(a, 'pair', {}, 409)
  await request(a, 'signal', { pair: random(32), ...first }, 409)
  await request(a, 'watch', { pair: random(32), after: '', wait: false }, 409)
  const { peer: b, binding } = await pair(a)
  const c = await owner()
  const { peer: d, binding: other } = await pair(c)
  assert.notEqual(binding.pair, other.pair)
  await request({ ...a, token: c.token }, 'pair', {}, 410)
  await request({ ...a, token: 'invalid' }, 'watch', {}, 401)
  await request(a, 'watch', { ...binding, after: '', wait: false }, 403, undefined, 'https://other.invalid')
  await request(a, 'signal', { ...other, ...first }, 409)
  await request(d, 'watch', { ...binding, after: '', wait: false }, 409)
  await request(a, 'signal', first, 400)
  await request(a, 'watch', { ...binding, after: '' }, 400)
  await request(a, 'watch', { ...binding, wait: true }, 400)
  for (const invalid of ['true', 1, null]) {
    await request(a, 'watch', { ...binding, wait: false, after: '', recent: invalid }, 400)
  }
  for (const bad of [null, 1, [], random(17), 'B'.repeat(22), '+'.repeat(22)]) {
    await request(a, 'watch', { ...binding, after: bad, wait: false }, 400)
    await request(a, 'signal', { ...binding, ...first, nonce: bad }, 400)
  }
  for (const packet of [random(27), random(4097), random(44) + '=', '---.', true]) {
    await request(a, 'signal', { ...binding, nonce: first.nonce, packet }, 400)
  }
  await request(a, 'signal', { ...binding, ...event(5000) }, 413)
  assert.deepEqual(await read(b, binding), {})
  console.log('OK · paired credentials, origin, canonical nonce, encrypted packet limits')

  const one = await subscribe(b, binding, '')
  const two = await subscribe(b, binding, '')
  await request(b, 'watch', { ...binding, after: '', wait: true }, 429)
  const startTime = performance.now()
  await publish(a, binding, first)
  assert.deepEqual(await one.result, first)
  assert.deepEqual(await two.result, first)
  const elapsed = Math.round(performance.now() - startTime)
  assert.deepEqual(await read(a, binding), {})
  assert.deepEqual(await read(b, binding, first.nonce), {})
  assert.deepEqual(await read(b, binding, random(16)), first)
  assert.deepEqual(await read(d, other), {})
  const second = event()
  const third = event()
  await publish(a, binding, second)
  await publish(a, binding, third)
  await publish(a, binding, { ...event(), nonce: second.nonce })
  assert.deepEqual(await read(b, binding, first.nonce), second)
  assert.deepEqual(await read(b, binding, second.nonce), third)
  assert.deepEqual(await read(b, binding), third)
  assert.deepEqual(await request(b, 'watch', { ...binding, after: '', wait: false, recent: false }), third)
  assert.deepEqual(await recent(b, binding), { events: [first, second, third] })
  assert.deepEqual(await recent(b, binding, first.nonce), { events: [second, third] })
  assert.deepEqual(await recent(b, binding, third.nonce), {})
  assert.deepEqual(await recent(d, other), {})
  const reverse = event()
  await publish(b, binding, reverse)
  assert.deepEqual(await read(a, binding), reverse)
  assert.deepEqual(await recent(a, binding), { events: [reverse] })
  assert.deepEqual(await read(b, binding), third)
  assert.deepEqual(await request(a, 'read', { revision: 0 }), { revision: 0, peer: true })
  console.log('OK · two simultaneous watches in ' + elapsed + ' ms on loopback, directional burst, lost ACK, isolation')

  const controller = new AbortController()
  const cancel = await subscribe(b, binding, third.nonce, 200, controller.signal)
  const canceled = assert.rejects(cancel.result, { name: 'AbortError' })
  controller.abort()
  await Promise.all([canceled, cancel.closed])
  const oldPeer = await subscribe(b, binding, third.nonce, 410)
  const oldOwner = await subscribe(a, binding, reverse.nonce, 409)
  await request(a, 'revoke')
  await Promise.all([oldPeer.result, oldOwner.result])
  await request(a, 'pair', {}, 409)
  await request(b, 'pair', {}, 410)
  const replacement = await pair(a)
  assert.notEqual(replacement.binding.pair, binding.pair)
  assert.deepEqual(await read(replacement.peer, replacement.binding), {})
  assert.deepEqual(await read(a, replacement.binding), {})
  await request(a, 'signal', { ...binding, ...first }, 409)
  await request(a, 'watch', { ...binding, after: '', wait: false }, 409)
  await request(b, 'signal', { ...replacement.binding, ...first }, 410)
  await publish(a, replacement.binding, first)
  const leaving = await subscribe(a, replacement.binding, '', 409)
  await request(replacement.peer, 'leave', { owner: false })
  await leaving.result
  const last = await pair(a)
  assert.deepEqual(await read(last.peer, last.binding), {})
  const deleted = await subscribe(last.peer, last.binding, '', 410)
  const removed = await subscribe(a, last.binding, '', 410)
  await request(a, 'leave', { owner: true })
  await Promise.all([deleted.result, removed.result])
  console.log('OK · cancellation, revocation, replacement pair fence, peer leave and account deletion')

  await publish(c, other, first)
  for (let i = 0; i < 254; i++) await publish(c, other, event())
  const newest = event()
  await publish(c, other, newest)
  await publish(c, other, first)
  await request(c, 'signal', { ...other, ...event() }, 429)
  assert.deepEqual(await read(d, other), newest)
  assert.deepEqual(await read(d, other, first.nonce), newest)
  await stop()
  const disk = readFileSync(accountDb)
  for (const value of [first.packet, first.nonce, newest.packet, newest.nonce, other.pair]) {
    assert(!disk.includes(value))
    assert(!disk.includes(Buffer.from(value, 'base64url')))
  }
  await start({ signalMs: 750, pollMs: 35 })
  assert.deepEqual(await request(c, 'pair'), other)
  assert.deepEqual(await read(d, other), {})
  await publish(c, other, newest)
  assert.deepEqual(await read(d, other), newest)
  await sleep(850)
  assert.deepEqual(await read(d, other), {})
  assert.deepEqual(await request(d, 'watch', { ...other, after: '', wait: true }), {})
  assert.deepEqual(await watchRecent({ ...d, endpoint: url }, other.pair, newest.nonce), [])
  const burst = [event(), event()]
  for (const item of burst) await publish(c, other, item)
  assert.deepEqual(await recent(d, other, newest.nonce), { events: burst })
  console.log('OK · bounded burst, durable account, RAM-only events, expiry and empty poll timeout')
} finally {
  await stop()
  rmSync(dir, { recursive: true, force: true })
}
