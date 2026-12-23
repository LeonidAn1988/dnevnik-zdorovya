/** Private point-to-point channel. The relay receives a revision and a sealed
 * snapshot, never the invitation code, its encryption key or a diary ID. */
export const MAX_SNAPSHOT_BYTES = 512 * 1024
const MAX_REPLY = Math.ceil((MAX_SNAPSHOT_BYTES + 16) / 3) * 4 + 512
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

interface Channel {
  v: 1
  endpoint: string
  id: string
  token: string
  key: string
  revision: number
}

export interface OnlineWriter extends Channel {
  role: 'writer'
  paired: boolean
  /** Estimated local time of the reader's last request, not a read receipt. */
  lastReadAt: number | null
}

export interface OnlineReader extends Channel {
  role: 'reader'
}

const errors = {
  setup: 'Сервер требует ключ владельца. Проверьте адрес и введите ключ из 32 знаков.',
  endpoint: 'Для связи укажите HTTPS-адрес сервера.',
  invite: 'Проверьте код и адрес сервера. Код действует пять минут и подходит для одного подключения.',
  revoked: 'Доступ к каналу закрыт. Подключите устройства заново.',
  network: 'Нет связи с сервером обмена.',
  limit: 'Превышено ограничение сервера обмена.',
  invalid: 'Не удалось проверить данные обмена.',
  conflict: 'Данные уже обновились. Нужна свежая версия.',
}

export class OnlineError extends Error {
  readonly code: keyof typeof errors

  constructor(code: keyof typeof errors) {
    super(errors[code])
    this.code = code
    this.name = 'OnlineError'
  }
}

export function normalizeOnlineEndpoint(value: string): string {
  try {
    const raw = value.trim()
    if (raw.length <= 512 && /^https?:\/\/[^\s\\?#@]+$/i.test(raw)) {
      const url = new URL(raw)
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      if (
        (url.protocol === 'https:' || local) &&
        !url.username &&
        !url.password &&
        /^\/(?:[A-Za-z0-9_~.-]+\/)*[A-Za-z0-9_~.-]*$/.test(url.pathname)
      ) {
        return url.origin + url.pathname.replace(/\/$/, '')
      }
    }
  } catch {
    /* Do not echo a URL that may contain credentials. */
  }
  throw new OnlineError('endpoint')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value) && encode(decode(value)) === value
}

/** Rebuild from a whitelisted set of fields. Secrets belong to this session,
 * not to diary settings, backups, history URLs or diagnostic output. */
export function parseOnlineSession(value: unknown): OnlineWriter | OnlineReader | null {
  if (
    !isRecord(value) ||
    value.v !== 1 ||
    typeof value.endpoint !== 'string' ||
    !isToken(value.id) ||
    !isToken(value.token) ||
    !isToken(value.key) ||
    !isCount(value.revision)
  )
    return null
  try {
    if (normalizeOnlineEndpoint(value.endpoint) !== value.endpoint) return null
  } catch {
    return null
  }
  const { endpoint, id, token, key, revision } = value
  const channel: Channel = { v: 1, endpoint, id, token, key, revision }
  if (value.role === 'reader') return { ...channel, role: 'reader' }
  if (
    value.role !== 'writer' ||
    typeof value.paired !== 'boolean' ||
    !(value.lastReadAt === null || (value.paired && isCount(value.lastReadAt)))
  )
    return null
  return { ...channel, role: 'writer', paired: value.paired, lastReadAt: value.lastReadAt }
}

function encode(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decode(text: string) {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const result = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) result[i] = raw.charCodeAt(i)
  return result
}

function randomToken() {
  return encode(crypto.getRandomValues(new Uint8Array(32)))
}

async function digest(text: string) {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))))
}

// 32 independent symbols from a 32-character alphabet, generated on the
// sending device. The relay can verify the invitation without seeing the
// separate encryption key. Derivation is scoped to the exact relay URL.
async function invitation(endpoint: string, value: string) {
  if (typeof value !== 'string' || value.length > 128) throw new OnlineError('invite')
  const code = value.replace(/[\s-]/g, '').toUpperCase()
  if (code.length !== 32 || [...code].some((c) => !CODE_CHARS.includes(c))) throw new OnlineError('invite')
  const input = await crypto.subtle.importKey('raw', encoder.encode(code), 'HKDF', false, ['deriveBits'])
  const salt = await crypto.subtle.digest('SHA-256', encoder.encode(endpoint))
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: encoder.encode('diary/online/v1'),
    },
    input,
    512
  )
  const invite = encode(new Uint8Array(bits, 0, 32))
  return { invite, id: await digest(invite), key: encode(new Uint8Array(bits, 32, 32)) }
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Обмен остановлен', 'AbortError')
}

async function parseReply(response: Response, max: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new OnlineError('invalid')
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      // Protocol JSON is ASCII, including the base64url ciphertext.
      if (value.byteLength + text.length > max) throw new OnlineError('limit')
      text += decoder.decode(value)
    }
    const json: unknown = JSON.parse(text)
    if (!isRecord(json)) throw new OnlineError('invalid')
    return json
  } catch (e) {
    await reader.cancel().catch(() => {})
    if (e instanceof OnlineError) throw e
    throw new OnlineError(e instanceof SyntaxError ? 'invalid' : 'network')
  }
}

type Verb = 'create' | 'join' | 'publish' | 'read' | 'revoke'

async function request(
  endpoint: string,
  verb: Verb,
  token: string,
  body: Record<string, unknown>,
  signal?: AbortSignal
) {
  checkAbort(signal)
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeout = setTimeout(abort, verb === 'read' ? 25_000 : 8_000)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const response = await fetch(endpoint + '/v1/' + verb, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    })
    if (response.status === 413 || response.status === 429) throw new OnlineError('limit')
    if (response.status === 403 && verb === 'create') throw new OnlineError('setup')
    if (response.status === 401) throw new OnlineError('invalid')
    if (response.status === 410) throw new OnlineError(verb === 'join' ? 'invite' : 'revoked')
    if (!response.ok) throw new OnlineError(response.status === 409 ? 'conflict' : 'network')
    if (!response.headers.get('content-type')?.startsWith('application/json')) throw new OnlineError('invalid')
    const result = await parseReply(response, verb === 'read' ? MAX_REPLY : 512)
    checkAbort(signal)
    return result
  } catch (e) {
    checkAbort(signal)
    if (e instanceof OnlineError) throw e
    throw new OnlineError('network')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

export async function createChannel(address: string, signal?: AbortSignal, setupKey = '') {
  const endpoint = normalizeOnlineEndpoint(address)
  const setup = setupKey.replace(/[\s-]/g, '').toLowerCase()
  if (setup && !/^[a-f0-9]{32}$/.test(setup)) throw new OnlineError('setup')
  if (!globalThis.crypto?.subtle) throw new OnlineError('invalid')
  const code = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => CODE_CHARS[byte % 32]).join('')
  const { id, key } = await invitation(endpoint, code)
  const token = randomToken()
  // Avoid offering an already expired code after a slow round-trip.
  const started = Date.now()
  const { ttl } = await request(endpoint, 'create', token, setup ? { id, setup } : { id }, signal)
  if (!isCount(ttl) || ttl === 0 || ttl > 300_000) throw new OnlineError('invalid')
  const writer: OnlineWriter = {
    v: 1,
    endpoint,
    id,
    key,
    token,
    role: 'writer',
    revision: 0,
    paired: false,
    lastReadAt: null,
  }
  return { writer, code: code.match(/.{4}/g)!.join('-'), expiresAt: started + ttl }
}

export async function joinChannel(address: string, code: string, signal?: AbortSignal): Promise<OnlineReader> {
  const endpoint = normalizeOnlineEndpoint(address)
  if (!globalThis.crypto?.subtle) throw new OnlineError('invalid')
  const { invite, id, key } = await invitation(endpoint, code)
  const token = randomToken()
  const { joined } = await request(endpoint, 'join', invite, { id, readerHash: await digest(token) }, signal)
  if (joined !== true) throw new OnlineError('invalid')
  return { v: 1, endpoint, id, key, token, role: 'reader', revision: 0 }
}

function metadata(id: string, revision: number) {
  return encoder.encode('diary/online/v1/' + id + '/' + revision)
}

/** Serialize writes on the caller. A stale write never replaces a newer
 * snapshot. On conflict, send only a fresh projection of the current data. */
export async function publishSnapshot(writer: OnlineWriter, text: string, signal?: AbortSignal): Promise<number> {
  if (parseOnlineSession(writer)?.role !== 'writer' || typeof text !== 'string') throw new OnlineError('invalid')
  checkAbort(signal)
  if (text.length > MAX_SNAPSHOT_BYTES) throw new OnlineError('limit')
  const bytes = encoder.encode(text)
  if (bytes.length > MAX_SNAPSHOT_BYTES) throw new OnlineError('limit')
  const { id, endpoint, token } = writer
  const revision = writer.revision + 1
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await crypto.subtle.importKey('raw', decode(writer.key), 'AES-GCM', false, ['encrypt'])
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: metadata(id, revision) },
    key,
    bytes
  )
  const result = await request(
    endpoint,
    'publish',
    token,
    {
      id,
      revision,
      iv: encode(iv),
      data: encode(new Uint8Array(encrypted)),
    },
    signal
  )
  if (!isCount(result.revision)) throw new OnlineError('invalid')
  if (result.conflict === true) {
    writer.revision = Math.max(writer.revision, result.revision)
    throw new OnlineError('conflict')
  }
  const { paired, age } = result
  if (result.revision !== revision || typeof paired !== 'boolean' || !(age === null || (paired && isCount(age)))) {
    throw new OnlineError('invalid')
  }
  if (revision < writer.revision) throw new OnlineError('conflict')
  writer.revision = revision
  writer.paired = paired
  writer.lastReadAt = age !== null ? Math.max(0, Date.now() - age) : null
  return revision
}

/** One bounded long poll. after=0 returns the most recent available snapshot
 * even after a page reload, without accepting a lower known revision. */
export async function readSnapshot(reader: OnlineReader, after: number, signal?: AbortSignal) {
  if (parseOnlineSession(reader)?.role !== 'reader' || !isCount(after)) throw new OnlineError('invalid')
  const { endpoint, id, token } = reader
  const result = await request(endpoint, 'read', token, { id, after }, signal)
  if (result.wait === true) return null
  const { revision, iv, data } = result
  if (
    !isCount(revision) ||
    revision <= after ||
    revision < reader.revision ||
    typeof iv !== 'string' ||
    !/^[\w-]{16}$/.test(iv) ||
    typeof data !== 'string' ||
    !/^[\w-]+$/.test(data)
  )
    throw new OnlineError('invalid')
  try {
    const key = await crypto.subtle.importKey('raw', decode(reader.key), 'AES-GCM', false, ['decrypt'])
    const bytes = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: decode(iv),
        additionalData: metadata(id, revision),
      },
      key,
      decode(data)
    )
    checkAbort(signal)
    if (revision < reader.revision || bytes.byteLength > MAX_SNAPSHOT_BYTES) throw new OnlineError('invalid')
    const text = decoder.decode(bytes)
    reader.revision = revision
    return { revision, text }
  } catch {
    checkAbort(signal)
    throw new OnlineError('invalid')
  }
}

export async function revokeChannel(writer: OnlineWriter, signal?: AbortSignal): Promise<void> {
  if (parseOnlineSession(writer)?.role !== 'writer') throw new OnlineError('invalid')
  try {
    const { revoked } = await request(writer.endpoint, 'revoke', writer.token, { id: writer.id }, signal)
    if (revoked !== true) throw new OnlineError('invalid')
  } catch (e) {
    // A missing channel is already gone, including after a lost response.
    if (!(e instanceof OnlineError) || e.code !== 'revoked') throw e
  }
}
