/** Synthetic diaries only. No configured account, live server or browser profile. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'
import { createRelay } from '../tools/online-relay/server.mjs'

const compiled = await build({
  entryPoints: ['src/account/transport.ts'],
  write: false,
  format: 'esm',
  bundle: true,
  platform: 'node',
})
const {
  AccountError,
  createAccount,
  inviteDevice,
  joinAccount,
  readAccount,
  writeAccount,
  revokePeer,
  leaveAccount,
  validAccountLink,
  MAX_ACCOUNT_BYTES,
} = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'))
const code = (wanted) => (err) => err instanceof AccountError && err.code === wanted
const marker = 'НЕПУБЛИЧНАЯ_ЗАПИСЬ_01'
const setup = randomBytes(16).toString('hex')
const setupHash = createHash('sha256').update(setup).digest('base64url')
const dir = mkdtempSync(join(tmpdir(), 'diary-relay-test-'))
const accountDb = join(dir, 'test.sqlite')
const options = { accountDb, setupHash, pollMs: 1_000 }
let server
let url
const native = globalThis.fetch
async function start(extra) {
  server = createRelay({ ...options, ...extra })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + server.address().port
}
async function stop() {
  if (server?.listening) {
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  }
}
function inspect(handler) {
  globalThis.fetch = async (target, options) => {
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert(!options.body.includes(marker))
    assert(!target.includes('?'))
    const action = target.split('/').pop()
    return handler(action, JSON.parse(options.body), () => native(target, options))
  }
}
async function raw(link, action, body, origin = 'https://localhost') {
  return native(url + '/v2/' + action, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + link.token, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ id: link.id, ...body }),
  })
}
async function corrupt(verb, edit, run) {
  inspect(async (action, _, send) => {
    const response = await send()
    if (action !== verb) return response
    const obj = await response.json()
    edit(obj)
    return Response.json(obj)
  })
  try {
    await assert.rejects(run, code('invalid'))
  } finally {
    globalThis.fetch = native
  }
}
const flip = (text) => (text[0] === 'A' ? 'B' : 'A') + text.slice(1)
try {
  assert.throws(() => createRelay({ accountDb }))
  await start()
  assert.deepEqual(await (await native(url + '/v2/healthz')).json(), { version: 2, protected: true })
  assert.deepEqual(await (await native(url + '/v1/healthz')).json(), { version: 1, protected: true })
  await assert.rejects(createAccount('http://untrusted.invalid', setup), code('invalid'))
  await assert.rejects(createAccount(url, ''), code('setup'))
  await assert.rejects(createAccount(url, '00'.repeat(16)), code('setup'))
  const a = await createAccount(url, setup)
  assert(validAccountLink(a) && a.owner)
  assert(!validAccountLink({ ...a, token: null }))
  const cors = await raw(a, 'read', { revision: 0 })
  assert.equal(cors.headers.get('cache-control'), 'no-store')
  assert.equal(cors.headers.get('access-control-allow-origin'), 'https://localhost')
  assert.equal((await raw(a, 'read', { revision: 0 }, 'https://foreign.invalid')).status, 403)
  for (const status of [401, 410]) {
    globalThis.fetch = async () => new Response('Proxy error', { status })
    await assert.rejects(readAccount(a, 0, false), code('network'))
    await assert.rejects(leaveAccount(a), code('network'))
  }
  globalThis.fetch = native
  assert.deepEqual(await readAccount(a, 0, false), { revision: 0, peer: false })
  const canceled = await inviteDevice(a)
  await revokePeer(a)
  await assert.rejects(joinAccount(url, canceled), code('invite'))
  const code1 = await inviteDevice(a)
  const code2 = await inviteDevice(a)
  await assert.rejects(joinAccount(url, code1), code('invite'))
  const waiting = readAccount(a, 0, true)
  const claims = await Promise.allSettled([joinAccount(url, code2), joinAccount(url, code2)])
  assert.equal(claims.filter((c) => c.status === 'fulfilled').length, 1)
  assert(code('invite')(claims.find((c) => c.status === 'rejected').reason))
  const b = claims.find((c) => c.status === 'fulfilled').value
  assert(!b.owner && a.device !== b.device && a.token !== b.token && a.key === b.key)
  assert.deepEqual(await waiting, { revision: 0, peer: true })
  await assert.rejects(inviteDevice(a), code('conflict'))
  await assert.rejects(inviteDevice(b), code('invalid'))
  assert.equal((await raw(b, 'revoke', {})).status, 403)
  assert.equal((await raw(a, 'leave', { owner: false })).status, 403)
  console.log('OK · protected creation, one-use invitation race, replacement, cancellation, roles and CORS')

  const poll = readAccount(b, 0, true)
  assert.equal(await writeAccount(a, 0, marker), 1)
  assert.deepEqual(await poll, { revision: 1, peer: true, data: marker })
  assert.deepEqual(await readAccount(b, 1, false), { revision: 1, peer: true })
  await assert.rejects(readAccount(a, 2, false), code('invalid'))
  await assert.rejects(writeAccount(b, 0, 'old'), code('conflict'))
  const simultaneous = await Promise.allSettled([writeAccount(a, 1, 'phone'), writeAccount(b, 1, 'desktop')])
  assert.equal(simultaneous.filter((c) => c.status === 'fulfilled').length, 1)
  assert(code('conflict')(simultaneous.find((c) => c.status === 'rejected').reason))
  assert.equal((await readAccount(b, 1, false)).data, simultaneous[0].status === 'fulfilled' ? 'phone' : 'desktop')
  const other = await createAccount(url, setup)
  await assert.rejects(readAccount({ ...a, id: other.id }, 0, false), code('revoked'))
  await assert.rejects(readAccount({ ...a, key: other.key }, 0, false), code('invalid'))
  const cancellation = new AbortController()
  const pending = readAccount(b, 2, true, cancellation.signal)
  cancellation.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  console.log('OK · two-way CAS, long-poll, cancellation, account isolation and rejection of rollback')

  const sent = []
  inspect(async (action, body, send) => {
    assert(!JSON.stringify(body).includes(a.key))
    if (action === 'put') assert(JSON.stringify(body).length < 710_000)
    sent.push(action)
    return send()
  })
  // A three-byte character straddles the first part boundary.
  const text = 'x'.repeat(360 * 1024 - 1) + '€' + randomBytes(2 * 1024 * 1024).toString('base64') + marker
  await writeAccount(b, 2, text)
  assert.equal((await readAccount(a, 2, false)).data, text)
  const count = (action) => sent.filter((name) => name === action).length
  assert(count('put') > 5 && count('get') === count('put'))
  sent.length = 0
  await writeAccount(a, 3, text + '!')
  assert.equal((await readAccount(b, 3, false, undefined, text)).data, text + '!')
  assert.equal(count('put'), 1)
  assert.equal(count('get'), 1)
  globalThis.fetch = native
  await corrupt(
    'read',
    (row) => {
      row.revision++
    },
    () => readAccount(b, 0, false)
  )
  await corrupt(
    'read',
    (row) => {
      row.names.reverse()
    },
    () => readAccount(b, 0, false)
  )
  await corrupt(
    'get',
    (row) => {
      row.data = flip(row.data)
    },
    () => readAccount(b, 0, false)
  )
  await assert.rejects(writeAccount(a, 4, 'x'.repeat(MAX_ACCOUNT_BYTES + 1)), code('limit'))
  console.log('OK · multi-megabyte data, unchanged part reuse, UTF-8 boundaries, authenticated ordering and limits')

  inspect(async (action, _, send) => {
    if (action === 'commit') throw Error('offline before commit')
    return send()
  })
  await assert.rejects(writeAccount(a, 4, marker + 'offline'), code('network'))
  globalThis.fetch = native
  assert.equal((await readAccount(b, 0, false)).data, text + '!')
  await stop()
  const disk = readFileSync(accountDb)
  for (const secret of [marker, setup, code2, a.key, a.token, b.token]) assert(!disk.includes(secret))
  const interrupted = new DatabaseSync(accountDb)
  try {
    assert.equal(interrupted.prepare('UPDATE parts SET staged=0 WHERE staged IS NOT NULL').run().changes, 1)
  } finally {
    interrupted.close()
  }
  await start()
  const recovered = new DatabaseSync(accountDb, { readOnly: true })
  try {
    assert.equal(recovered.prepare('SELECT count(*) AS n FROM parts WHERE staged IS NOT NULL').get().n, 0)
  } finally {
    recovered.close()
  }
  // Use fresh connections instead of the previous process's keep-alive pool.
  a.endpoint = b.endpoint = other.endpoint = url
  assert.equal((await readAccount(a, 0, false)).data, text + '!')
  inspect(async (action, _, send) => {
    const ack = await send()
    if (action === 'commit') throw Error('lost acknowledgement')
    return ack
  })
  await assert.rejects(writeAccount(b, 4, marker + 'retry'), code('network'))
  globalThis.fetch = native
  assert.equal((await readAccount(a, 4, false)).data, marker + 'retry')
  await assert.rejects(writeAccount(b, 4, 'wrong'), code('conflict'))
  console.log('OK · disk restart, incomplete upload, lost acknowledgement and stale revision')

  const pendingPart = randomBytes(32).toString('base64url')
  const staged = { revision: 5, name: pendingPart, data: randomBytes(40).toString('base64url') }
  assert.equal((await raw(b, 'put', staged)).status, 200)
  assert.equal((await raw(a, 'get', { revision: 5, name: pendingPart })).status, 409)
  const pendingRevoke = assert.rejects(readAccount(b, 5, true), code('revoked'))
  await sleep(20)
  await revokePeer(a)
  await pendingRevoke
  const afterRevoke = await raw(a, 'missing', { revision: 5, names: [pendingPart] })
  assert.deepEqual(await afterRevoke.json(), { missing: [pendingPart] })
  await revokePeer(a)
  await assert.rejects(writeAccount(b, 5, 'blocked'), code('revoked'))
  const newPeer = await joinAccount(url, await inviteDevice(a))
  await assert.rejects(readAccount(b, 0, false), code('revoked'))
  await leaveAccount(b)
  assert.equal((await readAccount(newPeer, 4, false)).revision, 5)
  await leaveAccount(newPeer)
  await leaveAccount(newPeer)
  assert.equal((await readAccount(a, 5, false)).peer, false)
  const last = await joinAccount(url, await inviteDevice(a))
  await leaveAccount(a)
  await leaveAccount(a)
  await assert.rejects(readAccount(last, 5, false), code('revoked'))
  await stop()
  await start({ inviteMs: 90 })
  a.endpoint = other.endpoint = url
  await assert.rejects(readAccount(a, 0, false), code('revoked'))
  const expired = await inviteDevice(other)
  await sleep(110)
  await assert.rejects(joinAccount(url, expired), code('invite'))
  await leaveAccount(other)
  console.log('OK · revocation through reconnect, no guest replacement, invitation expiry, deletion after restart')
} finally {
  globalThis.fetch = native
  await stop()
  rmSync(dir, { recursive: true, force: true })
}
