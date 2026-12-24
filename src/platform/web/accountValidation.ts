import type { AccountData, SharedSettings } from '../../account/types'
import { CGM_HISTORY_FORMAT, CGM_HISTORY_SOURCE, MAPPED_CGM_SOURCE } from '../../cgm/juggluco'
import { MAX_PEOPLE, redirectPerson } from '../../logic/people'
import type { IntakeSlot, IntakeTimes, MeasurePlan, Tombstone } from '../../types'

export const sharedKeys: (keyof SharedSettings)[] = [
  'supplyWarningDays',
  'expiryWarningDays',
  'mealTimers',
  'glucoseTimers',
  'notificationHistory',
  'mergedPeople',
  'targetSys',
  'targetDia',
  'glucoseFastingMax',
  'glucosePostMealMax',
  'glucoseLow',
  'trackGlucose',
  'intakeTimes',
  'intakeSlots',
  'measurePlan',
  'pharmacies',
]

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('В данных аккаунта есть повреждённые или несвязанные записи. Обмен остановлен.')
}
const finite = Number.isFinite
const text = (value: unknown) => typeof value === 'string'
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function safeTree(value: unknown, depth = 0): void {
  check(depth < 32)
  if (value == null || typeof value === 'boolean' || text(value) || finite(value)) return
  if (Array.isArray(value)) {
    for (const item of value) safeTree(item, depth + 1)
    return
  }
  check(
    object(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  )
  for (const key of Object.keys(value)) {
    check(!['__proto__', 'constructor', 'prototype'].includes(key))
    safeTree(value[key], depth + 1)
  }
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !Object.hasOwn(Object.prototype, value)
}

function unique<T>(items: T[], key: (item: T) => string): Set<string> {
  const keys = new Set<string>()
  check(Array.isArray(items))
  for (const item of items) {
    const k = key(item)
    check(id(k) && !keys.has(k))
    keys.add(k)
  }
  return keys
}

const byId = (row: { id: string }) => row.id
const times = (values: string[]) => Array.isArray(values) && values.every(text)

function schedule(item: { intakeSlots?: IntakeSlot[]; intakeTimes?: IntakeTimes; measurePlan?: MeasurePlan }) {
  if (item.intakeSlots !== undefined) {
    unique(item.intakeSlots, byId)
    for (const slot of item.intakeSlots) check(text(slot.title) && text(slot.time))
  }
  if (item.intakeTimes !== undefined) {
    const t = item.intakeTimes
    check(text(t.morning) && text(t.day) && text(t.evening) && text(t.night))
  }
  if (item.measurePlan !== undefined) {
    const plan = item.measurePlan
    check(times(plan.times) && (plan.days === null || finite(plan.days)) && finite(plan.from))
  }
}

function validate(data: AccountData) {
  check(data.schema === 1 && object(data.settings))
  const allowed = [
    'schema',
    'people',
    'settings',
    'measurements',
    'medicines',
    'regimens',
    'labs',
    'tombstones',
    'deletedProfiles',
    'photos',
    'cgmSessions',
    'cgmSamples',
  ]
  check(Object.keys(data).every((key) => allowed.includes(key)))
  const settings = data.settings
  check(Object.keys(settings).every((key) => sharedKeys.includes(key as keyof SharedSettings)))
  const people = unique(data.people, byId)
  check(people.size > 0 && people.size <= MAX_PEOPLE)
  for (const person of data.people) {
    // The local People screen persists a new profile before its name is typed.
    check(text(person.name) && !Object.hasOwn(person, 'deviceUser'))
    schedule(person)
    if (person.targets !== undefined) check(finite(person.targets.sys) && finite(person.targets.dia))
    if (person.glucose !== undefined) {
      check(finite(person.glucose.fastingMax) && finite(person.glucose.postMealMax) && finite(person.glucose.low))
    }
  }
  const deleted = unique(data.deletedProfiles, (key) => key)
  for (const key of deleted) check(!people.has(key))
  if (settings.mergedPeople !== undefined) {
    check(object(settings.mergedPeople))
    for (const [from, to] of Object.entries(settings.mergedPeople)) {
      check(id(from) && !people.has(from) && (people.has(to) || deleted.has(to)))
    }
  }
  schedule(settings)
  for (const n of [
    settings.targetSys,
    settings.targetDia,
    settings.glucoseLow,
    settings.glucoseFastingMax,
    settings.glucosePostMealMax,
    settings.supplyWarningDays,
    settings.expiryWarningDays,
  ]) {
    check(n === undefined || finite(n))
  }
  check(settings.trackGlucose === undefined || typeof settings.trackGlucose === 'boolean')
  check(settings.pharmacies === undefined || times(settings.pharmacies))
  const owner = (person: string) => people.has(redirectPerson(person, settings.mergedPeople) ?? '')
  for (const timers of [settings.mealTimers, settings.glucoseTimers]) {
    if (timers === undefined) continue
    unique<{ id: string }>(timers, byId)
    for (const timer of timers) {
      check(owner(timer.person) && finite(timer.startedAt) && finite(timer.dueAt))
    }
  }
  for (const t of settings.mealTimers ?? []) {
    check(id(t.regimenId) && text(t.medicineName) && (t.kind === 'eat' || t.kind === 'dose'))
  }
  if (settings.notificationHistory !== undefined) {
    unique(settings.notificationHistory, byId)
    for (const entry of settings.notificationHistory) {
      check(
        (entry.person === undefined || owner(entry.person)) &&
          finite(entry.at) &&
          text(entry.title) &&
          text(entry.body)
      )
    }
  }

  const records: Record<Tombstone['kind'], Set<string>> = {
    measurement: unique(data.measurements, byId),
    medicine: unique(data.medicines, byId),
    regimen: unique(data.regimens, byId),
    lab: unique(data.labs, byId),
  }
  unique(data.tombstones, byId)
  for (const grave of data.tombstones) {
    check(finite(grave.at) && Object.hasOwn(records, grave.kind) && !records[grave.kind].has(grave.id))
  }
  for (const m of data.measurements) {
    check(id(m.person) && people.has(m.person) && finite(m.ts) && finite(m.user))
    check(m.kind === 'bp' ? finite(m.sys) && finite(m.dia) : m.kind === 'glucose' && finite(m.mmol))
  }
  for (const med of data.medicines) {
    check(text(med.name) && (med.left == null || finite(med.left)) && (med.expires == null || finite(med.expires)))
    if (med.stockLots !== undefined) {
      check(
        Array.isArray(med.stockLots) &&
          med.stockLots.every((l) => finite(l.quantity) && (l.expires === null || finite(l.expires)))
      )
    }
    if (med.manualDeductions !== undefined)
      check(object(med.manualDeductions) && Object.values(med.manualDeductions).every(finite))
  }
  for (const r of data.regimens) {
    check(people.has(r.person) && records.medicine.has(r.medicineId))
    for (const list of [r.taken, r.untaken])
      check(list === undefined || (Array.isArray(list) && list.every(finite)))
    check(r.times === undefined || times(r.times))
    if (r.plan !== undefined) {
      check(
        Array.isArray(r.plan) &&
          r.plan.every(
            (p) =>
              finite(p.perTime) && (p.days === null || finite(p.days)) && (p.times === undefined || times(p.times))
          )
      )
    }
    if (r.intakeState !== undefined) {
      check(
        object(r.intakeState) &&
          Object.values(r.intakeState).every((s) => finite(s.at) && typeof s.taken === 'boolean')
      )
    }
    if (r.historyState !== undefined) {
      check(r.historyState.version === 1 && object(r.historyState.legacy) && object(r.historyState.planned))
      for (const rows of Object.values(r.historyState.legacy)) check(Array.isArray(rows))
    }
  }
  for (const lab of data.labs) {
    check(people.has(lab.owner) && text(lab.name))
    unique(lab.results, byId)
    for (const result of lab.results)
      check(finite(result.day) && Array.isArray(result.values) && result.values.every(finite))
  }
  unique(data.photos, byId)
  for (const p of data.photos) {
    check(records.lab.has(p.labId) && finite(p.day) && p.width > 0 && p.height > 0 && p.bytes > 0)
    check(/^image\/(?:jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(p.mime) && text(p.data))
    check(p.data.length === Math.ceil(p.bytes / 3) * 4 && atob(p.data).length === p.bytes)
  }
  unique(data.cgmSessions, (s) => s.sensor)
  unique(data.cgmSessions, (s) => s.reference)
  const sessions = new Map(data.cgmSessions.map((s) => [s.sensor, s]))
  for (const session of data.cgmSessions) {
    check(people.has(session.person) && (session.unit === 'mg/dL' || session.unit === 'mmol/L'))
    check(session.source === undefined || [CGM_HISTORY_SOURCE, MAPPED_CGM_SOURCE].includes(session.source))
    check(session.format === undefined || session.format === CGM_HISTORY_FORMAT)
  }
  unique(data.cgmSamples, (s) => s.sensor + ':' + s.minute)
  for (const s of data.cgmSamples) {
    const session = sessions.get(s.sensor)
    check(
      session &&
        session.person === s.person &&
        session.unit === s.unit &&
        (session.source ?? CGM_HISTORY_SOURCE) === s.source &&
        (session.format ?? CGM_HISTORY_FORMAT) === s.format
    )
    check(
      Number.isSafeInteger(s.minute) &&
        finite(s.importedAt) &&
        finite(s.measuredAt) &&
        finite(s.value) &&
        finite(s.offsetMinutes) &&
        (s.rate === null || finite(s.rate)) &&
        text(s.trend)
    )
  }
}

/** Fail closed for malformed archives, including exceptions raised while parsing
 * nested values. Never expose a record, a secret or a base64 fragment in an error. */
export function validateAccountData(data: unknown): asserts data is AccountData {
  try {
    safeTree(data)
    validate(data as AccountData)
  } catch {
    check(false)
  }
}
