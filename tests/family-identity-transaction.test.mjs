import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { installWebPlatform, useIndexedDbFactory, DEFAULT_SETTINGS, saveSettings, loadSettings, platform,
  putMeasurements, putRegimen, putLab, getAllMeasurements, getAllRegimens, getAllLabs, getAllTombstones, mergePeopleData } from './build/api.mjs'

export async function run() {
  installWebPlatform()
  const original = IDBObjectStore.prototype.put
  const settings = { ...DEFAULT_SETTINGS, people: [{ id: 'a', name: 'Первый', deviceUser: 1 }, { id: 'b', name: 'Второй', deviceUser: 2 }], activePerson: 'a' }
  const measurement = { id: 'reading', kind: 'bp', person: 'a', sys: 120, dia: 80, bpm: 70, ts: 10, user: 0, source: 'manual' }
  const legacyMeasurement = { ...measurement, person: undefined, user: 2 }
  const regimen = { id: 'course', medicineId: 'box', person: 'a', times: ['08:00'], updatedAt: 5 }
  const lab = { id: 'lab', owner: 'a', name: 'Анализ', results: [] }
  const snapshot = async () => ({ settings: await loadSettings(), readings: await getAllMeasurements(), regimens: await getAllRegimens(), labs: await getAllLabs(), tombstones: await getAllTombstones() })
  for (const store of ['readings', 'regimens', 'labs', 'meta', 'tombstones']) for (const kind of ['throw', 'abort']) {
    useIndexedDbFactory(new IDBFactory())
    await saveSettings(settings)
    await putMeasurements([legacyMeasurement, { ...measurement, id: 'remove' }])
    await putRegimen(regimen)
    await putLab(lab)
    // Initialize installation metadata before injecting failure in the commit.
    await platform().storage.installId()
    const before = await snapshot()
    const merge = { loser: 'a', winner: 'b', dropMeasurements: true,
      expectedMeasurements: before.readings.filter(row => row.person === 'a') }
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === store) {
        if (kind === 'throw') throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
        this.transaction.abort()
        return
      }
      return original.apply(this, args)
    }
    try {
      await assert.rejects(mergePeopleData(merge, settings))
    } finally { IDBObjectStore.prototype.put = original }
    assert.deepEqual(await snapshot(), before, `${store}/${kind}: identity and all records must roll back together`)
    const saved = await mergePeopleData(merge, settings)
    assert.deepEqual(await mergePeopleData(merge, settings), saved)
    const after = await snapshot()
    assert.equal(after.settings.activePerson, 'b')
    assert.deepEqual(after.readings.map(r => [r.id, r.person]), [['reading', 'b']])
    assert.deepEqual(after.regimens.map(r => [r.id, r.person]), [['course', 'b']])
    assert.equal(after.regimens[0].scheduleUpdatedAt, 5)
    assert.deepEqual(after.labs.map(r => [r.id, r.owner]), [['lab', 'b']])
    assert.equal(after.tombstones.filter(t => t.id === 'remove').length, 1)
    console.log(`  ok   atomic family identity: ${store}/${kind}; retry without duplicates`)
  }

  useIndexedDbFactory(new IDBFactory())
  await saveSettings(settings)
  await platform().storage.installId()
  await putMeasurements([measurement])
  const merged = mergePeopleData({ loser: 'a', winner: 'b' }, settings)
  await Promise.all([
    putMeasurements([{ ...measurement, sys: 155 }, { ...measurement, id: 'late', ts: 11 }], false, true),
    saveSettings({ ...settings, textScale: 'xlarge' }),
    merged,
  ])
  assert.equal((await merged).textScale, 'xlarge')
  const after = await snapshot()
  assert.deepEqual(after.readings.map(r => [r.id, r.person, r.sys]), [['reading', 'b', 155], ['late', 'b', 120]])
  assert.deepEqual(after.settings.people.map(p => p.id), ['b'])
  console.log('  ok   profile merge applies to the latest committed measurements and settings')

  const store = platform().storage
  const timer = { id: 'timer', person: 'a', startedAt: 1, dueAt: 2 }
  const writes = [
    ['new measurement', () => store.putMeasurements([measurement])],
    ['meter import', () => store.addNewMeasurements([measurement])],
    ['course', () => store.putRegimen(regimen)],
    ['intake', () => store.putIntake(regimen, { id: 'box', name: 'Тест', dose: '', left: 3, expires: null })],
    ['lab', () => store.putLab(lab)],
    ['timer', () => store.saveSettings({ ...settings, glucoseTimers: [timer] })],
  ]
  for (const [label, write] of writes) {
    useIndexedDbFactory(new IDBFactory())
    await saveSettings(settings)
    const [saved, removal] = await Promise.allSettled([write(), store.deletePerson('a', settings)])
    assert.equal(saved.status, 'fulfilled', label)
    assert.equal(removal.status, 'rejected', label)
    assert.match(removal.reason.message, /Сохранены записи/)
    assert.equal((await loadSettings()).people.length, 2)

    useIndexedDbFactory(new IDBFactory())
    await saveSettings(settings)
    const [removed, stale] = await Promise.allSettled([store.deletePerson('a', settings), write()])
    assert.equal(removed.status, 'fulfilled', label)
    assert.equal(stale.status, 'rejected', label)
    assert.equal(stale.reason.name, 'ProfileChangedError')
    assert.deepEqual((await loadSettings()).people.map(person => person.id), ['b'])
    assert.equal((await getAllMeasurements()).length + (await getAllRegimens()).length + (await getAllLabs()).length, 0)
    assert.equal((await store.allMedicines()).length, 0)
  }
  console.log('  ok   writes and deletion serialize for each profile-owned record kind')

  useIndexedDbFactory(new IDBFactory())
  await saveSettings(settings)
  await store.putMeasurements([measurement]); await store.deleteMeasurement(measurement.id)
  const survivor = await store.deletePerson('a', settings)
  await assert.rejects(store.restoreMeasurement(measurement), { name: 'ProfileChangedError' })
  await assert.rejects(saveSettings({ ...survivor, glucoseTimers: [timer] }), { name: 'ProfileChangedError' })
  await assert.rejects(saveSettings(settings), { name: 'ProfileChangedError' })
  await assert.rejects(store.deletePerson('b', settings), /единственного/)
  assert.equal((await getAllMeasurements()).length, 0)
  assert.equal((await loadSettings()).activePerson, 'b')

  useIndexedDbFactory(new IDBFactory())
  await saveSettings(settings)
  await mergePeopleData({ loser: 'a', winner: 'b' }, settings)
  await assert.rejects(store.putRegimen(regimen), { name: 'ProfileChangedError' })
  await assert.rejects(saveSettings(settings), { name: 'ProfileChangedError' })
  assert.deepEqual((await loadSettings()).mergedPeople, { a: 'b' })

  const deleteFactory = new IDBFactory()
  useIndexedDbFactory(deleteFactory)
  await saveSettings(settings)
  IDBObjectStore.prototype.put = function (value, key) {
    if (this.name === 'meta' && key === 'settings') throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
    return original.call(this, value, key)
  }
  try { await assert.rejects(store.deletePerson('a', settings), { name: 'QuotaExceededError' }) }
  finally { IDBObjectStore.prototype.put = original }
  assert.deepEqual((await loadSettings()).people.map(person => person.id), ['a', 'b'])
  const request = deleteFactory.open('omron-bp')
  const database = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const marker = database.transaction('meta').objectStore('meta').get('deletedProfiles')
  await new Promise((resolve, reject) => {
    marker.onsuccess = () => { assert.equal(marker.result, undefined); resolve() }
    marker.onerror = () => reject(marker.error)
  })
  database.close()
  await store.deletePerson('a', settings)
  console.log('  ok   deleted profile does not regain a record or return through stale settings; transaction rollback preserves both roster and marker')
  return 0
}
