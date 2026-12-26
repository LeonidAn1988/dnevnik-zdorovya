import { historyState, intakeStates, mergeHistoryState, mergeIntakeStates, parseHistoryState, parseIntakeState, projectIntakes } from './intakeState'
import type { GlucoseContext, LabTest, Measurement, Medicine, QuantityUnit, Person, Regimen, Settings, Tombstone } from '../types'
import type { LegacyMedicine } from './split'
import { normalizeTimes } from './medicines'
import { readLots } from './stockLots'
import { splitBoxes } from './split'
import { familyUnset, hasSharedStableProfile, MAX_PEOPLE, sameLegacyFamily } from './people'
import { deviceMeasurementId } from '../db/store'
import { normalizeRhythm } from './rhythm'
import { platform } from '../platform/ports'
import { csvCell } from './csv'
import { hasSensorColumn } from '../cgm/linx-export'

// ── экспорт ────────────────────────────────────────────────────────────────

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * Один файл на оба дневника: колонка `kind` разделяет давление и сахар.
 * Так резервная копия остаётся одна, и её нельзя потерять по половинке.
 */
export function toCsv(items: Measurement[], profileNames?: ReadonlyMap<string, string>): string {
  const header = ['datetime', 'kind', 'sys', 'dia', 'bpm', 'ihb', 'mov', 'mmol', 'context', 'user', 'source', 'note', 'person']
  if (profileNames) header.push('profile_name')
  const rows = items.map((m) =>
    [
      formatDateTime(m.ts),
      m.kind,
      m.kind === 'bp' ? m.sys : '',
      m.kind === 'bp' ? m.dia : '',
      m.kind === 'bp' ? (m.bpm ?? '') : '',
      m.kind === 'bp' ? (m.ihb ? 1 : 0) : '',
      m.kind === 'bp' ? (m.mov ? 1 : 0) : '',
      m.kind === 'glucose' ? m.mmol : '',
      m.kind === 'glucose' ? m.context : '',
      m.user,
      m.source,
      m.note ?? '',
      m.person ?? '',
      ...(profileNames ? [profileNames.get(m.person ?? '') ?? ''] : []),
    ]
      .map(csvCell)
      .join(','),
  )
  // BOM — чтобы Excel не ломал кириллицу в примечаниях.
  return '﻿' + [header.join(','), ...rows].join('\n')
}

/**
 * Полный снимок для резервной копии и переноса на другое устройство.
 *
 * Одних измерений мало: аптечка и настройки — тоже данные, введённые руками, и
 * теряются они так же безвозвратно. Копия, в которой их нет, обещает больше,
 * чем спасает.
 */
export interface Snapshot {
  measurements: Measurement[]
  medicines: Medicine[]
  /**
   * Курсы приёма — отдельным списком с версии формата v4.
   *
   * Копия без них восстанавливала бы аптечку, в которой никто ничего не
   * принимает: расписание, отметки и свёрнутая история живут здесь.
   */
  regimens: Regimen[]
  /**
   * Анализы — отдельным списком с версии формата v5.
   *
   * Снимки бланков сюда не идут и не пойдут: копия семьи переписывается при
   * каждой отметке приёма, и два десятка снимков превратили бы её в загрузку
   * сорока мегабайт. Здесь только числа и заметки.
   */
  labs: LabTest[]
  /**
   * Следы удалённых записей.
   *
   * Без них копия возвращает удалённое: человек убрал ошибочное измерение на
   * телефоне, восстановился из копии — и оно снова здесь. Весят надгробия
   * десятки байт, а без них копия спорит с решениями человека.
   */
  tombstones: Tombstone[]
  /**
   * Настройки без служебных полей.
   *
   * Что и когда копировалось — у каждого устройства своё. Ключ сопряжения с
   * прибором — тоже: это связь этого телефона с этим тонометром, в чужой
   * дневник ей делать нечего.
   */
  settings: Omit<Settings, 'backupLastAt' | 'backupLastCount' | 'pairingKey'> | null
}

export function toJson(snapshot: Snapshot | Measurement[]): string {
  // Массив на входе — старый вызов «только измерения». Оставлен, чтобы выгрузка
  // измерений из раздела «Данные» осталась выгрузкой измерений.
  const full: Snapshot = Array.isArray(snapshot)
    ? { measurements: snapshot, medicines: [], regimens: [], labs: [], tombstones: [], settings: null }
    : snapshot
  return JSON.stringify(
    {
      format: 'omron-bp/v7',
      exportedAt: new Date().toISOString(),
      measurements: full.measurements,
      medicines: full.medicines,
      regimens: full.regimens,
      labs: full.labs,
      tombstones: full.tombstones,
      // Ключ сопряжения вырезается здесь, а не только у вызывающих: тип
      // `Snapshot` его запрещает, но структурная совместимость лишние поля
      // пропускает, и третий вызывающий забыл бы молча.
      settings: full.settings ? (({ pairingKey: _к, mealTimers: _timers, glucoseTimers: _glucoseTimers, notificationHistory: _notifications, reminderPeople: _audience, ...прочее }) => прочее)(full.settings as Settings) : undefined,
    },
    null,
    2,
  )
}

/**
 * Отдать файл человеку. Как именно — решает платформа: в браузере скачиванием,
 * на телефоне системным окном. `false` — он отказался, и файла нет.
 */
export function download(filename: string, content: string, mime: string): Promise<boolean> {
  return platform().files.save(filename, content, mime)
}

/** Умеет ли платформа передать файл в другое приложение. */
export function canShareFile(): boolean {
  return platform().files.canShare()
}

/** Поделиться текстом: список покупок уходит сообщением, а не вложением. */
export function shareTextOut(text: string, title: string): Promise<boolean> {
  return platform().files.shareText(text, title)
}

/** Скопировать текст. `false` — не вышло, и молчать об этом нельзя. */
export function copyTextOut(text: string): Promise<boolean> {
  return platform().files.copyText(text)
}

/** Отдать файл системному «поделиться». `false` — пользователь закрыл окно. */
export function shareFile(filename: string, content: string, mime: string): Promise<boolean> {
  return platform().files.share(filename, content, mime)
}

// ── импорт ─────────────────────────────────────────────────────────────────

const HEADER_ALIASES: Record<string, string[]> = {
  datetime: ['datetime', 'date_time', 'timestamp', 'дата и время', 'датавремя'],
  date: ['date', 'дата', 'measurement date'],
  time: ['time', 'время', 'measurement time'],
  kind: ['kind', 'type', 'вид', 'тип'],
  sys: ['sys', 'systolic', 'systolic (mmhg)', 'сад', 'систолическое', 'верхнее', 'верхнее давление'],
  dia: ['dia', 'diastolic', 'diastolic (mmhg)', 'дад', 'диастолическое', 'нижнее', 'нижнее давление'],
  bpm: ['bpm', 'pulse', 'pulse (bpm)', 'heart rate', 'heartrate', 'пульс', 'чсс'],
  ihb: ['ihb', 'irregular', 'irregular heartbeat', 'нерегулярное сердцебиение', 'аритмия'],
  mov: ['mov', 'movement', 'body movement', 'движение'],
  mmol: ['mmol', 'glucose', 'blood sugar', 'сахар', 'глюкоза', 'глюкоза (ммоль/л)', 'ммоль/л', 'сахар крови'],
  context: ['context', 'meal', 'момент', 'контекст', 'до/после еды', 'отметка'],
  user: ['user', 'пользователь'],
  person: ['person', 'person_id', 'owner_id'],
  note: ['note', 'notes', 'comment', 'memo', 'msg', 'примечание', 'заметка', 'комментарий'],
}

/** Как называется момент замера в чужих файлах и в нашем собственном экспорте. */
const CONTEXT_ALIASES: Record<string, GlucoseContext> = {
  fasting: 'fasting',
  натощак: 'fasting',
  'before-meal': 'before-meal',
  before: 'before-meal',
  'before meal': 'before-meal',
  'до еды': 'before-meal',
  'after-meal': 'after-meal',
  after: 'after-meal',
  'after meal': 'after-meal',
  'после еды': 'after-meal',
  'через 2 часа после еды': 'after-meal',
  bedtime: 'bedtime',
  'перед сном': 'bedtime',
  night: 'night',
  ночью: 'night',
}

function detectDelimiter(line: string): string {
  const counts = [',', ';', '\t'].map((d) => [d, line.split(d).length] as const)
  return counts.sort((a, b) => b[1] - a[1])[0][0]
}

/** A quoted note can include a newline before the profile ID column. */
function csvRows(text: string): string[] {
  const rows: string[] = []
  let start = 0
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted
    if (text[i] !== '\n' || quoted) continue
    rows.push(text.slice(start, i).replace(/\r$/, ''))
    start = i + 1
  }
  rows.push(text.slice(start))
  return rows.filter(row => row.trim().length > 0)
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i++
        } else quoted = false
      } else current += char
    } else if (char === '"') quoted = true
    else if (char === delimiter) {
      cells.push(current)
      current = ''
    } else current += char
  }
  cells.push(current)
  return cells.map((c) => c.trim())
}

function mapHeaders(headers: string[]): Record<string, number> {
  const normalized = headers.map((h) => h.replace(/^﻿/, '').trim().toLowerCase())
  const map: Record<string, number> = {}
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const index = normalized.findIndex((h) => aliases.includes(h))
    if (index >= 0) map[field] = index
  }
  return map
}

/** Дата ISO со смещением или локальная календарная дата из старых выгрузок. */
export function parseDateTime(datePart: string, timePart = ''): number | null {
  const text = `${datePart} ${timePart}`.trim()
  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:(?:[Tt]|\s+|,\s*)(.+))?$/.exec(text)
  const dmy = ymd ? null : /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:(?:[Tt]|\s+|,\s*)(.+))?$/.exec(text)
  const dateParts = ymd ?? dmy
  if (!dateParts) return null

  const rawYear = Number(ymd ? dateParts[1] : dateParts[3])
  const year = dmy && rawYear < 100 ? 2000 + rawYear : rawYear
  const month = Number(dateParts[2]) - 1
  const day = Number(ymd ? dateParts[3] : dateParts[1])
  const time = dateParts[4]
  const clock = time ? /^(\d{1,2})(?::?(\d{2})(?::?(\d{2})(?:\.(\d+))?)?)?([Zz]|([+-])(\d{2}):?(\d{2}))?$/.exec(time) : null
  if (time && !clock) return null

  const hours = Number(clock?.[1] ?? 0)
  const minutes = Number(clock?.[2] ?? 0)
  const seconds = Number(clock?.[3] ?? 0)
  const milliseconds = Number((clock?.[4] ?? '').slice(0, 3).padEnd(3, '0'))
  if (hours > 23 || minutes > 59 || seconds > 59) return null

  const date = new Date(0)
  date.setUTCFullYear(year, month, day)
  date.setUTCHours(hours, minutes, seconds, milliseconds)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null

  if (clock?.[5]) {
    const offsetHours = Number(clock[7] ?? 0)
    const offsetMinutes = Number(clock[8] ?? 0)
    if (offsetHours > 23 || offsetMinutes > 59) return null
    const sign = clock[6] === '-' ? -1 : 1
    return date.getTime() - sign * (offsetHours * 60 + offsetMinutes) * 60_000
  }

  date.setFullYear(year, month, day)
  date.setHours(hours, minutes, seconds, milliseconds)
  // В пропущенный при переводе часов интервал Date подставляет другое время.
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day ||
      date.getHours() !== hours || date.getMinutes() !== minutes) return null
  return date.getTime()
}

const truthy = (value: string | undefined) =>
  !!value && ['1', 'true', 'yes', 'да', 'y'].includes(value.trim().toLowerCase())

/** Запятая как десятичный разделитель — норма в русских выгрузках. */
const num = (value: string | undefined): number => Number(String(value ?? '').replace(',', '.'))

function parseContext(value: string | undefined): GlucoseContext {
  const key = String(value ?? '').trim().toLowerCase()
  return Object.hasOwn(CONTEXT_ALIASES, key) ? CONTEXT_ALIASES[key] : 'unknown'
}

export interface ImportResult {
  measurements: Measurement[]
  skipped: number
  /** Аптечка из копии. Пусто для CSV и для старых файлов. */
  medicines: Medicine[]
  /**
   * Курсы приёма из копии.
   *
   * У файлов до v4 своего списка нет — тогда они получаются разбором коробок
   * старого образца, тем же, что и при обновлении базы.
   */
  regimens: Regimen[]
  /** Анализы из копии. Пусто для CSV и для файлов до v5. */
  labs: LabTest[]
  /** Следы удалений из копии. Пусто для CSV и для файлов до версии 0.4.2. */
  tombstones: Tombstone[]
  /** Настройки из копии, если файл их содержит. */
  settings: Snapshot['settings']
  /**
   * Что файл сообщает о сборке, которая его записала.
   *
   * Есть только у нашего формата: CSV и `ubpm.json` о себе ничего не говорят,
   * да и в семейный обмен они не приходят.
   */
  peer?: PeerBuild
}

/** Сведения о сборке, записавшей файл обмена. */
export interface PeerBuild {
  /** Номер из метки `omron-bp/vN`. `null` — метки нет или она незнакомая. */
  format: number | null
  /** Есть ли в файле ключ `regimens` — то есть знает ли та сборка про курсы. */
  knowsCourses: boolean
}

/**
 * Файл снят сборкой, которая не знает про курсы приёма (до 0.27.0).
 *
 * Зачем это нужно человеку: такой телефон обменивается однобоко и молча. Он
 * присылает коробку старого образца, из неё получается курс без часов, а своё
 * расписание он не получит — у него для него нет места. Плюс курс, заведённый
 * после 0.27.0, возвращается оттуда со вторым идентификатором, то есть два
 * курса на одну коробку. Пока это не видно, человек чинит последствия вместо
 * причины.
 *
 * Признаков два, и довольно любого. Номер формата — это заявление файла о себе;
 * наличие ключа `regimens` — факт, потому что `toJson` пишет его всегда, хотя
 * бы пустым массивом. Незнакомая метка при живом ключе `regimens` молчит: это
 * скорее сборка новее нашей, и пугать ею незачем.
 */
export function peerIsOutdated(peer: PeerBuild | undefined | null): boolean {
  if (!peer) return false
  if (!peer.knowsCourses) return true
  return peer.format !== null && peer.format < 7
}

/** Номер из метки формата. `null` — метки нет или она не наша. */
function parseFormat(raw: unknown): number | null {
  const совпало = typeof raw === 'string' ? /^omron-bp\/v(\d+)$/.exec(raw) : null
  return совпало ? Number(совпало[1]) : null
}

export function parseCsv(text: string): ImportResult {
  // Keep sensor history out of the diary of individual measurements, even
  // when a source file has been renamed or extra columns have been appended.
  if (/^\uFEFF?Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\t/.test(text)) {
    throw new Error('Для истории Juggluco выберите профиль, затем откройте «Сахар» → «Импорт CGM из Juggluco» и выберите исходный TSV.')
  }
  if (/^\uFEFF?measured_at_utc,source_offset_minutes,sensor_minute,cgm_glucose,/.test(text)) {
    throw new Error('Это отчёт из архива датчика. Для восстановления нужен исходный TSV или CSV. Выберите способ импорта на экране «Сахар».')
  }
  const lines = csvRows(text)
  if (lines.length < 2) return { measurements: [], skipped: 0, medicines: [], regimens: [], labs: [], tombstones: [], settings: null }

  const delimiter = detectDelimiter(lines[0])
  const headers = splitCsvLine(lines[0], delimiter)
  const columns = mapHeaders(headers)

  const hasBp = columns.sys !== undefined && columns.dia !== undefined
  const hasGlucose = columns.mmol !== undefined
  if ((!hasBp || hasGlucose) && hasSensorColumn(headers)) {
    throw new Error('Таблица датчика не подходит для ручных замеров. Откройте «Сахар» → «Проверить файл LinX».')
  }
  if (!hasBp && !hasGlucose) {
    throw new Error('В файле не нашлось ни давления, ни сахара — проверьте заголовки столбцов')
  }

  const measurements: Measurement[] = []
  let skipped = 0

  // CSV has no original IDs. Two different rows can map to the same device second.
  // Compare parsed fields (including owner and notes) before restore can discard either.
  const seen = new Map<string, { reading: Measurement; record: number }>()
  function append(record: number, reading: Measurement) {
    const first = seen.get(reading.id)
    if (!first) seen.set(reading.id, { reading, record })
    else if (JSON.stringify(first.reading) !== JSON.stringify(reading)) {
      throw new Error(`Импорт отменён. В CSV записи №${first.record} и №${record} (без заголовка) содержат разные данные для одного вида замера, номера пользователя и секунды. Сверьте записи или выберите полную копию JSON.`)
    }
    measurements.push(reading)
  }

  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], delimiter)
    const ts =
      columns.datetime !== undefined
        ? parseDateTime(cells[columns.datetime])
        : parseDateTime(cells[columns.date ?? -1] ?? '', cells[columns.time ?? -1] ?? '')
    if (ts === null) {
      skipped++
      continue
    }

    const userCell = cells[columns.user ?? -1]
    const userNumber = Number(userCell)
    const user = userCell && Number.isFinite(userNumber) ? userNumber : 1
    const person = cells[columns.person ?? -1]
    const source = 'import' as const
    const note = cells[columns.note ?? -1] || undefined

    // Вид берём из колонки, если она есть; иначе — по тому, какие числа заполнены.
    const declared = String(cells[columns.kind ?? -1] ?? '').trim().toLowerCase()
    const sys = hasBp ? num(cells[columns.sys]) : NaN
    const dia = hasBp ? num(cells[columns.dia]) : NaN
    const mmol = hasGlucose ? num(cells[columns.mmol]) : NaN

    const isGlucoseRow = declared === 'glucose' || (!declared && !Number.isFinite(sys) && Number.isFinite(mmol))

    if (isGlucoseRow) {
      if (!Number.isFinite(mmol) || mmol <= 0 || mmol > 50) {
        skipped++
        continue
      }
      append(i, {
        kind: 'glucose',
        id: deviceMeasurementId('glucose', user, ts),
        ts,
        mmol,
        context: parseContext(cells[columns.context ?? -1]),
        user,
        ...(person ? { person } : {}),
        source,
        note,
      })
      continue
    }

    if (!Number.isFinite(sys) || !Number.isFinite(dia) || sys <= 0 || dia <= 0) {
      skipped++
      continue
    }
    const bpmRaw = columns.bpm !== undefined ? num(cells[columns.bpm]) : NaN
    append(i, {
      kind: 'bp',
      id: deviceMeasurementId('bp', user, ts),
      ts,
      sys,
      dia,
      bpm: Number.isFinite(bpmRaw) && bpmRaw > 0 ? bpmRaw : null,
      ihb: truthy(cells[columns.ihb ?? -1]),
      mov: truthy(cells[columns.mov ?? -1]),
      user,
      ...(person ? { person } : {}),
      source,
      note,
    })
  }

  return { measurements, skipped, medicines: [], regimens: [], labs: [], tombstones: [], settings: null }
}

/**
 * Аптечка из файла. Проверяем поштучно: чужой или испорченный файл не должен
 * протащить в базу запись без названия — она была бы не редактируемой пустотой.
 */
function parseMedicines(raw: unknown): LegacyMedicine[] {
  if (!Array.isArray(raw)) return []
  const optionalNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== '' ? value : undefined
  const times = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) return undefined
    const list = value.filter((t): t is string => typeof t === 'string' && /^\d{1,2}:\d{2}$/.test(t))
    return list.length > 0 ? list : undefined
  }
  const marks = (value: unknown): number[] | undefined => {
    if (!Array.isArray(value)) return undefined
    const list = value.filter((t): t is number => typeof t === 'number' && Number.isFinite(t))
    return list.length > 0 ? list : undefined
  }

  return raw
    .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
    .filter((m) => typeof m.id === 'string' && typeof m.name === 'string' && m.name.trim() !== '')
    .map((m) => ({
      id: m.id as string,
      name: (m.name as string).trim(),
      dose: typeof m.dose === 'string' ? m.dose : '',
      inn: text(m.inn),
      form: text(m.form),
      maker: text(m.maker),
      // Вид препарата — только 1 или 2, иначе пусто: неизвестное число
      // означало бы пометку, которой интерфейс не знает, как назвать.
      kind: m.kind === 1 || m.kind === 2 ? m.kind : undefined,
      packSize: optionalNumber(m.packSize) ?? undefined,
      dropsPerMl: optionalNumber(m.dropsPerMl) ?? undefined,
      stockUnit: quantityUnit(m.stockUnit),
      doseUnit: quantityUnit(m.doseUnit),
      supplyWarningDays: optionalNumber(m.supplyWarningDays) ?? undefined,
      expiryWarningDays: optionalNumber(m.expiryWarningDays) ?? undefined,
      manualDeductions: deductions(m.manualDeductions),
      hidden: typeof m.hidden === 'boolean' ? m.hidden : undefined,
      stockLots: readLots(m.stockLots, optionalNumber(m.left)),
      stockLedgerVersion: m.stockLedgerVersion === 2 ? 2 : undefined,
      left: optionalNumber(m.left),
      // `?? undefined`, как у соседей: `null` здесь значил бы «поле есть», и
      // разбор заводил курс каждой коробке файла — в том числе бинту и
      // ибупрофену, у которых назначения не было никогда.
      perDay: optionalNumber(m.perDay) ?? undefined,
      expires: optionalNumber(m.expires),
      note: text(m.note),
      // Расписание, отметки и автосписание переносятся наравне с остальным:
      // без них восстановленная аптечка молчит и остаток перестаёт считаться.
      stockUpdatedAt: optionalNumber(m.stockUpdatedAt) ?? undefined,
      leftAt: optionalNumber(m.leftAt) ?? undefined,
      times: times(m.times),
      perTime: optionalNumber(m.perTime) ?? undefined,
      meal: m.meal === 'before' || m.meal === 'after' || m.meal === 'during' || m.meal === 'any' ? m.meal : undefined,
      autoDeduct: m.autoDeduct === true ? true : undefined,
      rx: m.rx === true ? true : undefined,
      taken: marks(m.taken),
      // Всё, что появилось у препарата после первой версии формата. Без этих
      // полей восстановление молча отдавало все коробки первому человеку,
      // теряло «принимаю с», возвращало пропуски за прошлое (без `since`
      // расписание распространяется назад) и стирало свёрнутую историю.
      // Проверка по каждому полю типа — в tests/io.test.mjs: следующее поле
      // не должно потеряться так же молча.
      regNumber: text(m.regNumber),
      // Категория-назначение: свободная строка, писал её человек. Проверять
      // нечего, кроме непустоты — набор подсказок сегодня один, завтра другой,
      // и отбрасывать по нему значило бы терять чужие слова.
      purpose: text(m.purpose),
      owner: text(m.owner),
      since: optionalNumber(m.since) ?? undefined,
      startedAt: optionalNumber(m.startedAt) ?? undefined,
      foldedUntil: optionalNumber(m.foldedUntil) ?? undefined,
      history: history(m.history),
      plan: plan(m.plan),
      planFrom: optionalNumber(m.planFrom) ?? undefined,
      rhythm: rhythm(m.rhythm),
      // Отметка времени правки переносится как есть: штамповать её «сейчас»
      // при восстановлении нельзя — старая копия выглядела бы свежее местной
      // правки и побеждала бы её при семейном слиянии.
      updatedAt: optionalNumber(m.updatedAt) ?? undefined,
    }))
}

/**
 * Ритм приёма из файла.
 *
 * Проверять здесь ничего не нужно: `normalizeRhythm` затем и написан, чтобы
 * отсеивать бессмыслицу, откуда бы она ни пришла — из чужой копии, из старой
 * версии или из испорченного файла. Испорченный ритм превращается в «каждый
 * день»: это безопаснее, чем расписание, которое молча не срабатывает.
 */
function rhythm(raw: unknown): Regimen['rhythm'] {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  return normalizeRhythm({
    weekdays: Array.isArray(r.weekdays) ? r.weekdays.filter((d): d is number => typeof d === 'number') : undefined,
    onDays: typeof r.onDays === 'number' ? r.onDays : undefined,
    offDays: typeof r.offDays === 'number' ? r.offDays : undefined,
    from: typeof r.from === 'number' ? r.from : undefined,
  })
}

/**
 * Схема приёма из файла: только этапы с конечной дозой. Испорченный этап
 * отбрасывается целиком — принимать «NaN таблеток» человеку не предложишь.
 */
function quantityUnit(raw: unknown): QuantityUnit | undefined {
  return typeof raw === 'string' && ['piece','sachet','ml','g','drop','dose','ampoule'].includes(raw) ? raw as QuantityUnit : undefined
}
function deductions(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const entries = Object.entries(raw).filter(([k,v]) => /^.+:\d+$/.test(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0)
  return entries.length ? Object.fromEntries(entries) : undefined
}
function plan(raw: unknown): Regimen['plan'] {
  if (!Array.isArray(raw)) return undefined
  const этапы = raw
    .filter((x): x is { perTime: unknown; days: unknown; times?: unknown } => !!x && typeof x === 'object')
    .map((x) => ({
      times: Array.isArray(x.times) ? normalizeTimes(x.times.filter((v): v is string => typeof v === 'string')) : undefined,
      perTime: typeof x.perTime === 'number' && Number.isFinite(x.perTime) && x.perTime >= 0 ? x.perTime : null,
      days: x.days === null ? null : typeof x.days === 'number' && Number.isFinite(x.days) && x.days > 0 ? x.days : undefined,
    }))
    .filter((x): x is { times: string[] | undefined; perTime: number; days: number | null } => x.perTime !== null && x.days !== undefined)
  return этапы.length > 0 ? этапы : undefined
}

/**
 * Свёрнутая история приёма из файла: только ячейки вида `'2026-07' → { planned, taken }`
 * с конечными числами. Испорченная ячейка отбрасывается, а не тянет NaN в отчёт.
 */
function history(raw: unknown): Regimen['history'] {
  if (!raw || typeof raw !== 'object') return undefined
  const out: NonNullable<Regimen['history']> = {}
  for (const [key, cell] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}$/.test(key) || !cell || typeof cell !== 'object') continue
    const { planned, taken } = cell as { planned?: unknown; taken?: unknown }
    if (typeof planned !== 'number' || typeof taken !== 'number' || !Number.isFinite(planned) || !Number.isFinite(taken)) continue
    out[key] = { planned, taken }
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Настройки из файла. Служебные поля про резервные копии отбрасываем: они
 * описывают устройство, где копия делалась, а не данные внутри неё.
 */
function parseSettings(raw: unknown): Snapshot['settings'] {
  if (!raw || typeof raw !== 'object') return null
  const { backupLastAt: _at, backupLastCount: _count, mealTimers: _timers, glucoseTimers: _glucoseTimers, notificationHistory: _notifications, reminderPeople: _audience, ...rest } = raw as Settings
  return rest
}

/**
 * Надгробия из файла.
 *
 * Разбор строгий: чужое или испорченное надгробие удаляет запись, а это потеря
 * данных. Пропускаем всё, в чём не уверены, — лишняя запись переживается легче
 * пропавшей.
 */
function parseTombstones(raw: unknown): Tombstone[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (t): t is Tombstone =>
      !!t &&
      typeof t === 'object' &&
      typeof (t as Tombstone).id === 'string' &&
      ((t as Tombstone).kind === 'measurement' ||
        (t as Tombstone).kind === 'medicine' ||
        (t as Tombstone).kind === 'regimen' ||
        (t as Tombstone).kind === 'lab') &&
      Number.isFinite((t as Tombstone).at),
  )
}

/**
 * Курсы приёма из файла. Только у v4 и новее.
 *
 * Разбор строгий по трём полям: без коробки и человека курс не к чему
 * привязать, а без идентификатора он не сольётся и не удалится.
 */
/**
 * Анализы из копии.
 *
 * Разбор придирчивый: файл мог прийти с чужого телефона, из редактора или из
 * будущей версии. Всё, чего не понимаем, отбрасываем молча — анализ без имени
 * или без человека бесполезен, а результат без дня не встанет ни в какой
 * список.
 */
function parseLabs(raw: unknown): LabTest[] {
  if (!Array.isArray(raw)) return []
  const число = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined
  const строка = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined

  const расписание = (value: unknown): LabTest['schedule'] => {
    if (!value || typeof value !== 'object') return undefined
    const r = value as Record<string, unknown>
    const due = число(r.due)
    if (due === undefined) return undefined
    return {
      due,
      everyMonths: число(r.everyMonths),
      everyDays: число(r.everyDays),
      afterRegimen: строка(r.afterRegimen),
      afterDays: число(r.afterDays),
      time: typeof r.time === 'string' && /^\d{1,2}:\d{2}$/.test(r.time) ? r.time : undefined,
    }
  }

  const результаты = (value: unknown): LabTest['results'] => {
    if (!Array.isArray(value)) return []
    return value
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .filter((r) => typeof r.id === 'string' && число(r.day) !== undefined)
      .map((r) => ({
        id: r.id as string,
        day: число(r.day) as number,
        values: Array.isArray(r.values)
          ? r.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
          : [],
        unit: r.unit === undefined ? undefined : строка(r.unit) ?? null,
        note: строка(r.note),
      }))
  }

  return raw
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .filter((r) => typeof r.id === 'string' && строка(r.name) && typeof r.owner === 'string')
    .map((r) => ({
      id: r.id as string,
      name: строка(r.name) as string,
      owner: r.owner as string,
      schedule: расписание(r.schedule),
      unit: строка(r.unit),
      note: строка(r.note),
      results: результаты(r.results),
      updatedAt: число(r.updatedAt),
    }))
}

function parseRegimens(raw: unknown): Regimen[] {
  if (!Array.isArray(raw)) return []
  const число = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined
  const часы = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) return undefined
    const list = value.filter((t): t is string => typeof t === 'string' && /^\d{1,2}:\d{2}$/.test(t))
    return list.length > 0 ? list : undefined
  }
  const отметки = (value: unknown): number[] | undefined => {
    if (!Array.isArray(value)) return undefined
    const list = value.filter((t): t is number => typeof t === 'number' && Number.isFinite(t))
    return list.length > 0 ? list : undefined
  }
  return raw
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .filter((r) => typeof r.id === 'string' && typeof r.medicineId === 'string' && typeof r.person === 'string')
    .map((r) => ({
      id: r.id as string,
      medicineId: r.medicineId as string,
      legacySchedule: r.legacySchedule === true ? true as const : undefined,
      scheduleUpdatedAt: число(r.scheduleUpdatedAt),
      bindingUpdatedAt: число(r.bindingUpdatedAt),
      intakeState: parseIntakeState(r.intakeState),
      historyState: parseHistoryState(r.historyState),
      person: r.person as string,
      times: часы(r.times),
      perTime: число(r.perTime),
      doseUnit: quantityUnit(r.doseUnit),
      mealMinutes: число(r.mealMinutes),
      meal: r.meal === 'before' || r.meal === 'after' || r.meal === 'during' || r.meal === 'any' ? r.meal : undefined,
      rhythm: rhythm(r.rhythm),
      plan: plan(r.plan),
      planFrom: число(r.planFrom),
      endsAt: число(r.endsAt),
      stoppedAt: число(r.stoppedAt),
      perDay: число(r.perDay) ?? null,
      autoDeduct: r.autoDeduct === true ? true : undefined,
      since: число(r.since),
      startedAt: число(r.startedAt),
      taken: отметки(r.taken),
      untaken: отметки(r.untaken),
      history: history(r.history),
      foldedUntil: число(r.foldedUntil),
      updatedAt: число(r.updatedAt),
    }))
}

/**
 * Аптечка и курсы из файла.
 *
 * У копий до v4 своего списка курсов нет, а поля приёма лежат внутри коробок.
 * Разбираем тем же `splitBoxes`, что и при обновлении базы: два разных разбора
 * рано или поздно разошлись бы, и старая копия восстанавливалась бы иначе, чем
 * та же аптечка на телефоне.
 *
 * Человек для разбора берётся из настроек самой копии — они лежат в том же
 * файле. Без них курс заведётся с пустым человеком, и его проставит первый
 * запуск.
 */
function аптечка(data: { medicines?: unknown; regimens?: unknown; settings?: unknown }): {
  medicines: Medicine[]
  regimens: Regimen[]
} {
  const коробки = parseMedicines(data?.medicines)
  const свои = parseRegimens(data?.regimens)
  if (свои.length > 0) return { medicines: коробки as Medicine[], regimens: свои }
  const н = data?.settings as Partial<Settings> | undefined
  const кому = н?.activePerson ?? н?.people?.[0]?.id ?? null
  const { boxes, regimens } = splitBoxes(коробки, кому)
  return { medicines: boxes, regimens }
}

/** Наш бэкап (v1–v4) и формат ubpm.json из omblepy. */
export function parseJson(text: string): ImportResult {
  const data = JSON.parse(text)

  // v3 — плюс аптечка и настройки; v2 — оба дневника; v1 — только давление,
  // вид в записях не хранился.
  const own = data?.measurements ?? data?.readings
  if (Array.isArray(own)) {
    const measurements = (own as Partial<Measurement>[])
      // Без идентификатора запись не сольётся ни с чем и не удалится ни по
      // какому надгробию — такой её лучше не пускать, чем копить дубли.
      .filter((m) => m && typeof m.ts === 'number' && typeof m.id === 'string' && m.id !== '')
      .map((m) => m.kind === 'glucose' ? { ...m, context: parseContext(m.context) }
        : m.kind ? m : { ...m, kind: 'bp' as const })
      .filter((m) => (m.kind === 'glucose' ? Number.isFinite((m as never)['mmol']) : Number.isFinite((m as never)['sys'])))
    return {
      measurements: measurements as Measurement[],
      skipped: own.length - measurements.length,
      ...аптечка(data),
      labs: parseLabs((data as { labs?: unknown })?.labs),
      tombstones: parseTombstones(data?.tombstones),
      settings: parseSettings(data?.settings),
      peer: {
        format: parseFormat((data as { format?: unknown })?.format),
        knowsCourses: Array.isArray((data as { regimens?: unknown })?.regimens),
      },
    }
  }

  if (data?.UBPM && typeof data.UBPM === 'object') {
    const measurements: Measurement[] = []
    let skipped = 0
    for (const [userKey, entries] of Object.entries(data.UBPM as Record<string, unknown[]>)) {
      const user = Number(userKey.replace(/\D/g, '')) || 1
      for (const entry of entries as Record<string, unknown>[]) {
        const ts = parseDateTime(String(entry.date ?? ''), String(entry.time ?? ''))
        const sys = Number(entry.sys)
        const dia = Number(entry.dia)
        if (ts === null || !sys || !dia) {
          skipped++
          continue
        }
        measurements.push({
          kind: 'bp',
          id: deviceMeasurementId('bp', user, ts),
          ts,
          sys,
          dia,
          bpm: Number(entry.bpm) || null,
          ihb: Number(entry.ihb) === 1,
          mov: Number(entry.mov) === 1,
          user,
          source: 'import',
          note: String(entry.msg ?? '') || undefined,
        })
      }
    }
    return { measurements, skipped, medicines: [], regimens: [], labs: [], tombstones: [], settings: null }
  }

  throw new Error('Неизвестный формат JSON. Ожидается резервная копия этого приложения или ubpm.json от omblepy.')
}

export function parseImportFile(filename: string, text: string): ImportResult {
  return filename.toLowerCase().endsWith('.json') ? parseJson(text) : parseCsv(text)
}


/**
 * Какие настройки брать из копии, а какие оставить свои.
 *
 * Копия не знает, куда её восстанавливают. Раньше файл переписывал всё, кроме
 * темы: чужой файл на телефоне жены заменял её людей на людей отца, её цели —
 * на его, а с ними и ключ сопряжения с прибором. Настройки трёх родов:
 *
 * - **устройства** — тема, размер, вкладки, копии, ключ прибора, напоминания:
 *   всегда свои, из файла не берутся;
 * - **семьи** — дописываются люди с новыми идентификаторами. Начальный
 *   профиль можно заменить, только когда вызывающий подтвердил пустой дневник;
 * - **человека и дневника** — цели, пороги, часы приёма, дневник сахара:
 *   берутся из копии той же семьи или при первом восстановлении.
 */
export function mergeRestoredSettings(local: Settings, incoming: NonNullable<Snapshot['settings']>, emptyDiary = false): Settings {
  const sourcePeople = incoming.people ?? []
  if (!Array.isArray(sourcePeople) || sourcePeople.some(p => !p || !restoreId(p.id) || typeof p.name !== 'string') ||
      new Set(sourcePeople.map(p => p.id)).size !== sourcePeople.length) {
    throw new Error('В копии повреждён список людей. Выберите другую копию.')
  }
  const replaceInitial = emptyDiary && familyUnset(local.people) && sourcePeople.length > 0
  const localPeople = replaceInitial ? [] : local.people
  const peopleById = new Map(localPeople.map(p => [p.id, p]))
  const legacyLocal = peopleById.get('p1')
  const legacyIncoming = sourcePeople.find(p => p.id === 'p1')
  const legacyCollision = legacyLocal && legacyIncoming && !sameLegacyFamily(legacyLocal, legacyIncoming, localPeople, sourcePeople)
  const usesLegacyAlias = Object.hasOwn(local.mergedPeople ?? {}, 'p1') && (legacyIncoming || Object.hasOwn(incoming.mergedPeople ?? {}, 'p1'))
  if (legacyCollision || (usesLegacyAlias && !hasSharedStableProfile(localPeople, sourcePeople))) {
    throw new Error('Старый профиль p1 встречается на разных устройствах. Не удалось подтвердить, что копия принадлежит этому профилю.')
  }
  const redirects = restoredRedirects(local, incoming, peopleById)
  for (const person of sourcePeople) {
    if (peopleById.has(person.id) || redirects.has(person.id)) continue
    // Новому профилю не открываем уже сохранённые замеры без явного владельца.
    peopleById.set(person.id, localPeople.length ? { ...person, deviceUser: undefined } : person)
  }
  const people = [...peopleById.values()]
  if (people.length > Math.max(MAX_PEOPLE, localPeople.length)) {
    throw new Error(`В копии и дневнике больше ${MAX_PEOPLE} профилей. Восстановление отменено, записи не изменились.`)
  }
  for (const id of Object.keys(incoming.mergedPeople ?? {})) {
    if (!peopleById.has(redirects.get(id)!)) throw new Error('В копии отсутствует профиль, к которому отнесены объединённые записи.')
  }
  const selected = redirects.get(incoming.activePerson) ?? incoming.activePerson
  const activePerson = replaceInitial || localPeople.length === 0
    ? (peopleById.has(selected) ? selected : people[0]?.id ?? local.activePerson)
    : local.activePerson
  const братьЛичное = takesPersonalFrom(local, incoming, emptyDiary)

  // Личное — цели, пороги, часы приёма, дневник сахара — тем же условием:
  // чужой файл не должен перекрашивать измерения жены по порогам отца.
  const личное = братьЛичное
    ? {
        targetSys: incoming.targetSys ?? local.targetSys,
        targetDia: incoming.targetDia ?? local.targetDia,
        glucoseFastingMax: incoming.glucoseFastingMax ?? local.glucoseFastingMax,
        glucosePostMealMax: incoming.glucosePostMealMax ?? local.glucosePostMealMax,
        glucoseLow: incoming.glucoseLow ?? local.glucoseLow,
        trackGlucose: incoming.trackGlucose ?? local.trackGlucose,
        intakeTimes: incoming.intakeTimes ?? local.intakeTimes,
        intakeSlots: incoming.intakeSlots ?? local.intakeSlots,
        // Аптеки — тоже личное: человек выбрал, где ему удобно покупать.
        pharmacies: incoming.pharmacies ?? local.pharmacies,
        userNames: incoming.userNames ?? local.userNames,
        activeUser: incoming.activeUser ?? local.activeUser,
      }
    : {}

  return { ...local, ...личное, people, activePerson, ...(redirects.size ? { mergedPeople: Object.fromEntries(redirects) } : {}) }
}

function restoreId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !Object.hasOwn(Object.prototype, value)
}

function restoredRedirects(local: Settings, incoming: NonNullable<Snapshot['settings']>, people: Map<string, Person>): Map<string, string> {
  const fromFile = incoming.mergedPeople ?? {}
  if (typeof fromFile !== 'object' || Array.isArray(fromFile)) throw new Error('В копии повреждён список объединений.')
  const edges = new Map(Object.entries(fromFile))
  for (const [source, target] of edges) {
    if (!restoreId(source) || !restoreId(target) || people.has(source)) {
      throw new Error('Объединение профилей в копии не совпадает с текущим дневником.')
    }
  }
  for (const [source, target] of Object.entries(local.mergedPeople ?? {})) edges.set(source, target)
  const resolve = (id: string): string => {
    const visited = new Set<string>()
    while (edges.has(id)) {
      if (visited.has(id)) throw new Error('В копии найден цикл объединения профилей.')
      visited.add(id)
      id = edges.get(id)!
    }
    return id
  }
  for (const [source, target] of Object.entries(fromFile)) {
    if (resolve(source) !== resolve(target)) throw new Error('В копии и дневнике один профиль объединён с разными людьми.')
  }
  return new Map([...edges.keys()].map(source => [source, resolve(source)]))
}

/** Restore personal defaults only for the same people or a confirmed empty diary. */
export function takesPersonalFrom(local: Pick<Settings, 'people'>, incoming: NonNullable<Snapshot['settings']>, emptyDiary = false): boolean {
  const sourcePeople = incoming.people ?? []
  if (emptyDiary && familyUnset(local.people)) return true
  return sourcePeople.length > 0 && local.people.every(p => sourcePeople.some(q => q.id === p.id &&
    (p.id !== 'p1' || sameLegacyFamily(p, q, local.people, sourcePeople))))
}

/** Поля курса, которые прежние версии теряли при восстановлении из копии. */
// `updatedAt` сюда не входит намеренно: дописав чужую отметку времени, местный
// курс стал бы выглядеть свежее, чем он есть, и при семейном слиянии побеждал
// бы правку, которой не было.
//
// Владелец из списка ушёл: он больше не поле коробки, а `Regimen.person`, и
// пустым не бывает — курса без человека не существует.
const ДОПИСЫВАЕМЫЕ = ['since', 'startedAt', 'foldedUntil', 'history'] as const

/**
 * Дописать известному курсу то, чего у него нет, из копии: даты и историю.
 * Остаток и отметки — местные, их не трогаем: они свежее любой копии.
 * Нужна тем, кто наполнял телефон копией до 0.7.1 и получил коробки без
 * владельца и с «пропусками» за прошлое. Если дописывать нечего — тот же объект.
 */
export function fillMissingFromCopy(local: Regimen, incoming: Regimen): Regimen {
  const патч: Partial<Regimen> = {}
  for (const key of ДОПИСЫВАЕМЫЕ) {
    if (local[key] === undefined && incoming[key] !== undefined) Object.assign(патч, { [key]: incoming[key] })
  }
  const filled = { ...local, ...патч, foldedUntil: Math.max(local.foldedUntil ?? 0, incoming.foldedUntil ?? 0) || undefined }
  const archived = Object.fromEntries(Object.entries(intakeStates(incoming)).filter(([key]) => Number(key) < (filled.foldedUntil ?? 0)))
  const next = projectIntakes(filled, mergeIntakeStates(intakeStates(local), archived), mergeHistoryState(historyState(local), historyState(incoming)))
  return JSON.stringify(next) === JSON.stringify(local) ? local : next
}
