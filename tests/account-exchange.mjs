/** Two isolated module instances, two IndexedDBs, production exchange / HTTP
 * and SQLite in RAM. No access to configured endpoints or real diaries. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes, createHash } from 'node:crypto'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { build } from 'esbuild'
import { createRelay } from '../tools/online-relay/server.mjs'

globalThis.IDBKeyRange = IDBKeyRange
const built = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: [
      "export * from './src/account/sync'",
      "export * from './src/account/transport'",
      "export * from './src/platform/web/account'",
      "export * from './src/platform/web/storage'",
      "export {DEFAULT_SETTINGS} from './src/db/store'",
      "export {markTakenAt,undoTaken,setLeft} from './src/logic/medicines'",
      "export {dosings} from './src/logic/regimen'",
    ].join('\n'),
  },
  write: false,
  format: 'esm',
  bundle: true,
  platform: 'node',
})
const device = async (name) => {
  const bundle = built.outputFiles[0].text + '\n//# sourceURL=' + name + '.mjs'
  const api = await import('data:text/javascript;base64,' + Buffer.from(bundle).toString('base64'))
  api.useIndexedDbFactory(new IDBFactory())
  const db = api.webStorage
  const data = async () => (await api.captureAccount()).data
  const sync = async (pending, choices = {}) => {
    const state = await api.storedAccount()
    const decision = pending && { review: pending.review, choices }
    return api.exchange(state, new AbortController().signal, undefined, pending, decision)
  }
  async function done(pending, choices) {
    const result = await sync(pending, choices)
    assert.equal(result.kind, 'done')
    return result.state.revision
  }
  async function review(pending, choices) {
    const result = await sync(pending, choices)
    assert.equal(result.kind, 'review')
    return result.pending
  }
  const link = async (link) =>
    assert(await api.updateAccount(null, { link, revision: 0, base: null, pendingJoin: !link.owner }))
  const mark = async (stamp, now) => {
    const { medicines, regimens } = await data()
    const expected = regimens[0],
      medicine = medicines[0]
    const change = api.markTakenAt(medicine, expected, api.dosings(medicines, regimens), stamp, now)
    await db.putIntake(change.regimen, change.box, { expected, medicine })
  }
  return { api, db, sync, done, review, link, data, mark }
}
const [phone, desktop] = await Promise.all([device('phone'), device('desktop')])
const setup = randomBytes(16).toString('hex')
const relay = createRelay({
  accountDb: ':memory:',
  setupHash: createHash('sha256').update(setup).digest('base64url'),
})
const day = new Date(2026, 9, 15).getTime(),
  hour = 3600000,
  morning = day + 8 * hour
const person = 'profile-A'
const box = { id: 'box', name: 'Тест', dose: '2', left: 10, expires: null, leftAt: day, stockUpdatedAt: day }
const rx = {
  id: 'course',
  person,
  medicineId: box.id,
  times: ['08:00', '20:00'],
  perTime: 1,
  since: day,
  scheduleUpdatedAt: day,
}
const reading = {
  id: 'bp',
  kind: 'bp',
  person,
  ts: morning,
  user: 0,
  sys: 110,
  dia: 70,
  bpm: 60,
  ihb: false,
  mov: false,
  source: 'manual',
}
const compare = async () =>
  assert.equal(phone.api.encodeAccount(await phone.data()), desktop.api.encodeAccount(await desktop.data()))

try {
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const url = 'http://127.0.0.1:' + relay.address().port
  await phone.db.saveSettings({
    ...phone.api.DEFAULT_SETTINGS,
    people: [{ id: person, name: 'Тест' }],
    activePerson: person,
  })
  await desktop.db.saveSettings({
    ...desktop.api.DEFAULT_SETTINGS,
    people: [{ id: 'local', name: 'Я' }],
    activePerson: 'local',
  })
  await phone.db.putMedicine(box, false)
  await phone.db.putRegimen(rx, false)
  const owner = await phone.api.createAccount(url, setup)
  await phone.link(owner)
  assert.equal(await phone.done(), 1)
  await desktop.link(await desktop.api.joinAccount(url, await phone.api.inviteDevice(owner)))
  const initial = await desktop.review()
  assert(initial.review.blank)
  assert.equal((await desktop.data()).medicines.length, 0)
  await phone.db.putMeasurements([reading], false)
  assert.equal(await phone.done(), 2)
  const refreshed = await desktop.review(initial)
  assert.equal(refreshed.review.there.readings, 1)
  assert.equal(await desktop.done(refreshed), 2)
  await compare()

  await Promise.all([phone.mark(morning, morning + 1), desktop.mark(morning, morning + 2)])
  await phone.done()
  await desktop.done()
  await phone.done()
  await compare()
  const after = await phone.data()
  assert.equal(after.medicines[0].left, 9)
  assert.deepEqual(after.regimens[0].taken, [morning])

  await desktop.db.putRegimen(desktop.api.undoTaken(after.regimens[0], morning, morning + 5), false)
  await phone.db.putMedicine({ ...after.medicines[0], note: 'Правка' })
  await desktop.done()
  await phone.done()
  const revision = await desktop.done()
  await compare()
  assert.equal(await phone.done(), revision)
  const undone = await desktop.data()
  assert.deepEqual(undone.regimens[0].untaken, [morning])
  assert.equal(undone.medicines[0].note, 'Правка')
  assert.equal(undone.medicines[0].left, 9)

  await phone.db.putMedicine(phone.api.setLeft(undone.medicines[0], 5, morning + 10))
  await desktop.db.putMedicine(desktop.api.setLeft(undone.medicines[0], 7, morning + 15))
  await phone.done()
  const issue = await desktop.review()
  assert.equal(issue.review.conflicts.length, 1)
  const choices = { [issue.review.conflicts[0].key]: 'remote' }
  await desktop.db.putMeasurements([{ ...reading, id: 'later', ts: morning + 1800 }], false)
  const fresh = await desktop.review(issue, choices)
  assert.equal((await desktop.data()).medicines[0].left, 7)
  const finalRevision = await desktop.done(fresh, choices)
  assert.equal(await phone.done(), finalRevision)
  assert.equal((await phone.data()).measurements.length, 2)
  assert.equal((await desktop.data()).medicines[0].left, 5)
  await compare()
  await phone.db.deleteMeasurement('bp', reading)
  await phone.done()
  await desktop.done()
  await compare()
  assert.deepEqual(
    (await desktop.data()).measurements.map((item) => item.id),
    ['later']
  )
  // Capture and commit straddle network I/O. Force another local edit after
  // the peer's reply arrived, before the receiver reads its body.
  await desktop.db.putLab({ id: 'lab', owner: person, name: 'Тест', results: [{ id: 'result', day, values: [2] }] })
  const blob = new Blob([new Uint8Array([0, 100, 255])], { type: 'image/jpeg' })
  await desktop.db.putLabPhoto({
    id: 'photo',
    labId: 'lab',
    resultId: 'result',
    bytes: 3,
    width: 10,
    height: 10,
    day,
    blob,
  })
  await desktop.db.importCgmHistory(person, {
    sensor: 'fixture',
    source: 'juggluco-tsv',
    format: 1,
    unit: 'mg/dL',
    samples: [{ minute: 5, measuredAt: morning, value: 100, offsetMinutes: 0, rate: null, trend: 'Flat' }],
  })
  await desktop.done()
  const request = globalThis.fetch
  try {
    globalThis.fetch = async (target, options) => {
      const response = await request(target, options)
      if (target.endsWith('/v2/read')) {
        await phone.db.putMeasurements([{ ...reading, id: 'during-http', ts: morning + 2700 }], false)
      }
      return response
    }
    assert.equal((await phone.sync()).kind, 'retry')
  } finally {
    globalThis.fetch = request
  }
  assert.equal((await phone.data()).measurements.length, 2)
  await phone.done()
  const newest = await desktop.done()
  await compare()
  const complete = await phone.data()
  assert.equal(complete.photos[0].data, 'AGT/')
  assert.equal(complete.cgmSamples[0].value, 100)
  assert.equal(await phone.done(), newest)
  // The key stays on the computer even if only the phone has records.
  const blankOwner = await device('new computer')
  const filled = await device('existing phone')
  await blankOwner.db.saveSettings({
    ...blankOwner.api.DEFAULT_SETTINGS,
    people: [{ id: 'pc', name: 'Я' }],
    activePerson: 'pc',
  })
  await filled.db.saveSettings({
    ...filled.api.DEFAULT_SETTINGS,
    people: [{ id: person, name: 'Тест' }],
    activePerson: person,
  })
  await filled.db.putMeasurements([reading], false)
  const second = await blankOwner.api.createAccount(url, setup)
  await blankOwner.link(second)
  await blankOwner.done()
  await filled.link(await filled.api.joinAccount(url, await blankOwner.api.inviteDevice(second)))
  const check = await filled.review()
  assert(check.review.accountBlank)
  await filled.done(check)
  await blankOwner.done()
  assert.deepEqual(
    (await blankOwner.data()).people.map((p) => p.id),
    [person]
  )
  assert.equal((await blankOwner.data()).measurements.length, 1)
  await filled.done()
  assert.equal(filled.api.encodeAccount(await filled.data()), blankOwner.api.encodeAccount(await blankOwner.data()))
  await blankOwner.api.leaveAccount(second)
  console.log(
    'account-exchange OK · two IndexedDB stores, encrypted loopback, stale review, marks, undo, recount, deletion, edit during HTTP, labs, photos, CGM'
  )
} finally {
  if (relay.listening) {
    relay.closeAllConnections()
    relay.close()
    await once(relay, 'close')
  }
}
