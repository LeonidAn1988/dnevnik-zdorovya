import type { GlucoseReading, GlucoseTimer, Measurement, NotificationEntry } from '../types'
import type { Reminder } from '../platform/ports'
import { startOfDay } from './days'

/** Explicit user timer, two elapsed hours; local to this device. */
export function createGlucoseTimer(person: string, now: number, timers: GlucoseTimer[]): GlucoseTimer {
  const active = timers.find(t => t.person === person && t.cancelledAt === undefined && t.dueAt > now)
  if (active) return active
  let id = 20_100_000 + now % 900_000
  while (timers.some(t => t.id === String(id))) id = 20_100_000 + (id + 1 - 20_100_000) % 900_000
  return { id: String(id), person, startedAt: now, dueAt: now + 2 * 60 * 60_000 }
}

export interface GlucoseTimerState {
  timer: GlucoseTimer
  reading?: GlucoseReading
  candidate?: GlucoseReading
  linked: boolean
}

/**
 * «Сегодня» и «Сахар» получают одни и те же связи. Старые записи без person
 * уже отобраны в App по кнопке прибора. Точную минуту считаем по абсолютному
 * времени, чтобы два одинаковых часа при переводе часов оставались разными.
 */
export function glucoseTimerStates(
  timers: readonly GlucoseTimer[],
  readings: readonly Measurement[],
  person: string,
  now: number,
): GlucoseTimerState[] {
  const owned = timers.filter(t => t.person === person)
  const seen = new Set(owned.filter(t => t.cancelledAt !== undefined).map(t => t.id))
  const states: GlucoseTimerState[] = []
  for (const timer of owned.sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id))) {
    if (seen.has(timer.id)) continue
    states.push({ timer, linked: false })
    seen.add(timer.id)
  }
  const due = states.filter(s => s.timer.dueAt <= now)
  if (!due.length) return states
  const from = Math.floor(due[0].timer.dueAt / 60000) * 60000
  const eligible = readings
    .filter((r): r is GlucoseReading => r.kind === 'glucose' && r.context === 'after-meal' &&
      (!r.person || r.person === person) && r.ts <= now && r.ts >= from)
    .sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id))
  const used = new Set<string>()
  // Сначала распределяем все совпадения по минуте. Поздний результат
  // засчитываем только по явной связи. Один замер закрывает один таймер.
  for (const state of states) {
    const minute = Math.floor(state.timer.dueAt / 60000)
    const reading = eligible.find(r => !used.has(r.id) && Math.floor(r.ts / 60000) === minute)
    if (reading) {
      // Не предлагать замер прошлому таймеру за секунды до своего сигнала.
      if (state.timer.dueAt <= now) state.reading = reading
      used.add(reading.id)
    }
  }
  for (const state of due) {
    const { timer } = state
    if (state.reading || !timer.linkedReadingId) continue
    const reading = eligible.find(r => r.id === timer.linkedReadingId && !used.has(r.id) &&
      r.ts >= timer.dueAt && startOfDay(r.ts) === startOfDay(timer.dueAt))
    if (reading) {
      state.reading = reading
      state.linked = true
      used.add(reading.id)
    }
  }
  for (const state of due) {
    if (state.reading) continue
    const { dueAt } = state.timer
    state.candidate = eligible.find(r => !used.has(r.id) && r.ts >= dueAt && startOfDay(r.ts) === startOfDay(dueAt))
  }
  return states
}

export function glucoseTimerReminder(timer: GlucoseTimer, name?: string): Reminder {
  return { id: Number(timer.id), kind: 'glucose', title: 'Пора измерить сахар', body: [name, 'Прошло 2 часа от запуска таймера после еды'].filter(Boolean).join(' · '), details: [name, 'Измерьте сахар и запишите результат с моментом замера'].filter(Boolean).join(' · '), markable: false, at: timer.dueAt, day: startOfDay(timer.dueAt), slot: timer.id, step: 0, person: timer.person }
}
export function glucoseTimerEntry(timer: GlucoseTimer): NotificationEntry {
  const reminder = glucoseTimerReminder(timer)
  return { id: `glucose:${timer.id}`, at: timer.dueAt, title: reminder.title, body: reminder.body, person: timer.person, kind: 'glucose' }
}
