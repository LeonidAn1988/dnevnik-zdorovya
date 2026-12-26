/**
 * Работа с дневником поверх StoragePort.
 *
 * Здесь только правила приложения: детерминированные идентификаторы, дедупликация,
 * значения настроек по умолчанию. Всё, что зависит от среды выполнения, живёт в
 * `src/platform/`, поэтому этот файл переезжает на нативные платформы без правок.
 */

import type { LabPhoto, LabTest, Measurement, MeasurementImportStats, Medicine, Regimen, Settings, Tombstone } from '../types'
import { firstPerson, ProfileChangedError } from '../logic/people'
import type { IntakeWrite, RegimenWrite } from '../logic/regimen'
import { platform, type LabDeletion, type ProfileMerge } from '../platform/ports'
import { DEFAULT_PAIRING_KEY } from '../ble/protocol'
import { normalizeInterfaceStyle } from '../logic/appearance'

export const DEFAULT_SETTINGS: Settings = {
  pairingKey: DEFAULT_PAIRING_KEY,
  userNames: { 1: 'Пользователь 1', 2: 'Пользователь 2' },
  activeUser: 1,
  people: [],
  activePerson: '',
  targetSys: 135,
  targetDia: 85,
  glucoseFastingMax: 7.0,
  glucosePostMealMax: 10.0,
  glucoseLow: 3.9,
  trackGlucose: false,
  theme: 'auto',
  textScale: 'normal',
  density: 'normal',
  interfaceStyle: 'classic',
  sections: { overview: true, bp: true, glucose: true, intake: true, cabinet: true },
  startTab: 'overview',
  supplyWarningDays: 7,
  expiryWarningDays: 7,
  remindersOn: false,
  // Не системный звук: напоминание о лекарстве должно отличаться от почты и
  // мессенджера, иначе человек перестаёт на него реагировать.
  reminderSound: 'kolokolchik',
  measureRemindOn: false,
  remindersRepeat: true,
  intakeTimes: { morning: '08:00', day: '13:00', evening: '19:00', night: '22:00' },
  onboarded: false,
  nudgesUntil: { backup: 0, cabinet: 0 },
  backupEncrypt: false,
  backupLastAt: null,
  backupLastCount: 0,
}

/**
 * Идентификатор записи, снятой с прибора. Детерминированный — повторная выгрузка
 * не плодит дубли.
 *
 * Префикс зависит от вида измерения: давление и сахар, снятые в одну и ту же секунду,
 * иначе затёрли бы друг друга.
 */
export function deviceMeasurementId(kind: Measurement['kind'], user: number, ts: number): string {
  return `${kind === 'bp' ? 'd' : 'g'}${user}-${Math.floor(ts / 1000)}`
}

/** Совместимость: идентификаторы давления, выданные до появления сахара, выглядели так же. */
export const readingId = (user: number, ts: number) => deviceMeasurementId('bp', user, ts)


export function getAllMeasurements(): Promise<Measurement[]> {
  return platform().storage.allMeasurements()
}

export function putMeasurements(items: Measurement[], stamp = true, requireWrite = false, expected?: Measurement, owner?: string): Promise<void> {
  return platform().storage.putMeasurements(items, stamp, requireWrite, expected, owner)
}

/**
 * Добавляет только то, чего ещё нет. Дубли режутся по id, поэтому повторная
 * выгрузка с прибора безопасна.
 *
 * `stamp` ложно при восстановлении из копии: у записей оттуда своя отметка
 * времени, и переписать её сегодняшним числом значит сделать старую копию
 * свежее местных правок.
 */
export function addNewMeasurements(items: Measurement[], stamp = true, stats?: MeasurementImportStats): Promise<Measurement[]> {
  return platform().storage.addNewMeasurements(items, stamp, stats)
}

export function deleteMeasurement(id: string, expected?: Measurement, owner?: string): Promise<void> {
  return platform().storage.deleteMeasurement(id, expected, owner)
}

export function clearMeasurements(): Promise<void> {
  return platform().storage.clearMeasurements()
}

export async function loadSettings(): Promise<Settings> {
  const stored = await platform().storage.loadSettings()
  const hasExistingDiary = !stored && (await Promise.all([
    getAllMeasurements(), getAllMedicines(), getAllRegimens(), getAllLabs(),
  ])).some(items => items.length > 0)
  const merged = settingsWithDefaults(stored ?? {})
  if (!stored && !hasExistingDiary) merged.interfaceStyle = 'rhythm'

  /*
   * Первый человек заводится сам, и это не может подождать.
   *
   * До появления людей дневник вёлся на одного, и без него список пуст: аптечка
   * ничья, отчёт ни на кого, переключать некого. Заводим молча и из того, что
   * уже известно, — человек не должен отвечать на вопрос «а вы кто» только
   * потому, что мы поменяли модель данных у себя внутри.
   */
  if (merged.people.length > 0) {
    const activePerson = merged.people.some((p) => p.id === merged.activePerson)
      ? merged.activePerson
      : merged.people[0].id
    return { ...merged, activePerson }
  }

  // Ключ от установки, а не от часов, — см. `defaultPersonId`.
  const seed = await platform()
    .storage.installId()
    .catch(() => '')
  const people = [firstPerson(merged, seed)]
  const готово = { ...merged, people, activePerson: people[0].id }

  /*
   * Запись из читателя — намеренно, и это второй рубеж той же починки.
   *
   * Дальше есть путь, где настройки читают и не сохраняют никогда: начальная
   * загрузка кладёт их в состояние напрямую, а в хранилище пишет только правка
   * из интерфейса. Без этой строки человек оставался бы в памяти, и телефон
   * выкладывал бы его в семейную папку заново после каждого запуска.
   *
   * Повтор безвреден: ключ от установки постоянный, значит повторная запись
   * кладёт то же самое. Отказ хранилища проглатываем — человек в памяти уже
   * есть, дневник работает, а на следующем запуске попробуем снова.
   */
  await saveSettings(готово).catch(() => undefined)
  return готово
}

function settingsWithDefaults(stored: Partial<Settings>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    interfaceStyle: normalizeInterfaceStyle(stored.interfaceStyle),
    userNames: { ...DEFAULT_SETTINGS.userNames, ...stored.userNames },
    sections: { ...DEFAULT_SETTINGS.sections, ...stored.sections },
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await platform().storage.saveSettings(settings)
}

function sameSetting(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)
}

// Retry only edits that are still visible. A stale selection must never win
// over a later successful choice, even when both were made in this tab.
export function pendingSettingsBase(before: Settings, proposed: Settings, visible: Settings): Settings | undefined {
  const keys = new Set([...Object.keys(before), ...Object.keys(proposed)] as (keyof Settings)[])
  const base = { ...visible }
  let pending = false
  for (const key of keys) {
    if (sameSetting(before[key], proposed[key]) || !sameSetting(proposed[key], visible[key])) continue
    pending = true
    if (Object.hasOwn(before, key)) Object.assign(base, { [key]: before[key] })
    else delete base[key]
  }
  return pending ? base : undefined
}

/** Unchanged fields come from storage, even if a different tab changed them.
 * Never merge two incompatible edits to the roster, timers or other groups. */
export async function saveSettingsChange(before: Settings, proposed: Settings, explicitSelection = false): Promise<Settings> {
  const keys = new Set([...Object.keys(before), ...Object.keys(proposed)] as (keyof Settings)[])
  const changes = [...keys].filter(key => (explicitSelection && key === 'activePerson') || !sameSetting(before[key], proposed[key]))
  const saved = await platform().storage.saveSettings(proposed, row => {
    const current = settingsWithDefaults(row)
    if (!current.people.length && before.people.length) throw new ProfileChangedError()
    for (const key of changes) {
      if (key !== 'activePerson' && !sameSetting(current[key], before[key]) &&
          !sameSetting(current[key], proposed[key])) {
        // Two tabs may generate the very same stock alert a few milliseconds
        // apart. Keep its first committed timestamp and any read receipt.
        if (key === 'notificationHistory' && current.notificationHistory && proposed.notificationHistory) {
          const prior = new Map(current.notificationHistory.map(entry => [entry.id, entry]))
          const incoming = proposed.notificationHistory
          if (prior.size === incoming.length && incoming.every(entry => {
            const saved = prior.get(entry.id)
            return saved && saved.kind === entry.kind && saved.title === entry.title && saved.body === entry.body &&
              saved.person === entry.person && (entry.kind === 'stock' || saved.at === entry.at) &&
              (entry.readAt === undefined || entry.readAt === saved.readAt)
          })) continue
        }
        throw new ProfileChangedError('Настройки изменились в другой вкладке. Проверьте их и повторите правку.')
      }
      if (Object.hasOwn(proposed, key)) Object.assign(current, { [key]: proposed[key] })
      else delete current[key]
    }
    if (!current.people.some(person => person.id === current.activePerson)) throw new ProfileChangedError()
    return current
  })
  // Keep stable references when no other tab has changed the settings.
  return !saved || sameSetting(saved, proposed) ? proposed : saved
}

export function deletePerson(person: string, fallback: Settings): Promise<Settings> {
  return platform().storage.deletePerson(person, fallback)
}

// ── аптечка ────────────────────────────────────────────────────────────────

export function getAllMedicines(): Promise<Medicine[]> {
  return platform().storage.allMedicines()
}

export function saveMedicineEdit(item: Medicine, expected?: Medicine) {
  return platform().storage.saveMedicineEdit(item, expected)
}

export function deleteMedicineWithCourses(expected: Medicine, reviewed: readonly Regimen[]) {
  return platform().storage.deleteMedicineWithCourses(expected, reviewed)
}

export function putMedicine(item: Medicine, stamp = true, requireWrite = false): Promise<void> {
  return platform().storage.putMedicine(item, stamp, requireWrite)
}

/** Вернуть измерение под новым устойчивым ID, сохранив удаление прежнего ID. */
export function restoreMeasurement(item: Measurement): Promise<void> {
  return platform().storage.restoreMeasurement(item)
}

export function getInstallId(): Promise<string> {
  return platform().storage.installId()
}

/** Следы удалённых записей — их несёт резервная копия, иначе удалённое возвращается. */
export function getAllTombstones() {
  return platform().storage.allTombstones()
}

export function saveTombstones(items: Tombstone[]) {
  return platform().storage.putTombstones(items)
}

export function deleteMedicine(id: string): Promise<void> {
  return platform().storage.deleteMedicine(id)
}

// ── курсы приёма ───────────────────────────────────────────────────────────

export function getAllRegimens(): Promise<Regimen[]> {
  return platform().storage.allRegimens()
}

export function putRegimen(item: Regimen, stamp = true, requireWrite = false, guard?: RegimenWrite): Promise<void> {
  // До первой правки новой сборкой фиксируем версию прежнего расписания.
  // Иначе отметка приёма/смена владельца штампует updatedAt и делает старое
  // расписание свежее намеренно очищенного на другом телефоне.
  if (!item.legacySchedule && item.scheduleUpdatedAt === undefined) {
    item = { ...item, scheduleUpdatedAt: item.updatedAt ?? 0 }
  }
  return platform().storage.putRegimen(item, stamp, requireWrite, guard)
}

export function putIntake(regimen: Regimen, medicine?: Medicine, guard?: IntakeWrite): Promise<void> {
  if (!regimen.legacySchedule && regimen.scheduleUpdatedAt === undefined) {
    regimen = { ...regimen, scheduleUpdatedAt: regimen.updatedAt ?? 0 }
  }
  return platform().storage.putIntake(regimen, medicine, guard)
}

export function deleteRegimen(id: string): Promise<void> {
  return platform().storage.deleteRegimen(id)
}

// ── анализы ────────────────────────────────────────────────────────────────

export function getAllLabs(): Promise<LabTest[]> {
  return platform().storage.allLabs()
}

export function putLab(item: LabTest, stamp = true, requireWrite = false, expected?: LabTest | null): Promise<void> {
  return platform().storage.putLab(item, stamp, requireWrite, expected)
}

export function deleteLab(id: string, reviewed?: LabDeletion): Promise<void> {
  return platform().storage.deleteLab(id, reviewed)
}

export function getLabPhotos(labId: string): Promise<LabPhoto[]> {
  return platform().storage.labPhotos(labId)
}

export function putLabPhoto(item: LabPhoto): Promise<void> {
  return platform().storage.putLabPhoto(item)
}

export function deleteLabPhoto(id: string): Promise<void> {
  return platform().storage.deleteLabPhoto(id)
}

export function deleteLabPhotosOf(labId: string): Promise<void> {
  return platform().storage.deleteLabPhotosOf(labId)
}

export function getLabPhotoBytes(): Promise<number> {
  return platform().storage.labPhotoBytes()
}

/**
 * Идентификатор препарата. В отличие от измерений, детерминированным его сделать
 * не из чего: один и тот же препарат заводят дважды с разным сроком годности —
 * это две разные коробки, а не дубль.
 */
export function newMedicineId(): string {
  return `med-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

// ── сохранность ────────────────────────────────────────────────────────────

/** Просит платформу не вытеснять данные. Ответ показываем в настройках. */
export function requestDurability(): Promise<boolean | null> {
  return platform().storage.requestDurability()
}

export const backupTarget = {
  isSupported: () => platform().backup.isSupported(),
  choose: (suggestedName: string) => platform().backup.choose(suggestedName),
  current: () => platform().backup.target(),
  write: (content: string) => platform().backup.write(content),
  read: () => platform().backup.read(),
  forget: () => platform().backup.forget(),
}

export function mergePeopleData(change: ProfileMerge, fallback: Settings): Promise<Settings> {
  return platform().storage.mergePeopleData(change, fallback)
}
