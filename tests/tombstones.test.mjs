/**
 * Следы удалений: удалённое не возвращается.
 *
 * Без надгробий удаление в этом приложении не держится. Записям прибора мы
 * присваиваем детерминированные идентификаторы, а выгрузка отдаёт всю память
 * целиком каждый раз — значит, стёртое руками измерение приходило обратно при
 * следующей же выгрузке. То же с копией: восстановился — и удалённое снова
 * здесь.
 *
 * Проверяется весь путь, а не одна функция: удаление, попытка записать то же
 * самое заново, перенос надгробий в копию и применение чужих надгробий.
 */
import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import {
  installWebPlatform,
  useIndexedDbFactory,
  getAllMeasurements,
  putMeasurements,
  addNewMeasurements,
  deleteMeasurement,
  getAllMedicines,
  putMedicine,
  deleteMedicine,
  getAllTombstones,
  saveTombstones,
  toJson,
  parseJson,
} from './build/api.mjs'

const измерение = (id, ts) => ({ id, kind: 'bp', ts, user: 1, source: 'device', sys: 130, dia: 85, bpm: 70 })

export async function run() {
  let failures = 0
  const check = (name, condition, detail = '') => {
    if (condition) console.log(`  ok   ${name}`)
    else {
      console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`)
      failures++
    }
  }

  installWebPlatform()
  useIndexedDbFactory(new IDBFactory())

  await putMeasurements([измерение('d1-100', 100_000), измерение('d1-200', 200_000)])
  check('две записи легли', (await getAllMeasurements()).length === 2)

  await deleteMeasurement('d1-100')
  check('после удаления осталась одна', (await getAllMeasurements()).length === 1)

  const graves = await getAllTombstones()
  check('надгробие поставлено', graves.length === 1 && graves[0].id === 'd1-100', JSON.stringify(graves))
  check('надгробие знает вид записи', graves[0]?.kind === 'measurement')
  check('надгробие знает время', Number.isFinite(graves[0]?.at))

  // Главное: повторная выгрузка с прибора приносит ту же запись снова.
  await putMeasurements([измерение('d1-100', 100_000), измерение('d1-300', 300_000)])
  const после = await getAllMeasurements()
  check('удалённое не вернулось при повторной выгрузке', !после.some((m) => m.id === 'd1-100'), JSON.stringify(после.map((m) => m.id)))
  check('новое при этом добавилось', после.some((m) => m.id === 'd1-300'))

  // ── препараты ────────────────────────────────────────────────────────────
  await putMedicine({ id: 'm1', name: 'Конкор', dose: '2,5 мг' })
  await deleteMedicine('m1')
  await putMedicine({ id: 'm1', name: 'Конкор', dose: '2,5 мг' })
  check('удалённый препарат не вернулся', (await getAllMedicines()).length === 0)
  check('надгробий стало два', (await getAllTombstones()).length === 2)

  // ── копия ────────────────────────────────────────────────────────────────
  const файл = toJson({
    measurements: await getAllMeasurements(),
    medicines: [],
    tombstones: await getAllTombstones(),
    settings: null,
  })
  const разобрано = parseJson(файл)
  check('копия несёт надгробия', разобрано.tombstones.length === 2, JSON.stringify(разобрано.tombstones))
  check('копия несёт записи', разобрано.measurements.length === 2)

  // Старый файл без надгробий читается по-прежнему — иначе копии, сделанные
  // до этой версии, стали бы нечитаемыми.
  const старый = JSON.stringify({ format: 'omron-bp/v3', measurements: [измерение('d1-500', 500_000)] })
  check('файл без надгробий читается', parseJson(старый).tombstones.length === 0)

  // Мусор в надгробиях не должен удалять записи: чужое или испорченное
  // надгробие — это потеря данных.
  const кривой = JSON.stringify({
    format: 'omron-bp/v3',
    measurements: [],
    tombstones: [{ id: 'ok', kind: 'measurement', at: 1 }, { id: 5 }, null, { kind: 'measurement', at: 1 }, { id: 'x', kind: 'что-то', at: 1 }],
  })
  check('кривые надгробия отброшены, целое оставлено', parseJson(кривой).tombstones.length === 1)

  // ── чужие надгробия ──────────────────────────────────────────────────────
  await saveTombstones([{ id: 'd1-300', kind: 'measurement', at: Date.now() }])
  await deleteMeasurement('d1-300')
  await putMeasurements([измерение('d1-300', 300_000)])
  check('чужое надгробие тоже держит', !(await getAllMeasurements()).some((m) => m.id === 'd1-300'))

  useIndexedDbFactory(new IDBFactory())
  const deleted = измерение('deleted', 100_000)
  const existing = измерение('existing', 200_000)
  const first = { ...измерение('concurrent', 300_000), sys: 121, person: 'a', updatedAt: 42 }
  const duplicate = { ...first, sys: 147, person: 'b' }
  await putMeasurements([deleted, existing])
  await deleteMeasurement(deleted.id)
  const [firstImport, secondImport] = await Promise.all([
    addNewMeasurements([deleted, { ...existing, sys: 166 }, first, duplicate], false),
    addNewMeasurements([duplicate]),
  ])
  assert.deepEqual(firstImport, [first])
  assert.deepEqual(secondImport, [])
  assert.deepEqual((await getAllMeasurements()).map(({ id, sys, person }) => [id, sys, person]),
    [[existing.id, 130, undefined], [first.id, 121, 'a']])

  const originalAdd = IDBObjectStore.prototype.add
  IDBObjectStore.prototype.add = function (item) {
    if (item.id === 'abort') throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
    return originalAdd.call(this, item)
  }
  try {
    await assert.rejects(addNewMeasurements([измерение('before-abort', 400_000), измерение('abort', 500_000)]), /Synthetic quota failure/)
    assert.equal((await getAllMeasurements()).length, 2)
  } finally { IDBObjectStore.prototype.add = originalAdd }
  console.log('  ok   импорт считает зафиксированные вставки и сохраняет первые записи, надгробия и целостность партии')

  return failures
}
