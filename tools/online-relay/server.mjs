/**
 * Single-process relay for a private installation. No request logging.
 * v1 is ephemeral. Optional v2 stores encrypted chunks in a separate database.
 * Bind to loopback and terminate TLS at the user's own reverse proxy.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { accountActions, createAccounts } from './accounts.mjs'

const TOKEN = /^[A-Za-z0-9_-]{43}$/
const MAX_BYTES = 512 * 1024
const MAX_ENCODED = Math.ceil((MAX_BYTES + 16) / 3) * 4
const ACTIONS = new Set(['/v1/create', '/v1/join', '/v1/publish', '/v1/read', '/v1/revoke'])
const digest = value => createHash('sha256').update(value, 'utf8').digest()

function token(value) {
  return typeof value === 'string' && TOKEN.test(value) && Buffer.from(value, 'base64url').toString('base64url') === value
}

function respond(res, status, body = {}) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(status === 204 ? undefined : JSON.stringify(body))
}

async function json(req, limit) {
  if (req.headers['content-encoding'] ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) throw 415
  if (Number(req.headers['content-length']) > limit) throw 413
  let bytes = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > limit) throw 413
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!body || typeof body !== 'object' || !token(body.id)) throw 400
  return body
}

function originAddress(value) {
  const url = new URL(value)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) ||
      value !== url.origin) throw new Error('Use an exact HTTPS origin, without a path.')
  return url.origin
}

function bounded(value, max) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) throw new Error('Invalid relay limit.')
  return value
}

export function createRelay({
  setupHash, accountDb,
  origins = [
    'https://localhost', 'http://localhost:5199', 'http://127.0.0.1:5199',
    'https://localhost:5199', 'https://127.0.0.1:5199',
  ],
  maxChannels = 32, maxWaiters = 8, pollMs = 20_000, signalMs = 180_000,
  inviteMs = 300_000, idleMs = 86_400_000, snapshotMs = 75_000, requestsPerMinute = 1_200,
} = {}) {
  const allowed = new Set(origins.map(originAddress))
  if (setupHash !== undefined && !token(setupHash)) throw new Error('Invalid setup verifier.')
  const verifier = setupHash && Buffer.from(setupHash, 'base64url')
  if (!allowed.size) throw new Error('The allowed origin list cannot be empty.')
  bounded(maxChannels, 256)
  bounded(maxWaiters, 16)
  bounded(pollMs, 20_000)
  bounded(signalMs, 180_000)
  bounded(inviteMs, 300_000)
  bounded(idleMs, 86_400_000)
  bounded(snapshotMs, 75_000)
  bounded(requestsPerMinute, 10_000)
  const channels = new Map()
  const accounts = accountDb ? createAccounts({
    accountDb, maxWaiters, pollMs, signalMs, inviteMs, verifier, token, digest, respond,
  }) : null
  let windowStart = Date.now()
  let requests = 0
  let revocations = 0
  let uploads = 0
  let downloads = 0

  // Forget ciphertext independently of the session. Keep the revision so a
  // delayed write cannot become current after the last snapshot expires.
  function forget(channel) {
    clearTimeout(channel.snapshotTimer)
    channel.snapshotTimer = null
    channel.snapshot = null
    channel.snapshotDeadline = 0
  }

  function close(channel) {
    if (channels.get(channel.id) !== channel) return
    channels.delete(channel.id)
    clearTimeout(channel.timer)
    forget(channel)
    for (const waiter of channel.waiters) respond(waiter, 410)
    channel.waiters.clear()
  }

  function renew(channel, duration) {
    clearTimeout(channel.timer)
    channel.deadline = Date.now() + duration
    channel.timer = setTimeout(() => close(channel), duration).unref()
  }

  function wait(channel, res) {
    if (channel.waiters.size >= maxWaiters) return respond(res, 429)
    channel.waiters.add(res)
    const timer = setTimeout(() => {
      if (Date.now() >= channel.deadline) close(channel)
      else respond(res, 200, { wait: true })
    }, pollMs).unref()
    const remove = () => {
      clearTimeout(timer)
      channel.waiters.delete(res)
    }
    res.once('close', remove)
    res.once('finish', remove)
  }

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Vary', 'Origin')
    const origin = req.headers.origin
    if (origin !== undefined) {
      if (!allowed.has(origin)) return respond(res, 403)
      res.setHeader('Access-Control-Allow-Origin', origin)
    }
    if (req.url === '/v1/healthz' && req.method === 'GET')
      return respond(res, 200, { version: 1, protected: !!verifier })
    if (accounts && req.url === '/v2/healthz' && req.method === 'GET')
      return respond(res, 200, { version: 2, protected: !!verifier })
    const accountRoute = accounts && accountActions.has(req.url)
    if (!accountRoute && !ACTIONS.has(req.url)) return respond(res, 404)
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST')
      res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type')
      res.setHeader('Access-Control-Max-Age', '300')
      return respond(res, 204)
    }
    if (req.method !== 'POST') return respond(res, 405)
    if (Date.now() - windowStart >= 60_000) {
      windowStart = Date.now()
      requests = 0
      revocations = 0
    }
    const action = req.url.slice(4)
    // Keep an independent budget for the owner's stop action even when
    // ordinary requests exhaust the minute's allowance.
    const stopping = action === 'revoke' || action === 'leave'
    if (stopping ? ++revocations > 120 : ++requests > requestsPerMinute) throw 429
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1]
    if (!token(bearer)) return respond(res, 401)
    const credential = digest(bearer)
    const upload = action === 'publish' || action === 'put'
    if (upload && uploads >= 4) throw 429
    if (upload) uploads++
    let body
    try {
      const max = action === 'signal' ? 6 * 1024
        : accountRoute && (action === 'commit' || action === 'missing') ? 50 * 1024 : 512
      body = await json(req, upload ? MAX_ENCODED + 512 : max)
    } finally {
      if (upload) uploads--
    }
    if (res.destroyed) return
    // Keep responses currently queued to slow clients bounded as well.
    if (accountRoute && action === 'get') {
      if (downloads >= 4) throw 429
      downloads++
      const release = () => {
        res.off('finish', release)
        res.off('close', release)
        downloads--
      }
      res.once('finish', release)
      res.once('close', release)
    }
    if (accountRoute) return accounts.handle(action, body, credential, res)
    const { id } = body
    const now = Date.now()
    const channel = channels.get(id)

    // All checks and writes from here to the response are synchronous. In
    // particular, two simultaneous joins cannot consume one invitation twice.
    if (action === 'create') {
      // Only the owner can allocate a new channel. Neither the setup secret
      // nor any channel credential belongs in a URL or access log.
      if (verifier && (typeof body.setup !== 'string' || !/^[a-f0-9]{32}$/.test(body.setup) ||
          !timingSafeEqual(digest(body.setup), verifier))) return respond(res, 403)
      if (channel) return respond(res, 409)
      if (channels.size >= maxChannels) return respond(res, 429)
      const created = {
        id, writerHash: credential, readerHash: null, lastRead: null,
        snapshot: null, snapshotDeadline: 0, snapshotTimer: null, revision: 0,
        waiters: new Set(), deadline: 0, timer: null,
      }
      channels.set(id, created)
      renew(created, inviteMs)
      return respond(res, 201, { ttl: inviteMs })
    }
    if (!channel || now >= channel.deadline) {
      if (channel) close(channel)
      return respond(res, 410)
    }
    if (action === 'join') {
      if (channel.readerHash || !timingSafeEqual(credential, Buffer.from(id, 'base64url'))) return respond(res, 410)
      if (!token(body.readerHash)) return respond(res, 400)
      channel.readerHash = Buffer.from(body.readerHash, 'base64url')
      renew(channel, idleMs)
      return respond(res, 200, { joined: true })
    }
    const expected = action === 'read' ? channel.readerHash : channel.writerHash
    if (!expected || !timingSafeEqual(credential, expected)) return respond(res, 401)
    if (action === 'revoke') {
      close(channel)
      return respond(res, 200, { revoked: true })
    }
    const current = channel.revision
    if (action === 'read') {
      const { after } = body
      if (!Number.isSafeInteger(after) || after < 0) return respond(res, 400)
      if (after > current) return respond(res, 409)
      channel.lastRead = now
      if (channel.snapshot && now >= channel.snapshotDeadline) forget(channel)
      if (current > after && channel.snapshot) return respond(res, 200, channel.snapshot)
      return wait(channel, res)
    }
    const { revision, data, iv } = body
    if (!Number.isSafeInteger(revision) || revision <= 0 || typeof iv !== 'string' ||
        !/^[\w-]{16}$/.test(iv) || typeof data !== 'string' || data.length > MAX_ENCODED ||
        data.length < 22 || !/^[\w-]+$/.test(data) || Buffer.byteLength(data, 'base64url') > MAX_BYTES + 16 ||
        Buffer.from(data, 'base64url').toString('base64url') !== data) return respond(res, 400)
    if (revision !== current + 1) return respond(res, 200, { conflict: true, revision: current })
    forget(channel)
    channel.revision = revision
    channel.snapshot = { revision, data, iv }
    channel.snapshotDeadline = now + snapshotMs
    channel.snapshotTimer = setTimeout(() => forget(channel), snapshotMs).unref()
    if (channel.readerHash) renew(channel, idleMs)
    for (const waiter of channel.waiters) respond(waiter, 200, channel.snapshot)
    channel.waiters.clear()
    return respond(res, 200, {
      revision, paired: !!channel.readerHash,
      age: channel.lastRead === null ? null : Math.max(0, now - channel.lastRead),
    })
  }

  const server = createServer({
    maxHeaderSize: 4096, requestTimeout: 10_000, headersTimeout: 8_000,
    keepAliveTimeout: 5_000, connectionsCheckingInterval: 1000,
  }, (req, res) => {
    handle(req, res).catch(error => {
      if (!res.headersSent) res.setHeader('Connection', 'close')
      respond(res, typeof error === 'number' ? error : 400)
    })
  })
  server.maxConnections = 256
  server.on('close', () => {
    for (const channel of channels.values()) close(channel)
    accounts?.close()
  })
  return server
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const origins = process.env.ONLINE_ORIGINS?.split(',').map(value => value.trim())
  const port = bounded(Number(process.env.ONLINE_PORT ?? 5210), 65535)
  const path = process.env.ONLINE_VERIFIER_FILE
  if (!path && process.env.ONLINE_LOCAL_DEMO !== '1')
    throw new Error('Set ONLINE_VERIFIER_FILE. Use ONLINE_LOCAL_DEMO=1 only for a local development server.')
  const setupHash = path ? readFileSync(path, 'utf8').trim() : undefined
  const inherited = process.env.LISTEN_PID === String(process.pid) && process.env.LISTEN_FDS === '1'
  if (inherited && !setupHash) throw new Error('Socket activation requires a verifier.')
  const accountDb = process.env.ONLINE_ACCOUNT_DATABASE
  if (accountDb && (!setupHash || !accountDb.startsWith('/'))) throw Error('Use an absolute path for the protected account database.')
  const server = createRelay({ origins, setupHash, accountDb, maxChannels: setupHash ? 8 : 32 })
  if (inherited) server.listen({ fd: 3 })
  else server.listen(port, '127.0.0.1', () => {
    console.log('Private diary relay listening on 127.0.0.1:' + port)
  })
}
