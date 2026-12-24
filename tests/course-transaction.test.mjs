import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import {
  installWebPlatform, useIndexedDbFactory, DEFAULT_SETTINGS, saveSettings, platform,
  getAllMedicines, getAllRegimens, putMedicine, putRegimen, buildReminders, dosing,
  dosesOn, markTakenAt, projectedLeft, adherence, parseJson, toJson, mergeRegimen,
} from './build/api.mjs'

const day = n => new Date(2026, 7, 15 + n).getTime()
const hour = h => new Date(2026, 7, 15, h).getTime()
const now = hour(11)
const box = { id: 'm', name: 'Пробный', dose: '', stockUnit: 'piece', leftAt: day(-3), left: 100, expires: null, updatedAt: 123 }
const source = { id: 'r', person: 'p', medicineId: box.id, times: ['08:00', '20:00'], perTime: 1,
  since: day(-3), planFrom: day(-3), updatedAt: 123, scheduleUpdatedAt: 123 }
const state = async () => ({ courses: await getAllRegimens(), boxes: await getAllMedicines() })
const write = (next, expected, continuation) => putRegimen(next, false, true, { expected, continuation })
const conflict = { name: 'RegimenConflictError' }
async function setup(course = source) {
  useIndexedDbFactory(new IDBFactory())
  await saveSettings({ ...DEFAULT_SETTINGS, people: [{ id: 'p', name: 'Первый' }, { id: 'q', name: 'Второй' }], activePerson: 'p' })
  await putMedicine(box, false)
  await putMedicine({ ...box, id: 'other' }, false)
  await write(course, null)
}

export async function run() {
  installWebPlatform()
  const store = platform().storage
  const mark = markTakenAt(box, source, [dosing(box, source)], hour(8), now)
  const intake = () => store.putIntake(mark.regimen, mark.box, { expected: source, medicine: box })
  await setup()
  const stopped = { ...source, stoppedAt: now }
  // Никакого разрыва между проверкой и put. Обе вкладки имеют одну версию и один updatedAt.
  const results = await Promise.allSettled([write(stopped, source), write({ ...source, perTime: 2 }, source)])
  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].reason.name, conflict.name)
  await assert.rejects(intake(), conflict)
  await assert.rejects(write(source, stopped), conflict)
  await assert.rejects(write(source, null), conflict)
  const [stored] = await getAllRegimens()
  assert.deepEqual(stored, stopped)
  assert.deepEqual(buildReminders([dosing(box, stored)], now, { repeat: false, horizonDays: 2 }), [])
  console.log('  ok   Устаревший редактор и запоздалая отметка не возобновляют курс')

  await setup()
  await intake()
  const before = await state()
  await assert.rejects(write({ ...source, perTime: 2 }, source), conflict)
  await assert.rejects(intake(), conflict)
  assert.deepEqual(await state(), before)
  assert.deepEqual(before.courses[0].taken, [hour(8)])
  assert.equal(before.boxes.find(item => item.id === box.id).left, mark.box.left)
  assert.equal(dosesOn(before.courses[0], now, now)[0].takenAt, hour(8))
  console.log('  ok   Отметка и расход сохранены ровно один раз')

  await setup()
  const purchase = { ...box, left: 130 }
  await putMedicine(purchase, false)
  await assert.rejects(intake(), conflict)
  assert.deepEqual((await getAllRegimens())[0], source)
  assert.equal((await getAllMedicines()).find(item => item.id === box.id).left, 130)
  await putRegimen({ ...source, perTime: 2 }, false, true, { expected: source, medicine: box })
  assert.equal((await getAllMedicines()).find(item => item.id === box.id).left, 130)
  console.log('  ok   Приём не затирает одновременную покупку даже при одинаковом времени записи')

  for (const edit of [
    { name: 'Другой препарат' }, { dose: '20 мг' }, { form: 'Раствор' }, { inn: 'Другое вещество' },
    { maker: 'Другой производитель' }, { hidden: true }, { dropsPerMl: 40 },
    { stockUnit: 'ml', doseUnit: 'ml' }, { doseUnit: 'drop' },
  ]) {
    const pinned = { ...source, doseUnit: 'piece' }
    await setup(pinned)
    await store.saveMedicineEdit({ ...box, ...edit }, box)
    const snapshot = await state()
    await assert.rejects(putRegimen({ ...pinned, id: 'new' }, false, true, { expected: null, medicine: box }), /Препарат или его единицы/)
    await assert.rejects(putRegimen({ ...pinned, stoppedAt: day(1) }, false, true, {
      expected: pinned, medicine: box, continuation: { ...pinned, id: 'next', since: day(1), planFrom: day(1) },
    }), /Препарат или его единицы/)
    assert.deepEqual(await state(), snapshot)
  }
  console.log('  ok   Новое назначение и смена схемы отклоняют замену препарата или единиц в соседней вкладке')

  for (const history of [
    { taken: [hour(8)] }, { untaken: [hour(8)] }, { intakeState: { [hour(8)]: { at: now, taken: false } } },
    { foldedUntil: day(-2) }, { history: { '2026-07': { planned: 1, taken: 1 } } },
    { historyState: { version: 1, planned: { '2026-06-05': { count: 1, at: now } }, legacy: {} } },
  ]) {
    const original = { ...source, ...history }
    await setup(original)
    await assert.rejects(write({ ...original, person: 'q' }, original), /есть история/)
    await assert.rejects(write({ ...original, medicineId: 'other' }, original), /есть история/)
    assert.deepEqual(await getAllRegimens(), [original])
  }
  await setup()
  await write({ ...source, person: 'q', medicineId: 'other' }, source)
  assert.equal((await getAllRegimens())[0].person, 'q')
  console.log('  ok   Человек и коробка защищены для свежей, отменённой и свёрнутой истории')

  const previous = { ...source, autoDeduct: true, times: ['08:00'] }
  const closed = { ...previous, stoppedAt: day(1), endsAt: day(0) }
  const replacement = { ...previous, id: 'new', since: day(1), planFrom: day(1), perTime: 2 }
  await setup(previous)
  const add = IDBObjectStore.prototype.add
  IDBObjectStore.prototype.add = function (...args) {
    if (this.name === 'regimens') throw new DOMException('Проверка отката', 'QuotaExceededError')
    return add.apply(this, args)
  }
  try {
    await assert.rejects(write(closed, previous, replacement), { name: 'QuotaExceededError' })
    assert.deepEqual(await getAllRegimens(), [previous])
  } finally { IDBObjectStore.prototype.add = add }
  await write(closed, previous, replacement)
  const periods = (await getAllRegimens()).map(course => dosing(box, course))
  assert.equal(periods.length, 2)
  assert.equal(projectedLeft(box, periods, now), 96)
  assert.equal(projectedLeft(box, periods, new Date(2026, 7, 16, 11).getTime()), 94)
  assert.equal(periods.flatMap(course => dosesOn(course, day(1), now)).length, 1)
  await assert.rejects(write(closed, previous, { ...replacement, id: 'another' }), conflict)
  assert.equal((await getAllRegimens()).length, 2)
  console.log('  ok   Два периода записываются атомарно, прошлая доза сохраняется')

  const copy = parseJson(toJson({ medicines: [box], regimens: [closed, replacement],
    measurements: [], labs: [], settings: null, tombstones: [] }))
  const imported = copy.regimens.map(r => dosing(box, r))
  assert.equal(projectedLeft(box, imported, now), 96)
  assert.equal(projectedLeft(box, imported, new Date(2026, 7, 16, 11).getTime()), 94)
  const oldClient = { ...previous, updatedAt: now + 5000, scheduleUpdatedAt: now + 5000 }
  const merged = mergeRegimen(copy.regimens.find(r => r.id === previous.id), oldClient)
  assert.equal(merged.stoppedAt, day(1))
  assert.deepEqual(dosesOn(merged, day(1), now), [])
  console.log('  ok   Импорт и поздний обмен не продлевают исходную схему за границу периода')

  const late = dosing(box, { ...closed, times: ['23:59'], autoDeduct: false })
  const lateSeries = list => buildReminders(list, hour(23), { repeat: true, horizonDays: 1 })
  assert.equal(lateSeries([late]).length, 1, 'После смены периода повтор старой дозы недопустим')
  const second = dosing({ ...box, id: 'm2', name: 'Второй' },
    { ...source, medicineId: 'm2', id: 'r2', times: ['23:59'], autoDeduct: true })
  const [first, ...repeats] = lateSeries([late, second])
  assert(first.markable && first.details.includes(box.name))
  assert(repeats.length > 0)
  for (const repeat of repeats) {
    assert(!repeat.markable && !repeat.details.includes(box.name) && !repeat.body.includes(box.name))
    assert(repeat.details.includes(second.name))
  }
  console.log('  ok   Повторы после полуночи сохраняют только действующие препараты и действия')

  const marked = { ...source, times: ['08:00'], taken: [hour(8)] }
  const morning = { ...marked, stoppedAt: now }
  const evening = { ...source, id: 'eve', times: ['20:00'], since: day(0), planFrom: day(0) }
  await setup(marked)
  await write(morning, marked, evening)
  const both = (await getAllRegimens()).map(course => dosing(box, course))
  assert.equal(adherence(both, day(0), now).taken, 1)
  assert.deepEqual(buildReminders(both, now, { repeat: false, horizonDays: 1 }).map(row => row.slot), ['20:00'])
  assert.deepEqual(both.flatMap(course => dosesOn(course, day(0), now)).map(slot => slot.takenAt).sort(), [hour(8), null])
  console.log('  ok   Утренняя отметка остаётся в истории и не отменяет вечернее напоминание')
  return 0
}
