import type { Regimen, Rhythm } from '../types'
import type { Dosing } from './regimen'
import { normalizeTimes, parseTime, perTimeOf, stageOn, dosesOn, plannedAt, trackedSince, courseEndDay } from './medicines'
import { regimenFinished } from './regimen'
import { addDays, momentOf, startOfDay } from './days'
import { nextIntakeDays, normalizeRhythm } from './rhythm'
import { doseAmount } from './units'

/**
 * Расписание приёма для системного календаря телефона.
 *
 * Планировщика уведомлений в вебе нет: Notification Triggers свёрнут, Web Push
 * требует сервера, а фоновая синхронизация время не гарантирует. Единственный
 * способ достучаться до заблокированного экрана из статического приложения —
 * отдать расписание календарю, у которого будильники есть штатно. Поэтому в
 * интерфейсе так и написано: напомнит календарь телефона, а не дневник.
 *
 * Формат iCalendar (RFC 5545). Файл собирается вручную, без библиотек: нужных
 * возможностей здесь три — повтор, будильник и складывание длинных строк.
 */

/**
 * Время без часового пояса — так и задумано.
 *
 * «Плавающее» время календарь понимает как местное. Для приёма лекарств это
 * единственно верно: при переезде или в поездке таблетку принимают в восемь
 * утра по местному времени, а не в пересчёте от Москвы.
 */
function stampLocal(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  )
}

/** Отметка о создании файла обязана быть в UTC — это про сам файл, не про событие. */
function stampUtc(ts: number): string {
  return new Date(ts).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

/** В тексте iCalendar запятая, точка с запятой и обратная косая — служебные. */
function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n?|\n/g, '\\n')
}

/**
 * Складывание длинных строк.
 *
 * Считать надо байты, а не символы: кириллица в UTF-8 занимает два байта, и по
 * символам строка «влезает», а по спецификации уже нет. Календари при этом
 * ведут себя по-разному, вплоть до отказа открыть файл.
 */
export function foldLine(line: string): string {
  const bytes = new TextEncoder().encode(line)
  if (bytes.length <= 75) return line

  const parts: string[] = []
  let chunk = ''
  let size = 0
  let limit = 75

  for (const char of line) {
    const width = new TextEncoder().encode(char).length
    if (size + width > limit) {
      parts.push(chunk)
      chunk = char
      size = width
      // Продолжение строки начинается с пробела, и он тоже занимает место.
      limit = 74
    } else {
      chunk += char
      size += width
    }
  }
  parts.push(chunk)
  return parts.join('\r\n ')
}

const MEAL_LABEL: Record<NonNullable<Regimen['meal']>, string> = {
  before: 'до еды',
  after: 'после еды',
  during: 'во время еды',
  any: '',
}

/** Подпись события: что именно принять. */
export function doseTitle(medicine: Dosing, day?: number): string {
  const count = perTimeOf(medicine, day)
  const сколько = doseAmount(medicine, count, String(count))
  return [medicine.name, medicine.dose].filter(Boolean).join(' ') + (сколько ? ` — ${сколько}` : '')
}

function doseDetails(medicine: Dosing, includeNotes: boolean): string {
  return [
    medicine.inn && medicine.inn.toLowerCase() !== medicine.name.toLowerCase() ? medicine.inn : '',
    medicine.meal ? MEAL_LABEL[medicine.meal] : '',
    includeNotes ? medicine.note : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Начало ряда: сегодня, если время ещё не прошло, иначе завтра. */
function firstOccurrence(time: string, now: number): number {
  const minutes = parseTime(time)!
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const today = momentOf(start, minutes)
  // Завтра — календарное: в ночь перевода часов «плюс 86 400 000» даёт не
  // следующий день, а тот же или послезавтра, и выгрузка уезжает на сутки.
  return today > now ? today : momentOf(addDays(start, 1), minutes)
}

/** Сколько дней вперёд перечисляем даты, когда правило повтора их не выражает. */
const RDATE_DAYS = 180

/**
 * Как повторяется приём — на языке календарей.
 *
 * Возвращает строки, которые встают в событие после `DTSTART`. Три случая:
 * ежедневно и «через N дней» выражаются одним `RRULE`, дни недели — тоже, а
 * цикл вроде «пять дней приёма, два перерыва» простым правилом не выражается
 * вовсе, и для него даты перечисляются поимённо через `RDATE`.
 *
 * Перечисление конечно, и это честно: в подписи к выгрузке сказано, на сколько
 * вперёд она заполнена. Бесконечное правило соврало бы сильнее.
 */
function repeatRules(rhythm: Rhythm | undefined, start: number, until: number | null): string[] {
  const правило = normalizeRhythm(rhythm)
  if (!правило) return ['RRULE:FREQ=DAILY']

  if (правило.weekdays?.length) {
    const коды = правило.weekdays.map((d) => ICAL_DAYS[d - 1]).join(',')
    return [`RRULE:FREQ=WEEKLY;BYDAY=${коды}`]
  }

  const период = правило.onDays! + правило.offDays!
  if (правило.onDays === 1) return [`RRULE:FREQ=DAILY;INTERVAL=${период}`]

  // Цикл с несколькими днями подряд: перечисляем сами даты. Первая уже стоит в
  // DTSTART, остальные идут списком.
  const минуты = new Date(start).getHours() * 60 + new Date(start).getMinutes()
  const даты = nextIntakeDays(правило, startOfDay(start), Math.ceil((RDATE_DAYS * правило.onDays!) / период))
    .slice(1)
    .map((day) => momentOf(new Date(day), минуты))
    .filter(at => until === null || at <= until)
    .map(stampLocal)
  return даты.length ? [`RDATE;VALUE=DATE-TIME:${даты.join(',')}`] : []
}

/** Коды дней недели в iCalendar — с понедельника, как и наш список. */
const ICAL_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']

/** Ближайший приёмный день начиная с этого момента, час приёма сохраняя. */
function firstIntake(rhythm: Rhythm | undefined, at: number): number {
  const день = nextIntakeDays(rhythm, startOfDay(at), 1)[0]
  if (день === undefined) return at
  const date = new Date(at)
  return momentOf(new Date(день), date.getHours() * 60 + date.getMinutes())
}

export interface CalendarOptions {
  /** За сколько минут до приёма звонить будильнику. Ноль — ровно в срок. */
  alarmBefore?: number
  /** У общей упаковки примечание может касаться другого человека. */
  includeNotes?: boolean
  /** Если заданы подписи, события без явного адресата не экспортируются. */
  labels?: ReadonlyMap<string, string>
}

interface CalendarEvent {
  medicine: Dosing
  start: number
  time: string
  until: number | null
  day?: number
}

/** Один расчёт для счётчика, предварительного просмотра и самого файла. */
export function calendarEvents(items: Dosing[], now: number): CalendarEvent[] {
  const events: CalendarEvent[] = []
  for (const medicine of items) {
    if (regimenFinished(medicine, now, stageOn(medicine, now))) continue
    if (medicine.plan?.length) {
      for (let i = 0; i < RDATE_DAYS; i++) {
        const day = addDays(new Date(now), i).getTime()
        for (const { time } of dosesOn(medicine, day, now)) {
          const start = plannedAt(day, time)
          if (start > now) events.push({ medicine, start, time, day, until: null })
        }
      }
      continue
    }
    const end = courseEndDay(medicine)
    const until = end === null ? null : Math.min(
      addDays(new Date(end), 1).getTime() - 1,
      medicine.stoppedAt === undefined ? Infinity : medicine.stoppedAt - 1,
    )
    for (const time of normalizeTimes(medicine.times ?? [])) {
      // Полночь первого дня курса входит в расписание, прошедшие часы — нет.
      const after = Math.max(now, trackedSince(medicine, now) - 1)
      const start = firstIntake(medicine.rhythm, firstOccurrence(time, after))
      if (until === null || start <= until) events.push({ medicine, start, time, until })
    }
  }
  return events
}

export function buildCalendar(items: Dosing[], now: number, options: CalendarOptions = {}): string {
  return renderCalendar(calendarEvents(items, now), now, options)
}

export function renderCalendar(events: CalendarEvent[], now: number, options: CalendarOptions = {}): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Дневник здоровья//Аптечка//RU',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ]
  for (const { medicine, time, start, day, until } of events) {
    const label = options.labels?.get(medicine.person)?.trim()
    if (options.labels && !label) continue
    const title = escapeText((label ? label + ' · ' : '') + doseTitle(medicine, day))
    const details = doseDetails(medicine, options.includeNotes ?? true)
    const rules = day !== undefined ? [] : repeatRules(medicine.rhythm, start, until).map(rule =>
      until !== null && rule.startsWith('RRULE:') ? `${rule};UNTIL=${stampLocal(until)}` : rule,
    )
    // Устойчивый UID курса сохраняется при повторной выгрузке с другой подписью.
    const id = escapeText(medicine.regimenId) + (day === undefined ? '' : '-' + day)
    lines.push(
      'BEGIN:VEVENT',
      `UID:${id}-${time.replace(':', '')}@omron-bp.local`,
      `DTSTAMP:${stampUtc(now)}`,
      `DTSTART:${stampLocal(start)}`,
      'DURATION:PT15M',
      ...rules,
      `SUMMARY:${title}`,
    )
    if (details) lines.push(`DESCRIPTION:${escapeText(details)}`)
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `TRIGGER:-PT${options.alarmBefore ?? 0}M`,
      `DESCRIPTION:${title}`,
      'END:VALARM',
      'END:VEVENT',
    )
  }
  lines.push('END:VCALENDAR')
  return lines.map(foldLine).join('\r\n') + '\r\n'
}

export function countCalendarEvents(items: Dosing[], now = Date.now()): number {
  return calendarEvents(items, now).length
}
