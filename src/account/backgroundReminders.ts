import { DEFAULT_SETTINGS } from '../db/store'
import { addDays, startOfDay } from '../logic/days'
import { distinctName, MAX_PEOPLE } from '../logic/people'
import { dosings } from '../logic/regimen'
import { reminderPeopleOf } from '../logic/reminderAudience'
import { buildReminders } from '../logic/reminders'
import { ACCOUNT_STATE, openDb } from '../platform/web/storage'
import type { Settings } from '../types'
import type { AccountData, AccountState } from './types'

// Only the dose range belongs to this job. Other reminder types remain in
// Android and count towards the alarm budget there. Device-local subscriptions,
// button labels and sounds never come from the peer's copy.
export function backgroundDoses(
  data: Pick<AccountData, 'medicines' | 'regimens'>,
  settings: Settings,
  now: number
) {
  const people = settings.people
  const audience = new Set(reminderPeopleOf(settings))
  const owners = people
    .slice(0, MAX_PEOPLE)
    .filter((p) => audience.has(p.id))
    .map((p) => p.id)
  const items = settings.remindersOn
    ? dosings(data.medicines, data.regimens).filter((m) => owners.includes(m.person))
    : []
  const options = {
    repeat: settings.remindersRepeat,
    personOf: (m: (typeof items)[number]) => (people.length > 1 ? m.person : null),
    personName: (id: string) =>
      people.length > 1
        ? distinctName(
            people,
            people.find((p) => p.id === id)
          )
        : null,
  }
  const wanted = buildReminders(items, now, options)
  // Already delivered and snoozed doses have no entry in the future queue.
  // Include yesterday for 23:59 slots repeated or deferred past midnight.
  const alive = new Set<string>()
  const today = startOfDay(now)
  for (const day of [addDays(new Date(today), -1).getTime(), today]) {
    const slots = buildReminders(
      items.filter((m) => m.stoppedAt === undefined || m.stoppedAt > now),
      day - 1,
      { ...options, repeat: false, horizonDays: 2 }
    )
    for (const r of slots) if (r.day === day && r.at <= now && r.doseKey) alive.add(r.doseKey)
  }
  return { version: 1, at: now, today, repeat: settings.remindersRepeat, sound: settings.reminderSound, wanted, alive: [...alive] }
}

export async function prepareBackgroundReminders(state: AccountState, _changed: boolean) {
  // Always supply the latest plan. Native code compares against actually
  // installed alarms. A kill between the IDB commit and applying a plan heals
  // on the next successful exchange, even when the revision did not change.
  // The latest settings, medicines and regimens must share a read snapshot.
  // A local edit may have landed during an otherwise unchanged exchange.
  const db = await openDb()
  const tx = db.transaction(['meta', 'medicines', 'regimens'], 'readonly')
  const link = tx.objectStore('meta').get(ACCOUNT_STATE)
  const stored = tx.objectStore('meta').get('settings')
  const medicines = tx.objectStore('medicines').getAll()
  const regimens = tx.objectStore('regimens').getAll()
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Не удалось прочитать напоминания'))
  })
  const saved: Partial<Settings> | undefined = stored.result
  const current: AccountState | undefined = link.result
  if (
    !current ||
    current.link.device !== state.link.device ||
    current.revision !== state.revision ||
    current.pendingJoin ||
    current.closing ||
    current.pendingRevocation ||
    !saved?.people?.length
  ) {
    throw new Error('Настройки обмена изменились')
  }
  const plan = backgroundDoses(
    { medicines: medicines.result, regimens: regimens.result },
    { ...DEFAULT_SETTINGS, ...saved },
    Date.now()
  )
  Object.assign(globalThis, { diaryReminders: plan })
}
