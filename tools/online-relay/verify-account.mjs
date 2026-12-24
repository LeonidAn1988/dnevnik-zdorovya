// Run from the checkout with Node 24+. Never pass a credential on the command line.
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { normalizeOnlineEndpoint } from '../../src/online/transport.ts'
import {
  activePair, sendEvent, watchEvent, watchRecent, createAccount, inviteDevice, joinAccount, readAccount, writeAccount, revokePeer, leaveAccount,
} from '../../src/account/transport.ts'

const phone = 'https://localhost'
const desktop = 'https://leonidan1988.github.io'
class VerifyError extends Error {}
const check = (v, name) => { if (!v) throw new VerifyError(name) }

async function denied(promise, code) {
  try { await promise } catch (error) { if (error.code === code) return }
  throw new VerifyError('Expected refusal: ' + code)
}

async function cleanUp(owner) {
  // Retrying is safe even if an earlier deletion succeeded but its ACK was lost.
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await leaveAccount(owner) }
    catch { await pause(500 * (attempt + 1)) }
  }
  throw new VerifyError('Could not confirm deletion of the synthetic account.')
}

// Exercise the real v2 client with a synthetic pair. Measure the path to
// decrypted delivery separately from the publication acknowledgement.
async function verifySignals(owner, peer) {
  const pair = await activePair(owner)
  check(await activePair(peer) === pair, 'Unexpected pairing.')
  const samples = []
  const delivered = []
  let cursor = ''
  for (let i = 0; i < 20; i++) {
    const controller = new AbortController()
    try {
      const read = watchEvent(peer, pair, cursor, controller.signal).then(result => ({ result, end: performance.now() }))
      read.catch(() => {})
      await pause(150)
      const nonce = randomBytes(16).toString('base64url')
      const now = Date.now()
      const event = { person: 'synthetic', nonce, postedAt: now, receivedAt: now,
        ...(i % 2 ? { alert: 'signal' } : { alert: 'none', unit: 'mmol/L', value: 5.2 }) }
      const start = performance.now()
      const [{ result, end }] = await Promise.all([read, sendEvent(owner, pair, nonce, event, controller.signal)])
      check(result?.nonce === nonce && JSON.stringify(result.event) === JSON.stringify(event) && end >= start,
        'Live signal did not arrive in order.')
      samples.push(Math.round(end - start))
      delivered.push(nonce)
      cursor = nonce
    } finally { controller.abort() }
  }
  // A new receiver has no cursor. All unexpired test events must be
  // recoverable together, including the alert before the last reading.
  const recovered = await watchRecent(peer, pair, '', AbortSignal.timeout(8000))
  check(recovered.length === samples.length && recovered.every(({event, nonce}, i) =>
      nonce === delivered[i] && event?.nonce === nonce && event?.alert === (i % 2 ? 'signal' : 'none')),
    'Fresh receiver did not recover the complete signal window.')
  samples.sort((a, b) => a - b)
  return { count: samples.length, recovered: recovered.length, p50: (samples[9] + samples[10]) / 2, p95: samples[18], max: samples[19] }
}

async function verify() {
  check(process.argv[2] && process.argv[3], 'Specify endpoint and path to owner key.')
  const endpoint = normalizeOnlineEndpoint(process.argv[2])
  const setup = readFileSync(process.argv[3], 'utf8').trim()
  check(/^[0-9a-f]{32}$/i.test(setup.replace(/[\s-]/g, '')), 'Invalid owner file.')
  const health = await fetch(endpoint + '/v2/healthz', { redirect: 'error', signal: AbortSignal.timeout(6000) })
  check(health.ok, 'Account endpoint unavailable.')
  const info = await health.json()
  check(info.version === 2 && info.protected === true, 'Unexpected or unprotected relay.')
  for (const origin of [phone, desktop, 'https://other.invalid']) {
    const response = await fetch(endpoint + '/v2/create', {
      method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type' },
      redirect: 'error', signal: AbortSignal.timeout(6000),
    })
    const allowed = response.headers.get('access-control-allow-origin')
    const headers = response.headers.get('access-control-allow-headers')?.toLowerCase().split(/,\s*/)
    check(origin.endsWith('.invalid') ? response.status === 403 && !allowed :
      response.status === 204 && allowed === origin &&
      headers?.includes('authorization') && headers.includes('content-type'), 'Unexpected origin policy.')
  }

  const original = globalThis.fetch
  let cors = true
  let peer
  let owner
  let puts = 0
  globalThis.fetch = async (target, options) => {
    const origin = target.endsWith('/join') || (peer && options.headers.Authorization === 'Bearer ' + peer.token)
      ? desktop : phone
    const response = await original(target, { ...options, headers: { ...options.headers, Origin: origin } })
    if (target.endsWith('/put')) puts++
    if (response.headers.get('access-control-allow-origin') !== origin ||
        !response.headers.get('cache-control')?.includes('no-store')) cors = false
    return response
  }
  try {
    await denied(createAccount(endpoint, ''), 'setup')
    owner = await createAccount(endpoint, setup)
    try {
      const canceled = await inviteDevice(owner)
      await revokePeer(owner)
      await denied(joinAccount(endpoint, canceled), 'invite')
      const invitation = await inviteDevice(owner)
      peer = await joinAccount(endpoint, invitation)
      await denied(joinAccount(endpoint, invitation), 'invite')
      await denied(inviteDevice(owner), 'conflict')
      const first = JSON.stringify({ synthetic: true, image: 'X'.repeat(390 * 1024), version: 1 })
      const second = first.replace('"version":1', '"version":2')
      const pending = readAccount(peer, 0, true)
      pending.catch(() => {})
      await pause(150)
      const start = performance.now()
      const [revision, published] = await Promise.all([writeAccount(owner, 0, first), pending])
      check(revision === 1 && published.revision === 1 && published.data === first && puts === 2, 'First write failed.')
      const publishMs = Math.round(performance.now() - start)
      await denied(writeAccount(peer, 0, second), 'conflict')
      check(await writeAccount(peer, 1, second) === 2 && puts === 3, 'Incremental write failed.')
      const reply = await readAccount(owner, 1, false, undefined, first)
      check(reply.data === second && reply.revision === 2 && reply.peer, 'Reverse sync failed.')
      const signalMs = process.argv.includes('--signals') ? await verifySignals(owner, peer) : undefined
      await revokePeer(owner)
      if (signalMs) {
        await denied(activePair(owner), 'conflict')
        await denied(activePair(peer), 'revoked')
      }
      await denied(readAccount(peer, 2, false), 'revoked')
      await denied(writeAccount(peer, 2, first), 'revoked')
      check(!(await readAccount(owner, 2, false)).peer, 'Revocation failed.')
      check(cors, 'Missing CORS or no-store headers.')
      return { protected: true, cors, pairing: true, bidirectional: true, conflict: true, revoked: true, publishMs, signalMs }
    } finally {
      await cleanUp(owner)
      await denied(readAccount(owner, 0, false), 'revoked')
    }
  } finally { globalThis.fetch = original }
}

try {
  const result = await verify()
  console.log(JSON.stringify({ ...result, deleted: true }))
} catch (error) {
  // Do not echo paths, URLs, requests, headers or network error details.
  console.error(error instanceof VerifyError ? error.message : 'Account verification failed.')
  process.exitCode = 1
}
