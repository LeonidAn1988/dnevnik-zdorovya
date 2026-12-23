/**
 * Local review of a user-supplied table. This is not a LinX protocol or an
 * assertion that any particular version can export these fields. No live
 * binding, trend inference, unit conversion or use of the device time zone.
 */
import {
  CGM_HISTORY_FORMAT, MAPPED_CGM_SOURCE, MAX_CGM_FILE_BYTES, sameCgmSample,
  type CgmHistory, type CgmParsedHistory, type CgmSample,
} from './juggluco'

type Unit = CgmHistory['unit']
type Field = 'sensor' | 'time' | 'glucose' | 'unit' | 'note' | 'other'
interface Column { field: Field; unit?: Unit }
export interface LinxColumns { sensor: number; time: number; glucose: number }
export interface LinxTable {
  columns: readonly Column[]
  count: number
  suggested: LinxColumns
  inspect: (selection: LinxColumns, now?: number) => CgmParsedHistory
}

const unitOf = (name: string): Unit | undefined => {
  switch (name.toLowerCase()) {
    case 'ммоль/л': case 'mmol/l': return 'mmol/L'
    case 'мг/дл': case 'mg/dl': return 'mg/dL'
  }
}

// Never echo free-form headers, metadata, patient or file names in the UI.
function describe(header: string): Column {
  const name = header.toLowerCase().replace(/[_\s-]+/g, ' ')
  if (/^(?:sensor ?id|sensor serial number|sensor sn|id датчика|номер датчика|серийный номер датчика)$/.test(name)) {
    return { field: 'sensor' }
  }
  if (/^(?:timestamp|date ?time|date and time|measured at|time|дата и время|дата время|время замера|время измерения|время)$/.test(name)) {
    return { field: 'time' }
  }
  if (/^(?:units?|glucose unit|единицы|единица измерения|единицы измерения)$/.test(name)) return { field: 'unit' }
  if (/^(?:notes?|comments?|комментарий|примечание|заметка)$/.test(name)) return { field: 'note' }
  // A generic Value column or a unit alone could be a different analyte.
  const glucose = /^(?:glucose value|(?:sensor |cgm )?glucose|глюкоза|уровень глюкозы|сахар)(?: ?\(([^()]+)\)| ?\[([^\[\]]+)\]| (\S+))?$/.exec(name)
  if (glucose) {
    const raw = glucose[1] ?? glucose[2] ?? glucose[3]
    if (!raw || unitOf(raw)) return { field: 'glucose', unit: raw ? unitOf(raw) : undefined }
  }
  return { field: 'other' }
}

export function hasSensorColumn(headers: readonly string[]) {
  return headers.some(name => describe(name.trim()).field === 'sensor')
}

function problem(line: number, message: string): never {
  throw new Error(`Строка ${line}. ${message}`)
}

// Strict one-record-per-line subset. Quoted delimiters and escaped double
// quotes are OK, multiline fields and broken quoting fail the entire file.
function split(line: string, separator: string, number: number): string[] {
  const cells: string[] = []
  let value = ''
  let quoted = false
  let closed = false
  for (let i = 0; i <= line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char === undefined) problem(number, 'Не закрыты кавычки.')
      if (char !== '"') value += char
      else if (line[i + 1] === '"') { value += '"'; i++ }
      else { quoted = false; closed = true }
    } else if (char === separator || char === undefined) {
      if (cells.length >= 48) problem(number, 'В таблице больше 48 столбцов.')
      cells.push(value.trim())
      value = ''
      closed = false
    } else if (closed || (char === '"' && value)) problem(number, 'Проверьте кавычки и разделители.')
    else if (char === '"') quoted = true
    else value += char
  }
  return cells
}

function stamp(text: string, line: number, now: number) {
  const parts = /^(?:(\d{4})-(\d{2})-(\d{2})|(\d{2})\.(\d{2})\.(\d{4}))[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?: ?(Z|[+-]\d{2}:\d{2}))?$/.exec(text)
  if (!parts) problem(line, 'Нужны дата и время в одном столбце, например 2025-12-01 13:00:00+03:00.')
  const [, y, m, d, day, month, year, hour, minute, seconds = '00', ms = '', zone] = parts
  if (!zone || zone === '-00:00') problem(line, 'У времени замера нет точного смещения UTC. Нужен суффикс Z или смещение, например +03:00.')
  const sign = zone[0] === '-' ? -1 : 1
  const rest = Number(zone.slice(4))
  const offsetMinutes = zone === 'Z' ? 0 : sign * (Number(zone.slice(1, 3)) * 60 + rest)
  if (rest > 59 || Math.abs(offsetMinutes) > 840) problem(line, 'Проверьте смещение UTC.')
  const local = `${y ?? year}-${m ?? month}-${d ?? day}T${hour}:${minute}:${seconds}.${ms.padEnd(3, '0')}Z`
  const instant = Date.parse(local)
  if (!Number.isFinite(instant) || new Date(instant).toISOString() !== local) problem(line, 'Проверьте дату и время замера.')
  const measuredAt = instant - offsetMinutes * 60_000
  if (measuredAt <= 0 || measuredAt > now) problem(line, 'Время замера вне допустимого периода или в будущем.')
  return { measuredAt, offsetMinutes }
}

function inspect(
  lines: readonly string[], separator: string, columns: readonly Column[], selection: LinxColumns, now: number,
): CgmParsedHistory {
  const { sensor, time, glucose } = selection
  if (columns[sensor]?.field !== 'sensor' || columns[time]?.field !== 'time' || columns[glucose]?.field !== 'glucose') {
    throw new Error('Сверьте по заголовкам столбцы с номером датчика, временем и глюкозой.')
  }
  const unitColumn = columns.findIndex(column => column.field === 'unit')
  let unit = columns[glucose].unit
  if (!unit && unitColumn < 0) throw new Error('В таблице не указаны единицы. Нужны ммоль/л или мг/дл в заголовке глюкозы либо в отдельном столбце.')
  const samples = new Map<number, CgmSample>()
  let id = ''
  let firstLine = 0
  let firstTime = Infinity
  let repeatedRows = 0
  for (let i = 1; i < lines.length; i++) {
    const line = i + 1
    if (!lines[i].trim()) continue
    const cells = split(lines[i], separator, line)
    if (cells.length !== columns.length) problem(line, 'Число столбцов отличается от заголовка.')
    const identifier = cells[sensor]
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{4,63}$/.test(identifier) || /^(?:unknown|undefined|0+)$/i.test(identifier)) {
      problem(line, 'Нужен номер датчика в каждой строке.')
    }
    if (id && id !== identifier) problem(line, 'В таблице несколько датчиков. Выберите выгрузку одного датчика.')
    if (!id) id = identifier
    const declared = unitColumn >= 0 ? unitOf(cells[unitColumn]) : unit
    if (!declared || (unit && unit !== declared)) problem(line, 'Единицы не указаны, не поддерживаются или различаются.')
    unit = declared
    const raw = cells[glucose]
    const valid = unit === 'mg/dL' ? /^\d{1,4}$/.test(raw) : /^\d{1,2}(?:[.,]\d)?$/.test(raw)
    const value = Number(raw.replace(',', '.'))
    if (!valid || value <= 0) problem(line, 'Проверьте значение и единицы глюкозы. Метки HI и LO нельзя заменять числом.')
    const { measuredAt, offsetMinutes } = stamp(cells[time], line, now)
    if (measuredAt < firstTime) { firstLine = line; firstTime = measuredAt }
    const minute = Math.floor(measuredAt / 60_000)
    const sample = { measuredAt, offsetMinutes, minute, value, rate: null, trend: 'NOT_DETERMINED' }
    const existing = samples.get(minute)
    if (existing && !sameCgmSample(existing, sample)) problem(line, 'В одной минуте UTC разные замеры. Проверьте исходную таблицу.')
    if (existing) repeatedRows++
    else samples.set(minute, sample)
  }
  if (!unit || !samples.size) throw new Error('В таблице нет показаний.')
  return {
    source: MAPPED_CGM_SOURCE, format: CGM_HISTORY_FORMAT, sensor: id, firstLine, repeatedRows, unit,
    samples: [...samples.values()].sort((a, b) => a.measuredAt - b.measuredAt),
  }
}

export function readLinxTable(bytes: ArrayBuffer): LinxTable {
  if (bytes.byteLength > MAX_CGM_FILE_BYTES) throw new Error('Файл больше 8 МБ. Выберите меньший период.')
  const start = new Uint8Array(bytes, 0, Math.min(8, bytes.byteLength))
  if (String.fromCharCode(...start).startsWith('%PDF-')) throw new Error('Это PDF. Для проверки нужны отдельные замеры в CSV или TSV. Сохраните PDF как отчёт.')
  if ((start[0] === 80 && start[1] === 75) || (start[0] === 208 && start[1] === 207)) {
    throw new Error('Книга Excel или архив не подходит. Нужен исходный CSV или TSV.')
  }
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('Нужна текстовая таблица CSV или TSV в UTF-8.') }
  if (text.includes('\0') || /\r(?!\n)/.test(text)) throw new Error('Выберите текстовую таблицу CSV или TSV в UTF-8.')
  if (/^Sensorid\tnr\tUnixTime\t/.test(text)) throw new Error('Для Stream откройте «Импорт CGM из Juggluco».')
  if (/^measured_at_utc,source_offset_minutes,/.test(text)) throw new Error('Это отчёт дневника. Выберите исходный файл с показаниями.')
  const lines = text.split(/\r?\n/, 100_003)
  if (lines.length > 100_002 || (lines.length === 100_002 && lines.at(-1))) throw new Error('Слишком много строк. Выберите меньший период.')
  if (lines.some(line => line.length > 4096)) throw new Error('Слишком длинная строка. Проверьте формат таблицы.')
  const separators = ['\t', ';', ','].filter(separator => lines[0].includes(separator))
  if (separators.length !== 1) throw new Error('Нужна строка заголовков. Используйте один разделитель — запятую, точку с запятой или табуляцию.')
  const separator = separators[0]
  const columns = split(lines[0], separator, 1).map(describe)
  const count = lines.reduce((n, line, index) => n + (index && line.trim() ? 1 : 0), 0)
  if (!count) throw new Error('В таблице нет показаний.')
  const index = (name: Field) => columns.findIndex(column => column.field === name)
  if (index('sensor') < 0) throw new Error('В заголовке нет номера датчика. Для привязки истории нужен столбец Sensor ID или «Номер датчика».')
  if (index('time') < 0) throw new Error('Нужен столбец с датой и временем замера, например DateTime или «Дата и время».')
  if (index('glucose') < 0) throw new Error('Не найден столбец с глюкозой. Проверьте заголовок и единицы.')
  // Never discard an unknown quality flag, record type or other discriminator.
  if (index('other') >= 0) throw new Error(`Столбец № ${index('other') + 1} не распознан. Удалять столбцы из исходного файла не нужно. Этот формат пока не поддерживается.`)
  if (columns.filter(column => column.field === 'unit').length > 1 || columns.filter(column => column.field === 'sensor').length > 1) {
    throw new Error('Заголовки датчиков или единиц неоднозначны. Выберите таблицу одного датчика с одними единицами.')
  }
  const unique = (field: Field) => columns.filter(column => column.field === field).length === 1 ? index(field) : -1
  return {
    columns, count,
    suggested: { sensor: index('sensor'), time: unique('time'), glucose: unique('glucose') },
    inspect: (selection, now = Date.now()) => inspect(lines, separator, columns, selection, now),
  }
}
