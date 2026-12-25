import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Measurement } from '../types'
import { addDays, startOfDay } from '../logic/days'
import { calendarDay, intakeStates } from '../logic/intakeState'
import { KEEP_INTAKES_DAYS } from '../logic/medicines'
import { Mark } from './Mark'
import { clock, labels, value, type OrbitSchedule } from './model'

const weekday = new Intl.DateTimeFormat('ru-RU', { weekday: 'long' })
const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })
const icons = { bp: 'pulse', glucose: 'drop', pill: 'pill' } as const

type DoseEntry = { kind: 'pill'; id: string; time: string; ts: number; title: string; cardDose?: string }
type ReadingEntry = { kind: Measurement['kind']; id: string; time: string; ts: number; reading: Measurement }
type Entry = DoseEntry | ReadingEntry
type Edit = (reading: Measurement) => void

// В узкой строке число остаётся рядом с единицей дозы. Поисковые и
// озвучиваемые подписи сохраняют исходное написание из справочника.
export function keepUnit(text: string) {
  return text.replace(/(\d) +(?=[а-яёa-z%])/giu, '$1\u00a0')
}

export function readingEntry(reading: Measurement): ReadingEntry {
  return { kind: reading.kind, id: reading.id, ts: reading.ts, time: clock.format(reading.ts), reading }
}

// Historical entries come from marks, never from a projection of today's
// reminders. Older versions only kept monthly totals. Those have no exact date.
function entriesOn({ readings, medicines, sections, person }: OrbitSchedule, day: number) {
  const end = addDays(new Date(day), 1).getTime()
  const entries: Entry[] = readings
    .filter(r => sections[r.kind] && (!r.person || r.person === person) && day <= r.ts && r.ts < end)
    .map(readingEntry)
  const simultaneous = new Map<string, { row: DoseEntry; courseId: string; dose: string }[]>()
  if (sections.intake) for (const course of medicines) {
    // Stock deductions are not marks. A person can still explicitly confirm
    // a meal timer on a course that also deducts stock automatically.
    if (course.person !== person) continue
    // Apply the same reconciliation of marks and cancellations as family sync.
    const marks = intakeStates({ ...course, id: course.regimenId, medicineId: course.boxId })
    const seen = new Set<string>()
    for (const [stamp, mark] of Object.entries(marks)) {
      const t = Number(stamp)
      if (!mark.taken || !(day <= t && t < end)) continue
      const time = clock.format(t)
      const id = 'pill-' + course.regimenId + '-' + time + (seen.has(time) ? '-' + t : '')
      seen.add(time)
      const row: DoseEntry = { kind: 'pill', id, time, ts: t, title: course.name }
      entries.push(row)
      const key = time + ' ' + course.name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU')
      const group = simultaneous.get(key) ?? []
      group.push({ row, courseId: course.regimenId, dose: course.dose })
      simultaneous.set(key, group)
    }
  }
  // Отметка хранит время и курс. Ни сегодняшняя схема, ни отредактированная
  // карточка не доказывают, какая доза была принята в тот день.
  for (const group of simultaneous.values()) {
    if (group.length < 2) continue
    const ids = [...new Set(group.map(item => item.courseId))].sort((a, b) => a.localeCompare(b))
    if (ids.length < 2) continue
    for (const { row, courseId, dose } of group) {
      row.title += ' · курс ' + (ids.indexOf(courseId) + 1) + ' из ' + ids.length
      row.cardDose = dose?.trim()
    }
  }
  // Two local hours can have the same labels on a daylight-saving transition.
  return entries.sort((a, b) => b.ts - a.ts)
}

export function DayLog({ entries, onEdit, onDose, onOpen }: {
  entries: Entry[]
  onEdit?: Edit
  onDose?: (row: DoseEntry) => void
  onOpen?: (kind: Measurement['kind']) => void
}) {
  return (
    <ol className="oh-list" aria-label={onDose ? 'Записи за сегодня' : 'Записи за день'}>
      {entries.map(row => {
        const r = row.kind === 'pill' ? null : row.reading
        const title = row.kind === 'pill' ? row.title : labels[row.kind]
        const detail = r
          ? value(r) + (r.kind === 'bp' && r.bpm != null ? ' · пульс ' + r.bpm : '')
          : 'Приём отмечен · время по плану'
        const go = row.kind === 'pill'
          ? onDose && (() => onDose(row))
          : onEdit ? () => onEdit(row.reading) : onOpen && (() => onOpen(row.kind))
        const content = <>
          <time>{row.time}</time>
          <i data-kind={row.kind}><Mark name={icons[row.kind]} size={20} /></i>
          <span>
            <b>{title}</b>
            <small>{detail}</small>
            {row.kind === 'pill' && row.cardDose && <small>Дозировка в карточке сейчас — {keepUnit(row.cardDose)}</small>}
            {r && onEdit && <span className="oh-edit">Исправить</span>}
          </span>
          {go && <Mark name={r && onEdit ? 'pen' : 'right'} size={18} />}
        </>
        return (
          <li key={row.kind + ':' + row.id} data-day-item={row.id} data-day-kind={row.kind}>
            {go ? <button type="button" data-day-edit={r && onEdit ? r.id : undefined} onClick={go}>{content}</button>
              : <div className="oh-readonly">{content}</div>}
          </li>
        )
      })}
    </ol>
  )
}

export function DayHistory({ schedule, name, initialDay, onToday, onEdit, onIntake, children }: {
  schedule: OrbitSchedule
  name: string
  initialDay: number
  onToday: () => void
  onEdit?: Edit
  onIntake?: (day: number) => void
  children: ReactNode
}) {
  const today = startOfDay(schedule.now)
  const [day, select] = useState(initialDay)
  const current = day === today
  const heading = useRef<HTMLParagraphElement>(null)
  const returnFocus = useRef(false)
  useLayoutEffect(() => {
    // «Сегодня» и «Следующий день» при возврате блокируются. Сохраняем
    // клавиатурный фокус в окне на уже обновлённой дате.
    if (current && returnFocus.current) heading.current?.focus({ preventScroll: true })
    returnFocus.current = false
  }, [current])
  const entries = current ? [] : entriesOn(schedule, day)
  const canOpen = schedule.sections.intake && onIntake && day >= addDays(new Date(today), -KEEP_INTAKES_DAYS).getTime()
  function choose(next: number, trigger?: HTMLButtonElement) {
    if (!Number.isFinite(next) || next > today) return
    returnFocus.current = next === today && trigger === document.activeElement
    select(next)
    if (next === today) onToday()
  }
  return (
    <div className="oh-history" data-orbit-day={calendarDay(day)}>
      <div className="oh-day-heading">
        <p ref={heading} tabIndex={-1} className="oh-owner" aria-live="polite" aria-atomic="true">
          {name} · {weekday.format(day)}<span className="oh-dose-live">, {date.format(day)}</span>
        </p>
        <button type="button" data-day-today disabled={current} onClick={event => choose(today, event.currentTarget)}>Сегодня</button>
      </div>
      <div className="oh-days">
        <button type="button" data-day-prev aria-label="Предыдущий день"
          onClick={() => choose(addDays(new Date(day), -1).getTime())}><Mark name="right" /></button>
        <div className="oh-calendar">
          <input type="date" data-day-date aria-label="Выбрать дату" value={calendarDay(day)} max={calendarDay(today)}
            onChange={event => {
              const raw = event.currentTarget.value
              // date.valueAsNumber points to UTC midnight, not the local calendar day.
              const next = new Date(raw + 'T00:00').getTime()
              if (raw && calendarDay(next) === raw) choose(next)
            }} />
          <span aria-hidden="true"><Mark name="calendar" size={18}/>{date.format(day)}</span>
        </div>
        <button type="button" data-day-next aria-label="Следующий день" disabled={current}
          onClick={event => choose(addDays(new Date(day), 1).getTime(), event.currentTarget)}><Mark name="right" /></button>
      </div>
      {current ? children : entries.length
        ? <DayLog entries={entries} onEdit={onEdit} />
        : <p className="oh-empty">За этот день нет записей.</p>}
      {canOpen && <button className="oh-link" type="button" data-day-intake onClick={() => onIntake(day)}>
        <Mark name="calendar" size={20} />Календарь приёма<Mark name="right" size={18} />
      </button>}
    </div>
  )
}
