/** Two isolated in-memory devices. No live accounts or medical records. */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'

globalThis.IDBKeyRange = IDBKeyRange
const compiled = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './src/platform/web/account'
    export * from './src/platform/web/storage'
    export { unused } from './src/account/types'
    export { DEFAULT_SETTINGS } from './src/db/store'
  `,
  },
  format: 'esm',
  bundle: true,
  platform: 'node',
  write: false,
})
const bundle = compiled.outputFiles[0].text + '\n//# sourceURL=account-test-bundle.mjs'
const {
  webStorage: db,
  openDb,
  useIndexedDbFactory,
  DEFAULT_SETTINGS: defaults,
  captureAccount,
  commitAccount,
  storedAccount,
  updateAccount,
  onDiaryWrite,
  validateAccountData,
  validateAccountTransition,
  unused,
  accountEnabled,
  enableFamilyDisk,
  autoPaused,
  resumeAuto,
  AccountOwnershipError,
} = await import('data:text/javascript;base64,' + Buffer.from(bundle).toString('base64'))

const phone = new IDBFactory(),
  desktop = new IDBFactory()
const link = {
  id: 'TEST',
  device: 'phone',
  endpoint: 'https://example.test',
  token: 'test-secret',
  key: 'test-key',
  owner: true,
}
const initial = { link, revision: 0, base: null }
const active = 'userA'
const med = { id: 'box', name: 'Тест', dose: '1', left: 9, expires: null, updatedAt: 1 }
const course = {
  id: 'daily',
  person: active,
  medicineId: med.id,
  times: ['07:00'],
  taken: [100],
  intakeState: { 100: { at: 101, taken: true } },
  updatedAt: 2,
}
const bp = {
  id: 'old',
  kind: 'bp',
  ts: 1,
  user: 2,
  sys: 112,
  dia: 78,
  bpm: 73,
  ihb: false,
  mov: false,
  source: 'device',
}
const photo = { id: 'page', labId: 'lab', resultId: 'result', day: 1, width: 3, height: 2, bytes: 4 }
const bytes = new Uint8Array([0, 128, 254, 255])
const blob = new Blob([bytes], { type: 'image/jpeg' })
const diary = {
  ...defaults,
  people: [
    { id: active, name: 'Тестовый', deviceUser: 2 },
    { id: 'other', name: 'Второй', deviceUser: 1 },
  ],
  activePerson: active,
  pairingKey: 'phone-only',
  theme: 'dark',
  remindersOn: true,
  reminderPeople: [active],
  mergedPeople: { oldProfile: active },
  pharmacies: ['Одна'],
  glucoseTimers: [{ id: 'timer', person: active, startedAt: 2, dueAt: 3 }],
  notificationHistory: [{ id: 'notice', at: 1, person: active, title: 'Тест', body: 'Текст', kind: 'timer' }],
}
useIndexedDbFactory(phone)
let wakes = 0
const disconnect = onDiaryWrite(() => {
  wakes++
})
await db.saveSettings(diary)
await db.putMeasurements([bp], false)
await db.putMedicine(med, false)
await db.putRegimen(course, false)
await db.putLab({ id: 'lab', owner: active, name: 'Анализ', results: [{ id: 'result', day: 1, values: [9] }] })
await db.putLabPhoto({ ...photo, blob })
await db.importCgmHistory(active, {
  sensor: 'fixture',
  source: 'juggluco-tsv',
  format: 1,
  unit: 'mg/dL',
  samples: [{ minute: 5, measuredAt: 1740000000000, offsetMinutes: 180, value: 100, rate: null, trend: 'Flat' }],
})
assert.equal(wakes, 7, 'one event per committed diary write')
assert.equal(await storedAccount(), null)
assert(await updateAccount(null, initial))
assert(!(await updateAccount(null, { ...initial, revision: 100 })))
await assert.rejects(db.clearMeasurements(), /отключите/)
const first = await captureAccount()
assert.deepEqual(first.state, initial)
const data = first.data
assert.deepEqual(data.measurements, [{ ...bp, person: active }])
assert.equal(data.photos[0].data, Buffer.from(bytes).toString('base64'))
assert.equal(data.cgmSamples[0].person, active)
assert.equal(data.cgmSamples[0].value, 100)
assert.deepEqual(data.regimens[0].intakeState, course.intakeState)
assert.deepEqual(data.settings.glucoseTimers, diary.glucoseTimers)
assert.deepEqual(data.settings.notificationHistory, diary.notificationHistory)
assert(
  !/phone-only|deviceUser|pairingKey|reminderPeople|remindersOn|theme|test-secret|test-key/.test(
    JSON.stringify(data)
  )
)
const synced = { link, revision: 1, base: data }
assert(await commitAccount(first, synced))
assert(!(await commitAccount(first, null)))
assert.equal(wakes, 7, 'reads, aborted transactions and sync writes stay silent')
disconnect()

useIndexedDbFactory(desktop)
await db.saveSettings({
  ...defaults,
  theme: 'light',
  pairingKey: 'desktop-only',
  people: [{ id: 'placeholder', name: 'Я', deviceUser: 1 }],
  activePerson: 'placeholder',
  remindersOn: false,
  measureRemindOn: true,
  onboarded: true,
  trackGlucose: true,
  startTab: 'glucose',
  sections: { glucose: true, overview: false, bp: false, cabinet: false, intake: false },
})
const join = { ...initial, link: { ...link, owner: false, device: 'desktop' }, pendingJoin: true }
assert(await updateAccount(null, join))
const empty = await captureAccount()
assert(unused(empty.data), 'onboarding alone leaves a blank second device')
for (const preference of [
  { intakeSlots: [{ id: 'meal', title: 'Утро', time: '06:00' }] },
  { intakeTimes: { ...defaults.intakeTimes, morning: '06:00' } },
  { measurePlan: { times: ['06:00'], days: 7, from: 100 } },
  { targetDia: 90 },
  { glucosePostMealMax: 9 },
  { glucoseLow: 4.5 },
  { supplyWarningDays: 11 },
]) {
  const customized = { ...empty.data, settings: { ...empty.data.settings, ...preference } }
  assert(!unused(customized), 'preserve customized settings even before the first measurement')
  assert.throws(() => validateAccountTransition(customized, data, true), /пропали/)
}
const joined = { ...synced, link: join.link }
assert(await commitAccount(empty, joined, JSON.parse(JSON.stringify(data))))
const copied = await captureAccount()
assert.deepEqual(copied.data, data)
assert.deepEqual(copied.state, joined)
const desktopPrefs = await db.loadSettings()
assert.equal(desktopPrefs.activePerson, active)
assert.equal(desktopPrefs.startTab, 'overview')
assert(desktopPrefs.sections.overview && !desktopPrefs.sections.glucose)
assert.equal(desktopPrefs.theme, 'light')
assert.equal(desktopPrefs.pairingKey, 'desktop-only')
assert(!desktopPrefs.remindersOn && desktopPrefs.measureRemindOn)
assert.deepEqual(desktopPrefs.reminderPeople, [])
assert(!desktopPrefs.people.some((p) => p.deviceUser))
assert.deepEqual((await db.allMeasurements())[0].person, active)
assert.equal(await db.countCgmSamples(active), 1)
assert.deepEqual(new Uint8Array(await (await db.labPhotos('lab'))[0].blob.arrayBuffer()), bytes)
assert(!JSON.stringify(desktopPrefs).includes(link.token))
assert.equal(wakes, 7, 'unsubscribed observer')

const edit = structuredClone(data)
edit.regimens[0].taken.push(200)
edit.regimens[0].intakeState[200] = { taken: true, at: 201 }
edit.medicines[0].left--
edit.people[0].name = 'Новая подпись'
const next = { ...joined, revision: 2, base: edit }
const write = IDBObjectStore.prototype.put
IDBObjectStore.prototype.put = function (...args) {
  if (this.name === 'regimens') throw new Error('injected')
  return write.apply(this, args)
}
try {
  await assert.rejects(commitAccount(copied, next, edit), /injected/)
} finally {
  IDBObjectStore.prototype.put = write
}
assert.deepEqual(await captureAccount(), copied, 'a late storage failure rolls back stock and revision together')
const contenders = await Promise.all([commitAccount(copied, next, edit), commitAccount(copied, next, edit)])
assert.deepEqual(contenders.sort(), [false, true])
assert.deepEqual((await captureAccount()).data, edit)

// Same byte count AND timestamp, different picture. A stale response must fail.
const before = await captureAccount()
const [currentPhoto] = await db.labPhotos('lab')
const raw = await openDb()
await new Promise((resolve, reject) => {
  const tx = raw.transaction('labPhotos', 'readwrite')
  tx.objectStore('labPhotos').put({ ...currentPhoto, blob: new Blob(['abcd'], { type: 'image/jpeg' }) })
  tx.oncomplete = resolve
  tx.onabort = () => reject(tx.error)
})
assert(!(await commitAccount(before, null, edit)))
assert.deepEqual(await storedAccount(), next)
assert.equal((await captureAccount()).data.photos[0].data, btoa('abcd'))

useIndexedDbFactory(phone)
const original = await captureAccount()
await db.saveSettings({ ...diary, theme: 'light', reminderPeople: ['other'] })
assert(
  await commitAccount(original, { ...next, link }, edit),
  'device-only changes survive a concurrent account apply'
)
const local = await db.loadSettings()
assert.equal(local.theme, 'light')
assert.deepEqual(local.reminderPeople, ['other'])
assert.equal(local.people[0].deviceUser, 2)
assert.equal(local.people[1].deviceUser, 1)
assert.equal(local.pairingKey, 'phone-only')
assert.equal((await db.allMeasurements())[0].person, active)
const prior = await captureAccount()
await db.putMedicine({ ...edit.medicines[0], left: 17 }, false)
assert(!(await commitAccount(prior, null, edit)), 'same updatedAt but newer local stock')
assert.equal((await db.allMedicines())[0].left, 17)
assert.deepEqual(await storedAccount(), prior.state)

for (const mutate of [
  (d) => {
    d.settings.pairingKey = 'do-not-accept'
  },
  (d) => {
    d.people[0].deviceUser = 2
  },
  (d) => {
    delete d.measurements[0].person
  },
  (d) => {
    d.regimens[0].medicineId = 'absent'
  },
  (d) => {
    d.regimens[0].person = 'unknown'
  },
  (d) => {
    d.medicines.push(med)
  },
  (d) => {
    d.deletedProfiles.push(active)
  },
  (d) => {
    d.tombstones.push({ id: med.id, kind: 'medicine', at: 10 })
  },
  (d) => {
    d.photos[0].mime = 'image/svg+xml'
  },
  (d) => {
    d.photos[0].data = 'broken'
  },
  (d) => {
    d.photos[0].labId = 'missing'
  },
  (d) => {
    d.cgmSamples[0].person = 'other'
  },
  (d) => {
    d.cgmSamples.push(d.cgmSamples[0])
  },
  (d) => {
    d.cgmSamples[0].value = Infinity
  },
  (d) => {
    d.settings.glucoseTimers[0].person = 'absent'
  },
  (d) => {
    d.settings.mergedPeople = JSON.parse('{"__proto__":"userA"}')
  },
]) {
  const malformed = structuredClone(data)
  mutate(malformed)
  assert.throws(() => validateAccountData(malformed), /повреждённые/)
}
const saved = await captureAccount()
const removed = { ...saved.data, medicines: [], regimens: [] }
await assert.rejects(commitAccount(saved, null, removed), /пропали/)
assert.deepEqual(await captureAccount(), saved)
removed.tombstones = [
  { kind: 'regimen', id: course.id, at: 40 },
  { kind: 'medicine', id: med.id, at: 40 },
]
assert(await commitAccount(saved, { ...synced, revision: 3, base: removed }, removed))
assert.throws(() => validateAccountTransition(removed, saved.data), /пропали/)
await db.putMedicine(med)
assert.equal((await db.allMedicines()).length, 0)
assert(await updateAccount(await storedAccount(), null))
await db.clearMeasurements()
assert.equal((await db.allMeasurements()).length, 0)

const noOwner = new IDBFactory()
useIndexedDbFactory(noOwner)
await db.saveSettings({ ...diary, people: diary.people.map(({ id, name }) => ({ id, name })) })
await db.putMeasurements([bp])
await assert.rejects(
  captureAccount(),
  (error) => error instanceof AccountOwnershipError && /кнопка 2/.test(error.message)
)
await db.saveSettings(diary)
assert(await updateAccount(null, initial))
await db.saveSettings({
  ...diary,
  people: [
    { id: active, name: 'Тестовый' },
    { id: 'other', name: '', deviceUser: 2 },
  ],
})
assert.equal(
  (await db.allMeasurements())[0].person,
  active,
  'changing button does not transfer a prior owner’s history'
)
assert.equal((await captureAccount()).data.measurements[0].person, active)

// The Omron downloads both slots at once. If a button has no owner the
// entire new batch must remain retryable after the user fixes the binding.
const allowedPoint = { ...bp, id: 'allowed' }
const unknownPoint = { ...bp, user: 1, id: 'unknown' }
await assert.rejects(db.addNewMeasurements([allowedPoint, unknownPoint]), /кнопка 1.*повторите/)
assert.equal((await db.allMeasurements()).length, 1)
await assert.rejects(db.addNewMeasurements([{ ...allowedPoint, person: active }]), /кнопка 2/)
assert.equal((await db.addNewMeasurements([allowedPoint]))[0].person, 'other')
assert.deepEqual(await db.addNewMeasurements([{ ...unknownPoint, id: 'allowed' }]), [])
await db.putTombstones([{ id: 'deleted-from-device', at: 20, kind: 'measurement' }])
assert.deepEqual(await db.addNewMeasurements([{ ...unknownPoint, id: 'deleted-from-device' }]), [])
const glucose = { id: 'glucose', kind: 'glucose', ts: 1, user: 1, mmol: 6, context: 'fasting', source: 'device' }
await assert.rejects(db.addNewMeasurements([glucose]), /Выберите профиль/)
assert.equal((await db.addNewMeasurements([{ ...glucose, person: active }]))[0].person, active)

// Existing Disk and auto-backup destinations must stay paused after unlink.
// Manual local backup uses the individual getters, not the family export.
useIndexedDbFactory(new IDBFactory())
await db.saveSettings(diary)
const family = { medicines: [med], measurements: [], regimens: [], labs: [], tombstones: [] }
assert(!(await autoPaused('family')) && !(await autoPaused('backup')) && !(await accountEnabled()))
let token = ''
await enableFamilyDisk(() => {
  token = 'original-test-key'
})
assert.equal((await db.readDiary(diary)).medicines.length, 0)
assert(await updateAccount(null, join))
assert((await accountEnabled()) && (await autoPaused('family')) && (await autoPaused('backup')))
await assert.rejects(
  enableFamilyDisk(() => {
    token = 'replacement'
  }),
  /отключите/
)
assert.equal(token, 'original-test-key')
await assert.rejects(resumeAuto('family'), /отключите/)
await assert.rejects(resumeAuto('backup'), /отключите/)
await assert.rejects(db.mergeFamily(family, diary), /приостановлен/)
await assert.rejects(db.readDiary(diary), /приостановлен/)
assert.deepEqual(await db.allMedicines(), [])
await db.putMeasurements([bp], false)
assert.deepEqual(await db.allMeasurements(), [bp])
assert(await updateAccount(join, null))
assert(!(await accountEnabled()) && (await autoPaused('family')) && (await autoPaused('backup')))
await assert.rejects(db.mergeFamily(family, diary), /приостановлен/)
await assert.rejects(db.readDiary(diary), /приостановлен/)
await enableFamilyDisk(() => false)
assert(await autoPaused('family'), 'a cancelled connection does not authorize an old destination')
await resumeAuto('backup')
assert((await autoPaused('family')) && !(await autoPaused('backup')))
await resumeAuto('family')
await db.mergeFamily(family, diary)
assert.equal((await db.readDiary(diary)).medicines[0].id, med.id)

// Both orders of a competing account attachment and a legacy Disk resume
// are serialized by the same meta transaction.
await Promise.all([resumeAuto('family'), updateAccount(null, initial)])
assert((await autoPaused('family')) && (await autoPaused('backup')))
assert(await updateAccount(initial, null))
const race = await Promise.allSettled([
  updateAccount(null, join),
  enableFamilyDisk(() => {
    token = 'stale'
  }),
])
assert.equal(race[0].status, 'fulfilled')
assert.equal(race[1].status, 'rejected')
assert.equal(token, 'original-test-key')
assert(await updateAccount(join, null))
await enableFamilyDisk(() => {
  token = 'new-test-key'
})
assert.equal(token, 'new-test-key')
assert(!(await autoPaused('family')) && (await autoPaused('backup')))

// A destructive profile merge is bound to the exact losing rows reviewed
// before synchronization, including the values and the actual owner.
useIndexedDbFactory(new IDBFactory())
await db.saveSettings({ ...defaults, people: diary.people, activePerson: active })
const losing = { ...bp, id: 'to-drop', person: active, updatedAt: 12 }
const keep = { ...bp, id: 'keep', user: 1, person: 'other' }
await db.putMeasurements([losing, keep], false)
assert(await updateAccount(null, initial))
const merge = { loser: active, winner: 'other', dropMeasurements: true }
const preview = { ...merge, expectedMeasurements: [losing] }
await assert.rejects(db.mergePeopleData(merge, diary), /Ничего не удалено/)
const stale = await captureAccount()
const added = { ...losing, id: 'arrived-late', ts: 15 }
const arrival = { ...stale.data, measurements: [...stale.data.measurements, added] }
assert(await commitAccount(stale, { ...initial, base: arrival, revision: 1 }, arrival))
const afterArrival = await captureAccount()
await assert.rejects(db.mergePeopleData(preview, diary), /Ничего не удалено/)
assert.deepEqual(await captureAccount(), afterArrival)
await db.putMeasurements([{ ...losing, sys: 130 }], false)
const sameCount = await captureAccount()
await assert.rejects(
  db.mergePeopleData({ ...merge, expectedMeasurements: [added, losing] }, diary),
  /Ничего не удалено/
)
assert.deepEqual(await captureAccount(), sameCount)
await db.deleteMeasurement(added.id, added, active)
const afterDeletion = await captureAccount()
await assert.rejects(
  db.mergePeopleData({ ...merge, expectedMeasurements: [added, { ...losing, sys: 130 }] }, diary),
  /Ничего не удалено/
)
assert.deepEqual(await captureAccount(), afterDeletion)
const replacement = { ...added, id: 'replacement' }
await db.putMeasurements([replacement], false)
await assert.rejects(
  db.mergePeopleData({ ...merge, expectedMeasurements: [added, { ...losing, sys: 130 }] }, diary),
  /Ничего не удалено/
)
assert.deepEqual(await db.allTombstones(), afterDeletion.data.tombstones)
const reviewed = { ...merge, expectedMeasurements: [replacement, { ...losing, sys: 130 }] }
await db.putMeasurements([{ ...keep, sys: 113 }], false)
await db.mergePeopleData(reviewed, diary)
await db.mergePeopleData(reviewed, diary)
const final = (await captureAccount()).data
assert.deepEqual(
  final.measurements.map((row) => [row.id, row.sys]),
  [[keep.id, 113]]
)
assert.deepEqual(final.tombstones.map((row) => row.id).sort(), [added.id, losing.id, replacement.id].sort())
assert.deepEqual(
  final.tombstones.find((row) => row.id === added.id),
  afterDeletion.data.tombstones[0]
)
assert.deepEqual(
  final.people.map((p) => p.id),
  ['other']
)
assert.equal(final.settings.mergedPeople[active], 'other')
console.log(
  'Account store OK — snapshots, CAS, rollback, ownership, destructive profile reviews, meter imports and legacy auto-sync isolation'
)
