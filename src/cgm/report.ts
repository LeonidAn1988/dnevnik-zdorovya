import { csvCell } from '../logic/csv'
import { addDays } from '../logic/days'
import { CGM_HISTORY_SOURCE, type CgmHistory, type CgmSample } from './juggluco'

const HEADERS = [
  'measured_at_utc', 'source_offset_minutes', 'sensor_minute', 'cgm_glucose', 'unit', 'source', 'source_format', 'profile',
  'series_reference', 'period_from_utc', 'period_to_utc_exclusive', 'report_time_zone',
]

export function cgmCsv(history: CgmHistory, context: {
  profileName: string
  reference: string
  period: { from: number; to: number }
  timeZone: string
}): string {
  const { profileName, reference, period, timeZone } = context
  const from = new Date(period.from).toISOString()
  const to = new Date(period.to).toISOString()
  const rows = history.samples.map(sample => [
    new Date(sample.measuredAt).toISOString(), sample.offsetMinutes,
    history.source === CGM_HISTORY_SOURCE ? sample.minute : null,
    sample.value, history.unit, history.source, history.format, profileName, reference, from, to, timeZone,
  ].map(csvCell).join(','))
  return '\uFEFF' + [HEADERS.join(','), ...rows].join('\r\n')
}

export function cgmDayInput(ts: number): string {
  const date = new Date(ts)
  const twoDigits = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`
}

/** Use local calendar boundaries, including 23- and 25-hour days. */
export function cgmWindow(lastDay: string, days: 1 | 7 | 14) {
  const end = new Date(`${lastDay}T00:00:00`)
  return { from: +addDays(end, 1 - days), to: +addDays(end, 1), calendarDays: days }
}

interface PointBin {
  low: CgmSample
  high: CgmSample
}

export function cgmTrace(samples: readonly CgmSample[], { from, to }: { from: number; to: number }, bins = 180) {
  const duration = to - from
  const grouped = new Map<number, PointBin>()
  let low = Infinity
  let high = -Infinity
  let first: CgmSample | undefined
  let last: CgmSample | undefined
  let lastAmbiguous = false
  for (const sample of samples) {
    if (sample.measuredAt < from || sample.measuredAt >= to) continue
    low = Math.min(low, sample.value)
    high = Math.max(high, sample.value)
    if (!first || sample.measuredAt < first.measuredAt) first = sample
    if (!last || sample.measuredAt > last.measuredAt) {
      last = sample
      lastAmbiguous = false
    } else if (sample.measuredAt === last.measuredAt && sample.value !== last.value) lastAmbiguous = true
    const position = Math.floor(bins * (sample.measuredAt - from) / duration)
    const bin = grouped.get(position)
    if (!bin) grouped.set(position, { low: sample, high: sample })
    else {
      if (sample.value < bin.low.value) bin.low = sample
      if (sample.value >= bin.high.value) bin.high = sample
    }
  }
  const visible = new Set(samples.length <= 2 * bins ? samples : [...grouped.values()].flatMap(bin => [bin.low, bin.high]))
  if (last) visible.add(last)
  return { points: [...visible].filter(sample => sample.measuredAt >= from && sample.measuredAt < to), low, high, first, last, lastAmbiguous }
}
