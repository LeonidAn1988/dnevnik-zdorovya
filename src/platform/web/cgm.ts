import { diaryTransaction } from './diaryWrites'
import type { CgmSeriesInfo, CgmWindow } from '../../cgm/archive'
import {
  CGM_HISTORY_FORMAT, CGM_HISTORY_SOURCE, MAPPED_CGM_SOURCE, sameCgmSample,
  type CgmHistory, type CgmImportPreview, type CgmImportResult, type CgmSample,
} from '../../cgm/juggluco'
import type { Settings } from '../../types'

export const CGM_SESSIONS = 'cgmSessions'
export const CGM_SAMPLES = 'cgmSamples'
const BY_SERIES_TIME = 'personSensorMeasuredAt'
const BY_REFERENCE = 'reference'

export function createCgmStores(db: IDBDatabase) {
  db.createObjectStore(CGM_SESSIONS, { keyPath: 'sensor' }).createIndex('person', 'person')
  const samples = db.createObjectStore(CGM_SAMPLES, { keyPath: ['sensor', 'minute'] })
  samples.createIndex('person', 'person')
}

export function upgradeCgmArchive(transaction: IDBTransaction) {
  transaction.objectStore(CGM_SAMPLES).createIndex(BY_SERIES_TIME, ['person', 'sensor', 'measuredAt'])
  const sessions = transaction.objectStore(CGM_SESSIONS)
  sessions.createIndex(BY_REFERENCE, 'reference', { unique: true })
  const oldClaims = sessions.openCursor()
  oldClaims.onsuccess = () => {
    const cursor = oldClaims.result
    if (!cursor) return
    const abort = () => transaction.abort()
    try {
      allocateReference(sessions, reference => {
        cursor.update({ ...cursor.value, reference })
        cursor.continue()
      }, abort)
    } catch { abort() }
  }
}

type SavedSample = CgmSample & {
  sensor: string
  person: string
  source: CgmHistory['source']
  format: CgmHistory['format']
  unit: CgmHistory['unit']
  importedAt: number
}

type ClaimedSeries = Pick<SavedSample, 'sensor' | 'person' | 'unit'> &
  Partial<Pick<SavedSample, 'source' | 'format'>> & { reference: string }

// Before mapped files existed, all claims were Stream v1 without source
// metadata. Compare the claim even for imports with disjoint minute ranges.
function sameFormat(owner: ClaimedSeries, candidate: Pick<SavedSample, 'source' | 'format'>) {
  return (owner.source ?? CGM_HISTORY_SOURCE) === candidate.source &&
    (owner.format ?? CGM_HISTORY_FORMAT) === candidate.format
}

function allocateReference(
  sessions: IDBObjectStore,
  accept: (reference: string) => void,
  abort: (error: unknown) => void,
  attemptsLeft = 8,
) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(6))
  const reference = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  const existing = sessions.index(BY_REFERENCE).getKey(reference)
  existing.onsuccess = () => {
    try {
      if (existing.result === undefined) accept(reference)
      else if (attemptsLeft > 1) allocateReference(sessions, accept, abort, attemptsLeft - 1)
      else throw new Error('Не удалось создать локальный номер ряда датчика.')
    } catch (error) { abort(error) }
  }
}

function hasCurrentProfile(settings: Partial<Settings> | undefined, person: string): boolean {
  return settings?.people?.some(p => p.id === person) ?? false
}

function readCgm<T>(
  db: IDBDatabase,
  meta: string,
  person: string,
  fallback: T,
  read: (transaction: IDBTransaction, setResult: (value: T) => void, abort: (error: unknown) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([meta, CGM_SESSIONS, CGM_SAMPLES], 'readonly')
    let result = fallback
    let failure: unknown
    const abort = (error: unknown) => { failure = error; transaction.abort() }
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Не удалось прочитать историю датчика.'))
    transaction.oncomplete = () => resolve(result)
    const roster = transaction.objectStore(meta).get('settings')
    roster.onsuccess = () => {
      try {
        if (hasCurrentProfile(roster.result, person)) read(transaction, value => { result = value }, abort)
      } catch (error) { abort(error) }
    }
  })
}

function seriesRange(person: string, sensor: string): IDBKeyRange {
  return IDBKeyRange.bound([person, sensor, Number.MIN_SAFE_INTEGER], [person, sensor, Number.MAX_SAFE_INTEGER])
}

export async function listCgmSeries(db: IDBDatabase, meta: string, person: string): Promise<CgmSeriesInfo[]> {
  const series = await readCgm<CgmSeriesInfo[]>(db, meta, person, [], (transaction, setResult) => {
    const entries: CgmSeriesInfo[] = []
    setResult(entries)
    const claims = transaction.objectStore(CGM_SESSIONS).index('person').getAll(person)
    const samples = transaction.objectStore(CGM_SAMPLES).index(BY_SERIES_TIME)
    claims.onsuccess = () => {
      for (const { sensor, reference } of claims.result as ClaimedSeries[]) {
        const range = seriesRange(person, sensor)
        const count = samples.count(range)
        const first = samples.openCursor(range)
        const last = samples.openCursor(range, 'prev')
        // The earlier requests in this transaction have completed by now.
        last.onsuccess = () => {
          if (!first.result || !last.result) return
          const { source, format, unit, measuredAt: firstAt } = first.result.value as SavedSample
          const { measuredAt: lastAt } = last.result.value as SavedSample
          entries.push({ sensor, reference, source, format, unit, count: count.result, firstAt, lastAt })
        }
      }
    }
  })
  return series.sort((a, b) => b.lastAt - a.lastAt || a.reference.localeCompare(b.reference))
}

export async function readCgmSeries(
  db: IDBDatabase,
  meta: string,
  person: string,
  sensor: string,
  window: CgmWindow,
  expectedReference?: string,
): Promise<CgmHistory | null> {
  const { from, to } = window
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from >= to) {
    throw new Error('Выберите корректный период истории датчика.')
  }
  return readCgm<CgmHistory | null>(db, meta, person, null, (transaction, setResult, abort) => {
    const claim = transaction.objectStore(CGM_SESSIONS).get(sensor)
    const samples = transaction.objectStore(CGM_SAMPLES).index(BY_SERIES_TIME)
    claim.onsuccess = () => {
      const owner = claim.result as ClaimedSeries | undefined
      if (owner?.person !== person || (expectedReference !== undefined && owner.reference !== expectedReference)) return
      const first = samples.openCursor(seriesRange(person, sensor))
      const within = samples.getAll(IDBKeyRange.bound([person, sensor, from], [person, sensor, to], false, true))
      within.onsuccess = () => {
        const metadata = first.result?.value as SavedSample | undefined
        if (!metadata) return
        const { source, format, unit } = metadata
        const rows = within.result as SavedSample[]
        if (owner.unit !== unit || !sameFormat(owner, metadata) ||
            rows.some(row => row.unit !== unit || row.format !== format || row.source !== source)) {
          abort(new Error('В истории датчика расходятся единицы или формат показаний.'))
          return
        }
        setResult({
          sensor, source, format, unit,
          samples: rows.map(({ minute, measuredAt, offsetMinutes, value, rate, trend }) =>
            ({ minute, measuredAt, offsetMinutes, value, rate, trend })),
        })
      }
    }
  })
}

// Keep at most one batch of requests in flight, even for a whole sensor.
// Every callback queues the next requests before the transaction can close.
const IMPORT_BATCH = 512
const ARCHIVE_CHANGED = 'Архив изменился. Проверьте историю ещё раз.'

function addCgmSamples(
  store: IDBObjectStore,
  person: string,
  { sensor, source, format, unit }: CgmHistory,
  missing: readonly CgmSample[],
  abort: (error: unknown) => void,
) {
  const importedAt = Date.now()
  let offset = 0
  function writeBatch() {
    try {
      const stop = Math.min(offset + IMPORT_BATCH, missing.length)
      while (offset < stop) {
        const sample = missing[offset++]
        const add = store.add({ ...sample, sensor, person, source, format, unit, importedAt } satisfies SavedSample)
        if (offset === stop && offset < missing.length) add.onsuccess = writeBatch
      }
    } catch (error) { abort(error) }
  }
  writeBatch()
}

function reviewCgmImport(
  db: IDBDatabase,
  meta: string,
  person: string,
  history: CgmHistory,
  mode: 'readonly' | 'readwrite',
  expected?: CgmImportPreview,
): Promise<CgmImportPreview> {
  const { sensor, source, format, unit, samples } = history
  return new Promise((resolve, reject) => {
    if (!samples.length) throw new Error('В выбранном ряду нет показаний.')
    if ((source !== CGM_HISTORY_SOURCE && source !== MAPPED_CGM_SOURCE) || format !== CGM_HISTORY_FORMAT) {
      throw new Error('Неизвестный формат истории датчика.')
    }
    // In a TSV the minute key need not be monotonic in UTC order.
    const missing = new Map<number, CgmSample>()
    let first = Infinity
    let last = -Infinity
    for (const sample of samples) {
      if (source === MAPPED_CGM_SOURCE && (!Number.isSafeInteger(sample.measuredAt) ||
          sample.minute !== Math.floor(sample.measuredAt / 60_000))) throw new Error('Проверьте время в таблице.')
      if (missing.has(sample.minute)) throw new Error('В ряду повторяется минута датчика.')
      missing.set(sample.minute, sample)
      first = Math.min(first, sample.minute)
      last = Math.max(last, sample.minute)
    }
    const transaction = diaryTransaction(db, [meta, CGM_SESSIONS, CGM_SAMPLES], mode)
    const sessions = transaction.objectStore(CGM_SESSIONS)
    const series = transaction.objectStore(CGM_SAMPLES)
    const result: CgmImportPreview = { added: 0, identical: 0, conflicts: 0, reference: null }
    let failure: unknown
    const abort = (error: unknown) => { failure = error; transaction.abort() }
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Не удалось проверить историю датчика.'))
    transaction.oncomplete = () => resolve(result)

    function finish() {
      result.added = missing.size
      if (mode === 'readonly') return
      if (expected && (expected.reference !== result.reference || expected.added !== result.added ||
          expected.identical !== result.identical || expected.conflicts !== result.conflicts)) {
        throw new Error(ARCHIVE_CHANGED)
      }
      if (result.conflicts) throw new Error('Показание расходится с сохранённым. Проверьте датчик и единицы исходного файла.')
      if (result.reference === null) allocateReference(sessions, reference => {
        sessions.add({ sensor, person, unit, reference, source, format } satisfies ClaimedSeries)
      }, abort)
      addCgmSamples(series, person, history, [...missing.values()], abort)
    }

    function compareBatch(from: number) {
      const read = series.getAll(IDBKeyRange.bound([sensor, from], [sensor, last]), IMPORT_BATCH)
      read.onsuccess = () => {
        try {
          const saved = read.result as SavedSample[]
          for (const before of saved) {
            if (before.person !== person || before.unit !== unit || before.source !== source || before.format !== format) {
              throw new Error('Не удалось сверить ряд с архивом датчика.')
            }
            const sample = missing.get(before.minute)
            if (!sample) continue
            if (sameCgmSample(before, sample)) result.identical++
            else result.conflicts++
            missing.delete(before.minute)
          }
          const end = saved.at(-1)?.minute
          if (saved.length === IMPORT_BATCH && end !== undefined && end < last) compareBatch(end + 1)
          else finish()
        } catch (error) { abort(error) }
      }
    }

    const roster = transaction.objectStore(meta).get('settings')
    roster.onsuccess = () => {
      if (!hasCurrentProfile(roster.result, person)) {
        abort(new Error('Профиль изменился. Выберите человека снова.'))
        return
      }
      const claim = sessions.get(sensor)
      claim.onsuccess = () => {
        try {
          const owner = claim.result as ClaimedSeries | undefined
          if (!owner) return finish()
          if (owner.person !== person) throw new Error('Этот датчик уже сохранён в другом профиле. Проверьте владельца.')
          if (!sameFormat(owner, history)) throw new Error('У этого датчика уже есть история из другого источника. Смешивать файлы нельзя.')
          if (owner.unit !== unit) {
            throw new Error('Единицы этого датчика отличаются. Выгрузите данные в тех же единицах, что и прежде.')
          }
          result.reference = owner.reference
          compareBatch(first)
        } catch (error) { abort(error) }
      }
    }
  })
}

export function previewCgmHistory(db: IDBDatabase, meta: string, person: string, history: CgmHistory) {
  return reviewCgmImport(db, meta, person, history, 'readonly')
}

export async function importCgmHistory(
  db: IDBDatabase, meta: string, person: string, history: CgmHistory, expected?: CgmImportPreview,
): Promise<CgmImportResult> {
  const { added, identical } = await reviewCgmImport(db, meta, person, history, 'readwrite', expected)
  return { added, identical }
}

/** Guard every roster write that could make a locally imported series inaccessible. */
export function writeRoster(
  transaction: IDBTransaction,
  meta: string,
  settings: Partial<Settings>,
  abort: (error: unknown) => void,
) {
  const remaining = new Set(settings.people?.map(person => person.id))
  // Read only the small sensor ownership records, never the samples. WebKit
  // can fail to open a nextunique key cursor on an empty index. Reading the
  // store directly also prevents an unindexed claim from being orphaned.
  const owners = transaction.objectStore(CGM_SESSIONS).getAll()
  owners.onsuccess = () => {
    try {
      if (owners.result.every(claim => typeof claim?.person === 'string' && remaining.has(claim.person)))
        transaction.objectStore(meta).put(settings, 'settings')
      else abort(new Error('У профиля есть локальная история датчика. Сохраните исходные файлы и удалите импорт на экране «Сахар».'))
    } catch (error) { abort(error) }
  }
}

export function clearCgmHistory(
  db: IDBDatabase, person: string, expected: readonly CgmSeriesInfo[], source?: CgmHistory['source'],
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!Array.isArray(expected)) throw new Error('Сначала проверьте список рядов для удаления.')
    const transaction = diaryTransaction(db, [CGM_SESSIONS, CGM_SAMPLES], 'readwrite')
    let changed = false
    const refuse = () => { changed = true; transaction.abort() }
    transaction.onabort = () => reject(changed ? new Error(ARCHIVE_CHANGED)
      : transaction.error ?? new Error('История датчика не удалена.'))
    transaction.oncomplete = () => resolve()
    const sessions = transaction.objectStore(CGM_SESSIONS)
    const samples = transaction.objectStore(CGM_SAMPLES)
    // The series is append-only until cleared. Its reference changes on
    // reimport, including when exactly the same samples are imported again.
    const reviewed = new Map(expected.map(item => [item.reference, item]))
    const total = samples.index('person').count(person)
    const claims = sessions.index('person').getAll(person)
    claims.onsuccess = () => {
      const current = claims.result as ClaimedSeries[]
      if (reviewed.size !== expected.length || current.length !== reviewed.size ||
          total.result !== expected.reduce((sum, item) => sum + item.count, 0)) return refuse()
      const bySeries = samples.index(BY_SERIES_TIME)
      const ranges = new Map<string, IDBKeyRange>()
      for (const claim of current) {
        const { sensor, reference } = claim
        const shown = reviewed.get(reference)
        if (!shown || typeof sensor !== 'string' || shown.sensor !== sensor || !sameFormat(claim, shown)) return refuse()
        // A primary-key range delete avoids a per-sample round trip. Check
        // that its entire contents belong to the reviewed profile first.
        // [sensor + NUL] is the first possible next string prefix. Thus every
        // [sensor, minute] key is counted, even a malformed non-numeric minute.
        const range = IDBKeyRange.bound([sensor], [sensor + '\0'], false, true)
        const owned = bySeries.count(seriesRange(person, sensor))
        const all = samples.count(range)
        all.onsuccess = () => {
          if (owned.result !== shown.count || all.result !== owned.result) return refuse()
          ranges.set(sensor, range)
          if (ranges.size !== current.length) return
          for (const item of current) {
            if (source !== undefined && source !== (item.source ?? CGM_HISTORY_SOURCE)) continue
            samples.delete(ranges.get(item.sensor)!)
            sessions.delete(item.sensor)
          }
        }
      }
    }
  })
}
