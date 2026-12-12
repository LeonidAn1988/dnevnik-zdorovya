import assert from 'node:assert/strict'
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { DEFAULT_SETTINGS, getAllMeasurements, getAllLabs, installWebPlatform, mergePeopleData,
  parseJugglucoStream, platform, saveSettings, loadSettings, useIndexedDbFactory } from './build/api.mjs'

const HEADER = 'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmg/dL\tRate\tChangeLabel'
const FIRST = 'SYNTHETIC-X-1\t1\t1764583200\t2025-12-01T13:00:00\t3\t61\t108\t+0\tSTABLE'
const SECOND = 'SYNTHETIC-X-1\t2\t1764583260\t2025-12-01T13:01:00\t3\t62\t111\t+nan\tNOT_DETERMINED'
const THIRD = 'SYNTHETIC-X-1\t3\t1764583320\t2025-12-01T13:02:00\t3\t63\t114\t+1\tSTABLE'
const file = (...rows) => [HEADER, ...rows].join('\n')
const now = Date.UTC(2026, 0, 1)
const settings = { ...DEFAULT_SETTINGS, people: [{ id: 'a', name: 'Анна' }, { id: 'b', name: 'Борис' }], activePerson: 'a' }

export async function run() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange')
  Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: IDBKeyRange })
  try {
    await importChecks()
    await reviewChecks()
    await batchChecks()
    return 0
  } finally {
    if (previous) Object.defineProperty(globalThis, 'IDBKeyRange', previous)
    else delete globalThis.IDBKeyRange
  }
}

async function importChecks() {
  const [history] = parseJugglucoStream('\uFEFF' + [HEADER, SECOND, FIRST, FIRST, ''].join('\r\n'), now)
  assert.deepEqual(history.samples.map(({ minute, value, rate, measuredAt }) => [minute, value, rate, measuredAt]), [
    [61, 108, 0, Date.UTC(2025, 11, 1, 10)], [62, 111, null, Date.UTC(2025, 11, 1, 10, 1)],
  ])
  assert.equal(history.unit, 'mg/dL')
  assert.equal(history.format, 1)
  assert.equal(history.firstLine, 2)
  assert.equal(history.repeatedRows, 1)
  const other = FIRST.replace('SYNTHETIC', 'DIFFERENT')
  const interleaved = parseJugglucoStream(file('', SECOND, other, FIRST, other, other, SECOND), now)
  assert.deepEqual(interleaved.map(item => [item.firstLine, item.repeatedRows, item.samples.length]), [[3, 1, 2], [4, 2, 1]])
  assert.equal(parseJugglucoStream(file(FIRST.replace('\t108\t', '\t6.0\t')).replace('mg/dL', 'mmol/L'), now)[0].samples[0].value, 6)
  assert.equal(parseJugglucoStream(file(FIRST, SECOND.replace('X-1', 'X-2')), now).length, 2)
  assert.throws(() => parseJugglucoStream(file(), now), /нет показаний/)
  assert.throws(() => parseJugglucoStream(file(FIRST).replace('\tRate\tChangeLabel', '\tRaw\tdiff'), now), /Stream/)
  assert.throws(() => parseJugglucoStream(file(FIRST), Date.UTC(2025, 11, 1)), /в будущем/)
  assert.throws(() => parseJugglucoStream(file(FIRST.replace('13:00:00', '10:00:00')), now), /Строка 2/)
  assert.throws(() => parseJugglucoStream(file(FIRST.replace('\t108\t', '\tHI\t')), now), /Строка 2/)
  assert.throws(() => parseJugglucoStream(file(FIRST, FIRST.replace('108', '109')), now), /расходится/)
  assert.throws(() => parseJugglucoStream(file(FIRST.replace('\t61\t', '\t66240\t')), now), /Строка 2/)
  const dst = (ix, iso) => [
    'SYNTHETIC-X-2', ix, Date.parse(iso) / 1000, '2025-11-02T01:15:00', ix === 1 ? -4 : -5, ix * 60, 110, '+0', 'STABLE',
  ].join('\t')
  const [clockChange] = parseJugglucoStream(file(dst(1, '2025-11-02T05:15:00Z'), dst(2, '2025-11-02T06:15:00Z')), now)
  assert.equal(clockChange.samples[1].measuredAt - clockChange.samples[0].measuredAt, 3_600_000)
  console.log('  ok   TSV Stream: эпоха, зоны, исходные единицы, история без тренда, повторы и ошибки формата')

  // Migrate a real-shaped v7 DB and preserve legacy diary data.
  installWebPlatform()
  const factory = new IDBFactory()
  useIndexedDbFactory(factory)
  const legacy = factory.open('omron-bp', 7)
  const oldReading = { kind: 'bp', id: 'old', ts: 500, sys: 130, dia: 80, person: 'a' }
  const oldLab = { id: 'lab', owner: 'a', name: 'Пробный анализ', results: [] }
  const oldPhoto = { id: 'photo', labId: oldLab.id, blob: new Blob(['synthetic']), ts: 500 }
  await new Promise((resolve, reject) => {
    legacy.onupgradeneeded = () => {
      const db = legacy.result
      db.createObjectStore('meta').put(settings, 'settings')
      db.createObjectStore('readings', { keyPath: 'id' }).add(oldReading)
      db.createObjectStore('regimens', { keyPath: 'id' })
      db.createObjectStore('medicines', { keyPath: 'id' })
      db.createObjectStore('tombstones', { keyPath: 'id' })
      db.createObjectStore('labs', { keyPath: 'id' }).add(oldLab)
      const photos = db.createObjectStore('labPhotos', { keyPath: 'id' })
      photos.createIndex('labId', 'labId')
      photos.add(oldPhoto)
    }
    legacy.onsuccess = () => resolve()
    legacy.onerror = reject
  })
  const storage = platform().storage
  await assert.rejects(getAllMeasurements(), /другие окна/)
  legacy.result.close()
  assert.deepEqual(await getAllMeasurements(), [oldReading])
  assert.deepEqual(await getAllLabs(), [oldLab])
  const [storedPhoto] = await storage.labPhotos(oldLab.id)
  assert.equal(storedPhoto.id, oldPhoto.id)
  assert.equal(await storedPhoto.blob.text(), 'synthetic')
  assert.equal(await storage.countCgmSamples('a'), 0)
  assert.deepEqual(await loadSettings(), settings)
  await assert.rejects(storage.importCgmHistory('unknown', history), /Профиль изменился/)
  const writes = await Promise.all([storage.importCgmHistory('a', history), storage.importCgmHistory('a', history)])
  assert.deepEqual(writes, [{ added: 2, identical: 0 }, { added: 0, identical: 2 }])
  await assert.rejects(storage.importCgmHistory('b', parseJugglucoStream(file(THIRD), now)[0]), /другом профиле/)
  const otherUnit = parseJugglucoStream(file(THIRD.replace('\t114\t', '\t6.3\t')).replace('mg/dL', 'mmol/L'), now)[0]
  await assert.rejects(storage.importCgmHistory('a', otherUnit), /Единицы этого датчика/)
  const conflict = parseJugglucoStream(file(THIRD, FIRST.replace('108', '109')), now)[0]
  await assert.rejects(storage.importCgmHistory('a', conflict), /расходится/)
  const originalAdd = IDBObjectStore.prototype.add
  IDBObjectStore.prototype.add = function (item) {
    if (this.name === 'cgmSamples') throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
    return originalAdd.call(this, item)
  }
  try {
    await assert.rejects(storage.importCgmHistory('a', parseJugglucoStream(file(THIRD), now)[0]))
    assert.equal(await storage.countCgmSamples('a'), 2)
  } finally { IDBObjectStore.prototype.add = originalAdd }
  assert.deepEqual(await storage.importCgmHistory('a', parseJugglucoStream(file(THIRD), now)[0]), { added: 1, identical: 0 })
  assert.equal(await storage.countCgmSamples('a'), 3)
  assert.equal(await storage.countCgmSamples('b'), 0)
  await assert.rejects(saveSettings({ ...settings, people: [settings.people[1]], activePerson: 'b' }), /Состав семьи изменился/)
  const [unrelatedSensor] = parseJugglucoStream(file(FIRST.replace('X-1', 'X-2')), now)
  await storage.importCgmHistory('b', unrelatedSensor)
  await assert.rejects(storage.deletePerson('b', settings), /локальная история/)
  await assert.rejects(mergePeopleData({ loser: 'a', winner: 'b' }, settings), /локальная история/)
  assert.deepEqual(await getAllMeasurements(), [oldReading])
  assert.deepEqual(await getAllLabs(), [oldLab])
  await storage.clearCgmHistory('b', await storage.listCgmSeries('b'))
  assert.equal(await storage.countCgmSamples('a'), 3)
  await storage.clearCgmHistory('a', await storage.listCgmSeries('a'))
  assert.deepEqual(await storage.importCgmHistory('b', history), { added: 2, identical: 0 })
  console.log('  ok   IndexedDB v7 → текущая схема: блокировка, атомарный импорт, профиль, конфликт, отказ, повтор и удаление')
}

async function reviewChecks() {
  const factory = new IDBFactory()
  useIndexedDbFactory(factory)
  const storage = platform().storage
  await storage.saveSettings(settings)
  const [first] = parseJugglucoStream(file(FIRST), now)
  const [second] = parseJugglucoStream(file(SECOND), now)
  const [all] = parseJugglucoStream(file(FIRST, FIRST, SECOND, THIRD), now)
  const [other] = parseJugglucoStream(file(FIRST.replace('SYNTHETIC', 'DIFFERENT')), now)
  const [changed] = parseJugglucoStream(file(FIRST.replace('108', '109'), SECOND, THIRD), now)
  const [otherUnit] = parseJugglucoStream(file(THIRD.replace('\t114\t', '\t6.3\t')).replace('mg/dL', 'mmol/L'), now)
  const preview = history => storage.previewCgmHistory('a', history)
  const save = (history, expected) => storage.importCgmHistory('a', history, expected)
  const list = () => storage.listCgmSeries('a')
  const clear = expected => storage.clearCgmHistory('a', expected)
  const stale = /Архив изменился/

  await assert.rejects(storage.previewCgmHistory('removed', first), /Профиль изменился/)
  const empty = await preview(all)
  assert.deepEqual(empty, { added: 3, identical: 0, conflicts: 0, reference: null })
  assert.deepEqual(await list(), [])
  assert.equal(await storage.countCgmSamples('a'), 0)
  // A read-only preview must not reserve a sensor, even for an instant.
  await storage.importCgmHistory('b', all)
  await assert.rejects(preview(first), /другом профиле/)
  await assert.rejects(save(all, empty), /другом профиле/)
  await storage.clearCgmHistory('b', await storage.listCgmSeries('b'))
  await save(first, await preview(first))
  const [{ reference }] = await list()
  await assert.rejects(preview(otherUnit), /Единицы этого датчика/)
  await assert.rejects(save(all, empty), stale)
  assert.equal(await storage.countCgmSamples('a'), 1)
  const partial = await preview(all)
  assert.deepEqual(partial, { added: 2, identical: 1, conflicts: 0, reference })
  const confirmClear = await list()
  const [, appended, cleared] = await Promise.allSettled([save(second), save(all, partial), clear(confirmClear)])
  for (const result of [appended, cleared]) {
    assert.equal(result.status, 'rejected')
    assert.match(result.reason.message, stale)
  }
  assert.equal(await storage.countCgmSamples('a'), 2)
  const conflict = await preview(changed)
  assert.deepEqual(conflict, { added: 1, identical: 1, conflicts: 1, reference })
  await assert.rejects(save(changed, conflict), /расходится/)
  assert.equal(await storage.countCgmSamples('a'), 2, 'A conflicting row blocks even the unrelated addition')
  const reviewed = await preview(all)
  assert.deepEqual(await save(all, reviewed), { added: 1, identical: 2 })
  const old = await list()
  const oldPreview = await preview(all)
  await clear(old)
  await assert.rejects(save(all, oldPreview), stale)
  assert.deepEqual(await list(), [])
  await save(all, await preview(all))
  await assert.rejects(save(all, oldPreview), stale)
  await assert.rejects(clear(old), stale)
  const replacement = await list()
  assert.notEqual(replacement[0].reference, reference)
  assert.deepEqual(await save(all, await preview(all)), { added: 0, identical: 3 })
  const stored = await storage.readCgmSeries('a', all.sensor, { from: 0, to: now })
  assert.deepEqual(stored.samples, all.samples)
  assert.ok(!('firstLine' in stored || 'repeatedRows' in stored))

  await save(other, await preview(other))
  await assert.rejects(clear(replacement), stale)
  const both = await list()
  await assert.rejects(clear(), /список рядов/)
  assert.deepEqual(await list(), both, 'Clearing without a review snapshot must fail closed')
  const swapped = both.map((item, index) => ({ ...item, count: both[1 - index].count }))
  await assert.rejects(clear(swapped), stale)
  assert.deepEqual(await list(), both, 'Equal total counts do not permit a different per-series distribution')
  await clear(both.reverse())
  assert.deepEqual(await list(), [])
  // Another sensor with the same prefix cannot be swept by a range delete.
  await storage.importCgmHistory('b', { ...first, sensor: first.sensor + '0' })
  await save(first)
  await clear(await list())
  assert.equal(await storage.countCgmSamples('b'), 1)

  // Simulate inconsistent legacy storage. The primary key is valid, yet
  // the extra sample in the range belongs to someone else.
  await save(first)
  const before = await list()
  await new Promise((resolve, reject) => {
    const open = factory.open('omron-bp')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('cgmSamples', 'readwrite')
      tx.oncomplete = () => { open.result.close(); resolve() }
      tx.onabort = () => reject(tx.error)
      tx.objectStore('cgmSamples').add({ ...second.samples[0], person: 'b', sensor: first.sensor })
    }
  })
  await assert.rejects(clear(before), stale)
  assert.deepEqual(await list(), before)
  assert.equal(await storage.countCgmSamples('b'), 2)
  console.log('  ok   CGM: read-only preview, conflicts, ownership, stale import and clear after append or reimport')
}

async function batchChecks() {
  useIndexedDbFactory(new IDBFactory())
  const storage = platform().storage
  await storage.saveSettings(settings)
  const [template] = parseJugglucoStream(file(FIRST), now)
  const samples = Array.from({ length: 1025 }, (_, minute) => ({
    ...template.samples[0], minute, measuredAt: template.samples[0].measuredAt + minute * 60_000,
  }))
  const history = { ...template, samples }
  const preview = await storage.previewCgmHistory('a', history)
  const add = IDBObjectStore.prototype.add
  let written = 0
  IDBObjectStore.prototype.add = function (item) {
    if (this.name === 'cgmSamples' && ++written === 900) throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
    return add.call(this, item)
  }
  try {
    await assert.rejects(storage.importCgmHistory('a', history, preview), { name: 'QuotaExceededError' })
  } finally { IDBObjectStore.prototype.add = add }
  assert.equal(await storage.countCgmSamples('a'), 0)
  assert.deepEqual(await storage.previewCgmHistory('a', history), preview, 'Failed batch rolled back ownership and earlier rows')
  assert.deepEqual(await storage.importCgmHistory('a', history, preview), { added: 1025, identical: 0 })
  const [series] = await storage.listCgmSeries('a')
  const reversed = { ...history, samples: [...samples].reverse() }
  assert.deepEqual(await storage.previewCgmHistory('a', reversed),
    { added: 0, identical: 1025, conflicts: 0, reference: series.reference })
  const sparse = { ...history, samples: [samples[0], { ...samples[1024], value: 999 }] }
  assert.deepEqual(await storage.previewCgmHistory('a', sparse),
    { added: 0, identical: 1, conflicts: 1, reference: series.reference })
  console.log('  ok   CGM: bounded reads and writes, late conflict, rollback on second-batch quota failure')
}
