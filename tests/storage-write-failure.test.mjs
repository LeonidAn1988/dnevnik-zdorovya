import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import {
  installWebPlatform, useIndexedDbFactory, putMedicine, putRegimen, getAllMedicines, getAllRegimens,
  deleteMedicine, deleteRegimen, DEFAULT_SETTINGS, saveSettings, putMeasurements, getAllMeasurements,
  clearMeasurements, deleteMeasurement, getAllTombstones, restoreMeasurement,
} from './build/api.mjs'

async function checkMeasurementRemoval() {
  useIndexedDbFactory(new IDBFactory())
  const people = [
    { id: 'a', name: 'Тест', deviceUser: 1 }, { id: 'b', name: 'Тест', deviceUser: 2 },
  ]
  const settings = { ...DEFAULT_SETTINGS, people, activePerson: 'a' }
  await saveSettings(settings)
  const bp = { id: 'bp', kind: 'bp', ts: 1000, user: 1, source: 'device',
    sys: 120, dia: 80, bpm: null, ihb: false, mov: false }
  const glucose = { id: 'g', kind: 'glucose', ts: 2000, person: 'a', user: 0,
    source: 'manual', mmol: 5.6, context: 'fasting', updatedAt: 10 }
  await putMeasurements([bp, glucose], false)
  const stale = /Измерение изменилось\. Удаление отменено\. Откройте запись заново в истории\./
  const edited = { ...glucose, mmol: 6.1 }
  // A concurrent edit with the same timestamp must survive the other editor.
  const results = await Promise.allSettled([
    putMeasurements([edited], false, true, glucose),
    deleteMeasurement(glucose.id, glucose, 'a'),
  ])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  assert.match(results[1].reason.message, stale)
  assert.deepEqual(await getAllMeasurements(), [bp, edited])
  assert.deepEqual(await getAllTombstones(), [])

  // Either an explicit reassignment or changing the memory button can
  // transfer ownership while a diary is open in another tab.
  const moved = { ...edited, person: 'b' }
  await putMeasurements([moved], false)
  await saveSettings({ ...settings, people: people.map(p => ({...p, deviceUser: 3 - p.deviceUser})) })
  await assert.rejects(deleteMeasurement(bp.id, bp, 'a'), stale)
  await assert.rejects(deleteMeasurement(moved.id, edited, 'a'), stale)
  await assert.rejects(deleteMeasurement(moved.id, moved, 'a'), stale)
  await assert.rejects(deleteMeasurement(moved.id, bp, 'b'), stale)
  await assert.rejects(deleteMeasurement('absent', bp, 'b'), /больше недоступно/)
  assert.deepEqual(await getAllMeasurements(), [bp, moved])
  assert.deepEqual(await getAllTombstones(), [])

  // A failure writing the deletion marker must roll back the removal too.
  const put = IDBObjectStore.prototype.put
  try {
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'tombstones') throw new DOMException('Injected quota failure', 'QuotaExceededError')
      return put.apply(this, args)
    }
    await assert.rejects(deleteMeasurement(bp.id, bp, 'b'), { name: 'QuotaExceededError' })
  } finally {
    IDBObjectStore.prototype.put = put
  }
  assert.deepEqual(await getAllMeasurements(), [bp, moved])
  assert.deepEqual(await getAllTombstones(), [])

  const reordered = Object.fromEntries(Object.entries(moved).reverse())
  const pending = deleteMeasurement(moved.id, reordered, 'b')
  reordered.person = 'a'
  await pending
  const graves = await getAllTombstones()
  assert.deepEqual(graves.map(row => row.id), [moved.id])
  await assert.rejects(deleteMeasurement(moved.id, moved, 'b'), /больше недоступно/)
  assert.deepEqual(await getAllTombstones(), graves)
  await restoreMeasurement(moved)
  const restored = await getAllMeasurements()
  assert.equal(restored.length, 2)
  assert.deepEqual({ ...restored[1], updatedAt: moved.updatedAt }, { ...moved, id: 'restored:g' })
  await deleteMeasurement(bp.id, bp, 'b')
  assert.deepEqual(await getAllMeasurements(), [restored[1]])
  console.log('  ok   measurement removal checks the original and the current owner atomically before deleting')
}

async function checkMeasurementEdits() {
  useIndexedDbFactory(new IDBFactory())
  await saveSettings({ ...DEFAULT_SETTINGS, activePerson: 'a', people: [
    { id: 'a', name: 'Тест' }, { id: 'b', name: 'Тест' },
  ] })
  const bp = Object.freeze({ id:'bp', kind:'bp', person:'a', ts:1000, user:0, source:'manual',
    sys:120, dia:80, bpm:null, ihb:false, mov:false, note:undefined })
  const glucose = Object.freeze({ id:'glucose', kind:'glucose', person:'a', ts:2000, user:0,
    source:'manual', mmol:5.8, context:'fasting', updatedAt:20 })
  await putMeasurements([bp, glucose], false)

  // The actual editors copy objects and may reorder their properties.
  const reordered = Object.fromEntries(Object.entries(bp).reverse())
  await putMeasurements([{...bp, sys:125}], true, true, reordered)
  const [corrected] = await getAllMeasurements()
  assert.equal(corrected.sys, 125)
  assert.ok(Number.isFinite(corrected.updatedAt))
  assert.ok(Object.hasOwn(corrected, 'note'))
  await assert.rejects(putMeasurements([{...bp, dia:75}], true, true, bp), /Измерение изменилось/)

  // Two forms opened the same revision. Even with identical updatedAt only
  // the first committed edit may win. No read-before-transaction check suffices.
  const first = {...glucose, context:'bedtime'}
  const second = {...glucose, mmol:6.1}
  const results = await Promise.allSettled([
    putMeasurements([first], false, true, glucose),
    putMeasurements([second], false, true, glucose),
  ])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  assert.match(results[1].reason.message, /Измерение изменилось/)
  assert.deepEqual(await getAllMeasurements(), [corrected, first])

  // Both profiles exist. Reassignment must invalidate an old editor even if
  // the medical values and timestamps stayed the same.
  const moved = {...first, person:'b'}
  await putMeasurements([moved], false)
  await assert.rejects(putMeasurements([{...first, mmol:6.2}], true, true, first), /Измерение изменилось/)
  for (const batch of [[], [moved, corrected], [{...moved, id:'other'}], [{...moved, person:'a'}],
    [{...moved, user:1}], [{...bp, id:moved.id, person:'b'}]]) {
    await assert.rejects(putMeasurements(batch, true, true, moved), /Проверьте измерение/)
  }
  for (const stale of [{...moved, updatedAt:19}, {...moved, note:'проверка'}, {...moved, ts:2100}]) {
    await assert.rejects(putMeasurements([{...moved, mmol:6.2}], true, true, stale), /Измерение изменилось/)
  }
  assert.deepEqual(await getAllMeasurements(), [corrected, moved])
  const base = {...moved}
  const next = {...moved, mmol:6.0}
  const pending = putMeasurements([next], false, true, base)
  base.context = 'night'
  next.person = 'a'
  await pending
  assert.deepEqual(await getAllMeasurements(), [corrected, {...moved, mmol:6.0}])
  await deleteMeasurement(moved.id)
  await assert.rejects(putMeasurements([moved], true, false, moved), /уже удалено/)
  await clearMeasurements()
  await assert.rejects(putMeasurements([corrected], true, true, corrected), /больше недоступно/)
  assert.deepEqual(await getAllMeasurements(), [])
  console.log('  ok   measurement edits compare the full original row atomically, including owner and deletion')
}

async function checkMeasurementEditOwner() {
  useIndexedDbFactory(new IDBFactory())
  const people = [{ id: 'a', name: 'А', deviceUser: 1 }, { id: 'b', name: 'Б', deviceUser: 2 }]
  const settings = { ...DEFAULT_SETTINGS, people, activePerson: 'a' }
  await saveSettings(settings)
  const legacy = { id: 'bp', kind: 'bp', ts: 1111, user: 1, source: 'device', device: 'sample',
    sys: 120, dia: 80, bpm: 73, ihb: true, mov: false, arm: 'left', updatedAt: 10 }
  const explicit = { id: 'glucose', kind: 'glucose', ts: 2222, user: 1, person: 'a',
    source: 'import', mmol: 5.67, context: 'fasting', updatedAt: 15 }
  await putMeasurements([legacy, explicit], false)
  const edited = { ...legacy, sys: 122, updatedAt: 20 }
  await putMeasurements([edited], false, true, legacy, 'a')
  assert.deepEqual(await getAllMeasurements(), [edited, explicit])

  // The other tab reassigns only the device button. The entire expected
  // snapshot still matches, and the active profile has not changed either.
  await saveSettings({ ...settings, people: people.map(p => ({ ...p, deviceUser: 3 - p.deviceUser })) })
  const conflict = { name: 'ProfileChangedError', message: /Владелец измерения изменился/ }
  const next = { ...edited, dia: 82, updatedAt: 30 }
  await assert.rejects(putMeasurements([next], false, true, edited, 'a'), conflict)
  const annotated = { ...explicit, note: 'Проверено', updatedAt: 40 }
  await assert.rejects(putMeasurements([annotated], true, true, explicit, 'b'), conflict)
  assert.deepEqual(await getAllMeasurements(), [edited, explicit])
  assert.deepEqual(await getAllTombstones(), [])

  // A legacy reading follows the reassigned button. An explicit person
  // takes precedence, even when the device button points to someone else.
  await putMeasurements([next], false, true, edited, 'b')
  await putMeasurements([annotated], false, true, explicit, 'a')
  assert.deepEqual(await getAllMeasurements(), [next, annotated])
  await saveSettings({ ...settings, people: people.map(({ id, name }) => ({ id, name })) })
  await assert.rejects(putMeasurements([{ ...next, bpm: 75 }], true, true, next, 'b'), conflict)
  assert.deepEqual(await getAllMeasurements(), [next, annotated])
  console.log('  ok   measurement edits follow the current device owner only for legacy readings')
}

/** Rejection must settle even when put throws inside an IDB success callback. */
export async function run() {
  installWebPlatform()
  useIndexedDbFactory(new IDBFactory())
  const original = IDBObjectStore.prototype.put
  for (const [store, save, read, item] of [
    ['medicines', putMedicine, getAllMedicines, { id: 'm1', name: 'Тест', dose: '', left: 10, expires: null }],
    ['regimens', putRegimen, getAllRegimens, { id: 'r1', medicineId: 'm1', person: 'p1', times: ['08:00'], perTime: 1 }],
  ]) {
    for (const failure of ['throw', 'abort']) {
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === store) {
          if (failure === 'throw') throw new DOMException('Injected quota failure', 'QuotaExceededError')
          this.transaction.abort()
          return
        }
        return original.apply(this, args)
      }
      let timeout
      try {
        await assert.rejects(Promise.race([
          save(item),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Storage write hung')), 1000) }),
        ]), error => failure === 'throw' ? error.name === 'QuotaExceededError' : error.name === 'AbortError')
        assert.deepEqual(await read(), [], 'A failed write must not persist a partial object')
      } finally {
        clearTimeout(timeout)
        IDBObjectStore.prototype.put = original
      }
    }
    await save(item)
    assert.equal((await read()).length, 1, 'Retry works after the failure')
    console.log(`  ok   ${store}: synchronous failure and transaction abort reject; retry succeeds`)
  }
  for (const [save, remove, read, item] of [
    [putMedicine, deleteMedicine, getAllMedicines, { id: 'deleted-m', name: 'Тест', dose: '', left: 10, expires: null }],
    [putRegimen, deleteRegimen, getAllRegimens, { id: 'deleted-r', medicineId: 'm1', person: 'p1', times: ['08:00'] }],
  ]) {
    await remove(item.id)
    await save(item, false) // Import: a removed object stays removed.
    await assert.rejects(save(item, true, true), /удалён на другом устройстве/)
    assert.equal((await read()).some(row => row.id === item.id), false)
  }
  await deleteMedicine('linked-deleted-m')
  await assert.rejects(putRegimen({ id: 'new-orphan', medicineId: 'linked-deleted-m', person: 'p1', times: ['08:00'] }, true, true), /удалён на другом устройстве/)
  assert.equal((await getAllRegimens()).some(row => row.id === 'new-orphan'), false)
  console.log('  ok   user saves reject course/medicine tombstones atomically; imports still skip')
  await checkMeasurementEdits()
  await checkMeasurementEditOwner()
  await checkMeasurementRemoval()
  return 0
}
