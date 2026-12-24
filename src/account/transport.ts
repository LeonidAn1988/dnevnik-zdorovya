/** Persistent two-device account. Distinct from the v1 read-only viewer:
 * an invitation wraps the account key once and never contains a device token. */
import { normalizeOnlineEndpoint } from '../online/transport.ts'

export interface AccountLink {
  endpoint: string
  id: string
  device: string
  owner: boolean
  token: string
  key: string
}

const messages = {
  conflict: 'Дневник уже обновился. Получите изменения и повторите обмен.',
  revoked: 'Доступ к аккаунту закрыт.',
  invite: 'Проверьте адрес и одноразовый код. Он действует пять минут.',
  setup: 'Проверьте адрес и ключ владельца из 32 знаков.',
  limit: 'Достигнут лимит размера или частоты запросов. Локальные данные сохранены.',
  network: 'Нет связи с сервером дневника.',
  invalid: 'Не удалось проверить данные обмена.',
  unsupported: 'На этом сервере или устройстве нет поддержки двустороннего обмена.',
}

export class AccountError extends Error {
  readonly code: keyof typeof messages
  constructor(code: keyof typeof messages) {
    super(messages[code])
    this.code = code
    this.name = 'AccountError'
  }
}

const utf8 = new TextEncoder()
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const MAX_ACCOUNT_BYTES = 64 * 1024 * 1024
const minPart = 128 * 1024
const maxPart = 360 * 1024
const maxParts = MAX_ACCOUNT_BYTES / minPart
const signalWindow = 32
// Each envelope holds at most 4096 bytes encoded as base64url plus JSON.
const recentReplyBytes = signalWindow * 6 * 1024
type Bytes = Uint8Array<ArrayBuffer>
type Verb =
  | 'pair'
  | 'signal'
  | 'watch'
  | 'create'
  | 'join'
  | 'invite'
  | 'revoke'
  | 'leave'
  | 'read'
  | 'get'
  | 'put'
  | 'missing'
  | 'commit'

function check(test: unknown): asserts test {
  if (!test) throw new AccountError('invalid')
}

function encode(bytes: Bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decode(value: unknown): Bytes {
  check(typeof value === 'string' && /^[\w-]+$/.test(value))
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    throw new AccountError('invalid')
  }
}

function token(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{43}$/.test(value) && encode(decode(value)) === value
}

const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))
const digest = async (value: string) =>
  encode(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(value))))
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

function endpointOf(value: string) {
  if (!globalThis.crypto?.subtle) throw new AccountError('unsupported')
  try {
    return normalizeOnlineEndpoint(value)
  } catch {
    throw new AccountError('invalid')
  }
}

export function validAccountLink(value: unknown): value is AccountLink {
  if (!value || typeof value !== 'object') return false
  const link = value as AccountLink
  try {
    return (
      typeof link.endpoint === 'string' &&
      endpointOf(link.endpoint) === link.endpoint &&
      typeof link.owner === 'boolean' &&
      token(link.id) &&
      token(link.device) &&
      token(link.token) &&
      token(link.key)
    )
  } catch {
    return false
  }
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Обмен остановлен', 'AbortError')
}

async function reply(response: Response, max: number) {
  check(response.headers.get('content-type')?.startsWith('application/json'))
  const stream = response.body?.getReader()
  check(stream)
  let body = ''
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    while (true) {
      const part = await stream.read()
      if (part.done) break
      max -= part.value.length
      if (max < 0) throw new AccountError('limit')
      body += decoder.decode(part.value, { stream: true })
    }
    const value: unknown = JSON.parse(body + decoder.decode())
    check(value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>
  } catch (error) {
    await stream.cancel().catch(() => undefined)
    if (error instanceof SyntaxError) throw new AccountError('invalid')
    throw error
  }
}

async function post(
  link: Pick<AccountLink, 'endpoint' | 'id' | 'token'>,
  action: Verb,
  args: Record<string, unknown> = {},
  signal?: AbortSignal
) {
  checkAbort(signal)
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(
    abort,
    action === 'read' || action === 'watch' ? 25_000 : action === 'signal' ? 8_000 : 15_000
  )
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const res = await fetch(link.endpoint + '/v2/' + action, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + link.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: link.id, ...args }),
      signal: controller.signal,
    })
    if (!res.ok) {
      // A reverse proxy's generic 401 or 410 must not erase the only local
      // copy of a device key. The relay uses 410 with a no-store JSON body
      // for expired invitations, missing accounts and revoked credentials.
      if (
        res.status === 410 &&
        res.headers.get('cache-control')?.includes('no-store') &&
        res.headers.get('content-type')?.startsWith('application/json')
      ) {
        const denied = await reply(res, 256)
        if (Object.keys(denied).length === 0) throw new AccountError(action === 'join' ? 'invite' : 'revoked')
        throw new AccountError('invalid')
      }
      if (res.status === 409 && ['pair', 'signal', 'watch'].includes(action)) {
        if (
          res.headers.get('cache-control')?.includes('no-store') &&
          res.headers.get('content-type')?.startsWith('application/json') &&
          !Object.keys(await reply(res, 256)).length
        )
          throw new AccountError('conflict')
        throw new AccountError('network')
      }
      await res.body?.cancel().catch(() => undefined)
      if (res.status === 404) throw new AccountError('unsupported')
      if (res.status === 409) throw new AccountError(action === 'read' ? 'invalid' : 'conflict')
      if (res.status === 413 || res.status === 429 || res.status === 507) throw new AccountError('limit')
      if (res.status === 403 && action === 'create') throw new AccountError('setup')
      throw new AccountError('network')
    }
    const limit =
      action === 'get'
        ? 500 * 1024
        : action === 'watch' && args.recent === true
        ? recentReplyBytes
        : 50 * 1024
    const result = await reply(res, limit)
    checkAbort(signal)
    return result
  } catch (error) {
    checkAbort(signal)
    if (error instanceof AccountError) throw error
    throw new AccountError('network')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

async function derive(input: Bytes, salt: string, context: string) {
  const key = await crypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: utf8.encode(salt),
      info: utf8.encode('diary/account/v2/' + context),
    },
    key,
    512
  )
  const cipher = await crypto.subtle.importKey('raw', new Uint8Array(bits, 0, 32), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  return { cipher, other: new Uint8Array(bits, 32, 32) }
}

async function keys(link: AccountLink) {
  const { cipher, other } = await derive(decode(link.key), link.id, 'data')
  const index = await crypto.subtle.importKey('raw', other, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  return { cipher, index }
}

async function seal(key: CryptoKey, label: string, data: Bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8.encode(label) },
    key,
    data
  )
  const sealed = new Uint8Array(12 + encrypted.byteLength)
  sealed.set(iv)
  sealed.set(new Uint8Array(encrypted), 12)
  return encode(sealed)
}

async function open(key: CryptoKey, label: string, data: unknown) {
  const bytes = decode(data)
  check(bytes.length >= 28 && bytes.length <= maxPart + 28)
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: bytes.subarray(0, 12),
          additionalData: utf8.encode(label),
        },
        key,
        bytes.subarray(12)
      )
    )
  } catch {
    throw new AccountError('invalid')
  }
}

async function invitation(endpoint: string, value: string) {
  const code = value.replace(/[\s-]/g, '').toUpperCase()
  if (value.length > 128 || code.length !== 32 || [...code].some((c) => !alphabet.includes(c)))
    throw new AccountError('invite')
  const { cipher, other } = await derive(utf8.encode(code), endpoint, 'invite')
  const token = encode(other)
  return { cipher, token, id: await digest(token) }
}

export async function createAccount(
  address: string,
  setupKey: string,
  signal?: AbortSignal
): Promise<AccountLink> {
  const endpoint = endpointOf(address)
  const setup = setupKey.replace(/[\s-]/g, '').toLowerCase()
  if (setup && !/^[a-f0-9]{32}$/.test(setup)) throw new AccountError('setup')
  const token = random()
  const link = { endpoint, id: random(), owner: true, device: await digest(token), token, key: random() }
  const result = await post(link, 'create', { setup }, signal)
  check(result.created === true)
  return link
}

export async function inviteDevice(link: AccountLink, signal?: AbortSignal) {
  check(validAccountLink(link) && link.owner)
  const code = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => alphabet[byte % 32]).join('')
  const invite = await invitation(link.endpoint, code)
  const envelope = await seal(invite.cipher, 'invite/' + invite.id, utf8.encode(link.id + link.key))
  const start = Date.now()
  const { ttl } = await post(link, 'invite', { invite: invite.id, envelope }, signal)
  check(count(ttl) && ttl > 0 && ttl <= 300_000)
  if (Date.now() - start >= ttl) throw new AccountError('invite')
  return code.match(/.{4}/g)!.join('-')
}

export async function joinAccount(address: string, code: string, signal?: AbortSignal): Promise<AccountLink> {
  const endpoint = endpointOf(address)
  const invite = await invitation(endpoint, code)
  const credential = random()
  const device = await digest(credential)
  const { id, envelope } = await post({ endpoint, ...invite }, 'join', { device }, signal)
  const data = await open(invite.cipher, 'invite/' + invite.id, envelope)
  const unwrapped = new TextDecoder().decode(data)
  const key = unwrapped.slice(43)
  check(token(id) && unwrapped.slice(0, 43) === id && token(key))
  return { endpoint, id, key, device, token: credential, owner: false }
}

async function disconnect(link: AccountLink, action: 'revoke' | 'leave', signal?: AbortSignal) {
  check(validAccountLink(link) && (action === 'leave' || link.owner))
  try {
    const { revoked } = await post(link, action, { owner: link.owner }, signal)
    check(revoked === true)
  } catch (error) {
    if (!(error instanceof AccountError) || error.code !== 'revoked') throw error
  }
}

export const revokePeer = (link: AccountLink, signal?: AbortSignal) => disconnect(link, 'revoke', signal)
export const leaveAccount = (link: AccountLink, signal?: AbortSignal) => disconnect(link, 'leave', signal)

// Prefer record boundaries. An anchor in base64 data also lets subsequent
// parts realign after an insertion. Boundaries are a bandwidth optimisation,
// never a proof of identity. The HMAC below covers every byte of each part.
async function partition(key: CryptoKey, text: string, signal?: AbortSignal) {
  if (text.length > MAX_ACCOUNT_BYTES) throw new AccountError('limit')
  const data = utf8.encode(text)
  if (data.length > MAX_ACCOUNT_BYTES) throw new AccountError('limit')
  const names: string[] = []
  const parts = new Map<string, Bytes>()
  let start = 0
  do {
    checkAbort(signal)
    const stop = Math.min(start + maxPart, data.length)
    let end = Math.min(start + minPart, stop)
    while (end < stop) {
      if (
        (data[end - 2] === 125 && data[end - 1] === 44 && data[end] === 123) ||
        (data[end - 2] === 65 && data[end - 1] === 81 && data[end] === 55)
      )
        break
      end++
    }
    const part = data.subarray(start, end)
    const name = encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, part)))
    names.push(name)
    parts.set(name, part)
    start = end
  } while (start < data.length)
  return { names, parts }
}

function proofLabel(id: string, revision: number, names: string[]) {
  return 'head/' + id + '/' + revision + '/' + names.join('.')
}

function list(value: unknown): asserts value is string[] {
  check(Array.isArray(value) && value.length <= maxParts && value.every(token))
}

/** A single CAS commits all chunks, or none. A lost ACK is recovered by
 * reading the head again. Never advance the local base before an ACK. */
export async function writeAccount(link: AccountLink, expected: number, data: string, signal?: AbortSignal) {
  check(
    validAccountLink(link) &&
      count(expected) &&
      expected < Number.MAX_SAFE_INTEGER &&
      typeof data === 'string'
  )
  checkAbort(signal)
  const { cipher, index } = await keys(link)
  const { names, parts } = await partition(index, data, signal)
  const revision = expected + 1
  const proof = await seal(cipher, proofLabel(link.id, revision, names), new Uint8Array())
  const { missing } = await post(link, 'missing', { revision: expected, names: [...parts.keys()] }, signal)
  list(missing)
  check(new Set(missing).size === missing.length)
  for (const name of missing) {
    const content = parts.get(name)
    check(content)
    const sealed = await seal(cipher, 'part/' + link.id + '/' + name, content)
    const { stored } = await post(link, 'put', { revision: expected, name, data: sealed }, signal)
    check(stored === true)
  }
  const ack = await post(link, 'commit', { revision: expected, names, proof }, signal)
  check(ack.revision === revision)
  return revision
}

export interface AccountHead {
  revision: number
  peer: boolean
  data?: string
}

export async function readAccount(
  link: AccountLink,
  after: number,
  wait: boolean,
  signal?: AbortSignal,
  previous?: string
): Promise<AccountHead> {
  check(validAccountLink(link) && count(after))
  const { revision, peer, names, proof } = await post(link, 'read', { revision: after, wait }, signal)
  check(count(revision) && revision >= after && typeof peer === 'boolean')
  if (revision === after) {
    check(names === undefined && proof === undefined)
    return { revision, peer }
  }
  list(names)
  check(names.length)
  const { cipher, index } = await keys(link)
  const verified = await open(cipher, proofLabel(link.id, revision, names), proof)
  check(verified.length === 0)
  const cache = previous ? (await partition(index, previous, signal)).parts : new Map<string, Bytes>()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let size = 0
  const parts: string[] = []
  for (const name of names) {
    checkAbort(signal)
    let part = cache.get(name)
    if (!part) {
      const { data } = await post(link, 'get', { revision, name }, signal)
      part = await open(cipher, 'part/' + link.id + '/' + name, data)
      check(encode(new Uint8Array(await crypto.subtle.sign('HMAC', index, part))) === name)
      cache.set(name, part)
    }
    size += part.length
    if (size > MAX_ACCOUNT_BYTES) throw new AccountError('limit')
    try {
      parts.push(decoder.decode(part, { stream: true }))
    } catch {
      throw new AccountError('invalid')
    }
  }
  try {
    parts.push(decoder.decode())
  } catch {
    throw new AccountError('invalid')
  }
  checkAbort(signal)
  return { revision, peer, data: parts.join('') }
}

// A separate, short-lived stream. The relay sees neither the selected person
// nor the reading, and a new pairing has a different key and associated data.
function eventNonce(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{22}$/.test(value) && encode(decode(value)) === value
}

export async function activePair(link: AccountLink, signal?: AbortSignal) {
  const { pair } = await post(link, 'pair', {}, signal)
  check(token(pair))
  return pair
}

async function eventCipher(link: AccountLink, pair: string) {
  check(token(pair))
  return (await derive(decode(link.key), link.id, 'linx/' + pair)).cipher
}

export async function sendEvent(
  link: AccountLink,
  pair: string,
  nonce: string,
  event: unknown,
  signal?: AbortSignal
) {
  check(eventNonce(nonce))
  const plain = utf8.encode(JSON.stringify(event))
  check(plain.length <= 1024)
  // Pad both warnings and values to the same size, including the profile key.
  const data = new Uint8Array(1024).fill(32)
  data.set(plain)
  const packet = await seal(await eventCipher(link, pair), 'signal/' + pair + '/' + nonce, data)
  const ack = await post(link, 'signal', { pair, nonce, packet }, signal)
  check(ack.nonce === nonce)
}

async function openEvent(cipher: CryptoKey, pair: string, nonce: string, packet: unknown) {
  check(typeof packet === 'string' && packet.length <= 1500)
  const plain = await open(cipher, 'signal/' + pair + '/' + nonce, packet)
  check(plain.length === 1024)
  try {
    const event: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
    return { nonce, event }
  } catch {
    throw new AccountError('invalid')
  }
}

export async function watchEvent(link: AccountLink, pair: string, after: string, signal?: AbortSignal) {
  check(token(pair) && (after === '' || eventNonce(after)))
  const result = await post(link, 'watch', { pair, after, wait: true }, signal)
  if (Object.keys(result).length === 0) return null
  const { nonce, packet } = result
  check(eventNonce(nonce) && nonce !== after)
  return openEvent(await eventCipher(link, pair), pair, nonce, packet)
}

/** Returns the retained window in relay order. A bad payload must never
 * prevent a later alert from being delivered. The caller advances past a
 * null event without rendering it. Invalid cursors cannot be acknowledged. */
export async function watchRecent(
  link: AccountLink,
  pair: string,
  after: string,
  signal?: AbortSignal
): Promise<Array<{ nonce: string; event: unknown }>> {
  check(token(pair) && (after === '' || eventNonce(after)))
  const result = await post(link, 'watch', { pair, after, wait: true, recent: true }, signal)
  if (Object.keys(result).length === 0) return []
  // Older relays ignore recent and return the next single packet.
  const rows = result.events === undefined ? [result] : result.events
  check(Array.isArray(rows) && rows.length <= signalWindow)
  const seen = new Set([after])
  const envelopes = rows.map((row: unknown) => {
    check(row && typeof row === 'object' && !Array.isArray(row))
    const { nonce, packet } = row as Record<string, unknown>
    check(eventNonce(nonce) && !seen.has(nonce))
    seen.add(nonce)
    return { nonce, packet }
  })
  const cipher = await eventCipher(link, pair)
  checkAbort(signal)
  const events = await Promise.all(
    envelopes.map(async ({ nonce, packet }) => {
      try {
        return await openEvent(cipher, pair, nonce, packet)
      } catch (error) {
        if (error instanceof AccountError && error.code === 'invalid') return { nonce, event: null }
        throw error
      }
    })
  )
  checkAbort(signal)
  return events
}
