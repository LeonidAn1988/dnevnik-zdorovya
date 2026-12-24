import type { Regimen } from '../types'
import { addDays, daysBetween, startOfDay } from './days'
import { courseEndDay, dosesOn, normalizeTimes, plannedAt, stageOn, trackedSince } from './medicines'
import { formatDay, hasIntakeHistory, newRegimenId } from './regimen'
import { normalizeRhythm, shiftRhythm } from './rhythm'

/** Помимо отметок, на прошлые дни мог попасть расчётный расход. */
export function hasCoursePast(course: Regimen, now: number): boolean {
  if (hasIntakeHistory(course)) return true
  const since = trackedSince(course, now)
  if (since < startOfDay(now)) return true
  return (course.since !== undefined || !!course.autoDeduct) &&
    dosesOn(course, now, now).some(slot => plannedAt(now, slot.time) <= now)
}

/** Незаполненные значения и явно указанные умолчания означают одну схему. */
export function scheduleChanged(source: Regimen, next: Regimen, now: number): boolean {
  const shape = (r: Regimen) => {
    const plan = r.plan?.map(s => [s.days, s.perTime, normalizeTimes(s.times ?? r.times ?? [])])
    return [
      startOfDay(r.planFrom ?? r.startedAt ?? r.since ?? Math.min(now, r.endsAt ?? now)),
      plan?.length ? plan : [normalizeTimes(r.times ?? []), r.perTime ?? 1],
      r.times?.length || plan?.length ? null : r.perDay ?? null,
      normalizeRhythm(r.rhythm), !!r.autoDeduct, r.doseUnit ?? next.doseUnit,
    ]
  }
  return JSON.stringify(shape(source)) !== JSON.stringify(shape(next))
}

/** Сохраняет явный сдвиг цикла относительно первого дня при правке даты. */
export function rhythmAtStart(rhythm: Regimen['rhythm'], anchor: number, start: number) {
  return Number.isFinite(anchor) && Number.isFinite(start)
    ? shiftRhythm(rhythm, daysBetween(anchor, start)) : normalizeRhythm(rhythm)
}

/** Используем те же часы, паузы и границы, что и у календаря и уведомлений. */
export function previewDays(course: Regimen, now: number): number[] {
  let day = Math.max(trackedSince(course, now), startOfDay(now))
  const end = courseEndDay(course)
  const days: number[] = []
  // Покрывает максимальный цикл формы. Длинные этапы без дозы пропускаем целиком.
  for (let i = 0; i < 400 && days.length < 3 && (end === null || day <= end); i++) {
    const stage = stageOn(course, day)
    if (stage?.finished || (stage?.perTime === 0 && stage.endsAt === null)) break
    if (stage?.perTime === 0 && stage.endsAt && stage.endsAt > day) {
      day = stage.endsAt
      continue
    }
    if (dosesOn(course, day, now).length) days.push(day)
    day = addDays(new Date(day), 1).getTime()
  }
  return days
}

export function previewText(days: number[]): string {
  return days.length ? 'Ближайшие приёмы: ' + days.map(formatDay).join(', ') : 'В выбранные дни нет приёмов. Проверьте ритм и срок курса.'
}

/** Два обычных назначения читаются и прежними версиями. Ни одна отметка и
 * ни один ключ списания исходного курса не переходят к новой схеме. */
export function splitSchedule(source: Regimen, next: Regimen, now: number) {
  const start = next.planFrom
  const today = startOfDay(now)
  if (start === undefined || !Number.isFinite(start) || start < today) {
    throw new Error('Для новой схемы выберите сегодняшний или будущий день.')
  }
  if (source.stoppedAt !== undefined || (next.endsAt !== undefined && start > next.endsAt)) {
    throw new Error('Проверьте начало новой схемы и срок курса.')
  }
  const cutoff = start === today ? now : start
  if (source.taken?.some(mark => mark >= cutoff)) {
    throw new Error('На это время уже есть отметка. Выберите день после последнего отмеченного приёма.')
  }
  if (start === today && dosesOn(next, today, now).some(slot => plannedAt(today, slot.time) <= now)) {
    throw new Error('Часть новых приёмов сегодня уже прошла. Выберите завтрашний день или более позднюю дату.')
  }
  const end = start === today ? today : addDays(new Date(start), -1).getTime()
  const previous: Regimen = {
    ...source, stoppedAt: cutoff, endsAt: Math.min(source.endsAt ?? end, end),
    legacySchedule: undefined, scheduleUpdatedAt: next.scheduleUpdatedAt,
  }
  const continuation: Regimen = {
    id: newRegimenId(now), medicineId: source.medicineId, person: source.person,
    since: start, startedAt: start, planFrom: start, endsAt: next.endsAt,
    times: next.times, perTime: next.perTime, plan: next.plan, rhythm: next.rhythm,
    autoDeduct: next.autoDeduct, perDay: next.perDay, doseUnit: next.doseUnit,
    meal: next.meal, mealMinutes: next.mealMinutes, scheduleUpdatedAt: next.scheduleUpdatedAt,
    bindingUpdatedAt: next.bindingUpdatedAt, updatedAt: now,
  }
  return { previous, continuation }
}
