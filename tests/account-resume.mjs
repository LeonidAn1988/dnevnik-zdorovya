// A foreground WebView can miss every background message, including when
// Android destroys the job just after an IndexedDB commit. No relay or APK.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { build } from 'esbuild'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: [
      "export { AccountController } from './src/account/controller'",
      "export * from './src/platform/web/account'",
      "export { useIndexedDbFactory, webStorage } from './src/platform/web/storage'",
      "export { DEFAULT_SETTINGS } from './src/db/store'",
    ].join('\n'),
  },
  write: false,
  format: 'esm',
  bundle: true,
})

globalThis.IDBKeyRange = IDBKeyRange
globalThis.BroadcastChannel = undefined
globalThis.document = Object.assign(new EventTarget(), { hidden: false })
async function load(name) {
  // diaryWrites binds its event target at import. Separate windows must not
  // see each other's local edit event just because they share this process.
  globalThis.window = new EventTarget()
  const code = bundle.outputFiles[0].text + '\n//# sourceURL=' + name + '.mjs'
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}
const job = await load('background')
const app = await load('activity')
const token = (n) => Buffer.alloc(32, n).toString('base64url')
const link = {
  endpoint: 'https://relay.invalid',
  id: token(1),
  device: token(2),
  owner: true,
  token: token(3),
  key: token(4),
}
const box = { id: 'm', name: 'Пробный', left: 10, dose: '1', expires: null, leftAt: 1, stockUpdatedAt: 1 }

async function until(test, message) {
  const end = Date.now() + 3000
  while (!test()) {
    assert.ok(Date.now() < end, message)
    await sleep(10)
  }
}

// A channel may be available even when the job dies before sending.
class SilentChannel {
  constructor() {
    SilentChannel.last = this
  }
  postMessage() {}
  close() {}
}

async function resume(event, change, hasChannel = false, deliveredState = false) {
  globalThis.BroadcastChannel = hasChannel ? SilentChannel : undefined
  const db = new IDBFactory()
  for (const context of [app, job]) context.useIndexedDbFactory(db)
  await app.webStorage.saveSettings({
    ...app.DEFAULT_SETTINGS,
    people: [{ id: 'p', name: 'Тест' }],
    activePerson: 'p',
  })
  const { data: base } = await app.captureAccount()
  assert(await app.updateAccount(null, { link, revision: 1, base, syncedAt: 1 }))
  if (change === 'inflight') await app.webStorage.putMedicine(box, false)

  let status
  let releaseRead
  let offline = change === 'retry'
  let polls = 0
  let reads = 0
  const unexpected = []
  globalThis.fetch = async (url, init) => {
    if (document.hidden || url !== link.endpoint + '/v2/read') {
      unexpected.push(url)
      throw new Error('Unexpected request')
    }
    const { revision, wait } = JSON.parse(init.body)
    if (offline) throw new TypeError('Offline')
    if (wait) {
      polls++
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true })
      })
    }
    reads++
    // The local background commit has already advanced the revision. The
    // foreground receives no remote data, so exchange.changed will be false.
    const response = Response.json({ revision, peer: true })
    if (change === 'inflight') {
      return new Promise((resolve) => {
        releaseRead = () => resolve(response)
      })
    }
    return response
  }
  const shown = []
  const controller = new app.AccountController(
    (next) => {
      status = next
    },
    async () => {
      shown.push((await app.webStorage.allMedicines()).map((item) => item.id))
    }
  )
  const close = controller.start()
  const channel = deliveredState ? 'state only' : hasChannel ? 'missed message' : 'no channel'
  const scenario = event + ' / ' + change + ' / ' + channel
  try {
    await until(() => (offline ? status?.offline : releaseRead || polls === 1), 'Initial foreground request')
    document.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await sleep(0)
    if (change === 'inflight') {
      // The reply races the transition to background. Completing a previously
      // started read must not start /missing, /put and /commit while hidden.
      releaseRead()
      await until(() => !status.syncing, 'Pending read did not settle')
      assert.deepEqual(unexpected, [], 'Late response started a hidden upload')
      assert.equal((await app.storedAccount()).revision, 1)
      offline = true
      document.hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      await until(() => status.offline, 'The paused exchange did not resume')
      assert.deepEqual(
        (await app.webStorage.allMedicines()).map((item) => item.id),
        ['m']
      )
      return
    }
    if (change === 'retry') {
      // The first retry was scheduled before the Activity was hidden.
      // The foreground controller must leave background work to Android.
      await sleep(1750)
      window.dispatchEvent(new Event('online'))
      await sleep(100)
      await app.webStorage.putMedicine(box, false)
      await sleep(250)
      SilentChannel.last.onmessage({ data: 'state' })
      await sleep(200)
      assert.deepEqual(unexpected, [], 'Hidden retry, online, write or broadcast started a request')
      return
    }
    const before = shown.length
    if (change === 'local') {
      // Another JS writer can edit the diary without advancing the server
      // revision, e.g. while the device is offline.
      await job.webStorage.putMedicine(box, false)
    } else {
      const current = await job.captureAccount()
      const updated = { ...current.data, medicines: [box] }
      const next = { link, revision: 2, base: updated, syncedAt: 2 }
      assert(await job.commitAccount(current, next, updated))
      if (change === 'disconnected') assert(await job.updateAccount(next, null))
    }
    if (deliveredState) {
      // The first job was interrupted just before posting 'apply'. The next
      // one detected revocation and posted 'state' while the UI was hidden.
      SilentChannel.last.onmessage({ data: 'state' })
      await sleep(220)
    }
    assert.equal(shown.length, before, 'Background change unexpectedly reached React')
    offline = change === 'offline' || change === 'local'
    document.hidden = false
    const target = event === 'focus' ? window : document
    target.dispatchEvent(new Event(event))
    await until(
      () => (change === 'disconnected' ? !status.connected : offline ? status.offline : polls === 2),
      scenario
    )
    await until(() => shown.length > before, scenario + ' did not refresh the diary')
    assert.deepEqual(shown.at(-1), ['m'], scenario)
    assert.deepEqual(unexpected, [], scenario)
    if (change === 'disconnected') {
      assert.equal(reads, 1, 'Disconnected account must stay offline')
      assert.equal(status.revision, undefined)
      assert.equal(status.endpoint, undefined)
      assert.equal(status.backgroundDevice, undefined)
    } else {
      assert.equal(status.revision, change === 'local' ? 1 : 2)
    }
  } finally {
    close()
    document.hidden = false
  }
  console.log('PASS: resume, ' + scenario)
}

for (const event of ['visibilitychange', 'focus']) {
  for (const change of ['online', 'offline', 'disconnected', 'local']) await resume(event, change)
  for (const change of ['online', 'offline', 'disconnected']) await resume(event, change, true)
  await resume(event, 'disconnected', true, true)
}
await resume('hidden', 'retry', true)
console.log('PASS: no foreground requests on hidden retry, online, write or broadcast')
await resume('hidden', 'inflight', true)
console.log('PASS: late read response cannot start a hidden upload')
