/** Additive backup restore. Unlike family sync, an existing local record wins. */
import type { Measurement, Person, Settings } from '../types'
import { fillMissingFromCopy, mergeRestoredSettings, takesPersonalFrom, type ImportResult } from './io'
import { mergeLab, type Diary } from './merge'
import { familyUnset, redirectPerson } from './people'
import { normalizeSettings } from './settings'

export interface RestoreResult extends Diary {
  settings: Settings
  added: number
  addedMedicines: number
  settingsRestored: boolean
}

export function restoreDiary(current: Diary, local: Settings, incoming: ImportResult, { hasCgmHistory = false } = {}): RestoreResult {
  const first = local.people[0]
  const hasSavedData = hasCgmHistory || [current.measurements, current.medicines, current.regimens, current.labs, current.tombstones,
    local.mealTimers, local.glucoseTimers, local.notificationHistory].some(items => items?.length) ||
    Object.keys(local.mergedPeople ?? {}).length > 0
  const emptyDiary = familyUnset(local.people) && !hasSavedData && !first?.measurePlan && !first?.glucose && !first?.targets &&
    !first?.intakeTimes && !first?.intakeSlots
  const settings = incoming.settings ? normalizeSettings(mergeRestoredSettings(local, incoming.settings, emptyDiary)) : local
  const settingsRestored = !!incoming.settings && takesPersonalFrom(local, incoming.settings, emptyDiary)
  const people = new Set(settings.people.map(person => person.id))
  const sourcePeople = incoming.settings?.people ?? []
  const sourceRoster = sourcePeople.length ? sourcePeople : local.people
  const ownerError = () => new Error('В копии есть записи без однозначного владельца. Выберите полную копию с профилями.')
  const ownerOf = (id: string | undefined) => {
    const owner = redirectPerson(id, settings.mergedPeople)
    if (!owner || !people.has(owner)) throw ownerError()
    return owner
  }
  const sourceOwnerOf = (id: string | undefined) => {
    if (id === 'p1' && !sourcePeople.some(p => p.id === id) && !incoming.settings?.mergedPeople?.p1) throw ownerError()
    return ownerOf(id)
  }
  const readingOwner = (reading: Measurement, roster: Person[]) => {
    const matches = roster.filter(person => person.deviceUser === reading.user && reading.user !== undefined)
    if (matches.length === 1) return ownerOf(matches[0].id)
    if (reading.user === 0 && roster.length === 1) return ownerOf(roster[0].id)
    throw ownerError()
  }
  const checkCollision = (saved: string, fromCopy: string) => {
    if (saved !== fromCopy) throw new Error('В копии совпал идентификатор записи другого профиля. Восстановление отменено.')
  }
  if (!settingsRestored && !emptyDiary && incoming.tombstones.length > 0) {
    throw new Error('В копии есть удаления, которые нельзя однозначно отнести к профилям дневника. Восстановление отменено.')
  }
  const graves = new Map(current.tombstones.map(t => [t.id, t]))
  for (const t of incoming.tombstones) {
    const old = graves.get(t.id)
    if (!old || t.at > old.at) graves.set(t.id, t)
  }
  const alive = <T extends { id: string }>(items: T[]) => items.filter(item => !graves.has(item.id))
  const readings = new Map(alive(current.measurements).map(m => [m.id, m]))
  let added = 0, addedMedicines = 0
  for (const m of alive(incoming.measurements)) {
    const person = m.person ? sourceOwnerOf(m.person) : readingOwner(m, sourceRoster)
    const old = readings.get(m.id)
    if (old) checkCollision(old.person ? ownerOf(old.person) : readingOwner(old, local.people), person)
    else {
      readings.set(m.id, { ...m, person })
      added++
    }
  }
  const medicines = new Map(alive(current.medicines).map(m => [m.id, m]))
  for (const m of alive(incoming.medicines)) if (!medicines.has(m.id)) { medicines.set(m.id, m); addedMedicines++ }
  const regimens = new Map(alive(current.regimens).map(r => [r.id, r]))
  for (const r of alive(incoming.regimens)) {
    if (!medicines.has(r.medicineId)) {
      if (graves.has(r.medicineId)) continue
      throw new Error('Для курса из копии не найден препарат. Выберите полную копию.')
    }
    const person = r.person ? sourceOwnerOf(r.person) : ownerOf(sourceRoster.length === 1 ? sourceRoster[0].id : undefined)
    const item = { ...r, person }
    const old = regimens.get(r.id)
    if (old) checkCollision(ownerOf(old.person), person)
    regimens.set(r.id, old ? fillMissingFromCopy(old, item) : item)
  }
  const labs = new Map(alive(current.labs).map(l => [l.id, l]))
  for (const l of alive(incoming.labs)) {
    const owner = sourceOwnerOf(l.owner)
    const old = labs.get(l.id)
    if (old) checkCollision(ownerOf(old.owner), owner)
    const item = { ...l, owner: old?.owner ?? owner }
    labs.set(l.id, old ? mergeLab(old, item) ?? old : item)
  }
  return { measurements: [...readings.values()].sort((a, b) => a.ts - b.ts), medicines: [...medicines.values()], regimens: [...regimens.values()],
    labs: [...labs.values()], tombstones: [...graves.values()], people: settings.people, settings, added, addedMedicines,
    settingsRestored }
}
