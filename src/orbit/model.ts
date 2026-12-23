import {
  GLUCOSE_CONTEXT_SHORT,
  type GlucoseTimer,
  type MealTimer,
  type Measurement,
  type MeasurePlan,
  type SectionVisibility,
} from '../types'
import { planActiveOn, planTimes, slotWindows } from '../logic/course'
import { startOfDay } from '../logic/days'
import { dosesOn, plannedAt } from '../logic/medicines'
import { plural } from '../logic/plural'
import type { Dosing } from '../logic/regimen'
import { quantity, instructions } from './course-description'

export interface OrbitSchedule {
  person: string
  sections: SectionVisibility
  now: number
  medicines: Dosing[]
  readings: Measurement[]
  plan?: MeasurePlan
  glucoseTimers: GlucoseTimer[]
  mealTimers: MealTimer[]
}

type Slot = { id: string; time: string; title: string; detail: string; done: boolean }
export type Dose = Slot & {
  kind: 'pill'
  doseLabel?: string
  similar?: boolean
  course: Dosing
  planned: number
  takenAt: number | null
}
export type Work = Dose | (Slot & { kind: 'bp' | 'glucose'; candidate?: Measurement; linked?: boolean })
export type Group = {
  time: string
  title: string
  kind: Work['kind']
  done: boolean
  count: number
  items: Work[]
}
export const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
export const labels = { bp: 'Давление', glucose: 'Сахар' }
export function value(m: Measurement) {
  return m.kind === 'bp'
    ? m.sys + '/' + m.dia + ' мм рт. ст.'
    : m.mmol.toLocaleString('ru-RU') + ' ммоль/л · ' + GLUCOSE_CONTEXT_SHORT[m.context]
}
// Две одинаковые подписи опасны для быстрой отметки. Даже если назначение
// дублирует ту же коробку, обе записи должны остаться в плане и в журнале.
function distinguishDoses(items: Work[], day: number) {
  const pills = items.filter((t): t is Dose => t.kind === 'pill')
  const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU')
  const amount = (t: Dose) => [t.course.dose, quantity(t.course, day)].filter(Boolean).join(' · ')
  for (const dose of pills) {
    const names = pills.filter((t) => normalize(t.title) === normalize(dose.title))
    if (names.length < 2) continue
    dose.doseLabel = amount(dose)
    dose.detail = instructions(dose.course, day, true)
    const same = names.filter((t) => normalize(amount(t)) === normalize(amount(dose)))
    if (same.length < 2) continue
    dose.similar = true
    // Порядок курсов не меняется при обновлении или отмене одной из отметок.
    same.sort((a, b) => a.course.regimenId.localeCompare(b.course.regimenId))
    dose.doseLabel += ' · курс ' + (same.indexOf(dose) + 1) + ' из ' + same.length
    dose.detail = [
      'Совпадают название и доза. Проверьте курс.',
      dose.course.form,
      dose.course.maker,
      dose.course.purpose,
      dose.detail,
    ]
      .filter(Boolean)
      .join(' · ')
  }
}

// These are views of App's current profile. No local copies of marks, inventory
// or readings. Only scheduled slots participate in the progress counter.
export function today({
  now,
  person,
  sections,
  readings,
  plan,
  medicines,
  glucoseTimers,
  mealTimers,
}: OrbitSchedule) {
  const day = startOfDay(now)
  const records = readings
    .filter(
      (r) => sections[r.kind] && (!r.person || r.person === person) && r.ts <= now && startOfDay(r.ts) === day
    )
    .sort((a, b) => b.ts - a.ts)
  const jobs: Work[] = []
  const automatic = new Set<string>()
  if (sections.intake)
    for (const course of medicines) {
      if (course.person !== person) continue
      for (const { time, takenAt } of dosesOn(course, day, now)) {
        // An automatic stock deduction is never a confirmation. As in Intake,
        // timed meals still require an explicit action to start the countdown.
        if (course.autoDeduct && !(course.mealMinutes && (course.meal === 'before' || course.meal === 'after'))) {
          automatic.add(course.name)
          continue
        }
        jobs.push({
          id: 'pill-' + course.regimenId + '-' + time,
          kind: 'pill',
          time,
          course,
          title: course.name,
          detail: instructions(course, day),
          done: takenAt !== null,
          planned: plannedAt(day, time),
          takenAt,
        })
      }
    }
  if (sections.bp && plan && planActiveOn(plan, day)) {
    for (const { time, from, to } of slotWindows(planTimes(plan), day)) {
      const reading = records.find((r) => r.kind === 'bp' && r.ts >= from && r.ts < to)
      jobs.push({
        id: 'bp-' + time,
        time,
        kind: 'bp',
        title: labels.bp,
        done: !!reading,
        detail: reading ? value(reading) + ' · ' + clock.format(reading.ts) : 'Замер по расписанию',
      })
    }
  }
  if (sections.glucose) {
    const pending = glucoseTimers.filter(
      (t) => t.person === person && t.cancelledAt === undefined && startOfDay(t.dueAt) === day
    )
    const eligible = records.filter((r) => r.kind === 'glucose' && r.context === 'after-meal')
    const matched = new Map<string, Measurement>()
    const used = new Set<string>()
    // A real time match takes precedence. A different minute only counts
    // after explicit association. Never rewrite a measurement or credit it twice.
    for (const exact of [true, false])
      for (const timer of pending) {
        if (matched.has(timer.id)) continue
        const reading = eligible.find(
          (r) =>
            !used.has(r.id) &&
            (exact
              ? Math.floor(r.ts / 60000) === Math.floor(timer.dueAt / 60000)
              : timer.linkedReadingId === r.id && r.ts >= timer.dueAt)
        )
        if (reading) {
          matched.set(timer.id, reading)
          used.add(reading.id)
        }
      }
    for (const timer of pending) {
      const time = clock.format(timer.dueAt)
      const reading = matched.get(timer.id)
      const candidate = !reading ? eligible.find((r) => r.ts >= timer.dueAt && !used.has(r.id)) : undefined
      jobs.push({
        id: 'timer-' + timer.id,
        time,
        kind: 'glucose',
        title: labels.glucose,
        done: !!reading,
        candidate,
        linked: !!reading && timer.linkedReadingId === reading.id,
        detail: reading ? value(reading) + ' · ' + clock.format(reading.ts) : 'Таймер после еды',
      })
    }
  }
  const slots = new Map<string, Work[]>()
  for (const job of jobs) {
    const items = slots.get(job.time) ?? []
    items.push(job)
    slots.set(job.time, items)
  }
  for (const tasks of slots.values()) distinguishDoses(tasks, day)
  const groups = [...slots]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, items]) => ({
      time,
      items,
      kind: items[0].kind,
      done: items.every((item) => item.done),
      count: items.length,
      title:
        items.length === 1 ? items[0].title : items.length + ' ' + plural(items.length, 'дело', 'дела', 'дел'),
    }))
  const timers = mealTimers.filter(
    (t) => sections.intake && t.person === person && t.cancelledAt === undefined && t.dueAt > now - 3600000
  )
  return {
    day,
    groups,
    records,
    timers,
    automatic: [...automatic],
    done: jobs.filter((job) => job.done).length,
    total: jobs.length,
  }
}
