/** The uncalibrated Juggluco export schema shared by Stream and Scans. */
export const CGM_HISTORY_SOURCE = 'juggluco-tsv' as const
/** User-mapped tables are local archives, never a verified collector. */
export const MAPPED_CGM_SOURCE = 'mapped-cgm' as const
export const CGM_HISTORY_FORMAT = 1
export const MAX_CGM_FILE_BYTES = 8 * 1024 * 1024
const MAX_ROWS = 100_000

type Unit = 'mg/dL' | 'mmol/L'

export interface CgmSample {
  /** Sensor minute in a Stream file, UTC minute key for a mapped table. */
  minute: number
  measuredAt: number
  offsetMinutes: number
  value: number
  rate: number | null
  trend: string
}

export interface CgmHistory {
  source: typeof CGM_HISTORY_SOURCE | typeof MAPPED_CGM_SOURCE
  format: typeof CGM_HISTORY_FORMAT
  sensor: string
  unit: Unit
  samples: readonly CgmSample[]
}

/** File-local details for review only. The first line is the TSV header. */
export interface CgmParsedHistory extends CgmHistory {
  firstLine: number
  repeatedRows: number
}

export interface CgmImportResult {
  added: number
  identical: number
}

export interface CgmImportPreview extends CgmImportResult {
  conflicts: number
  reference: string | null
}

const START = 1_598_911_200
const END = 2_145_909_600
const MAX_MINUTE = 66_240
const STREAM_COLUMNS = ['Sensorid', 'nr', 'UnixTime', 'YYYY-mm-ddTHH:MM:SS', 'TZ', 'Min']
const TREND_COLUMNS = ['Rate', 'ChangeLabel']
const DECIMAL = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i
const INTEGER = /^\d+$/
const SENSOR = /^[!-~]{1,64}$/

function sampleOf(
  cells: string[],
  unit: Unit,
  row: number,
  now: number,
): { sensor: string; sample: CgmSample } {
  const fail = (): never => { throw new Error(`Строка ${row} не соответствует формату Stream. Выгрузите файл заново.`) }
  if (cells.length !== 9) fail()
  const [sensor, ordinal, seconds, wallTime, timezone, minute, value, rate, trend] = cells
  if (!SENSOR.test(sensor) || !INTEGER.test(ordinal) || !INTEGER.test(seconds) || !INTEGER.test(minute)) fail()
  const m = Number(minute)
  const epochSeconds = Number(seconds)
  const measuredAt = epochSeconds * 1000
  if (m >= MAX_MINUTE || epochSeconds <= START || epochSeconds >= END) fail()
  if (measuredAt > now) throw new Error(`Строка ${row} содержит дату в будущем. Проверьте часы телефона и выгрузите файл заново.`)

  // Juggluco formats the wall time in the export device's zone. Epoch seconds
  // are authoritative. Cross-check the printed offset and local clock columns.
  const sourceOffset = Number(timezone) * 60
  const offsetMinutes = Math.round(sourceOffset)
  if (!DECIMAL.test(timezone) || Math.abs(offsetMinutes) > 14 * 60 || Math.abs(sourceOffset - offsetMinutes) > 0.001) fail()
  if (new Date(measuredAt + offsetMinutes * 60_000).toISOString().slice(0, 19) !== wallTime) fail()

  const numericGlucose = Number(value)
  const correctPrecision = unit === 'mg/dL' ? /^\d{1,4}$/.test(value) : /^\d{1,3}\.\d$/.test(value)
  if (!correctPrecision || numericGlucose <= 0) fail()
  const change = /^[+-]?nan$/i.test(rate) ? null : Number(rate)
  if (change !== null && (!DECIMAL.test(rate) || !Number.isFinite(change))) fail()
  if (!/^[A-Z_]{1,32}$/.test(trend)) fail()
  return { sensor, sample: { minute: m, measuredAt, offsetMinutes, value: numericGlucose, rate: change, trend } }
}

export function sameCgmSample(a: CgmSample, b: CgmSample): boolean {
  // A second export can have another device zone or include a computed trend.
  return a.minute === b.minute && a.measuredAt === b.measuredAt && a.value === b.value
}

/** Parse first, then show the user which series will be saved for their profile. */
export function parseJugglucoStream(text: string, now = Date.now()): CgmParsedHistory[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const header = lines[0].split('\t')
  const unit = header[6]
  if ((unit !== 'mg/dL' && unit !== 'mmol/L') ||
      header.join('\t') !== [...STREAM_COLUMNS, unit, ...TREND_COLUMNS].join('\t')) {
    throw new Error('В Juggluco выберите Export → Stream и выключите Calibrated. Нужен исходный файл TSV.')
  }

  const sensors = new Map<string, { firstLine: number; repeatedRows: number; byMinute: Map<number, CgmSample> }>()
  let rows = 0
  for (let n = 1; n < lines.length; n++) {
    if (!lines[n].trim()) continue
    if (++rows > MAX_ROWS) throw new Error('В файле слишком много записей. Выгрузите меньший период из Juggluco.')
    const { sensor, sample } = sampleOf(lines[n].split('\t'), unit, n + 1, now)
    let series = sensors.get(sensor)
    if (!series) {
      series = { firstLine: n + 1, repeatedRows: 0, byMinute: new Map() }
      sensors.set(sensor, series)
    }
    const before = series.byMinute.get(sample.minute)
    if (before && !sameCgmSample(before, sample)) {
      throw new Error(`Строка ${n + 1} расходится с другим показанием за ту же минуту датчика.`)
    }
    if (before) series.repeatedRows++
    else series.byMinute.set(sample.minute, sample)
  }
  if (!sensors.size) throw new Error('В файле нет показаний. Проверьте период выгрузки в Juggluco.')
  return Array.from(sensors, ([sensor, { firstLine, repeatedRows, byMinute }]) => ({
    source: CGM_HISTORY_SOURCE,
    format: CGM_HISTORY_FORMAT,
    sensor,
    unit,
    firstLine,
    repeatedRows,
    samples: [...byMinute.values()].sort((a, b) => a.measuredAt - b.measuredAt || a.minute - b.minute),
  }))
}
