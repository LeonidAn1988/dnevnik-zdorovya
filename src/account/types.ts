import type { Diary } from '../logic/merge'
import { DEFAULT_SETTINGS } from '../db/store'
import type { LabPhoto, Settings } from '../types'
import type { CgmHistory, CgmSample } from '../cgm/juggluco'
import type { AccountLink } from './transport'

export type SharedSettings = Partial<
  Pick<
    Settings,
    | 'supplyWarningDays'
    | 'expiryWarningDays'
    | 'mealTimers'
    | 'glucoseTimers'
    | 'notificationHistory'
    | 'mergedPeople'
    | 'targetSys'
    | 'targetDia'
    | 'glucoseFastingMax'
    | 'glucosePostMealMax'
    | 'glucoseLow'
    | 'trackGlucose'
    | 'intakeTimes'
    | 'intakeSlots'
    | 'measurePlan'
    | 'pharmacies'
  >
>

export type AccountPhoto = Omit<LabPhoto, 'blob'> & { mime: string; data: string }
export type AccountSeries = Pick<CgmHistory, 'sensor' | 'unit'> &
  Partial<Pick<CgmHistory, 'source' | 'format'>> & {
    person: string
    reference: string
  }
export type AccountSample = CgmSample & Required<Omit<AccountSeries, 'reference'>> & { importedAt: number }
export interface AccountData extends Diary {
  schema: 1
  deletedProfiles: string[]
  settings: SharedSettings
  photos: AccountPhoto[]
  cgmSessions: AccountSeries[]
  cgmSamples: AccountSample[]
}
export interface AccountState {
  link: AccountLink
  revision: number
  base: AccountData | null
  pendingJoin?: boolean
  closing?: boolean
  pendingRevocation?: boolean
  syncedAt?: number
}
export interface AccountCapture {
  data: AccountData
  state: AccountState | null
}
export type Resolution = 'local' | 'remote'
export type AccountConflict = { key: string; label: string; local: string; remote: string }

export function unused(data: AccountData) {
  const s = data.settings
  // Onboarding changes display choices, including trackGlucose. It does not
  // create a pressure schedule, edit dose slots or customize targets.
  const customized = (
    [
      'targetSys',
      'targetDia',
      'glucoseFastingMax',
      'glucosePostMealMax',
      'glucoseLow',
      'supplyWarningDays',
      'expiryWarningDays',
    ] as const
  ).some((key) => s[key] !== undefined && s[key] !== DEFAULT_SETTINGS[key])
  if (customized || s.measurePlan || s.intakeSlots?.length) return false
  if (
    s.intakeTimes &&
    (['morning', 'day', 'evening', 'night'] as const).some(
      (slot) => s.intakeTimes?.[slot] !== DEFAULT_SETTINGS.intakeTimes[slot]
    )
  )
    return false
  return (
    data.people.length === 1 &&
    data.people[0].name === 'Я' &&
    Object.entries(data.people[0]).every(([key, value]) => ['id', 'name'].includes(key) || value === undefined) &&
    !data.measurements.length &&
    !data.medicines.length &&
    !data.regimens.length &&
    !data.labs.length &&
    !data.photos.length &&
    !data.cgmSessions.length &&
    !data.cgmSamples.length &&
    !data.tombstones.length &&
    !data.deletedProfiles.length &&
    !s.mealTimers?.length &&
    !s.glucoseTimers?.length &&
    !s.notificationHistory?.length &&
    !s.pharmacies?.length &&
    !Object.keys(s.mergedPeople ?? {}).length
  )
}
