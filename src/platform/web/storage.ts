/**
 * Реализация StoragePort поверх IndexedDB.
 *
 * Здесь же живёт миграция схемы: версия 1 знала только давление и не хранила вид
 * измерения, версия 2 добавила сахар, версия 3 — аптечку, версия 4 — следы
 * удалённых записей, версия 5 отделила курс приёма от коробки. Потеря данных
 * при обновлении — одна из самых частых жалоб на приложения этого класса,
 * поэтому миграция покрыта отдельным тестом (tests/migration.test.mjs).
 */

import { diaryTransaction } from './diaryWrites'
import type { GlucoseReading, LabPhoto, LabTest, Measurement, Medicine, Regimen, Settings, Tombstone } from '../../types'
import type { LabDeletion, StoragePort } from '../ports'
import { deleteMedicineWithCourses, saveMedicineEdit } from './medicineEdits'
import type { LegacyMedicine } from '../../logic/split'
import { splitBox } from '../../logic/split'
import { hasIntakeHistory, RegimenConflictError, sameCourseMedicine } from '../../logic/regimen'
import { accumulateMergeLog, emptyMergeLog, FamilyDeletedPersonError, FamilyRosterError, mergeDiary, type Diary, type MergeResult } from '../../logic/merge'
import { collapsePersonal, mergePeople, personDeletionBlockers, ProfileChangedError, readingOwnerId } from '../../logic/people'
import { normalizeSettings } from '../../logic/settings'
import { restoreDiary, type RestoreResult } from '../../logic/restore'
import {
  CGM_SAMPLES, CGM_SESSIONS, clearCgmHistory, createCgmStores,
  importCgmHistory, listCgmSeries, previewCgmHistory, readCgmSeries, upgradeCgmArchive, writeRoster,
} from './cgm'

const DB_NAME = 'omron-bp'
const DB_VERSION = 9
const MEASUREMENTS = 'readings'
const META = 'meta'
export const ACCOUNT_STATE = 'account.sync.v1'
export const AUTO_PAUSE = { family: 'account.pause.family', backup: 'account.pause.backup' } as const
const DELETED_PROFILES = 'deletedProfiles'
const MEDICINES = 'medicines'
const TOMBSTONES = 'tombstones'
const REGIMENS = 'regimens'
const LABS = 'labs'
const LAB_PHOTOS = 'labPhotos'
const DIARY_STORES = [MEASUREMENTS, MEDICINES, REGIMENS, LABS, TOMBSTONES, META]

/** Queue before reading family data. The check and the attempted export or
 * merge must use the same transaction, including for a stale tab. */
function requireFamilyAccess(tx: IDBTransaction, abort: (error: Error) => void) {
  const meta = tx.objectStore(META)
  const linked = meta.getKey(ACCOUNT_STATE)
  const paused = meta.getKey(AUTO_PAUSE.family)
  paused.onsuccess = () => {
    if (linked.result !== undefined || paused.result !== undefined) {
      abort(new FamilyRosterError('Семейный обмен приостановлен. Проверьте подключения в настройках.'))
    }
  }
}

// Все поля обоих видов измерения скалярные. Даже при совпадении updatedAt
// сверяем значения и состав полей, независимо от порядка ключей после импорта.
function sameMeasurement(current: Measurement, expected: Measurement): boolean {
  const fields = Object.entries(expected)
  return Object.keys(current).length === fields.length &&
    fields.every(([key, value]) => Object.hasOwn(current, key) && Object.is(Reflect.get(current, key), value))
}

// Смена кнопки прибора меняет владельца старых измерений, но не updatedAt.
// И при правке, и при удалении берём состав семьи из транзакции записи.
function sameMeasurementOwner(people: Settings['people'] | undefined, current: Measurement, owner?: string): boolean {
  return owner === undefined || owner === (people?.length ? readingOwnerId(people, current) : current.person)
}

/** До 0.70 ключ глюкометра включал только кнопку тонометра и секунду.
 * Чужой прибор в эту же секунду — отдельное измерение. Коллизию одной
 * записи с другим владельцем или значением нельзя считать повтором.
 * Заметку и момент еды человек мог уточнить после загрузки. */
function matchesMeterReading(people: Settings['people'] | undefined, saved: Measurement, incoming: GlucoseReading) {
  if (saved.id !== incoming.id && saved.device && saved.device !== incoming.device) return false
  if (saved.kind !== 'glucose' || saved.source !== 'device' || saved.device !== incoming.device) {
    throw new Error('Выгрузка отменена. Не удалось различить источники замеров с одинаковым временем. Проверьте историю сахара.')
  }
  const owners = people?.filter(p => p.deviceUser === saved.user)
  const owner = saved.person ?? (owners?.length === 1 ? owners[0].id : null)
  if (!owner || owner !== incoming.person) {
    throw new ProfileChangedError('Выгрузка отменена. Замер глюкометра уже есть в дневнике. Проверьте, кому он принадлежит.')
  }
  if ((saved.meterMmol ?? saved.mmol) !== incoming.mmol) {
    throw new Error('Выгрузка отменена. Значение сахара в дневнике отличается от показания глюкометра. Сверьте историю с прибором.')
  }
  return true
}

// Две операции могут получить одну миллисекунду updatedAt. Сверяем также
// всю вложенную историю, расписание и расход, независимо от порядка ключей.
export function sameSnapshot(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((value, i) => sameSnapshot(value, b[i]))
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && sameSnapshot(Reflect.get(a, key), Reflect.get(b, key)))
}

function assertCourseWrite(actual: Regimen | undefined, expected: Regimen | null, item: Regimen) {
  if (!sameSnapshot(actual ?? null, expected) || (actual?.stoppedAt !== undefined &&
      (item.stoppedAt === undefined || item.stoppedAt > actual.stoppedAt))) {
    throw new RegimenConflictError(actual?.stoppedAt !== undefined)
  }
  if (actual && hasIntakeHistory(actual) &&
      (actual.medicineId !== item.medicineId || (actual.person && actual.person !== item.person))) {
    throw new Error('В курсе есть история. Для другого человека или препарата создайте новый курс.')
  }
}

/** Ordinary writes do not guess a new owner after a profile changes. */
function withCurrentProfiles(
  transaction: IDBTransaction,
  ids: readonly (string | undefined)[],
  write: (people: Settings['people'] | undefined) => void,
  abort: (error: unknown) => void,
) {
  const roster = transaction.objectStore(META).get('settings')
  roster.onsuccess = () => {
    try {
      const people = (roster.result as Partial<Settings> | undefined)?.people
      // Old databases without a roster still accept their pre-profile data.
      if (people?.length && ids.some(id => id && !people.some(person => person.id === id))) {
        throw new ProfileChangedError()
      }
      write(people)
    } catch (error) { abort(error) }
  }
}

/** Old archives can have references to profiles that were merged. Keep those entries. */
function hasNewMissingOwner(
  next: readonly { id: string; person?: string }[] | undefined,
  before: readonly { id: string; person?: string }[] | undefined,
  owners: ReadonlySet<string>,
): boolean {
  const oldOwners = new Map((before ?? []).map(item => [item.id, item.person]))
  return (next ?? []).some(item => item.person && !owners.has(item.person) && oldOwners.get(item.id) !== item.person)
}

/** All requests are queued together; callback remains inside the IDB transaction. */
function readSnapshot(transaction: IDBTransaction, fallback: Pick<Settings, 'people' | 'mergedPeople'>,
  done: (diary: Diary, settings: Partial<Settings>) => void) {
  const requests = DIARY_STORES.map(name => name === META
    ? transaction.objectStore(name).get('settings') : transaction.objectStore(name).getAll())
  let remaining = requests.length
  for (const request of requests) request.onsuccess = () => {
    if (--remaining) return
    const settings = (requests[5].result ?? {}) as Partial<Settings>
    done({ measurements: requests[0].result, medicines: requests[1].result,
      regimens: requests[2].result, labs: requests[3].result, tombstones: requests[4].result,
      people: settings.people ?? fallback.people }, settings)
  }
}

let dbPromise: Promise<IDBDatabase> | null = null

/** Точка подмены для тестов: в Node глобального indexedDB нет. */
let factory: IDBFactory | null = null
export function useIndexedDbFactory(next: IDBFactory) {
  factory = next
  dbPromise = null
}

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = (factory ?? indexedDB).open(DB_NAME, DB_VERSION)
    let abandoned = false
    const rejectOpen = (error: unknown) => {
      if (dbPromise === pending) dbPromise = null
      reject(error)
    }
    request.onblocked = () => {
      abandoned = true
      rejectOpen(new Error('Закройте другие окна дневника и повторите открытие.'))
    }

    request.onupgradeneeded = (event) => {
      const db = request.result
      const store = db.objectStoreNames.contains(MEASUREMENTS)
        ? request.transaction!.objectStore(MEASUREMENTS)
        : db.createObjectStore(MEASUREMENTS, { keyPath: 'id' })

      if (!store.indexNames.contains('ts')) store.createIndex('ts', 'ts')
      if (!store.indexNames.contains('user')) store.createIndex('user', 'user')
      if (!store.indexNames.contains('kind')) store.createIndex('kind', 'kind')
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META)
      // Версия 3: аптечка. Отдельное хранилище — препарат не измерение, у него
      // нет момента времени и он не попадает ни в графики, ни в отчёт.
      if (!db.objectStoreNames.contains(MEDICINES)) db.createObjectStore(MEDICINES, { keyPath: 'id' })
      // Версия 4: следы удалений. Отдельное хранилище, а не поле в записи —
      // см. пояснение у `allTombstones` в описании порта.
      if (!db.objectStoreNames.contains(TOMBSTONES)) db.createObjectStore(TOMBSTONES, { keyPath: 'id' })
      // Версия 5: курс приёма отдельно от коробки. Проверка на существование, а
      // не ветка по `oldVersion`, — тогда путь с версий 1, 2, 3 и 4 одинаково
      // доезжает, и повторный запуск обработчика ничего не ломает.
      // Версия 6: анализы. Отдельное хранилище и никакой переделки старого:
      // до этой версии анализов не существовало, переносить нечего.
      if (!db.objectStoreNames.contains(LABS)) db.createObjectStore(LABS, { keyPath: 'id' })
      // Версия 7: снимки бланков. Отдельное хранилище с указателем на анализ:
      // иначе чтение списка анализов тянуло бы за собой мегабайты.
      if (!db.objectStoreNames.contains(LAB_PHOTOS)) {
        db.createObjectStore(LAB_PHOTOS, { keyPath: 'id' }).createIndex('labId', 'labId')
      }
      if (event.oldVersion < 8) createCgmStores(db)
      // Версия 9: индекс UTC и независимые локальные номера рядов CGM.
      if (event.oldVersion < 9) upgradeCgmArchive(request.transaction!)
      if (!db.objectStoreNames.contains(REGIMENS)) {
        db.createObjectStore(REGIMENS, { keyPath: 'id' })
        // Разбираем то, что уже лежит: у старой коробки поля курса внутри.
        // Человек берётся из её же `owner`, а у коробок, заведённых до
        // появления людей, — из настроек дневника: они читаются здесь же, в
        // той же транзакции обновления.
        if (event.oldVersion > 0 && db.objectStoreNames.contains(MEDICINES)) {
          const коробки = request.transaction!.objectStore(MEDICINES)
          const курсы = request.transaction!.objectStore(REGIMENS)
          // Настройки читаются здесь же: транзакция обновления охватывает все
          // хранилища. Без человека курс завести не из чего, а терять «чьё
          // это» и расписание нельзя — у коробок, заведённых до появления
          // людей, владельца в поле нет.
          const спросить = request.transaction!.objectStore(META).get('settings')
          спросить.onsuccess = () => {
            const н = спросить.result as Partial<Settings> | undefined
            const кому = н?.activePerson ?? н?.people?.[0]?.id ?? null
            коробки.openCursor().onsuccess = (cursorEvent) => {
              const cursor = (cursorEvent.target as IDBRequest<IDBCursorWithValue>).result
              if (!cursor) return
              const { box, regimen } = splitBox(cursor.value as LegacyMedicine, кому)
              cursor.update(box)
              if (regimen) курсы.put(regimen)
              cursor.continue()
            }
          }
        }
      }

      // До версии 2 вид измерения не хранился — все записи были про давление.
      if (event.oldVersion > 0 && event.oldVersion < 2) {
        store.openCursor().onsuccess = (cursorEvent) => {
          const cursor = (cursorEvent.target as IDBRequest<IDBCursorWithValue>).result
          if (!cursor) return
          const value = cursor.value as Partial<Measurement>
          if (!value.kind) cursor.update({ ...value, kind: 'bp' })
          cursor.continue()
        }
      }
    }

    request.onsuccess = () => {
      const db = request.result
      if (abandoned) { db.close(); return }
      db.onversionchange = () => {
        db.close()
        if (dbPromise === pending) dbPromise = null
      }
      resolve(db)
    }
    request.onerror = () => rejectOpen(request.error)
  })
  dbPromise = pending
  return pending
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = diaryTransaction(db, store, mode)
        const request = run(transaction.objectStore(store))
        // Ответ — по завершении транзакции, а не по успеху запроса: запрос
        // успевает отработать до фиксации, и «сохранено» уходило раньше, чем
        // данные оказывались на диске. Настройки так терялись молча.
        let result: T
        request.onsuccess = () => {
          result = request.result
        }
        request.onerror = () => reject(request.error)
        transaction.oncomplete = () => resolve(result)
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error ?? new Error('транзакция прервана'))
      }),
  )
}

/** Cascade photo deletion within its parent's transaction. */
function deletePhotosIn(transaction: IDBTransaction, labId: string, fail: (error: unknown) => void) {
  const request = transaction.objectStore(LAB_PHOTOS).index('labId').openCursor(labId)
  request.onsuccess = () => {
    try { const cursor = request.result; if (cursor) { cursor.delete(); cursor.continue() } }
    catch (error) { fail(error) }
  }
}

/**
 * Удалить запись и оставить след — одной транзакцией.
 *
 * Порознь это два действия, и между ними приложение может закрыться. Удаление
 * без следа означает, что запись вернётся при следующей выгрузке или из копии,
 * то есть человек удалил, а оно осталось. Такое лучше не делать вовсе, чем
 * делать наполовину, поэтому либо оба, либо ни одного.
 */
async function deleteWithTombstone(
  store: string, id: string, kind: Tombstone['kind'], at: number,
  measurement?: { expected: Measurement; owner?: string },
  lab?: LabDeletion,
) {
  const db = await openDb()
  // Автор удаления нужен слиянию: чужое решение нельзя ни молча применить, ни
  // молча отбросить, а «неизвестно чьё» считается своим.
  const by = await installIdOf(db)
  await new Promise<void>((resolve, reject) => {
    const stores = [store, TOMBSTONES]
    if (kind === 'lab') stores.push(LAB_PHOTOS)
    if (measurement) stores.push(META)
    const transaction = diaryTransaction(db, stores, 'readwrite')
    let failure: unknown
    const abort = (error: unknown) => { failure = error; transaction.abort() }
    const records = transaction.objectStore(store)
    const graves = transaction.objectStore(TOMBSTONES)
    const remove = () => {
      records.delete(id)
      graves.put({ id, kind, at, by } satisfies Tombstone)
    }
    if (measurement) {
      // Пока открыт редактор, могла измениться как строка, так и привязка
      // старого замера к кнопке тонометра. Проверяем оба в этой транзакции.
      const { expected, owner } = measurement
      const current = records.get(id)
      const grave = graves.getKey(id)
      const roster = transaction.objectStore(META).get('settings')
      roster.onsuccess = () => {
        try {
          if (grave.result !== undefined || !current.result) {
            throw new Error('Измерение больше недоступно. Удаление отменено. Откройте историю заново.')
          }
          const people = (roster.result as Partial<Settings> | undefined)?.people
          if (!sameMeasurement(current.result, expected) || !sameMeasurementOwner(people, current.result, owner)) {
            throw new Error('Измерение изменилось. Удаление отменено. Откройте запись заново в истории.')
          }
          remove()
        } catch (error) { abort(error) }
      }
    } else if (kind === 'lab' && lab) {
      // The exact set of photos belongs to the reviewed deletion. Comparing
      // the count alone would miss one removal and one concurrent addition.
      const current = records.get(id)
      const grave = graves.getKey(id)
      const photos = transaction.objectStore(LAB_PHOTOS).index('labId').getAllKeys(id)
      photos.onsuccess = () => {
        try {
          if (grave.result !== undefined || !sameSnapshot(current.result, lab.expected)) {
            throw new Error('Анализ изменился или удалён. Проверьте обновлённый список.')
          }
          if (!sameSnapshot(photos.result, [...lab.photoIds].sort())) {
            throw new Error('Список снимков изменился. Просмотрите снимки перед удалением анализа.')
          }
          deletePhotosIn(transaction, id, abort)
          remove()
        } catch (error) { abort(error) }
      }
    } else {
      if (kind === 'lab') deletePhotosIn(transaction, id, abort)
      remove()
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(failure ?? transaction.error)
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Удаление прервано'))
  })
}

/** Идентификатор установки: заводится при первом обращении и живёт вечно. */
function installIdOf(db: IDBDatabase): Promise<string> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(META, 'readwrite')
    const store = transaction.objectStore(META)
    const ask = store.get('install')
    ask.onsuccess = () => {
      const было = ask.result as string | undefined
      if (было) {
        resolve(было)
        return
      }
      const id = `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
      store.put(id, 'install')
      resolve(id)
    }
    transaction.onerror = () => reject(transaction.error)
  })
}

export const webStorage: StoragePort = {
  async previewCgmHistory(person, history) {
    return previewCgmHistory(await openDb(), META, person, history)
  },
  async importCgmHistory(person, history, expected) {
    return importCgmHistory(await openDb(), META, person, history, expected)
  },
  countCgmSamples(person) {
    return tx(CGM_SAMPLES, 'readonly', store => store.index('person').count(person))
  },
  async listCgmSeries(person) {
    return listCgmSeries(await openDb(), META, person)
  },
  async readCgmSeries(person, sensor, window, expectedReference) {
    return readCgmSeries(await openDb(), META, person, sensor, window, expectedReference)
  },
  async clearCgmHistory(person, expected, source) {
    await clearCgmHistory(await openDb(), person, expected, source)
  },

  async restoreBackup(incoming, fallback) {
    const db = await openDb()
    return new Promise<RestoreResult>((resolve, reject) => {
      const transaction = diaryTransaction(db, [...DIARY_STORES, LAB_PHOTOS, CGM_SESSIONS], 'readwrite')
      let result: RestoreResult
      let failure: unknown
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Копия не восстановлена'))
      readSnapshot(transaction, fallback, (current, settings) => {
        const cgmCount = transaction.objectStore(CGM_SESSIONS).count()
        cgmCount.onsuccess = () => {
          try {
            result = restoreDiary(current, { ...fallback, ...settings }, incoming, { hasCgmHistory: cgmCount.result > 0 })
            const buried = new Set(result.tombstones.map(t => t.id))
            for (const [name, before, after] of [
              [MEASUREMENTS, current.measurements, result.measurements],
              [MEDICINES, current.medicines, result.medicines],
              [REGIMENS, current.regimens, result.regimens],
              [LABS, current.labs, result.labs],
            ] as const) {
              const store = transaction.objectStore(name)
              for (const item of before) if (buried.has(item.id)) store.delete(item.id)
              for (const item of after) store.put(item)
            }
            for (const grave of result.tombstones) {
              transaction.objectStore(TOMBSTONES).put(grave)
              if (grave.kind === 'lab') deletePhotosIn(transaction, grave.id, error => { failure = error; transaction.abort() })
            }
            writeRoster(transaction, META, result.settings, error => { failure = error; transaction.abort() })
          } catch (error) { failure = error; transaction.abort() }
        }
      })
    })
  },
  async readDiary(fallback) {
    const db = await openDb()
    return new Promise<Diary>((resolve, reject) => {
      const transaction = db.transaction(DIARY_STORES, 'readonly')
      let result: Diary, failure: unknown
      requireFamilyAccess(transaction, error => { failure = error; transaction.abort() })
      readSnapshot(transaction, fallback, diary => { result = diary })
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Чтение дневника прервано'))
    })
  },

  async mergeFamily(incoming, fallback, isCurrent = () => true) {
    const db = await openDb()
    return new Promise<MergeResult | null>((resolve, reject) => {
      const transaction = diaryTransaction(db, [...DIARY_STORES, LAB_PHOTOS, CGM_SESSIONS], 'readwrite')
      let result: MergeResult | null = null
      let failure: unknown
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Слияние дневника прервано'))
      requireFamilyAccess(transaction, error => { failure = error; transaction.abort() })
      const deleted = transaction.objectStore(META).get(DELETED_PROFILES)
      readSnapshot(transaction, fallback, (current, settings) => {
        try {
          if (!isCurrent()) return
          const currentIds = new Set(current.people.map(person => person.id))
          const deletedIds = new Set<string>(deleted.result ?? [])
          const redirects = { ...fallback.mergedPeople, ...settings.mergedPeople }
          const log = emptyMergeLog()
          let diary = current
          for (const source of Array.isArray(incoming) ? incoming : [incoming]) {
            const merged = mergeDiary(diary, source, redirects)
            accumulateMergeLog(log, merged.log)
            diary = merged
          }
          result = { ...diary, log }
          // A deliberate restore can make a previously deleted profile current again.
          if (result.people.some(({ id }) => !currentIds.has(id) && deletedIds.has(id))) {
            throw new FamilyDeletedPersonError()
          }
          const buried = new Set(result.tombstones.map(grave => grave.id))
          for (const [name, before, after] of [
            [MEASUREMENTS, current.measurements, result.measurements],
            [MEDICINES, current.medicines, result.medicines],
            [REGIMENS, current.regimens, result.regimens],
            [LABS, current.labs, result.labs],
          ] as const) {
            const store = transaction.objectStore(name)
            for (const item of before) if (buried.has(item.id)) store.delete(item.id)
            for (const item of after) store.put(item)
          }
          for (const grave of result.tombstones) {
            transaction.objectStore(TOMBSTONES).put(grave)
            if (grave.kind === 'lab') {
              const photos = transaction.objectStore(LAB_PHOTOS).index('labId').openCursor(grave.id)
              photos.onsuccess = () => {
                try {
                  const cursor = photos.result
                  if (cursor) { cursor.delete(); cursor.continue() }
                } catch (error) { failure = error; transaction.abort() }
              }
            }
          }
          // Device preferences remain local; only add people discovered by the merge.
          writeRoster(transaction, META, { ...settings, people: result.people }, error => { failure = error; transaction.abort() })
        } catch (error) { failure = error; transaction.abort() }
      })
    })
  },

  async allMeasurements() {
    const rows = await tx<Measurement[]>(MEASUREMENTS, 'readonly', (s) => s.getAll())
    return rows.sort((a, b) => a.ts - b.ts)
  },

  /**
   * Запись измерений. Удалённое обратно не пускаем.
   *
   * Проверка стоит здесь, а не в вызывающем коде, и это не перестраховка.
   * Записей прибора у нас детерминированные идентификаторы, и выгрузка отдаёт
   * всю память целиком каждый раз — значит, удалённое руками измерение
   * возвращалось бы при каждой следующей выгрузке. Через этот метод проходят
   * все пути записи: и прибор, и восстановление из копии, и ручной ввод.
   * Отфильтровав здесь, забыть фильтр где-то ещё уже нельзя.
   */
  async putMeasurements(items, stamp = true, requireWrite = false, expected, owner) {
    if (expected) {
      if (items.length !== 1 || items[0].id !== expected.id || items[0].kind !== expected.kind ||
          items[0].person !== expected.person || items[0].user !== expected.user) {
        throw new Error('Проверьте измерение и его владельца. Правка не сохранена.')
      }
      // Зафиксировать оба объекта до первого await, пока редактор не продолжил ввод.
      expected = { ...expected }
      if (!stamp) items = [{ ...items[0] }]
    }
    if (items.length === 0) return
    const now = Date.now()
    if (stamp) items = items.map((item) => ({ ...item, updatedAt: now }))
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, MEASUREMENTS, TOMBSTONES], 'readwrite')
      const store = transaction.objectStore(MEASUREMENTS)
      const graves = transaction.objectStore(TOMBSTONES)
      let failure: unknown
      const abort = (error: unknown) => { failure = error; transaction.abort() }
      withCurrentProfiles(transaction, items.map(item => item.person), people => {
        for (const item of items) {
          // Запросы в транзакции выполняются по порядку. К моменту ответа
          // об удалении уже известна последняя зафиксированная версия строки.
          const current = expected ? store.get(item.id) : null
          const ask = graves.get(item.id)
          ask.onsuccess = () => {
            try {
              if (ask.result && (requireWrite || expected)) throw new Error('Измерение уже удалено. Правка не сохранена. Введённые данные остались в форме.')
              if (expected) {
                if (!current?.result) throw new Error('Измерение больше недоступно. Правка не сохранена. Откройте историю заново.')
                if (!sameMeasurement(current.result, expected)) {
                  throw new Error('Измерение изменилось. Правка не сохранена. Откройте запись заново в истории.')
                }
                if (!sameMeasurementOwner(people, current.result, owner)) {
                  throw new ProfileChangedError('Владелец измерения изменился. Правка не сохранена. Откройте запись заново в истории.')
                }
              }
              if (!ask.result) store.put(item)
            } catch (error) { abort(error) }
          }
        }
      }, abort)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Измерение не сохранено'))
    })
  },

  async addNewMeasurements(items, stamp = true, stats) {
    if (stats) stats.ambiguousDeletions = 0
    if (items.length === 0) return []
    const db = await openDb()
    const at = Date.now()
    return new Promise<Measurement[]>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, MEASUREMENTS, TOMBSTONES], 'readwrite')
      const readings = transaction.objectStore(MEASUREMENTS)
      const graves = transaction.objectStore(TOMBSTONES)
      const linked = transaction.objectStore(META).getKey(ACCOUNT_STATE)
      const seen = new Map<string, Measurement>()
      const added: Measurement[] = []
      let ambiguousDeletions = 0
      let failure: unknown
      const abort = (error: unknown) => { failure = error; transaction.abort() }
      transaction.oncomplete = () => {
        if (stats) stats.ambiguousDeletions = ambiguousDeletions
        resolve(added)
      }
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Выгрузка измерений не сохранена'))
      withCurrentProfiles(transaction, items.map(item => item.person), people => {
        for (const item of items) {
          const meter = item.kind === 'glucose' && item.source === 'device' && item.id.startsWith('gm:') ? item : null
          if (meter && (!meter.person || !meter.device)) {
            throw new ProfileChangedError('Выберите профиль и повторите выгрузку с глюкометра.')
          }
          const earlier = seen.get(item.id)
          if (earlier) {
            if (meter) matchesMeterReading(people, earlier, meter)
            continue
          }
          seen.set(item.id, item)
          // После переназначения кнопки прежний ключ мог относиться к любой
          // из двух памятей. Старые следы удаления владельца не содержат.
          const legacy = meter ? [1, 2].map(user => {
            const key = `g${user}-${Math.floor(meter.ts / 1000)}`
            return { saved: readings.get(key), grave: graves.getKey(key) }
          }) : []
          const existing = meter ? readings.get(item.id) : readings.getKey(item.id)
          const grave = graves.getKey(item.id)
          // All lookups above complete before this final request.
          grave.onsuccess = () => {
            try {
              if (grave.result !== undefined) return
              if (existing.result !== undefined) {
                if (meter) matchesMeterReading(people, existing.result, meter)
                return
              }
              if (meter && legacy.some(({ grave }) => grave.result !== undefined)) {
                ambiguousDeletions++
                return
              }
              if (meter && legacy.some(({ saved }) => saved.result && matchesMeterReading(people, saved.result, meter))) return
              // Omron downloads both memories in one pass. Check only new
              // points, after deduplication. Never transfer an unidentified
              // button to the active profile, or silently import half a batch.
              const incoming = meter ? { ...meter, meterMmol: meter.mmol } : item
              let reading = stamp ? { ...incoming, updatedAt: at } : incoming
              if (linked.result !== undefined && item.source === 'device') {
                if (item.kind === 'bp') {
                  const owners = people?.filter(person => person.deviceUser === item.user)
                  if (owners?.length !== 1 || (item.person && owners[0].id !== item.person)) {
                    throw new ProfileChangedError('Замеры не сохранены. В «Настройки → Люди» проверьте, кому принадлежит кнопка ' +
                      item.user + ' тонометра, и повторите выгрузку.')
                  }
                  reading = { ...reading, person: owners[0].id }
                } else if (!item.person) {
                  throw new ProfileChangedError('Замеры не сохранены. Выберите профиль и повторите выгрузку с глюкометра.')
                }
              }
              readings.add(reading)
              added.push(reading)
            } catch (error) { abort(error) }
          }
        }
      }, abort)
    })
  },

  async deleteMeasurement(id, expected, owner = expected?.person) {
    await deleteWithTombstone(MEASUREMENTS, id, 'measurement', Date.now(),
      expected ? { expected: { ...expected }, owner } : undefined)
  },

  async restoreMeasurement(item) {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, MEASUREMENTS, TOMBSTONES], 'readwrite')
      const id = `restored:${item.id}`
      const graves = transaction.objectStore(TOMBSTONES)
      const readings = transaction.objectStore(MEASUREMENTS)
      let failure: unknown
      const abort = (error: unknown) => { failure = error; transaction.abort() }
      withCurrentProfiles(transaction, [item.person], () => {
        const source = graves.get(item.id)
        const grave = graves.get(id)
        const restored = readings.get(id)
        restored.onsuccess = () => {
          try {
            if (grave.result) throw new Error('Восстановленная запись уже удалена. Старую отмену удаления применить нельзя.')
            if (!source.result) throw new Error('Исходное удаление не найдено. Обновите дневник перед восстановлением.')
            readings.delete(item.id)
            if (!restored.result) readings.put({ ...item, id, updatedAt: Date.now() })
          } catch (error) { abort(error) }
        }
      }, abort)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Восстановление прервано'))
    })
  },

  /**
   * «Очистить всё» надгробий не оставляет — и это осознанно.
   *
   * Это не удаление записей, а сброс устройства: перед передачей телефона,
   * после проверки, при начале с чистого листа. Наплодить тысячу надгробий и
   * тем самым запретить восстановление из собственной же копии — ровно
   * противоположно тому, чего человек хотел.
   */
  async clearMeasurements() {
    const db = await openDb()
    return new Promise<void>((resolve, reject) => {
      // This operation resets only this installation. No deletion markers are
      // created, so the next account pull could silently restore every reading.
      const transaction = diaryTransaction(db, [META, MEASUREMENTS])
      const account = transaction.objectStore(META).getKey(ACCOUNT_STATE)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error ??
        new Error('Сначала отключите обмен с аккаунтом на этом устройстве.'))
      account.onsuccess = () => {
        if (account.result !== undefined) transaction.abort()
        else transaction.objectStore(MEASUREMENTS).clear()
      }
    })
  },

  async loadSettings() {
    return tx<Partial<Settings> | undefined>(META, 'readonly', (s) => s.get('settings'))
  },

  async saveSettings(proposed, reconcile) {
    const db = await openDb()
    return new Promise<Settings>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, CGM_SESSIONS, MEASUREMENTS], 'readwrite')
      let committed: Settings
      let failure: unknown
      const abort = (error: unknown) => { failure = error; transaction.abort() }
      transaction.oncomplete = () => resolve(committed)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Настройки не сохранены.'))
      const meta = transaction.objectStore(META)
      const roster = meta.get('settings')
      const linked = meta.getKey(ACCOUNT_STATE)
      const deleted = meta.get(DELETED_PROFILES)
      deleted.onsuccess = () => {
        try {
          const current = roster.result as Partial<Settings> | undefined
          const settings = reconcile ? reconcile(current ?? {}) : proposed
          const currentIds = new Set(current?.people?.map(person => person.id))
          const nextIds = new Set(settings.people.map(person => person.id))
          const deletedIds = new Set<string>(deleted.result ?? [])
          // Settings snapshots can add a person. Removing one is a separate transaction.
          if ([...currentIds].some(id => !nextIds.has(id)) || settings.people.some(({ id }) =>
            !currentIds.has(id) && (deletedIds.has(id) || Object.hasOwn(current?.mergedPeople ?? {}, id)))) {
            throw new ProfileChangedError()
          }
          if (hasNewMissingOwner(settings.mealTimers, current?.mealTimers, nextIds) ||
              hasNewMissingOwner(settings.glucoseTimers, current?.glucoseTimers, nextIds) ||
              hasNewMissingOwner(settings.notificationHistory, current?.notificationHistory, nextIds)) {
            throw new ProfileChangedError()
          }
          const next = current?.mergedPeople
            ? { ...settings, mergedPeople: { ...settings.mergedPeople, ...current.mergedPeople } }
            : settings
          // A legacy reading may only identify the monitor's button. Its
          // next owner must not inherit the previous person's synced history.
          if (linked.result !== undefined && current?.people) {
            for (const person of current.people) {
              const button = person.deviceUser
              if (!button || next.people.some(p => p.id === person.id && p.deviceUser === button)) continue
              if (current.people.filter(p => p.deviceUser === button).length !== 1) throw new ProfileChangedError()
              const store = transaction.objectStore(MEASUREMENTS)
              const readings = store.index('user').getAll(button)
              readings.onsuccess = () => {
                try {
                  for (const m of readings.result) if (!m.person) store.put({ ...m, person: person.id })
                } catch (error) { abort(error) }
              }
            }
          }
          committed = normalizeSettings(next)
          writeRoster(transaction, META, committed, abort)
        } catch (error) { abort(error) }
      }
    })
  },

  async deletePerson(id, fallback) {
    const db = await openDb()
    return new Promise<Settings>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, MEASUREMENTS, REGIMENS, LABS, CGM_SESSIONS], 'readwrite')
      const meta = transaction.objectStore(META)
      const roster = meta.get('settings')
      const readings = transaction.objectStore(MEASUREMENTS).getAll()
      const regimens = transaction.objectStore(REGIMENS).getAll()
      const labs = transaction.objectStore(LABS).getAll()
      const sensor = transaction.objectStore(CGM_SESSIONS).index('person').getKey(id)
      const deleted = meta.get(DELETED_PROFILES)
      let next: Settings
      let failure: unknown
      transaction.oncomplete = () => resolve(next)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Не удалось проверить записи. Повторите попытку.'))
      deleted.onsuccess = () => {
        try {
          const persisted = roster.result as Partial<Settings> | undefined
          const person = persisted?.people?.find(item => item.id === id)
          if (!person) throw new ProfileChangedError('Человек уже удалён. Вернитесь к списку людей.')
          const settings: Settings = { ...fallback, ...persisted }
          if (settings.people.length <= 1) throw new Error('Нельзя удалить единственного человека в дневнике.')
          const blockers = personDeletionBlockers(person, readings.result, regimens.result, labs.result, settings)
          if (blockers.length) {
            throw new Error(`Человек не удалён. Сохранены записи: ${blockers.map(({ label, count }) => `${label}: ${count}`).join('; ')}.`)
          }
          if (sensor.result !== undefined) throw new Error('Человек не удалён. Сохранена локальная история датчика. Сохраните исходный TSV и удалите импорт на экране «Сахар».')

          next = normalizeSettings(collapsePersonal({
            ...settings,
            people: settings.people.filter(item => item.id !== id),
            reminderPeople: settings.reminderPeople?.filter(owner => owner !== id),
          }))
          meta.put([...new Set<string>([...(deleted.result ?? []), id])], DELETED_PROFILES)
          meta.put(next, 'settings')
        } catch (error) {
          failure = error
          transaction.abort()
        }
      }
    })
  },

  async mergePeopleData({ loser, winner, dropMeasurements, expectedMeasurements }, fallback) {
    // Freeze the reviewed rows before waiting for the database or device ID.
    const reviewed = expectedMeasurements?.map(row => ({ ...row }))
    const db = await openDb()
    const by = await installIdOf(db)
    return new Promise<Settings>((resolve, reject) => {
      const transaction = diaryTransaction(db, [...DIARY_STORES, CGM_SESSIONS], 'readwrite')
      let result: Settings
      let failure: unknown
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Объединение не сохранено'))
      readSnapshot(transaction, fallback, (current, saved) => {
        try {
          const settings = { ...fallback, ...saved, people: current.people }
          const data = mergePeople(settings, current.measurements, current.regimens, current.labs, { loser, winner }, { dropMeasurements })
          if (!data) {
            const alreadyMerged = loser !== winner && settings.mergedPeople?.[loser] === winner &&
              settings.people.some(person => person.id === winner)
            if (!alreadyMerged) throw new Error('Состав семьи изменился. Выберите человека заново.')
            result = normalizeSettings(settings)
            return
          }
          const at = Date.now()
          const buried = new Map(current.tombstones.map(grave => [grave.id, grave]))
          if (dropMeasurements) {
            const selected = new Set(data.removed)
            const expected = new Map(reviewed?.map(row => [row.id, row]))
            if (!reviewed || reviewed.length !== selected.size || expected.size !== selected.size ||
                current.measurements.some(row => {
                  if (!selected.has(row.id)) return false
                  const original = expected.get(row.id)
                  return !original || buried.has(row.id) || !sameMeasurement(row, original)
                })) {
              throw new ProfileChangedError('Измерения изменились. Ничего не удалено. Нажмите «Отмена» и заново выберите человека.')
            }
          }
          // Moving a regimen between profiles does not edit its schedule.
          const regimens = data.regimens.map(item => !item.legacySchedule && item.scheduleUpdatedAt === undefined
            ? { ...item, scheduleUpdatedAt: item.updatedAt ?? 0 }
            : item)
          for (const [name, items] of [[MEASUREMENTS, data.measurements], [REGIMENS, regimens], [LABS, data.labs]] as const) {
            const store = transaction.objectStore(name)
            for (const item of items) {
              if (!buried.has(item.id)) store.put({ ...item, updatedAt: at })
            }
          }
          for (const id of data.removed) {
            transaction.objectStore(MEASUREMENTS).delete(id)
            const grave = buried.get(id)
            if (!grave || grave.at < at) transaction.objectStore(TOMBSTONES).put({ id, kind: 'measurement', at, by } satisfies Tombstone)
          }
          result = normalizeSettings({ ...settings, ...data.settings })
          writeRoster(transaction, META, result, error => { failure = error; transaction.abort() })
        } catch (error) { failure = error; transaction.abort() }
      })
    })
  },

  /**
   * Идентификатор установки: свой ключ в `meta`, не внутри настроек.
   *
   * Настройки уезжают в копию дневника целиком, и попади он туда — телефон,
   * настроенный восстановлением чужой копии, представлялся бы той же
   * установкой, что и телефон-источник.
   */
  async installId() {
    return installIdOf(await openDb())
  },

  async allMedicines() {
    return tx<Medicine[]>(MEDICINES, 'readonly', (s) => s.getAll())
  },

  async saveMedicineEdit(item, expected) {
    return saveMedicineEdit(await openDb(), item, expected)
  },

  async deleteMedicineWithCourses(expected, reviewed) {
    const db = await openDb()
    return deleteMedicineWithCourses(db, expected, reviewed, await installIdOf(db))
  },

  /** Препарат. Удалённый обратно не пускаем — по той же причине, что измерения. */
  async putMedicine(item, stamp = true, requireWrite = false) {
    if (stamp) item = { ...item, updatedAt: Date.now() }
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, [MEDICINES, TOMBSTONES], 'readwrite')
      const ask = transaction.objectStore(TOMBSTONES).get(item.id)
      let failure: unknown = null
      ask.onsuccess = () => {
        try {
          // Imports may silently skip a deleted item; a user save must
          // reject in this same transaction before the UI confirms success.
          if (ask.result && requireWrite) {
            failure = new Error('Препарат удалён на другом устройстве. Вернитесь в аптечку и обновите список.')
            transaction.abort()
            return
          }
          if (!ask.result) transaction.objectStore(MEDICINES).put(item)
        } catch (error) { failure = error; transaction.abort() }
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new DOMException('Запись отменена', 'AbortError'))
    })
  },

  async deleteMedicine(id) {
    await deleteWithTombstone(MEDICINES, id, 'medicine', Date.now())
  },

  async allRegimens() {
    return tx<Regimen[]>(REGIMENS, 'readonly', (s) => s.getAll())
  },

  /** Курс приёма. Удалённый обратно не пускаем — по той же причине, что коробки. */
  async putRegimen(item, stamp = true, requireWrite = false, guard) {
    if (stamp) item = { ...item, updatedAt: Date.now() }
    const next = guard?.continuation
    if (next && (!guard?.expected || next.id === item.id || next.person !== item.person ||
        next.medicineId !== item.medicineId || hasIntakeHistory(next) || item.stoppedAt === undefined)) {
      throw new Error('Проверьте начало следующего периода курса.')
    }
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, REGIMENS, MEDICINES, TOMBSTONES], 'readwrite')
      let failure: unknown = null
      const abort = (error: unknown) => { failure = error; transaction.abort() }
      // A user edit must also reject a concurrently deleted medicine.
      // Imports retain their historical skip semantics for the course itself.
      const ids = requireWrite ? [item.id, item.medicineId] : [item.id]
      if (next) ids.push(next.id)
      let pending = ids.length
      let removed = false
      withCurrentProfiles(transaction, [item.person], () => {
        // Запросы завершаются в порядке постановки в одну транзакцию.
        // Последняя проверка удаления видит результаты всех чтений ниже.
        const courses = transaction.objectStore(REGIMENS)
        const current = guard ? courses.get(item.id) : null
        const duplicate = next ? courses.get(next.id) : null
        const box = guard && (requireWrite || guard.medicine) ? transaction.objectStore(MEDICINES).get(item.medicineId) : null
        for (const id of ids) {
          const ask = transaction.objectStore(TOMBSTONES).get(id)
          ask.onsuccess = () => {
            removed ||= !!ask.result
            if (--pending) return
            try {
              if ((removed && requireWrite) || (box && !box.result)) throw new Error('Курс или препарат удалён на другом устройстве. Вернитесь в аптечку и обновите список.')
              if (removed) return
              if (guard?.medicine && !sameCourseMedicine(guard.medicine, box!.result)) {
                throw new RegimenConflictError(false, true)
              }
              if (guard) assertCourseWrite(current!.result, guard.expected, item)
              if (duplicate?.result) throw new RegimenConflictError(false)
              courses.put(item)
              if (next) courses.add(next)
            } catch (error) { abort(error) }
          }
        }
      }, abort)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new DOMException('Запись отменена', 'AbortError'))
    })
  },

  async putIntake(regimen, medicine, guard) {
    if (medicine && medicine.id !== regimen.medicineId) throw new Error('Препарат не соответствует курсу')
    const stamp = Date.now()
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, REGIMENS, MEDICINES, TOMBSTONES], 'readwrite')
      let pending = 2
      let removed = false
      let failure: unknown = null
      const abort = (error: unknown) => { failure = error; transaction.abort() }
      const current = guard ? transaction.objectStore(REGIMENS).get(regimen.id) : null
      const box = guard ? transaction.objectStore(MEDICINES).get(regimen.medicineId) : null
      const completeCheck = (request: IDBRequest) => {
        removed ||= !!request.result
        if (--pending) return
        try {
          if (removed) throw new Error('Препарат или курс удалён')
          if (guard) {
            assertCourseWrite(current!.result, guard.expected, regimen)
            if (!sameSnapshot(box!.result, guard.medicine)) throw new RegimenConflictError(false)
          }
          transaction.objectStore(REGIMENS).put({...regimen, updatedAt: stamp})
          if (medicine) transaction.objectStore(MEDICINES).put({...medicine, updatedAt: stamp})
        } catch (error) { abort(error) }
      }
      withCurrentProfiles(transaction, [regimen.person], () => {
        for (const id of [regimen.id, regimen.medicineId]) {
          const request = transaction.objectStore(TOMBSTONES).get(id)
          request.onsuccess = () => completeCheck(request)
        }
      }, abort)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Приём не сохранён'))
    })
  },

  async deleteRegimen(id) {
    await deleteWithTombstone(REGIMENS, id, 'regimen', Date.now())
  },

  async allLabs() {
    return tx<LabTest[]>(LABS, 'readonly', (s) => s.getAll())
  },

  /** Анализ. Удалённый обратно не пускаем — по той же причине, что коробки. */
  async putLab(item, stamp = true, requireWrite = false, expected) {
    if (stamp) item = { ...item, updatedAt: Math.max(Date.now(), (expected?.updatedAt ?? 0) + 1) }
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, [META, LABS, TOMBSTONES], 'readwrite')
      let failure: unknown
      const abort = (error: unknown) => { failure = error; transaction.abort() }
      withCurrentProfiles(transaction, [item.owner], () => {
        const labs = transaction.objectStore(LABS)
        const current = expected === undefined ? null : labs.get(item.id)
        const ask = transaction.objectStore(TOMBSTONES).get(item.id)
        ask.onsuccess = () => {
          try {
            if (ask.result && (requireWrite || current)) throw new Error('Анализ уже удалён.')
            if (ask.result) return
            if (current && !sameSnapshot(current.result ?? null, expected)) {
              throw new Error('Анализ изменился. Проверьте свежие данные и повторите сохранение.')
            }
            labs.put(item)
          } catch (error) { abort(error) }
        }
      }, abort)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Анализ не сохранён'))
    })
  },

  async deleteLab(id, reviewed) {
    await deleteWithTombstone(LABS, id, 'lab', Date.now(), undefined, reviewed)
  },

  async labPhotos(labId) {
    const db = await openDb()
    return new Promise<LabPhoto[]>((resolve, reject) => {
      const transaction = db.transaction(LAB_PHOTOS, 'readonly')
      const ask = transaction.objectStore(LAB_PHOTOS).index('labId').getAll(labId)
      ask.onsuccess = () => resolve((ask.result as LabPhoto[]).sort((a, b) => b.day - a.day))
      transaction.onerror = () => reject(transaction.error)
    })
  },

  async putLabPhoto(item) {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, [LABS, TOMBSTONES, LAB_PHOTOS], 'readwrite')
      const lab = transaction.objectStore(LABS).get(item.labId)
      const grave = transaction.objectStore(TOMBSTONES).get(item.labId)
      let remaining = 2, failure: unknown
      const checked = () => {
        if (--remaining) return
        try {
          if (!lab.result || grave.result) throw new Error('Анализ уже удалён. Снимок не сохранён.')
          transaction.objectStore(LAB_PHOTOS).put({ ...item, updatedAt: Date.now() })
        } catch (error) { failure = error; transaction.abort() }
      }
      lab.onsuccess = checked; grave.onsuccess = checked
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(failure ?? transaction.error)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Снимок не сохранён'))
    })
  },

  async deleteLabPhoto(id) {
    await tx(LAB_PHOTOS, 'readwrite', (s) => s.delete(id))
  },

  async deleteLabPhotosOf(labId) {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, LAB_PHOTOS, 'readwrite')
      const store = transaction.objectStore(LAB_PHOTOS)
      const ask = store.index('labId').getAllKeys(labId)
      ask.onsuccess = () => {
        for (const key of ask.result) store.delete(key)
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
    })
  },

  async labPhotoBytes() {
    const db = await openDb()
    return new Promise<number>((resolve, reject) => {
      const transaction = db.transaction(LAB_PHOTOS, 'readonly')
      // Читаются все записи целиком — но не сами снимки: `Blob` в IndexedDB
      // это ссылка, и байты подтягиваются только при чтении содержимого.
      // Поэтому сумма по полю `bytes` стоит недорого даже на сотне бланков.
      const ask = transaction.objectStore(LAB_PHOTOS).getAll()
      ask.onsuccess = () => resolve((ask.result as LabPhoto[]).reduce((sum, p) => sum + (p.bytes ?? 0), 0))
      transaction.onerror = () => reject(transaction.error)
    })
  },

  async allTombstones() {
    return tx<Tombstone[]>(TOMBSTONES, 'readonly', (s) => s.getAll())
  },

  async putTombstones(items) {
    if (items.length === 0) return
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const transaction = diaryTransaction(db, TOMBSTONES, 'readwrite')
      const store = transaction.objectStore(TOMBSTONES)
      // Своё решение старше чужого не делаем: у одной записи надгробие одно, и
      // дата первого удаления — та, что человек и помнит.
      for (const item of items) store.put(item)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
    })
  },

  /**
   * Постоянное хранилище. Chrome решает сам по «вовлечённости» и установке на
   * домашний экран, Safari даёт его установленным приложениям. Отказ не ошибка:
   * данные останутся, просто без гарантии, что браузер их не вытеснит.
   */
  async requestDurability() {
    if (!navigator.storage?.persist) return null
    if (await navigator.storage.persisted()) return true
    return await navigator.storage.persist()
  },

}
