// Explicit, synthetic end-to-end check of one installation. Run with Node 24+.
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import {
  createChannel, joinChannel, normalizeOnlineEndpoint, publishSnapshot, readSnapshot, revokeChannel,
} from '../../src/online/transport.ts'

const endpoint = normalizeOnlineEndpoint(process.argv[2])
const keyFile = process.argv[3]
if (!keyFile) throw new Error('Specify the endpoint and local owner file.')
const setup = readFileSync(keyFile, 'utf8').trim()
const check = (v, name) => { if (!v) throw new Error(name) }
const deny = async (promise, code) => {
  try { await promise } catch (e) { if (e.code === code) return }
  throw new Error('Expected refusal: ' + code)
}

const health = await fetch(endpoint + '/v1/healthz', { redirect: 'error', signal: AbortSignal.timeout(6000) })
const info = await health.json()
check(health.ok && info.version === 1 && info.protected, 'Unprotected or unexpected endpoint')
for (const origin of ['https://localhost', 'https://leonidan1988.github.io', 'https://other.invalid']) {
  const response = await fetch(endpoint + '/v1/create', {
    method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
    redirect: 'error', signal: AbortSignal.timeout(6000),
  })
  check(origin.endsWith('.invalid') ? response.status === 403 && !response.headers.has('access-control-allow-origin')
    : response.status === 204 && response.headers.get('access-control-allow-origin') === origin, 'Origin policy')
}
await deny(createChannel(endpoint), 'setup')
const { writer, code } = await createChannel(endpoint, undefined, setup)
let reader
const times = []
try {
  reader = await joinChannel(endpoint, code)
  await deny(joinChannel(endpoint, code), 'invite')
  for (let i = 1; i <= 20; i++) {
    const next = readSnapshot(reader, i - 1)
    next.catch(() => {})
    await pause(100)
    const start = performance.now()
    const body = JSON.stringify({ version: 1, sentAt: Date.now(), glucose: [], pressure: [], archive: [], test: i })
    const [, result] = await Promise.all([publishSnapshot(writer, body), next])
    check(result?.revision === i && body === result.text, 'Snapshot mismatch')
    times.push(Math.round(performance.now() - start))
  }
} finally {
  await revokeChannel(writer)
}
await deny(readSnapshot(reader, 0), 'revoked')
times.sort((a,b) => a - b)
console.log(JSON.stringify({ protected: true, pairing: true, revoked: true, samples: times.length,
  medianMs: (times[9]+times[10])/2, p95Ms: times[18], maxMs: times[19] }))
