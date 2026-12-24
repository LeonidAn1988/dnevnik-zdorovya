import type {
  AccountCapture,
  AccountData,
  AccountPhoto,
  AccountState,
  SharedSettings,
} from '../../account/types'
import { unused } from '../../account/types'
import { redirectPerson } from '../../logic/people'
import { reminderPeopleOf } from '../../logic/reminderAudience'
import { setTrackGlucose, visibleSections } from '../../logic/settings'
import type { LabPhoto, Measurement, Settings, Tombstone } from '../../types'
import { sharedKeys, validateAccountData } from './accountValidation'
import { CGM_SAMPLES, CGM_SESSIONS } from './cgm'
import { ACCOUNT_STATE, AUTO_PAUSE, openDb, sameSnapshot } from './storage'

export { onDiaryWrite } from './diaryWrites'
export { validateAccountData } from './accountValidation'

const META = 'meta'
const SETTINGS = 'settings'
const DELETED = 'deletedProfiles'
const stores = [
  META,
  'readings',
  'medicines',
  'regimens',
  'labs',
  'tombstones',
  'labPhotos',
  CGM_SESSIONS,
  CGM_SAMPLES,
]

type Abort = (error: unknown) => void

// Deliberately use a plain transaction. The sync writer must not wake itself.
// Only oncomplete can report success, even when all individual requests succeeded.
async function transaction<T>(
  names: string[],
  mode: IDBTransactionMode,
  start: (tx: IDBTransaction, done: (value: T) => void, abort: Abort) => void
): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(names, mode)
    let result: T,
      finished = false,
      failure: unknown
    const abort = (error: unknown) => {
      failure = error
      tx.abort()
    }
    tx.oncomplete = () => {
      if (finished) resolve(result)
      else reject(new Error('Не удалось завершить операцию с дневником.'))
    }
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('Изменения дневника не сохранены.'))
    try {
      start(
        tx,
        (value) => {
          result = value
          finished = true
        },
        abort
      )
    } catch (error) {
      abort(error)
    }
  })
}

export function storedAccount(): Promise<AccountState | null> {
  return transaction([META], 'readonly', (tx, done) => {
    const request = tx.objectStore(META).get(ACCOUNT_STATE)
    request.onsuccess = () => done(request.result ?? null)
  })
}

type AutoChannel = keyof typeof AUTO_PAUSE

/** Only read keys, not a potentially large account base containing photos. */
export function accountEnabled(): Promise<boolean> {
  return transaction([META], 'readonly', (tx, done) => {
    const linked = tx.objectStore(META).getKey(ACCOUNT_STATE)
    linked.onsuccess = () => done(linked.result !== undefined)
  })
}

export function autoPaused(channel: AutoChannel): Promise<boolean> {
  return transaction([META], 'readonly', (tx, done) => {
    const meta = tx.objectStore(META)
    const linked = meta.getKey(ACCOUNT_STATE)
    const paused = meta.getKey(AUTO_PAUSE[channel])
    paused.onsuccess = () => done(linked.result !== undefined || paused.result !== undefined)
  })
}

function enableAuto(channel: AutoChannel, enable?: () => void | boolean): Promise<void> {
  return transaction([META], 'readwrite', (tx, done, abort) => {
    const meta = tx.objectStore(META)
    const linked = meta.getKey(ACCOUNT_STATE)
    linked.onsuccess = () => {
      try {
        if (linked.result !== undefined)
          throw new Error('Сначала отключите обмен с аккаунтом на этом устройстве.')
        // The legacy Disk key lives outside IDB. Invoke its synchronous setter
        // under the same exclusive lock as account creation. A stale connection
        // attempt can return false to leave the prior pause intact.
        if (enable?.() !== false) meta.delete(AUTO_PAUSE[channel])
        done()
      } catch (error) {
        abort(error)
      }
    }
  })
}

export function enableFamilyDisk(enable: () => void | boolean): Promise<void> {
  return enableAuto('family', enable)
}

export function resumeAuto(channel: AutoChannel): Promise<void> {
  return enableAuto(channel)
}

function saveState(meta: IDBObjectStore, previous: AccountState | null, next: AccountState | null) {
  // Old destinations are not implicitly authorized to receive a newly joined
  // diary, even after unlinking. Each channel needs its own explicit resume.
  if (!!previous !== !!next) {
    meta.put(true, AUTO_PAUSE.family)
    meta.put(true, AUTO_PAUSE.backup)
  }
  if (next === null) meta.delete(ACCOUNT_STATE)
  else meta.put(next, ACCOUNT_STATE)
}

export function updateAccount(expected: AccountState | null, state: AccountState | null): Promise<boolean> {
  return transaction([META], 'readwrite', (tx, done, abort) => {
    const meta = tx.objectStore(META)
    const request = meta.get(ACCOUNT_STATE)
    request.onsuccess = () => {
      try {
        if (!sameSnapshot(request.result ?? null, expected)) return done(false)
        saveState(meta, expected, state)
        done(true)
      } catch (error) {
        abort(error)
      }
    }
  })
}

async function encodePhoto({ blob, ...details }: LabPhoto): Promise<AccountPhoto> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384))
  }
  return { ...details, mime: blob.type || 'image/jpeg', data: btoa(binary) }
}

function decodePhoto({ mime, data, ...details }: AccountPhoto): LabPhoto {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  return { ...details, blob: new Blob([bytes], { type: mime }) }
}

export class AccountOwnershipError extends Error {}

function withOwner(m: Measurement, settings: Settings): Measurement {
  if (m.person) {
    const person = redirectPerson(m.person, settings.mergedPeople)
    if (!person || !settings.people.some((p) => p.id === person)) {
      throw new AccountOwnershipError(
        'В дневнике есть замер с отсутствующим профилем. Проверьте список людей и восстановите профиль из копии.'
      )
    }
    return { ...m, person }
  }
  const matches = settings.people.filter((p) => p.deviceUser === m.user)
  if (matches.length === 1) return { ...m, person: matches[0].id }
  if (m.user === 0 && settings.people.length === 1) return { ...m, person: settings.people[0].id }
  const action =
    m.user === 1 || m.user === 2
      ? 'В «Настройки → Люди» проверьте, кому принадлежит кнопка ' + m.user + ' тонометра, и повторите обмен.'
      : 'Проверьте список людей и владельцев старых измерений в резервной копии.'
  throw new AccountOwnershipError('У старого измерения не определён владелец. ' + action)
}

interface Local {
  settings: Settings
  readings: Measurement[]
  photos: LabPhoto[]
  data: Omit<AccountData, 'photos'>
  state: AccountState | null
}

function readLocal(tx: IDBTransaction, accept: (snapshot: Local) => void, abort: Abort) {
  const meta = tx.objectStore(META)
  const state = meta.get(ACCOUNT_STATE)
  const deleted = meta.get(DELETED)
  const readings = tx.objectStore('readings').getAll()
  const medicines = tx.objectStore('medicines').getAll()
  const regimens = tx.objectStore('regimens').getAll()
  const labs = tx.objectStore('labs').getAll()
  const photos = tx.objectStore('labPhotos').getAll()
  const graves = tx.objectStore('tombstones').getAll()
  const sessions = tx.objectStore(CGM_SESSIONS).getAll()
  const samples = tx.objectStore(CGM_SAMPLES).getAll()
  // IDB executes requests in issue order. Use the last event to read every
  // result and, on commit, queue writes while this same transaction is active.
  const roster = meta.get(SETTINGS)
  roster.onsuccess = () => {
    try {
      const settings = roster.result as Settings | undefined
      if (!settings?.people?.length) throw new Error('Сначала завершите настройку профиля в дневнике.')
      const shared: SharedSettings = Object.fromEntries(
        sharedKeys.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]])
      )
      accept({
        settings,
        readings: readings.result,
        photos: photos.result,
        state: state.result ?? null,
        data: {
          schema: 1,
          settings: shared,
          deletedProfiles: deleted.result ?? [],
          people: settings.people.map(({ deviceUser: _button, ...person }) => person),
          measurements: readings.result.map((m) => withOwner(m, settings)),
          medicines: medicines.result,
          regimens: regimens.result,
          labs: labs.result,
          tombstones: graves.result,
          cgmSessions: sessions.result,
          cgmSamples: samples.result,
        },
      })
    } catch (error) {
      abort(error)
    }
  }
}

export async function captureAccount(): Promise<AccountCapture> {
  const local = await transaction<Local>(stores, 'readonly', readLocal)
  // Blobs are immutable, so the bulk of encoding can run outside the read lock.
  const data = { ...local.data, photos: await Promise.all(local.photos.map(encodePhoto)) }
  validateAccountData(data)
  return { data, state: local.state }
}

export function validateAccountTransition(previous: AccountData, next: AccountData, allowBlank = false) {
  const missing = () => {
    throw new Error('В обмене пропали записи без отметки об удалении. Дневник не заменён.')
  }
  const deleted = new Map(next.tombstones.map((row) => [row.id, row.kind]))
  for (const old of previous.tombstones) if (deleted.get(old.id) !== old.kind) missing()
  const groups: [Tombstone['kind'], { id: string }[], { id: string }[]][] = [
    ['measurement', previous.measurements, next.measurements],
    ['medicine', previous.medicines, next.medicines],
    ['regimen', previous.regimens, next.regimens],
    ['lab', previous.labs, next.labs],
  ]
  for (const [kind, before, after] of groups) {
    const ids = new Set(after.map((row) => row.id))
    for (const row of before) if (!ids.has(row.id) && deleted.get(row.id) !== kind) missing()
  }
  const removed = new Set(next.deletedProfiles)
  for (const old of previous.deletedProfiles) if (!removed.has(old)) missing()
  for (const old of Object.keys(previous.settings.mergedPeople ?? {})) {
    if (!Object.hasOwn(next.settings.mergedPeople ?? {}, old)) missing()
  }
  if (!(allowBlank && unused(previous))) {
    for (const { id } of previous.people) {
      if (!next.people.some((p) => p.id === id) && !removed.has(id) && !next.settings.mergedPeople?.[id])
        missing()
    }
  }
  const owners = new Map(previous.cgmSessions.map((row) => [row.sensor, row.person]))
  for (const s of next.cgmSessions) {
    const prior = owners.get(s.sensor)
    if (prior && redirectPerson(prior, next.settings.mergedPeople) !== s.person) {
      throw new Error('История датчика уже связана с другим человеком.')
    }
  }
}

function localSettings(current: Settings, data: AccountData): Settings {
  // Always derive device preferences from the latest transaction. A theme,
  // reminder or pairing edit made during HTTP should survive a successful CAS.
  const settings = { ...current }
  for (const key of sharedKeys) delete settings[key]
  Object.assign(settings, data.settings)
  if (settings.sections && current.trackGlucose !== settings.trackGlucose) {
    // A user can choose glucose alone during onboarding. Do not lose the
    // entire navigation bar when that section is disabled by another device.
    if (visibleSections(settings).length === 0) settings.sections = { ...settings.sections, overview: true }
    const { sections, startTab } = setTrackGlucose(settings, !!settings.trackGlucose)
    Object.assign(settings, { sections, startTab })
  }
  const buttons = new Map(current.people.map((p) => [p.id, p.deviceUser]))
  settings.people = data.people.map((person) => {
    const deviceUser = buttons.get(person.id)
    return deviceUser ? { ...person, deviceUser } : person
  })
  const active = redirectPerson(current.activePerson, settings.mergedPeople)
  settings.activePerson = settings.people.find((p) => p.id === active)?.id ?? settings.people[0].id
  // Absence means "all". Keep existing subscriptions when new people arrive,
  // including when the local placeholder is replaced during an initial join.
  if (
    current.reminderPeople ||
    ((current.remindersOn || current.measureRemindOn) && settings.people.some((p) => !buttons.has(p.id)))
  ) {
    settings.reminderPeople = reminderPeopleOf({ ...settings, reminderPeople: reminderPeopleOf(current) })
  }
  return settings
}

// Diff by the actual IDB keys, never by position in a serialized array.
function reconcile<T>(
  store: IDBObjectStore,
  current: T[],
  next: T[],
  key: (row: T) => string,
  storageKey: (row: T) => IDBValidKey = key,
  convert: (row: T) => unknown = (row) => row
) {
  const before = new Map(current.map((row) => [key(row), row]))
  const ids = new Set(next.map(key))
  for (const [id, row] of before) if (!ids.has(id)) store.delete(storageKey(row))
  for (const row of next) if (!sameSnapshot(before.get(key(row)), row)) store.put(convert(row))
}

function apply(tx: IDBTransaction, local: Local, current: AccountData, next: AccountData) {
  validateAccountTransition(current, next, !!local.state?.pendingJoin)
  const meta = tx.objectStore(META)
  const id = (row: { id: string }) => row.id
  reconcile(tx.objectStore('readings'), local.readings, next.measurements, id)
  reconcile(tx.objectStore('medicines'), current.medicines, next.medicines, id)
  reconcile(tx.objectStore('regimens'), current.regimens, next.regimens, id)
  reconcile(tx.objectStore('labs'), current.labs, next.labs, id)
  reconcile(tx.objectStore('tombstones'), current.tombstones, next.tombstones, id)
  reconcile(tx.objectStore('labPhotos'), current.photos, next.photos, id, id, decodePhoto)
  reconcile(tx.objectStore(CGM_SESSIONS), current.cgmSessions, next.cgmSessions, (s) => s.sensor)
  reconcile(
    tx.objectStore(CGM_SAMPLES),
    current.cgmSamples,
    next.cgmSamples,
    (s) => s.sensor + ':' + s.minute,
    (s) => [s.sensor, s.minute]
  )
  meta.put(localSettings(local.settings, next), SETTINGS)
  meta.put(next.deletedProfiles, DELETED)
}

function comparePhotos(
  tx: IDBTransaction,
  photos: LabPhoto[],
  accept: (rows: AccountPhoto[]) => void,
  abort: Abort
) {
  if (!photos.length) return accept([])
  // Blob.arrayBuffer() yields to another task. Keep exactly one cheap request
  // pending until bytes are available, and resume only in an IDB event. Neither
  // timestamps nor byte counts can detect a same-size photo replacement.
  let ready: AccountPhoto[] | undefined,
    failed = false
  const started = Date.now()
  Promise.all(photos.map(encodePhoto)).then(
    (rows) => {
      ready = rows
    },
    () => {
      failed = true
    }
  )
  function waitForBytes() {
    const request = tx.objectStore(META).getKey(SETTINGS)
    request.onsuccess = () => {
      try {
        if (ready) return accept(ready)
        if (failed || Date.now() - started > 15000) throw new Error('Не удалось проверить снимки анализов.')
        waitForBytes()
      } catch (error) {
        abort(error)
      }
    }
  }
  waitForBytes()
}

/** Compare both the actual diary and the link/revision. Another tab may have
 * changed either during HTTP. No writes are made when either comparison fails. */
export async function commitAccount(
  expected: AccountCapture,
  state: AccountState | null,
  data?: AccountData
): Promise<boolean> {
  if (data !== undefined) validateAccountData(data)
  return transaction(stores, 'readwrite', (tx, done, abort) => {
    readLocal(
      tx,
      (local) => {
        if (!sameSnapshot(local.state, expected.state)) return done(false)
        comparePhotos(
          tx,
          local.photos,
          (photos) => {
            const current = { ...local.data, photos }
            if (!sameSnapshot(current, expected.data)) return done(false)
            if (data !== undefined) apply(tx, local, current, data)
            saveState(tx.objectStore(META), expected.state, state)
            done(true)
          },
          abort
        )
      },
      abort
    )
  })
}

// Check current membership and consent against the same snapshot. A deleted
// profile must not continue sending through an old native queue.
export function liveAccount(device: string, person: string) {
  return transaction<AccountState['link'] | null>([META], 'readonly', (tx, done) => {
    const meta = tx.objectStore(META)
    const account = meta.get(ACCOUNT_STATE)
    const settings = meta.get(SETTINGS)
    settings.onsuccess = () => {
      const current = account.result as AccountState | undefined
      const roster = settings.result as Settings | undefined
      done(
        current?.link.device === device &&
          current.revision > 0 &&
          !current.pendingJoin &&
          !current.closing &&
          !current.pendingRevocation &&
          roster?.people.some((p) => p.id === person) &&
          current.base?.people.some((p) => p.id === person)
          ? current.link
          : null
      )
    }
  })
}
