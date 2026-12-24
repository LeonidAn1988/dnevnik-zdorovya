import { diaryTransaction } from './diaryWrites'
import type { Medicine, Regimen, Tombstone } from '../../types'
import { doseUnitOf, stockUnitOf } from '../../logic/units'

const stockFields: (keyof Medicine)[] = [
  'left', 'leftAt', 'stockUpdatedAt', 'stockUnit', 'doseUnit', 'packSize', 'dropsPerMl',
  'manualDeductions', 'stockLedgerVersion', 'expires', 'stockLots',
]
const stockConflict = 'Запас изменился в другом окне. Откройте аптечку заново и проверьте остаток.'
const conflict = 'Состав аптечки изменился. Откройте карточку заново и проверьте данные.'

function persisted({ defaultSupplyWarningDays: _supply, defaultExpiryWarningDays: _expiry, ...box }: Medicine): Medicine {
  return box
}

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => equal(Reflect.get(a, key), Reflect.get(b, key)))
}

function changed(a: Medicine, b: Medicine, field: keyof Medicine): boolean {
  if (field === 'stockUnit') return stockUnitOf(a) !== stockUnitOf(b)
  if (field === 'doseUnit') return doseUnitOf(a) !== doseUnitOf(b)
  return !equal(a[field], b[field])
}

/** Three-way merge for independent fields. Quantities and units are one edit. */
function combine(current: Medicine, base: Medicine, draft: Medicine): Medicine {
  if (base.id !== current.id || draft.id !== current.id) throw new Error(conflict)
  const stockEdit = stockFields.some(key => changed(base, draft, key))
  if (stockEdit && stockFields.some(key => changed(base, current, key))) throw new Error(stockConflict)
  const result = { ...current }
  for (const key of new Set([...Object.keys(base), ...Object.keys(draft)] as (keyof Medicine)[])) {
    if (key === 'updatedAt' || !changed(base, draft, key)) continue
    if (changed(base, current, key) && changed(current, draft, key)) throw new Error(conflict)
    Object.assign(result, { [key]: draft[key] })
  }
  // Pin explicit units when the form or user resolves a legacy inference.
  if (draft.stockUnit && !result.stockUnit) result.stockUnit = stockUnitOf(draft)
  if (draft.doseUnit && !result.doseUnit) result.doseUnit = doseUnitOf(draft)
  return result
}

type Stores = { boxes: IDBObjectStore; courses: IDBObjectStore; deleted: IDBObjectStore }

function mutate<T>(db: IDBDatabase, id: string, operation: (stores: Stores, current: Medicine | undefined, linked: Regimen[]) => T) {
  return new Promise<T>((resolve, reject) => {
    const tx = diaryTransaction(db, ['medicines', 'regimens', 'tombstones'], 'readwrite')
    const boxes = tx.objectStore('medicines')
    const courses = tx.objectStore('regimens')
    const deleted = tx.objectStore('tombstones')
    let value: T, error: unknown
    tx.onabort = () => reject(error ?? tx.error ?? new Error('Изменения отменены. Проверьте аптечку.'))
    tx.oncomplete = () => resolve(value)
    const previous = boxes.get(id)
    const removed = deleted.get(id)
    const all = courses.getAll()
    all.onsuccess = () => {
      try {
        if (removed.result) throw new Error('Препарат удалён на другом устройстве. Вернитесь в аптечку и обновите список.')
        value = operation({ boxes, courses, deleted }, previous.result, (all.result as Regimen[]).filter(row => row.medicineId === id))
      } catch (caught) { error = caught; tx.abort() }
    }
  })
}

export function saveMedicineEdit(db: IDBDatabase, draft: Medicine, expected?: Medicine) {
  return mutate(db, draft.id, ({ boxes, courses }, current, linked) => {
    if (!!current !== !!expected) throw new Error(conflict)
    const box = current && expected ? combine(current, persisted(expected), persisted(draft)) : persisted(draft)
    const now = Math.max(Date.now(), (current?.updatedAt ?? 0) + 1)
    const unitsChanged = current && (stockUnitOf(current) !== stockUnitOf(box) || doseUnitOf(current) !== doseUnitOf(box))
    const updated = linked.map(course => {
      if (!current || !unitsChanged || course.doseUnit) return course
      const next = {
        ...course, doseUnit: doseUnitOf(current), updatedAt: Math.max(now, (course.updatedAt ?? 0) + 1),
        scheduleUpdatedAt: course.scheduleUpdatedAt ?? course.updatedAt ?? 0,
      }
      courses.put(next)
      return next
    })
    box.updatedAt = now
    boxes.put(box)
    return { box, linked: updated }
  })
}

export function deleteMedicineWithCourses(db: IDBDatabase, expected: Medicine, reviewed: readonly Regimen[], by: string) {
  return mutate(db, expected.id, ({ boxes, courses, deleted }, current, linked) => {
    if (!current || !equal(current, persisted(expected)) || linked.length !== reviewed.length ||
        linked.some(course => !equal(course, reviewed.find(row => row.id === course.id)))) throw new Error(conflict)
    const at = Date.now()
    for (const row of linked) {
      courses.delete(row.id)
      deleted.put({ id: row.id, kind: 'regimen', at, by } satisfies Tombstone)
    }
    boxes.delete(current.id)
    deleted.put({ id: current.id, kind: 'medicine', at, by } satisfies Tombstone)
  })
}
