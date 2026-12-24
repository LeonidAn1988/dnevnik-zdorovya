import { unused } from './types'
import type { AccountCapture, AccountConflict, AccountData, AccountState, Resolution } from './types'
import { mergeAccount } from './merge'
import { readAccount, writeAccount } from './transport'
import {
  storedAccount,
  captureAccount,
  commitAccount,
  validateAccountData,
  validateAccountTransition,
} from '../platform/web/account'

// Order in a keyed store is not an edit. Preserve roster order and nested lists
// (dosing stages, slots, etc.), where order carries meaning.
export function encodeAccount(data: AccountData): string {
  const ordered = <T>(list: T[], key: (row: T) => string) =>
    [...list].sort((a, b) => {
      const x = key(a),
        y = key(b)
      return x === y ? 0 : x < y ? -1 : 1
    })
  const id = (v: { id: string }) => v.id
  return JSON.stringify(
    {
      ...data,
      measurements: ordered(data.measurements, id),
      medicines: ordered(data.medicines, id),
      regimens: ordered(data.regimens, id),
      labs: ordered(data.labs, id),
      photos: ordered(data.photos, id),
      tombstones: ordered(data.tombstones, id),
      cgmSessions: ordered(data.cgmSessions, (row) => row.sensor),
      cgmSamples: ordered(data.cgmSamples, (row) => row.sensor + ':' + row.minute),
      deletedProfiles: [...data.deletedProfiles].sort(),
    },
    (_key, value) => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, value[key]])
      )
    }
  )
}

function counts(data: AccountData) {
  return {
    people: data.people.map((p) => p.name),
    readings: data.measurements.length,
    boxes: data.medicines.length,
    courses: data.regimens.length,
    labs: data.labs.length,
    photos: data.photos.length,
    samples: data.cgmSamples.length,
  }
}

export type Review = {
  joining: boolean
  blank: boolean
  accountBlank: boolean
  here: ReturnType<typeof counts>
  there: ReturnType<typeof counts>
  conflicts: AccountConflict[]
}
export type Decision = { review: Review; choices: Record<string, Resolution> }
export type Pending = { review: Review; local: string; device: string; revision: number; baseRevision: number }
type Reply = Awaited<ReturnType<typeof readAccount>>
type Result =
  | { kind: 'retry' }
  | { kind: 'review'; pending: Pending }
  | { kind: 'done'; state: AccountState; changed: boolean; peer: boolean; text: string }

export class DataProblem extends Error {}

function decode(text: string): AccountData {
  try {
    const data: unknown = JSON.parse(text)
    validateAccountData(data)
    if (data.schema !== 1) throw new Error()
    return data
  } catch {
    throw new DataProblem('Полученные данные не прошли проверку. Обновите приложение на обоих устройствах.')
  }
}

export function sameLink(a: AccountState | null, b: AccountState | null) {
  return (
    a?.link.id === b?.link.id &&
    a?.link.device === b?.link.device &&
    a?.revision === b?.revision &&
    !!a?.closing === !!b?.closing &&
    !!a?.pendingRevocation === !!b?.pendingRevocation &&
    !!a?.pendingJoin === !!b?.pendingJoin
  )
}

// Snapshot the local side only once a change has been signalled. Never hold
// an IDB transaction across a network request. Both commits compare revisions.
export async function exchange(
  state: AccountState,
  signal: AbortSignal,
  hint?: Reply,
  pending?: Pending,
  decision?: Decision
): Promise<Result> {
  const local: AccountCapture = await captureAccount()
  if (!sameLink(local.state, state)) return { kind: 'retry' }
  const baseText = state.base && encodeAccount(state.base)
  const reply = hint ?? (await readAccount(state.link, state.revision, false, signal, baseText ?? undefined))
  if (signal.aborted) return { kind: 'retry' }
  if (reply.revision < state.revision || (reply.revision > state.revision && !reply.data)) {
    throw new DataProblem('Версия на сервере не совпадает с дневником. Запись приостановлена.')
  }
  const remote = reply.data ? decode(reply.data) : state.base
  if (!remote && (state.pendingJoin || !state.link.owner || reply.revision !== 0)) {
    throw new DataProblem('Не удалось получить первую копию дневника. Повторите обмен на основном устройстве.')
  }
  const localText = encodeAccount(local.data)
  const remoteText = remote && (reply.data ? encodeAccount(remote) : baseText)
  let data = local.data
  if (remote && (state.pendingJoin || remoteText !== localText)) {
    const validDecision =
      decision &&
      pending &&
      decision.review === pending.review &&
      state.link.device === pending.device &&
      localText === pending.local &&
      pending.revision === reply.revision &&
      pending.baseRevision === state.revision
    const blank = !!state.pendingJoin && unused(local.data)
    const accountBlank = !!state.pendingJoin && !blank && unused(remote)
    let result
    try {
      if (blank) result = { data: remote, conflicts: [] }
      else if (accountBlank) {
        // An empty computer can be the account owner. Retire only its unused
        // placeholder, never a similarly named profile with existing data.
        const placeholder = remote.people[0].id
        const dropped = local.data.people.some((p) => p.id === placeholder) ? [] : [placeholder]
        const deletedProfiles = [...new Set([...local.data.deletedProfiles, ...dropped])]
        result = { data: { ...local.data, deletedProfiles }, conflicts: [] }
      } else result = mergeAccount(state.base, local.data, remote, validDecision ? decision.choices : {})
    } catch (error) {
      if (error instanceof Error && error.constructor === Error) throw new DataProblem(error.message)
      throw error
    }
    if ((state.pendingJoin && !validDecision) || result.conflicts.length) {
      if (
        !decision &&
        pending &&
        pending.device === state.link.device &&
        pending.local === localText &&
        pending.revision === reply.revision &&
        pending.baseRevision === state.revision
      )
        return { kind: 'review', pending }
      return {
        kind: 'review',
        pending: {
          local: localText,
          device: state.link.device,
          revision: reply.revision,
          baseRevision: state.revision,
          review: {
            joining: !!state.pendingJoin,
            blank,
            accountBlank,
            here: counts(local.data),
            there: counts(remote),
            conflicts: result.conflicts,
          },
        },
      }
    }
    data = result.data
  }

  validateAccountData(data)
  if (state.base) validateAccountTransition(state.base, data)
  validateAccountTransition(local.data, data, !!state.pendingJoin && unused(local.data))
  const text = data === local.data ? localText : data === remote ? remoteText! : encodeAccount(data)
  let revision = reply.revision
  if (text !== remoteText) {
    // A user decision must still match both sides before it can affect the peer.
    if (decision || state.pendingJoin) {
      const current = await captureAccount()
      if (!sameLink(current.state, state) || encodeAccount(current.data) !== localText) return { kind: 'retry' }
    } else if (!sameLink(await storedAccount(), state)) return { kind: 'retry' }
    if (signal.aborted) return { kind: 'retry' }
    revision = await writeAccount(state.link, revision, text, signal)
  }

  const next = { link: state.link, revision, base: data, syncedAt: Date.now() }
  const changed = text !== localText
  if (signal.aborted) return { kind: 'retry' }
  if (revision !== state.revision || changed || state.pendingJoin) {
    if (!(await commitAccount(local, next, changed ? data : undefined))) return { kind: 'retry' }
  }
  return { kind: 'done', state: next, text, changed, peer: !!reply.peer }
}
