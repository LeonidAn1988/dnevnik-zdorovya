import { startCgmMonitor, stepCgmMonitor, type CgmMonitorState } from './source-monitor'
import type { CgmSourceEvent } from './source-state'

// Fictional timeline and magnitudes for the local walkthrough only. These are
// neither a source contract nor settings for the device or the real diary.
const MINUTE = 60_000
const WINDOW = 30 * MINUTE
const START = Date.UTC(2026, 0, 1, 10, 14)
const VALUES = [5.6, 5.7, 5.9, 6.1, 6.2, 6.3, 6.2, 6.0, 5.9, 5.8, 5.6, 5.5, 5.4, 5.5, 5.7, 5.8]

type Preference = 'gap' | 'recovery'
type Permission = 'allowed' | 'denied' | 'muted'
type Notice = Preference | 'test'

export type DemoKind =
  | 'started' | 'waiting' | 'warming' | 'sample' | 'lost' | 'opened' | 'recovered' | 'missed' | 'backfill' | 'revoked' | 'ended'
  | 'gap-on' | 'gap-off' | 'recovery-on' | 'recovery-off'
  | 'permission-allowed' | 'permission-denied' | 'permission-muted'
  | 'preview-gap' | 'preview-recovery' | 'preview-test' | 'blocked-denied' | 'blocked-muted'
  | 'dismissed' | 'skipped'

type Suppressed = 'blocked-denied' | 'blocked-muted' | 'skipped'
type SimpleKind = Exclude<DemoKind, Suppressed>
type Suppression = { readonly kind: Suppressed; readonly signal: Notice }
type DemoEvent = { readonly id: number; readonly at: number } &
  ({ readonly kind: SimpleKind; readonly signal?: never } | Suppression)

export interface CgmDemo {
  readonly person: string
  readonly now: number
  readonly monitor: CgmMonitorState
  readonly firstAt: number | null
  readonly status: ReturnType<typeof stepCgmMonitor>['status']
  readonly readings: readonly { readonly at: number; readonly value: number; readonly origin: 'live' | 'backfill' }[]
  readonly gap: boolean
  readonly preferences: Readonly<Record<Preference, boolean>>
  readonly permission: Permission
  readonly notice: Notice | null
  readonly events: readonly DemoEvent[]
  readonly sequence: number
}

export type CgmDemoAction =
  | { type: 'next' | 'lose' | 'silent' | 'restore' | 'backfill' | 'miss' | 'revoke' | 'end' | 'wait' | 'warm'
      | 'restart' | 'test' | 'dismiss' | 'clear' | 'reset' }
  | { type: 'preference'; key: Preference; value: boolean }
  | { type: 'permission'; value: Permission }

function log(state: CgmDemo, event: SimpleKind | Suppression): CgmDemo {
  const id = state.sequence + 1
  const entry: DemoEvent = { id, at: state.now, ...(typeof event === 'string' ? { kind: event } : event) }
  return { ...state, sequence: id, events: [entry, ...state.events.slice(0, 99)] }
}

function preview(state: CgmDemo, kind: Notice): CgmDemo {
  const cleared = { ...state, notice: null }
  if (kind !== 'test' && !state.preferences[kind]) return log(cleared, { kind: 'skipped', signal: kind })
  if (state.permission !== 'allowed') return log(cleared, { kind: `blocked-${state.permission}`, signal: kind })
  return log({ ...state, notice: kind }, `preview-${kind}`)
}

/** Gap transitions originate only in the same monitor as the portable replay tests. */
function advance(state: CgmDemo, now: number, frame?: CgmSourceEvent, kind?: SimpleKind): CgmDemo {
  const { state: monitor, status, event } = stepCgmMonitor(state.monitor, now, frame)
  const readings = now === state.now ? state.readings : state.readings.filter(row => row.at >= now - WINDOW)
  let next = { ...state, monitor, status, now, gap: monitor.open, readings }
  if (kind) next = log(next, kind)
  if (!event || event.kind === 'cancelled') return next
  next = log({ ...next, notice: null }, event.kind)
  if (event.kind === 'opened') return preview(next, 'gap')
  if (event.kind === 'recovered') return preview(next, 'recovery')
  return next // A missed timer is history, never a current warning.
}

function reading(at: number, origin: 'live' | 'backfill') {
  return { at, origin, value: VALUES[((at - START) / MINUTE) % VALUES.length] }
}

function sample(state: CgmDemo, minutes = 1): CgmDemo {
  const now = state.now + minutes * MINUTE
  const next = advance(state, now, {
    kind: 'sample', binding: state.monitor.source.binding, origin: 'live', measuredAt: now, receivedAt: now,
  }, 'sample')
  return { ...next, firstAt: state.firstAt ?? now, readings: [...next.readings, reading(now, 'live')] }
}

export function demoWindowStart(state: CgmDemo): number | null {
  return state.firstAt === null ? null : Math.max(state.firstAt, state.now - WINDOW)
}

function backfill(state: CgmDemo): CgmDemo {
  const from = demoWindowStart(state)
  if (from === null) return state
  const readings = []
  let next = state
  let index = 0
  for (let at = from; at <= state.now; at += MINUTE) {
    if (state.readings[index]?.at === at) {
      readings.push(state.readings[index++])
    } else {
      next = advance(next, state.now, {
        kind: 'sample', binding: state.monitor.source.binding, origin: 'backfill', measuredAt: at, receivedAt: state.now,
      })
      readings.push(reading(at, 'backfill'))
    }
  }
  return next === state ? state : log({ ...next, readings }, 'backfill')
}

function begin(person: string, previous?: CgmDemo): CgmDemo {
  const now = previous?.now ?? START
  const generation = (previous?.monitor.source.binding.generation ?? 0) + 1
  const binding = { person, source: 'demo', session: `demo-${generation}`, generation }
  return log({
    person, now, monitor: startCgmMonitor(previous?.monitor ?? null, binding, now, 5 * MINUTE),
    status: 'waiting', firstAt: null, readings: [], gap: false, preferences: { gap: false, recovery: false },
    permission: previous?.permission ?? 'allowed', notice: null,
    events: previous?.events ?? [], sequence: previous?.sequence ?? 0,
  }, 'started')
}

/** No external I/O. The component owns this entire disposable session. */
export function createCgmDemo(person: string): CgmDemo {
  let state = begin(person)
  for (let i = 0; i < 6; i++) state = sample(state)
  state = stepCgmDemo(state, { type: 'lose' })
  state = stepCgmDemo(state, { type: 'restore' })
  for (let i = 0; i < 3; i++) state = sample(state)
  return state
}

export function stepCgmDemo(state: CgmDemo, action: CgmDemoAction): CgmDemo {
  if (state.person !== state.monitor.source.binding.person) return createCgmDemo(state.person)
  const terminal = state.status === 'ended' || state.status === 'access-revoked'
  switch (action.type) {
    case 'reset': return createCgmDemo(state.person)
    case 'clear': return { ...state, events: [] }
    case 'dismiss': return state.notice ? log({ ...state, notice: null }, 'dismissed') : state
    case 'test': return preview(state, 'test')
    case 'permission':
      if (state.permission === action.value) return state
      return log({ ...state, permission: action.value, notice: null }, `permission-${action.value}`)
    case 'restart': return terminal ? sample(begin(state.person, state)) : state
    case 'wait': return terminal ? log(begin(state.person, state), 'waiting') : state
  }
  if (terminal) return state
  switch (action.type) {
    case 'warm': {
      if (state.status !== 'waiting') return state
      const at = state.now + MINUTE
      return advance({ ...state, notice: null }, at, {
        kind: 'signal', signal: 'warming', binding: state.monitor.source.binding, receivedAt: at,
      }, 'warming')
    }
    // No disconnect signal from the source. The monitor only sees an expired sample.
    case 'silent': return state.status === 'live' ? advance(state, state.now + 6 * MINUTE) : state
    case 'preference': {
      const { key, value } = action
      if (state.preferences[key] === value) return state
      const preferences = { ...state.preferences, [key]: value }
      const notice = !value && state.notice === key ? null : state.notice
      return log({ ...state, preferences, notice }, `${key}-${value ? 'on' : 'off'}`)
    }
    case 'next': return sample(state)
    case 'restore': return state.gap ? sample(state) : state
    case 'backfill': return backfill(state)
    case 'miss': return state.status === 'live' ? sample(state, 7) : state
    case 'lose':
    case 'revoke':
    case 'end': {
      if (action.type === 'lose' && state.status !== 'live') return state
      const at = state.now + MINUTE
      const lost = action.type === 'lose'
      const next = advance({ ...state, notice: null }, at, {
        kind: 'signal', binding: state.monitor.source.binding, receivedAt: at,
        signal: lost ? 'connection-lost' : action.type === 'revoke' ? 'access-revoked' : 'ended',
      }, lost ? 'lost' : action.type === 'revoke' ? 'revoked' : 'ended')
      if (lost) return advance(next, at + 5 * MINUTE)
      return { ...next, preferences: { gap: false, recovery: false } }
    }
  }
}
