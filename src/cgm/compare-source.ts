import type { CgmWindow } from './archive'
import { CGM_HISTORY_FORMAT, CGM_HISTORY_SOURCE, type CgmHistory } from './juggluco'
import type { CgmSourceBinding } from './source-state'

/** Explicit local confirmation. Similar readings cannot establish this link. */
export interface CgmComparisonLink extends CgmWindow {
  readonly confirmed: boolean
  readonly binding: CgmSourceBinding
  readonly sensor: string
  readonly reference: string
  readonly unit: CgmHistory['unit']
}

interface Snapshot extends CgmWindow {
  /** All pages of this window from a stable, authorised read of one series. */
  readonly complete: boolean
  /** Independently established row count, including import and replay. */
  readonly total: number
}

export interface CgmArchiveSnapshot extends Snapshot {
  readonly person: string
  readonly reference: string
  readonly history: CgmHistory
}

/** Mirrors the original unit, decimal string and UTC milliseconds of CgmSync.Reading. */
interface NativeReading {
  readonly id: string
  readonly measured: number
  readonly received: number
  readonly value: string
  readonly unit: CgmHistory['unit']
  readonly origin: 'live' | 'backfill' | 'import' | 'replay'
}

export interface CgmSourceSnapshot extends Snapshot {
  readonly binding: CgmSourceBinding
  readonly unit: CgmHistory['unit']
  readonly readings: readonly NativeReading[]
}

export interface CgmComparisonCounts {
  readonly matched: number
  readonly different: number
  readonly archiveOnly: number
  readonly sourceOnly: number
}

function nativeId(value: string): boolean {
  return typeof value === 'string' && /^[!-~]{1,128}$/.test(value)
}

function sameBinding(a: CgmSourceBinding, b: CgmSourceBinding): boolean {
  return !!a && !!b && nativeId(a.person) && nativeId(a.source) && nativeId(a.session) &&
    Number.isSafeInteger(a.generation) && a.generation > 0 &&
    a.person === b.person && a.source === b.source && a.session === b.session && a.generation === b.generation
}

function complete(range: CgmWindow, snapshot: Snapshot, rows: readonly unknown[]): boolean {
  return snapshot.complete === true && range.from === snapshot.from && range.to === snapshot.to &&
    Array.isArray(rows) && rows.length === snapshot.total
}

function recordTime(times: Set<number>, at: number, range: CgmWindow) {
  if (!Number.isSafeInteger(at) || at <= 0 || at < range.from || at >= range.to) {
    throw new RangeError('CGM row outside the requested window')
  }
  if (times.has(at)) throw new Error('Ambiguous CGM timestamp')
  times.add(at)
}

/** Exact decimal equality without rounding, tolerances or unit conversion. */
function decimal(value: string): string {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,6})?$/.test(value)) {
    throw new Error('Invalid CGM decimal')
  }
  const [whole, fraction = ''] = value.split('.')
  const digits = fraction.replace(/0+$/, '')
  if (whole === '0' && !digits) throw new Error('Invalid CGM decimal')
  return digits ? whole + '.' + digits : whole
}

/**
 * Read-only reconciliation of two complete [from, to) snapshots. The caller
 * verifies access and snapshot stability. A count of zero says nothing about
 * sensor coverage. Never use these counts to authorise a source or a warning.
 */
export function compareCgmSource(
  link: CgmComparisonLink,
  archive: CgmArchiveSnapshot,
  source: CgmSourceSnapshot,
): CgmComparisonCounts {
  const history = archive?.history
  if (link?.confirmed !== true || !history || !sameBinding(link.binding, source?.binding) ||
      archive.person !== link.binding.person || !nativeId(link.sensor) || link.sensor.length > 64 ||
      history.sensor !== link.sensor || typeof link.reference !== 'string' ||
      !/^[0-9a-f]{12}$/.test(link.reference) || archive.reference !== link.reference ||
      history.source !== CGM_HISTORY_SOURCE || history.format !== CGM_HISTORY_FORMAT ||
      (link.unit !== 'mg/dL' && link.unit !== 'mmol/L') || link.unit !== history.unit || link.unit !== source.unit) {
    throw new Error('Unconfirmed or mismatched CGM series')
  }
  if (!Number.isSafeInteger(link.from) || !Number.isSafeInteger(link.to) || link.from < 0 || link.from >= link.to ||
      !complete(link, archive, history.samples) || !complete(link, source, source.readings)) {
    throw new RangeError('Incomplete or mismatched CGM window')
  }

  const remaining = new Map<number, string>()
  const times = new Set<number>()
  const minutes = new Set<number>()
  for (const sample of history.samples) {
    if (!sample || !Number.isSafeInteger(sample.minute) || sample.minute < 0 || minutes.has(sample.minute) ||
        !Number.isFinite(sample.value) || sample.value <= 0 ||
        !(history.unit === 'mg/dL' ? /^\d{1,4}$/ : /^\d{1,3}(?:\.\d)?$/).test(String(sample.value))) {
      throw new Error('Invalid or ambiguous CGM archive row')
    }
    recordTime(times, sample.measuredAt, link)
    minutes.add(sample.minute)
    remaining.set(sample.measuredAt, String(sample.value))
  }

  let matched = 0
  let different = 0
  let sourceOnly = 0
  const ids = new Set<string>()
  times.clear()
  for (const row of source.readings) {
    if (!row || row.unit !== link.unit || !nativeId(row.id) || ids.has(row.id) ||
        !Number.isSafeInteger(row.received) || row.received < row.measured) {
      throw new Error('Invalid or ambiguous CGM source row')
    }
    recordTime(times, row.measured, link)
    ids.add(row.id)
    const value = decimal(row.value)
    if (row.origin === 'import' || row.origin === 'replay') continue
    if (row.origin !== 'live' && row.origin !== 'backfill') throw new Error('Unknown CGM origin')

    const original = remaining.get(row.measured)
    if (original === undefined) sourceOnly++
    else if (original === value) matched++
    else different++
    remaining.delete(row.measured)
  }
  return { matched, different, archiveOnly: remaining.size, sourceOnly }
}
