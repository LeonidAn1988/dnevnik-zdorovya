// Real LinX receiver and validator. Only the two account ports and browser
// primitives are replaced. Each case has a private clock, storage and event loop.
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    contents: `
      export * from './src/account/linxReceiver'
      export { linxEvent, LIVE_MS } from './src/account/linx'
    `,
    resolveDir: process.cwd(),
  },
  format: 'iife',
  globalName: 'linx',
  bundle: true,
  write: false,
  plugins: [
    {
      name: 'local-account',
      setup(b) {
        b.onResolve({ filter: /^(\.\.\/platform\/web\/account|\.\/transport)$/ }, (args) => ({
          path: args.path,
          namespace: 'fixture',
        }))
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: `
        export const liveAccount = (...args) => ports.liveAccount(...args)
        export const watchEvent = (...args) => ports.watchEvent(...args)
        export class AccountError extends Error { constructor(code) { super(code); this.code = code } }
        ports.error = code => new AccountError(code)
        export const sendEvent=()=>{ throw Error('unexpected write') }, validAccountLink=()=>true
      `,
        }))
      },
    },
  ],
})

const now = Date.UTC(2026, 8, 1, 16, 5)
const pref = {
  device: 'test-device',
  pair: 'P'.repeat(43),
  person: 'synthetic-person',
  since: now - 120000,
  notices: true,
}
const alert = { person: pref.person, postedAt: now, receivedAt: now, nonce: 'A'.repeat(22), alert: 'low' }
const point = { ...alert, alert: 'none', value: 3.2, unit: 'mmol/L' }
const packet = (event) => ({ event, nonce: event.nonce })
const flush = () => new Promise((resolve) => setImmediate(resolve))

function fixture() {
  const entries = new Map(),
    timers = new Map(),
    notices = [],
    updates = []
  let time = now,
    serial = 0
  const ports = { liveAccount: async () => ({}), watchEvent: () => new Promise(() => {}) }
  const storage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  }
  const record = (title, options) => {
    const item = {
      title,
      ...options,
      closed: false,
      close() {
        this.closed = true
      },
    }
    notices.push(item)
    return item
  }
  const sw = {
    showNotification: async (...args) => {
      record(...args)
    },
    getNotifications: async ({ tag }) => notices.filter((n) => n.tag === tag),
  }
  const env = {
    ports,
    AbortController,
    localStorage: storage,
    window: new EventTarget(),
    document: new EventTarget(),
    Date: { now: () => time },
    Notification: class {
      static permission = 'granted'
      constructor(...args) {
        if (env.fallback) throw Error('notification constructor unavailable')
        return record(...args)
      }
    },
    navigator: { serviceWorker: { getRegistration: async () => sw } },
    setTimeout(callback, ms) {
      timers.set(++serial, { at: time + ms, callback })
      return serial
    },
    clearTimeout(id) {
      timers.delete(id)
    },
  }
  const api = runInNewContext(outputFiles[0].text + '\nlinx', env)
  const save = (choice) => storage.setItem(api.LIVE_PREF, JSON.stringify(choice))
  save(pref)
  return {
    api,
    ports,
    sw,
    env,
    updates,
    notices,
    save,
    storage,
    start: () => api.receiveLinx(pref, (status, event) => updates.push({ status, event })),
    send: (event = alert, signal = new AbortController().signal) => api.desktopAlert(pref, event, signal),
    async advance(ms) {
      time += ms
      for (const [id, timer] of [...timers]) {
        if (timer.at > time || !timers.delete(id)) continue
        timer.callback()
      }
      await flush()
    },
  }
}

// Wake while the second account check is unresolved. A prematurely advanced
// cursor would ask for the next event and permanently skip this one.
for (const wake of ['online', 'visibilitychange', 'pageshow']) {
  const f = fixture()
  const check = Promise.withResolvers()
  let reads = 0
  const after = []
  f.ports.liveAccount = () => (++reads === 2 ? check.promise : {})
  f.ports.watchEvent = (_, __, cursor) => {
    after.push(cursor)
    return cursor ? new Promise(() => {}) : packet(alert)
  }
  const stop = f.start()
  await flush()
  assert.equal(reads, 2)
  const target = wake === 'visibilitychange' ? f.env.document : f.env.window
  target.dispatchEvent(new Event(wake))
  check.resolve({})
  await flush()
  await f.advance(0)
  assert.deepEqual(after, ['', '', alert.nonce], wake)
  assert.equal(f.updates.length, 1)
  assert.equal(f.updates[0].event.nonce, alert.nonce)
  assert.equal(f.notices.length, 1)
  stop()
  assert(f.notices[0].closed)
  target.dispatchEvent(new Event(wake))
  await flush()
  assert.equal(after.length, 3)
}

{
  const { api } = fixture()
  assert.equal(api.LIVE_MS, 180000)
  for (const field of ['postedAt', 'measuredAt']) {
    const sample = { ...point, [field]: now - api.LIVE_MS + 1 }
    assert(api.linxEvent(sample, now))
    assert.equal(api.linxEvent(sample, now + 1), null)
  }
  for (const data of [
    { ...alert, value: 3.2, unit: 'mmol/L' },
    { ...alert, alert: 'unknown' },
    { ...point, unit: 'mg/dL' },
    { ...point, measuredAt: now + 1 },
    { ...point, receivedAt: now + 5001 },
  ]) {
    assert.equal(api.linxEvent(data, now), null)
  }
}

// Receipt of a value, even a conspicuous one, never synthesizes an alert.
// Neither a previously displayed message nor another person's data leaks.
{
  const f = fixture()
  const events = [
    point,
    { ...alert, person: 'other' },
    { ...alert, postedAt: pref.since - 1 },
    { ...alert, postedAt: now - 180000 },
  ]
  const rows = events.map((event, i) => packet({ ...event, nonce: String(i).repeat(22) }))
  f.ports.watchEvent = () => rows.shift() ?? new Promise(() => {})
  const stop = f.start()
  await flush()
  for (const _ of events) await f.advance(0)
  assert.deepEqual(
    f.updates.map((u) => u.status),
    ['online', 'clock']
  )
  assert.equal(f.updates[0].event.value, point.value)
  assert.equal(f.notices.length, 0)
  stop()
}

for (const fallback of [false, true]) {
  const f = fixture()
  f.env.fallback = fallback
  const first = new AbortController()
  await f.send(alert, first.signal)
  await f.send()
  await f.send({ ...alert, nonce: 'B'.repeat(22), alert: 'high' })
  await f.send({ ...alert, nonce: 'C'.repeat(22), alert: 'signal' })
  await f.send()
  assert.equal(f.notices.length, 3, 'same timestamp, distinct warnings, duplicate ignored')
  for (const item of f.notices) {
    assert.equal(item.title, 'Дневник здоровья')
    assert.equal(item.body, 'Новое предупреждение с телефона. Проверьте LinX.')
    assert.doesNotMatch(JSON.stringify(item), /synthetic-person|test-device|3[.,]2|low|high|signal/)
  }
  first.abort()
  await flush()
  assert.deepEqual(
    f.notices.map((n) => n.closed),
    [true, false, false]
  )
  await f.advance(59999)
  assert(!f.notices[1].closed)
  await f.advance(1)
  assert(f.notices.every((n) => n.closed))
}

for (const blocked of ['late', 'future', 'denied', 'missing', 'muted', 'other', 'unpaired', 'storage']) {
  const f = fixture()
  if (blocked === 'denied') f.env.Notification.permission = 'denied'
  if (blocked === 'missing') delete f.env.Notification
  if (blocked === 'muted') f.save({ ...pref, notices: false })
  if (blocked === 'other') f.save({ ...pref, person: 'other' })
  if (blocked === 'unpaired') f.storage.removeItem(f.api.LIVE_PREF)
  if (blocked === 'storage')
    f.storage.getItem = () => {
      throw Error('disabled')
    }
  const postedAt = blocked === 'late' ? now - 60000 : blocked === 'future' ? now + 1 : now
  await f.send({ ...alert, postedAt })
  assert.equal(f.notices.length, 0, blocked)
}

// An asynchronous SW lookup must not outlive the session or its time budget.
for (const blocked of ['abort', 'late', 'revoked', 'muted']) {
  const f = fixture()
  const ready = Promise.withResolvers()
  f.env.fallback = true
  f.env.navigator.serviceWorker.getRegistration = () => ready.promise
  const session = new AbortController()
  const pending = f.send(alert, session.signal)
  await flush()
  if (blocked === 'abort') session.abort()
  if (blocked === 'late') await f.advance(60000)
  if (blocked === 'revoked') f.env.Notification.permission = 'denied'
  if (blocked === 'muted') f.save({ ...pref, notices: false })
  ready.resolve(f.sw)
  await pending
  assert.equal(f.notices.length, 0, blocked)
}

for (const failure of ['unregistered', 'rejected']) {
  const f = fixture()
  f.env.fallback = true
  if (failure === 'unregistered') delete f.env.navigator.serviceWorker
  else
    f.sw.showNotification = async () => {
      throw Error('blocked')
    }
  f.ports.watchEvent = (_, __, cursor) => cursor ? new Promise(() => {}) : packet(alert)
  const stop = f.start()
  await flush()
  assert.deepEqual(
    f.updates.map((u) => u.status),
    ['online', 'notice']
  )
  assert.equal(f.notices.length, 0)
  f.env.fallback = false
  await f.send()
  assert.equal(f.notices.length, 1, 'failed display must not consume the deduplication claim')
  stop()
}

for (const code of ['network', 'invalid', 'revoked', 'conflict']) {
  const f = fixture()
  let calls = 0
  f.ports.watchEvent = () => {
    if (++calls === 1) throw f.ports.error(code)
    return calls === 2 ? packet(alert) : new Promise(() => {})
  }
  const stop = f.start()
  await flush()
  await f.advance(1000)
  if (code === 'revoked' || code === 'conflict') {
    assert.equal(f.api.preference(), undefined)
    assert.deepEqual(
      f.updates.map((u) => u.status),
      ['ended']
    )
    assert.equal(f.notices.length, 0)
  } else {
    assert(f.api.matches(pref))
    assert.deepEqual(
      f.updates.map((u) => u.status),
      [code === 'invalid' ? 'invalid' : 'offline', 'online']
    )
    assert.equal(f.notices.length, 1)
  }
  stop()
}
console.log(
  'LinX receiver OK · interrupted cursor, time limits, explicit alerts, privacy, permissions, SW fallback and retry'
)
