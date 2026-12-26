/**
 * Слияние дневника с дневником другого телефона семьи.
 *
 * Сервера нет и не будет: каждый телефон пишет свой файл в общую папку и
 * читает чужие. Значит правил разрешения расхождений нам не подскажет никто —
 * они здесь, и они разного рода для разных полей.
 *
 * - **Свойства записи** (давление, название препарата, дозировка, владелец)
 *   имеют одно верное значение. Побеждает более свежая правка по `updatedAt`;
 *   запись без отметки времени не побеждает никогда — она старше самого
 *   понятия отметки.
 * - **Накопители** (отметки приёма, свёрнутая история) — не значение, а сумма
 *   событий, случившихся на разных телефонах. Выбрать «более свежий объект
 *   целиком» значит молча выбросить отметки жены, сделанные в те же сутки.
 *   Они объединяются.
 * - **Остаток** — подтверждение, сделанное человеком в конкретный момент.
 *   Берём то, что подтверждено позже, и говорим об этом в журнале: если два
 *   телефона считали остаток по-разному, увидеть это должен человек, а не
 *   догадываться алгоритм.
 * - **Удаления** сильнее любых правок. Иначе удалённое возвращалось бы с
 *   каждого телефона, где его ещё не удалили.
 *
 * Настройки устройства не сливаются вовсе — тема, размер текста, файл копий,
 * ключ прибора описывают телефон, а не семью. Люди добавляются, но никогда не
 * заменяются и не удаляются: чужой файл не должен переписывать состав семьи,
 * а вот появление у жены нового человека муж увидеть обязан — иначе её
 * лекарства окажутся ничьими.
 */

import { historyState, intakeStates, mergeHistoryState, mergeIntakeStates, projectIntakes } from './intakeState'
import { hasSharedStableProfile, MAX_PEOPLE, redirectPerson, sameLegacyFamily } from './people'
import { stockUnitOf } from './units'
import { labRowsForMerge } from './labs'
import { consumeLots, lotsOf, snapshotLots } from './stockLots'
import type { LabResult, LabTest, Measurement, Medicine, Person, Regimen, Tombstone } from '../types'

/** Что было в дневнике до слияния. */
export interface Diary {
  measurements: Measurement[]
  medicines: Medicine[]
  regimens: Regimen[]
  labs: LabTest[]
  tombstones: Tombstone[]
  people: Person[]
}

/** Что пришло из чужого файла. Настроек, кроме людей, здесь нет намеренно. */
export interface Incoming {
  measurements: Measurement[]
  medicines: Medicine[]
  regimens: Regimen[]
  labs?: LabTest[]
  tombstones: Tombstone[]
  people?: Person[]
}

export class FamilyRosterError extends Error {}

export class FamilyProfileConflict extends FamilyRosterError {
  constructor(message: string) {
    super(message)
    this.name = 'FamilyProfileConflict'
  }
}

export class FamilyPeopleCapacityError extends FamilyRosterError {
  constructor() {
    super(`После обмена в дневнике станет больше ${MAX_PEOPLE} профилей. Проверьте состав семьи на телефонах.`)
    this.name = 'FamilyPeopleCapacityError'
  }
}

export class FamilyDeletedPersonError extends FamilyRosterError {
  constructor() {
    super('В копии семьи есть профиль, удалённый на этом устройстве. Проверьте копию на другом устройстве или восстановите нужный профиль вручную.')
    this.name = 'FamilyDeletedPersonError'
  }
}

/** Что записать и что сказать человеку. */
export interface MergeResult {
  measurements: Measurement[]
  medicines: Medicine[]
  regimens: Regimen[]
  labs: LabTest[]
  tombstones: Tombstone[]
  people: Person[]
  log: MergeLog
}

export interface MergeLog {
  /** Записей появилось. */
  addedMeasurements: number
  /** Записей обновлено более свежей чужой правкой. */
  updatedMeasurements: number
  /** Коробок появилось. */
  addedMedicines: number
  /** Коробок обновлено. */
  updatedMedicines: number
  /** Курсов приёма появилось. */
  addedRegimens: number
  /** Анализов появилось. */
  addedLabs: number
  /** Анализов обновлено, включая новые результаты. */
  updatedLabs: number
  /** Курсов приёма обновлено. */
  updatedRegimens: number
  /** Отметок приёма подобрано с чужого телефона. */
  addedIntakes: number
  /** Записей и коробок убрано по чужим удалениям. */
  removed: number
  /** Новые или уточнённые следы удаления, даже если самой записи здесь нет. */
  changedTombstones: number
  /** Людей добавлено. */
  addedPeople: number
  /**
   * Коробки, где остаток на двух телефонах разошёлся. Не ошибка: два человека
   * могли пересчитать пачку по-разному, и решить это может только человек.
   */
  stockConflicts: string[]
}

/** Пустой журнал — для накопления по нескольким файлам. Массив каждый раз свой. */
export function emptyMergeLog(): MergeLog {
  return { ...ПУСТОЙ_ЖУРНАЛ, stockConflicts: [] }
}

const ПУСТОЙ_ЖУРНАЛ: MergeLog = {
  addedMeasurements: 0,
  updatedMeasurements: 0,
  addedMedicines: 0,
  updatedMedicines: 0,
  addedRegimens: 0,
  updatedRegimens: 0,
  addedLabs: 0,
  updatedLabs: 0,
  addedIntakes: 0,
  removed: 0,
  changedTombstones: 0,
  addedPeople: 0,
  stockConflicts: [],
}

/** Один механизм для файлового и облачного обмена: новые счётчики не теряются. */
export function accumulateMergeLog(target: MergeLog, source: MergeLog): void {
  for (const key of Object.keys(ПУСТОЙ_ЖУРНАЛ) as (keyof MergeLog)[]) {
    if (key === 'stockConflicts') target.stockConflicts.push(...source.stockConflicts)
    else target[key] += source[key]
  }
}

/** Неизвестное время правки не побеждает известное. */
const когда = (item: { updatedAt?: number }) => item.updatedAt ?? 0

/**
 * Слить одну коробку. Возвращает `null`, если ничего не изменилось: вызывающему
 * достаточно сравнить ссылку, чтобы не писать в хранилище зря.
 */
export function mergeMedicine(своя: Medicine, чужая: Medicine): { next: Medicine; конфликтОстатка: boolean } | null {
  const свежее = когда(чужая) > когда(своя) ? чужая : своя

  // Остаток — подтверждение в конкретный момент, и берём подтверждённое позже.
  const своёПодтверждение = своя.leftAt ?? 0
  const чужоеПодтверждение = чужая.leftAt ?? 0
  const остатокЧужой = своя.stockUpdatedAt !== undefined && чужая.stockUpdatedAt !== undefined && своя.stockUpdatedAt !== чужая.stockUpdatedAt
    ? чужая.stockUpdatedAt > своя.stockUpdatedAt
    // У старой карточки версии запаса ещё нет. Правка только срока годности
    // не меняет момент пересчёта, но тоже должна дойти до второго устройства.
    : чужоеПодтверждение !== своёПодтверждение
      ? чужоеПодтверждение > своёПодтверждение
      : (чужая.stockUpdatedAt ?? 0) > (своя.stockUpdatedAt ?? 0)
  const источникОстатка = остатокЧужой ? чужая : своя
  // Независимые отметки наперёд уменьшают запас ещё до планового времени.
  // Их нельзя потерять, выбирая только более поздний снимок коробки.
  // Объединяем их исключительно внутри одного подтверждённого запаса:
  // новый пересчёт/покупка создаёт другую stockUpdatedAt и уже имеет своё число.
  const общийЗапас = своя.stockUpdatedAt !== undefined &&
    своя.stockUpdatedAt === чужая.stockUpdatedAt &&
    stockUnitOf(своя) === stockUnitOf(чужая)
  let left = источникОстатка.left
  const lots = источникОстатка.stockLots ? lotsOf(источникОстатка) : null
  let manualDeductions = источникОстатка.manualDeductions
  if (общийЗапас) {
    const merged = { ...manualDeductions }
    for (const [key, amount] of Object.entries((остатокЧужой ? своя : чужая).manualDeductions ?? {})) {
      const previous = merged[key] ?? 0
      merged[key] = Math.max(previous, amount)
      // Новый полный журнал перечисляет расход внутри снимка. Для старого
      // неполного журнала сохраняем прежнюю границу планового времени.
      const plannedAt = Number(key.split(':').at(-1))
      const полныйЖурнал = своя.stockLedgerVersion === 2 && чужая.stockLedgerVersion === 2
      if (left !== null && left !== undefined && (полныйЖурнал || plannedAt > (источникОстатка.leftAt ?? 0))) {
        const additional = Math.max(0, amount - previous)
        if (lots) consumeLots(lots, additional, plannedAt)
        else left = Math.max(0, Math.round((left - additional) * 1e6) / 1e6)
      }
    }
    if (Object.keys(merged).length) manualDeductions = Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)))
  }
  const конфликтОстатка =
    своя.left !== undefined &&
    чужая.left !== undefined &&
    своя.left !== чужая.left &&
    своёПодтверждение === чужоеПодтверждение

  const next: Medicine = {
    ...свежее,
    ...(lots ? snapshotLots(lots, источникОстатка.leftAt ?? 0) : {
      left,
      stockLots: undefined,
      expires: свежее.stockLots || источникОстатка.stockUpdatedAt !== свежее.stockUpdatedAt ? источникОстатка.expires : свежее.expires,
    }),
    leftAt: источникОстатка.leftAt,
    stockUnit: источникОстатка.stockUnit,
    form: источникОстатка.stockUnit ? свежее.form : источникОстатка.form,
    packSize: источникОстатка.packSize,
    manualDeductions,
    stockLedgerVersion: общийЗапас && (своя.stockLedgerVersion !== 2 || чужая.stockLedgerVersion !== 2) ? undefined : источникОстатка.stockLedgerVersion,
    stockUpdatedAt: источникОстатка.stockUpdatedAt,
    // Отметка времени — максимум из двух: результат слияния не старше ни одного
    // из слагаемых, иначе следующий обмен посчитает его устаревшим.
    updatedAt: Math.max(когда(своя), когда(чужая)) || undefined,
  }

  const тоЖе = JSON.stringify(next) === JSON.stringify({ ...своя, updatedAt: своя.updatedAt })
  return тоЖе ? null : { next, конфликтОстатка }
}

/**
 * Слить один анализ.
 *
 * Результаты — накопитель, как отметки о приёме: анализ, записанный на телефоне
 * отца, не должен пропасть при первом же обмене с телефоном сына. Сам анализ
 * (имя, расписание, единица) берётся целиком у более свежей стороны.
 *
 * Одинаковые результаты различаем по идентификатору, а не по дню: за один день
 * анализ можно сдать дважды — утром в поликлинике и вечером в лаборатории.
 */
export function mergeLab(свой: LabTest, чужой: LabTest): LabTest | null {
  const свежее = когда(чужой) > когда(свой) ? чужой : свой
  const результаты = new Map<string, LabResult>()
  const rows = labRowsForMerge(свой, чужой)
  for (const r of rows(свой)) результаты.set(r.id, r)
  for (const r of rows(чужой)) {
    const есть = результаты.get(r.id)
    // При совпадении идентификаторов побеждает сторона, которую правили позже:
    // человек мог исправить опечатку в числе.
    if (!есть || когда(чужой) > когда(свой)) результаты.set(r.id, r)
  }

  const next: LabTest = {
    ...свежее,
    results: [...результаты.values()].sort((a, b) => a.day - b.day),
    updatedAt: Math.max(когда(свой), когда(чужой)) || undefined,
  }
  const тоЖе = JSON.stringify(next) === JSON.stringify({ ...свой, results: [...свой.results].sort((a, b) => a.day - b.day), updatedAt: свой.updatedAt })
  return тоЖе ? null : next
}

/**
 * Слить один курс приёма.
 *
 * Отметки и свёрнутая история — накопители: их нельзя брать «объектом
 * целиком», иначе приём, отмеченный на телефоне сына, пропадёт при первом же
 * обмене с телефоном отца. Раньше это жило в слиянии коробки, вместе с
 * остатком; после разделения остаток остался у коробки, а отметки — здесь.
 */
export function mergeRegimen(свой: Regimen, чужой: Regimen): Regimen | null {
  if (JSON.stringify(свой) === JSON.stringify(чужой)) return null
  const свежее = когда(чужой) > когда(свой) ? чужой : свой
  const современные = [свой, чужой].filter(r => !r.legacySchedule)
  const расписание = современные.sort((a,b) => (b.scheduleUpdatedAt ?? когда(b)) - (a.scheduleUpdatedAt ?? когда(a)))[0] ?? свежее
  const base = { ...свежее, legacySchedule: расписание.legacySchedule, scheduleUpdatedAt: расписание.legacySchedule ? undefined : расписание.scheduleUpdatedAt ?? когда(расписание) }
  // Начало курса и способ списания — тоже назначение. Более свежая отметка
  // приёма меняет updatedAt, но не должна откатывать эти настройки.
  for (const key of ['times', 'perTime', 'perDay', 'doseUnit', 'meal', 'mealMinutes', 'rhythm', 'plan', 'planFrom', 'startedAt', 'endsAt', 'autoDeduct'] as const) Object.assign(base, { [key]: расписание[key] })
  // Старый формат хранил владельца в коробке, отдельно от назначения.
  // Его явную свежую правку сохраняем; современные курсы связывают человека
  // и препарат с той же версией назначения, что и времена приёма.
  const bindingVersion = (r: Regimen) => r.bindingUpdatedAt ?? (r.legacySchedule ? когда(r) : r.scheduleUpdatedAt ?? когда(r))
  const binding = [свой, чужой].sort((a, b) => bindingVersion(b) - bindingVersion(a) || `${a.medicineId}:${a.person}`.localeCompare(`${b.medicineId}:${b.person}`))[0]
  Object.assign(base, { medicineId: binding.medicineId, person: binding.person, bindingUpdatedAt: bindingVersion(binding) || undefined })
  // Возобновление — отдельный курс. Копия старой сборки, не знающая
  // прекращения, не должна запускать прежнее назначение заново.
  const остановки = [свой.stoppedAt, чужой.stoppedAt].filter((at): at is number => at !== undefined)
  base.stoppedAt = остановки.length > 0 ? Math.min(...остановки) : undefined
  const foldedUntil = Math.max(свой.foldedUntil ?? 0, чужой.foldedUntil ?? 0) || undefined
  const next = projectIntakes(
    { ...base, foldedUntil },
    mergeIntakeStates(intakeStates(свой), intakeStates(чужой)),
    mergeHistoryState(historyState(свой), historyState(чужой)),
  )
  return JSON.stringify(next) === JSON.stringify(свой) ? null : next
}

/**
 * Слить дневник с содержимым чужого файла.
 *
 * Чистая функция: ничего не читает и не пишет. Так её можно проверить обычными
 * тестами, а вызывающий сам решит, что сохранять — и сохранит одной транзакцией.
 */
export function mergeDiary(своё: Diary, чужое: Incoming, redirect?: Record<string, string>): MergeResult {
  const log: MergeLog = { ...ПУСТОЙ_ЖУРНАЛ, stockConflicts: [] }
  const sourcePeople = чужое.people ?? []
  const canonical = (id: string) => redirectPerson(id, redirect) ?? id
  const legacyIncoming = sourcePeople.find(person => person.id === 'p1')
  const legacyLocal = своё.people.find(person => person.id === 'p1')
  const legacyConflict = () => new FamilyProfileConflict('Не удалось подтвердить, кому принадлежит старый профиль в копии семьи. Сверьте профили на обоих устройствах.')
  if (legacyIncoming && legacyLocal && !sameLegacyFamily(legacyLocal, legacyIncoming, своё.people, sourcePeople)) throw legacyConflict()
  if (legacyIncoming && canonical('p1') !== 'p1' && !hasSharedStableProfile(своё.people, sourcePeople)) throw legacyConflict()

  // Записи одного обмена сохраняются вместе с их владельцами. Старый дневник
  // с превышением можно синхронизировать без дальнейшего роста состава.
  const люди = [...своё.people]
  const известные = new Set(люди.map((p) => p.id))
  const предел = Math.max(MAX_PEOPLE, известные.size)
  const initializing = [своё.people, своё.measurements, своё.medicines, своё.regimens, своё.labs, своё.tombstones].every(items => items.length === 0)
    && Object.keys(redirect ?? {}).length === 0
  for (const person of sourcePeople) {
    if (известные.has(person.id) || canonical(person.id) !== person.id) continue
    if (известные.size >= предел) throw new FamilyPeopleCapacityError()
    const { deviceUser, ...profile } = person
    // The meter's memory buttons belong to the device that produced the file.
    люди.push(initializing && deviceUser !== undefined ? { ...profile, deviceUser } : profile)
    известные.add(person.id)
    log.addedPeople += 1
  }
  const ownerConflict = () => new FamilyProfileConflict('В копии семьи есть записи, для которых не удалось однозначно определить профиль. Проверьте владельцев записей на другом устройстве.')
  const ownerOf = (id: string): string => {
    if (id === 'p1' && !legacyIncoming) throw legacyConflict()
    const owner = canonical(id)
    if (!известные.has(owner) && (известные.size > 0 || owner !== id)) throw ownerConflict()
    return owner
  }
  const readingOwner = (item: Measurement, roster: Person[]): string | undefined => {
    const matches = roster.filter(person => person.deviceUser !== undefined && person.deviceUser === item.user)
    if (matches.length === 1) return matches[0].id
    if (item.user === 0 && roster.length === 1) return roster[0].id
  }
  const checkOwnerCollision = (saved: string | undefined, incoming: string | undefined, kind: string) => {
    if (saved && incoming && canonical(saved) !== incoming) {
      throw new FamilyProfileConflict(`В копии семьи совпал идентификатор ${kind} у разных профилей. Проверьте владельцев записей на обоих устройствах.`)
    }
  }

  // Надгробия первыми: удаление сильнее правки, и применить его надо до того,
  // как чужая запись попробует вернуться.
  const могилы = new Map<string, Tombstone>()
  for (const grave of своё.tombstones) могилы.set(grave.id, grave)
  for (const grave of чужое.tombstones) {
    const было = могилы.get(grave.id)
    // Дата первого удаления — та, что человек и помнит.
    if (!было || grave.at < было.at) {
      могилы.set(grave.id, grave)
      log.changedTombstones += 1
    }
  }

  const измерения = new Map<string, Measurement>()
  for (const item of своё.measurements) if (!могилы.has(item.id)) измерения.set(item.id, item)
  else log.removed += 1
  for (const incoming of чужое.measurements) {
    if (могилы.has(incoming.id)) continue
    const sourceOwner = incoming.person || readingOwner(incoming, sourcePeople)
    if (!sourceOwner && известные.size > 0) throw ownerConflict()
    const item = sourceOwner ? { ...incoming, person: ownerOf(sourceOwner) } : incoming
    const своя = измерения.get(item.id)
    const localOwner = своя && (своя.person || readingOwner(своя, своё.people))
    checkOwnerCollision(localOwner, item.person, 'измерения')
    if (!своя) {
      измерения.set(item.id, item)
      log.addedMeasurements += 1
    } else if (когда(item) > когда(своя)) {
      измерения.set(item.id, item)
      log.updatedMeasurements += 1
    }
  }

  const коробки = new Map<string, Medicine>()
  for (const item of своё.medicines) if (!могилы.has(item.id)) коробки.set(item.id, item)
  else log.removed += 1
  for (const item of чужое.medicines) {
    if (могилы.has(item.id)) continue
    const своя = коробки.get(item.id)
    if (!своя) {
      коробки.set(item.id, item)
      log.addedMedicines += 1
      continue
    }
    const слито = mergeMedicine(своя, item)
    if (!слито) continue
    коробки.set(item.id, слито.next)
    log.updatedMedicines += 1
    if (слито.конфликтОстатка) log.stockConflicts.push(своя.name)
  }

  const курсы = new Map<string, Regimen>()
  for (const item of своё.regimens) if (!могилы.has(item.id)) курсы.set(item.id, item)
  else log.removed += 1
  for (const incoming of чужое.regimens) {
    if (могилы.has(incoming.id)) continue
    // Курс осиротевшей коробки не берём: показывать назначение без препарата
    // не из чего, а сама коробка удалена чьим-то надгробием.
    if (!коробки.has(incoming.medicineId)) continue
    const item = incoming.person ? { ...incoming, person: ownerOf(incoming.person) } : incoming
    const свой = курсы.get(item.id)
    checkOwnerCollision(свой?.person, item.person, 'курса приёма')
    if (!свой) {
      курсы.set(item.id, item)
      log.addedRegimens += 1
      log.addedIntakes += (item.taken ?? []).length
      continue
    }
    const слито = mergeRegimen(свой, item)
    if (!слито) continue
    const былоОтметок = (свой.taken ?? []).length
    курсы.set(item.id, слито)
    log.updatedRegimens += 1
    log.addedIntakes += Math.max(0, (слито.taken ?? []).length - былоОтметок)
  }

  const анализы = new Map<string, LabTest>()
  for (const item of своё.labs ?? []) if (!могилы.has(item.id)) анализы.set(item.id, item)
  else log.removed += 1
  for (const incoming of чужое.labs ?? []) {
    if (могилы.has(incoming.id)) continue
    const item = incoming.owner ? { ...incoming, owner: ownerOf(incoming.owner) } : incoming
    const свой = анализы.get(item.id)
    checkOwnerCollision(свой?.owner, item.owner, 'анализа')
    if (!свой) {
      анализы.set(item.id, item)
      log.addedLabs += 1
      continue
    }
    const слито = mergeLab(свой, item)
    if (!слито) continue
    анализы.set(item.id, слито)
    log.updatedLabs += 1
  }

  return {
    measurements: [...измерения.values()].sort((a, b) => a.ts - b.ts),
    medicines: [...коробки.values()],
    regimens: [...курсы.values()],
    labs: [...анализы.values()],
    tombstones: [...могилы.values()],
    people: люди,
    log,
  }
}

/** Было ли в слиянии хоть что-то. Молчать о пустом обмене — правильно. */
export function mergeChangedAnything(log: MergeLog): boolean {
  return (
    log.addedMeasurements > 0 ||
    log.updatedMeasurements > 0 ||
    log.addedMedicines > 0 ||
    log.updatedMedicines > 0 ||
    log.addedRegimens > 0 ||
    log.updatedRegimens > 0 ||
    log.addedIntakes > 0 ||
    log.addedLabs > 0 ||
    log.updatedLabs > 0 ||
    log.removed > 0 ||
    log.changedTombstones > 0 ||
    log.addedPeople > 0
  )
}

/** A completed merge always names the changed entity, including labs and
 * deletion markers for records this device has never seen. */
export function describeMerge(log: MergeLog | null): string {
  if (!log) return 'ещё не читали'
  if (!mergeChangedAnything(log)) return 'нового не было'
  const parts: string[] = []
  for (const [label, count] of [
    ['измерений', log.addedMeasurements + log.updatedMeasurements],
    ['препаратов', log.addedMedicines + log.updatedMedicines],
    ['курсов', log.addedRegimens + log.updatedRegimens],
    ['анализов', log.addedLabs + log.updatedLabs],
    ['отметок приёма', log.addedIntakes],
    ['удалено', log.removed],
    ['людей', log.addedPeople],
  ] as const) if (count > 0) parts.push(`${label}: ${count}`)
  if (log.changedTombstones > 0 && log.removed === 0) parts.push(`учтено удалений: ${log.changedTombstones}`)
  return parts.join(', ')
}

/**
 * Слепок содержимого дневника — по нему видно, разошёлся ли он с файлом.
 *
 * Считать записи мало: правка остатка, отметка приёма и смена дозы числа
 * записей не меняют, и копия оставалась вчерашней. Отметка времени правки есть
 * у каждой записи, поэтому слепок ловит любое изменение и не растёт со временем.
 */
export function diarySignature(
  measurements: Measurement[],
  medicines: Medicine[],
  regimens: Regimen[],
  labs: LabTest[],
  tombstones: Tombstone[],
): string {
  let сумма = 0
  let длина = 0
  const подмешать = (id: string, when: number) => {
    длина += 1
    // Порядок записей роли не играет: складываем, а не сцепляем.
    сумма = (сумма + when + hashCode(id)) % Number.MAX_SAFE_INTEGER
  }
  for (const item of measurements) подмешать(item.id, item.updatedAt ?? item.ts)
  for (const item of medicines) подмешать(item.id, item.updatedAt ?? 0)
  // Курсы обязаны входить в слепок: отметка приёма меняет только их, и без
  // этого копия молча оставалась бы вчерашней, а «копия устарела» молчало.
  for (const item of regimens) подмешать(item.id, (item.updatedAt ?? 0) + hashCode(JSON.stringify([item.intakeState, item.historyState, item.foldedUntil])))
  // Анализы — по той же причине: новый результат не меняет числа записей
  // дневника, и без них копия оставалась бы вчерашней.
  for (const item of labs) подмешать(item.id, item.updatedAt ?? 0)
  for (const grave of tombstones) подмешать(grave.id, grave.at)
  return `${длина}:${сумма}`
}

function hashCode(value: string): number {
  let hash = 0
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) % 2_147_483_647
  return hash
}
