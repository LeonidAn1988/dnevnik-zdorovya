import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import {
  installWebPlatform, useIndexedDbFactory, platform, DEFAULT_SETTINGS,
  addPack, setStockLots, setLeft, availableLeft, displayAlert, dosing, markTakenAt, mergeMedicine,
  packsNeeded, parseJson, restockList, stockOnDay, supplyDays, toJson, usableForCourse,
} from './build/api.mjs'

export async function run() {
  installWebPlatform()
  useIndexedDbFactory(new IDBFactory())
  const db = platform().storage
  await db.saveSettings({ ...DEFAULT_SETTINGS, people: [{ id: 'a', name: 'Алла' }, { id: 'b', name: 'Борис' }], activePerson: 'a' })
  const now = new Date(2026, 7, 15, 10).getTime()
  const day = offset => new Date(2026, 7, 15 + offset).getTime()
  const box = { id: 'shared', name: 'Тест', dose: '', packSize: 30, left: 4, leftAt: now, expires: null, stockUnit: 'piece' }
  const course = { id: 'one', person: 'a', medicineId: box.id, since: day(-1), times: ['11:00'], perTime: 1 }
  const other = { ...course, id: 'two', person: 'b', taken: [day(-1)] }
  const base = (await db.saveMedicineEdit(box)).box
  await db.putRegimen(course, false, true)
  await db.putRegimen(other, false, true)
  const buy = addPack(base, [], now + 1)
  await db.saveMedicineEdit(buy, base)
  const edited = (await db.saveMedicineEdit({ ...base, dose: '10 мг', defaultSupplyWarningDays: 11 }, base)).box
  assert.equal(edited.left, 34)
  assert.equal(edited.dose, '10 мг')
  assert.equal('defaultSupplyWarningDays' in edited, false)
  await assert.rejects(db.saveMedicineEdit(setLeft(base, 2, now + 2), base), /Запас изменился/)
  await assert.rejects(db.saveMedicineEdit({ ...base, dose: '20 мг' }, base), /изменился/)
  const hidden = (await db.saveMedicineEdit({ ...edited, hidden: true }, edited)).box
  assert.equal(hidden.hidden, true)
  assert.deepEqual((await db.allRegimens()).find(c => c.id === 'two').taken, [day(-1)])
  const restored = (await db.saveMedicineEdit({ ...hidden, hidden: false }, hidden)).box
  assert.equal(restored.hidden, false)
  const linked = await db.allRegimens()
  await assert.rejects(db.deleteMedicineWithCourses(restored, linked.slice(1)), /изменился/)
  await db.putRegimen({ ...course, taken: [day(0)] }, false, true)
  await assert.rejects(db.deleteMedicineWithCourses(restored, linked), /изменился/)
  const current = await db.allRegimens()
  const before = await db.readDiary(DEFAULT_SETTINGS)
  const original = IDBObjectStore.prototype.delete
  try {
    IDBObjectStore.prototype.delete = function (...args) {
      const request = original.apply(this, args)
      if (this.name === 'medicines') request.addEventListener('success', () => this.transaction.abort())
      return request
    }
    await assert.rejects(db.deleteMedicineWithCourses(restored, current))
  } finally { IDBObjectStore.prototype.delete = original }
  assert.deepEqual(await db.readDiary(DEFAULT_SETTINGS), before)
  const converted = await db.saveMedicineEdit({ ...restored, stockUnit: 'ml', doseUnit: 'ml', left: 10 }, restored)
  assert.ok(converted.linked.every(row => row.doseUnit === 'piece'))
  await db.deleteMedicineWithCourses(converted.box, converted.linked)
  assert.equal((await db.allRegimens()).length, 0)
  assert.equal((await db.allMedicines()).length, 0)
  assert.deepEqual((await db.allTombstones()).map(row => row.id).sort(), ['one', 'shared', 'two'])
  await assert.rejects(db.saveMedicineEdit(edited, base), /удалён/)
  console.log('  ok   общая коробка, независимые правки, конкуренция, снятие с полки и откат удаления')

  const expired = { ...box, expires: day(-1), left: 12 }
  const finite = { ...course, endsAt: day(3) }
  const doses = [dosing(expired, finite)]
  assert.equal(displayAlert(expired, doses, now).enough, false)
  assert.equal(availableLeft(expired, doses, now), 0)
  assert.equal(restockList([{ box: expired, intakes: doses }], now)[0].need, 4)
  const refill = addPack(expired, doses, now, 5, day(30))
  assert.equal(refill.left, 17)
  assert.equal(availableLeft(refill, doses, now), 5)
  assert.equal(usableForCourse(refill, doses, now), true)
  assert.equal(restockList([{ box: refill, intakes: doses }], now).length, 0)
  assert.throws(() => addPack(expired, doses, now, 2, day(-1)), /месяц/)
  assert.equal(addPack(expired, doses, now, 2).expires, null)
  assert.throws(() => setLeft(refill, 4, now), /партии/)
  const recounted = setStockLots(refill, [{ quantity: 0, expires: day(-1) }, { quantity: 2, expires: day(30) }], now)
  assert.equal(recounted.left, 2)
  assert.equal(recounted.expires, day(30))
  const early = markTakenAt(refill, finite, doses, now + 3600000, now).box
  assert.equal(early.left, 16)
  assert.equal(availableLeft(early, [], now), 4)
  const partial = { ...box, left: 100, expires: day(1) }
  assert.equal(usableForCourse(partial, doses, now), false)
  assert.equal(supplyDays(partial, doses, now), 2)
  assert.equal(restockList([{ box: partial, intakes: doses }], now)[0].need, 2)
  const oneMore = addPack(partial, doses, now, 1, day(12))
  assert.deepEqual(stockOnDay(oneMore, doses, now, day(2)), { total: 99, available: 1 })
  assert.deepEqual(stockOnDay(oneMore, doses, now, day(3)), { total: 98, available: 0 })
  assert.equal(restockList([{ box: oneMore, intakes: doses }], now)[0].need, 1)
  const enough = addPack(oneMore, doses, now, 1, day(12))
  assert.equal(displayAlert(enough, doses, now).enough, true)
  assert.deepEqual(restockList([{ box: enough, intakes: doses }], now), [])
  const json = toJson({ medicines: [{ ...refill, hidden: true }], measurements: [], settings: null, regimens: [], tombstones: [] })
  const decoded = parseJson(json).medicines[0]
  assert.equal(decoded.hidden, true)
  assert.deepEqual(decoded.stockLots, refill.stockLots)
  assert.throws(() => parseJson(json.replace(/"quantity":\s*12/, '"quantity":99')), /Сумма по партиям/)
  const merged = mergeMedicine({ ...expired, updatedAt: now + 10, name: 'Новое' }, { ...refill, updatedAt: now + 1, leftAt: now + 1 }).next
  assert.equal(merged.name, 'Новое')
  assert.deepEqual(merged.stockLots, refill.stockLots)
  const legacy = { ...expired, updatedAt: now }
  const renewed = { ...legacy, updatedAt: now + 1, stockUpdatedAt: now + 1, expires: day(30) }
  assert.equal(mergeMedicine(legacy, renewed).next.expires, renewed.expires)
  assert.equal((mergeMedicine(renewed, legacy)?.next ?? renewed).expires, renewed.expires)
  const recentCount = { ...legacy, updatedAt: now + 2, leftAt: now + 2, left: 7 }
  for (const [first, second] of [[recentCount, renewed], [renewed, recentCount]]) {
    const saved = mergeMedicine(first, second)?.next ?? first
    assert.equal(saved.left, 7)
    assert.equal(saved.leftAt, now + 2)
  }
  console.log('  ok   отдельные сроки партий, остаток в день приёма, покупки, пересчёт, копия и слияние')

  for (const [stockUnit, doseUnit, perTime, dropsPerMl] of [['ml', 'ml', 0.1], ['ml', 'drop', 2, 20], ['g', 'g', 0.1]]) {
    const empty = { ...box, stockUnit, doseUnit, dropsPerMl, packSize: 3, left: 0 }
    const needs = restockList([{ box: empty, intakes: [dosing(empty, { ...course, perTime })] }], now)
    assert.equal(needs[0].need, 3)
    assert.equal(packsNeeded(empty, needs[0].need), 1)
    assert.equal(packsNeeded(empty, 3.0000000000000013), 1)
    assert.equal(packsNeeded(empty, 3.001), 2)
  }
  console.log('  ok   30 × 0,1 без лишних сотых и упаковок')
  return 0
}
