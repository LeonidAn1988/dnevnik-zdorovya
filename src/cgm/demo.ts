import { startCgmMonitor, type CgmMonitorState } from './source-monitor'
import {
  advanceDemoRules, demoRules, respondDemoRules, type DemoRange, type DemoSide, type PreviewFrame,
  type PreviewTicket,
} from '../notifications/cgm-preview'

// Fictional timeline and magnitudes for the local walkthrough only. These are
// neither a source contract nor settings for the device or the real diary.
const MINUTE = 60_000
const WINDOW = 30 * MINUTE
const START = Date.UTC(2026, 0, 1, 10, 14)
const VALUES = [5.6, 5.7, 5.9, 6.1, 6.2, 6.3, 6.2, 6.0, 5.9, 5.8, 5.6, 5.5, 5.4, 5.5, 5.7, 5.8]

type Preference = 'gap' | 'recovery'
type Permission = 'allowed' | 'denied' | 'muted'
type Notice = Preference | 'test' | DemoSide

export type DemoKind =
  | 'started' | 'waiting' | 'warming' | 'sample' | 'lost' | 'opened' | 'recovered' | 'missed' | 'backfill' | 'revoked' | 'ended'
  | 'gap-on' | 'gap-off' | 'recovery-on' | 'recovery-off'
  | 'permission-allowed' | 'permission-denied' | 'permission-muted'
  | 'preview-gap' | 'preview-recovery' | 'preview-test' | 'blocked-denied' | 'blocked-muted'
  | 'range-on' | 'range-off' | `${'preview' | 'repeat' | 'ack' | 'pause'}-${DemoSide}`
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
  readonly status: ReturnType<typeof advanceDemoRules>['status']
  readonly thresholds: ReturnType<typeof demoRules>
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
  | { type: 'range'; range: DemoRange | null }
  | { type: 'simulate'; level: DemoSide | 'inside' }
  | { type: 'ack' | 'pause'; ticket: PreviewTicket }

function log(state: CgmDemo, event: SimpleKind | Suppression): CgmDemo {
  const id = state.sequence + 1
  const entry: DemoEvent = { id, at: state.now, ...(typeof event === 'string' ? { kind: event } : event) }
  return { ...state, sequence: id, events: [entry, ...state.events.slice(0, 99)] }
}

function clearNotice(state: CgmDemo): CgmDemo {
  const thresholds = state.thresholds?.ticket ? { ...state.thresholds, ticket: null } : state.thresholds
  return { ...state, notice: null, thresholds }
}

function preview(state: CgmDemo, kind: Notice, repeat = false): CgmDemo {
  const threshold = kind === 'lower' || kind === 'upper'
  const cleared = threshold ? { ...state, notice: null } : clearNotice(state)
  if ((kind === 'gap' || kind === 'recovery') && !state.preferences[kind]) {
    return log(cleared, { kind: 'skipped', signal: kind })
  }
  if (state.permission !== 'allowed') return log(cleared, { kind: `blocked-${state.permission}`, signal: kind })
  return log({ ...cleared, notice: kind }, threshold && repeat ? `repeat-${kind}` : `preview-${kind}`)
}

/** Gap transitions originate only in the same monitor as the portable replay tests. */
function advance(state: CgmDemo, now: number, frame?: PreviewFrame, kind?: SimpleKind): CgmDemo {
  const { monitor, status, gap: event, thresholds, decision } =
    advanceDemoRules(state, now, frame, state.permission === 'allowed')
  const readings = now === state.now ? state.readings : state.readings.filter(row => row.at >= now - WINDOW)
  const notice = state.thresholds?.ticket && !thresholds?.ticket ? null : state.notice
  let next: CgmDemo = { ...state, monitor, status, now, gap: monitor.open, readings, thresholds, notice }
  if (kind) next = log(next, kind)
  if (event && event.kind !== 'cancelled') next = log({ ...next, notice: null }, event.kind)
  // Keep the recovery in the journal when a single reading causes both events.
  if (decision) return preview(next, decision.side, decision.repeat)
  if (event?.kind === 'opened') return preview(next, 'gap')
  if (event?.kind === 'recovered') return preview(next, 'recovery')
  return next // A missed timer is history, never a current warning.
}

function reading(at: number, origin: 'live' | 'backfill') {
  return { at, origin, value: VALUES[((at - START) / MINUTE) % VALUES.length] }
}

function sample(state: CgmDemo, minutes = 1, simulated?: number): CgmDemo {
  const now = state.now + minutes * MINUTE
  const row = reading(now, 'live')
  const value = simulated ?? row.value
  const next = advance(state, now, {
    kind: 'sample', binding: state.monitor.source.binding, origin: 'live', measuredAt: now, receivedAt: now,
    unit: 'mmol/L', value, quality: 'valid', verified: true,
  }, 'sample')
  return { ...next, firstAt: state.firstAt ?? now, readings: [...next.readings, { ...row, value }] }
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
      const row = reading(at, 'backfill')
      next = advance(next, state.now, {
        kind: 'sample', binding: state.monitor.source.binding, origin: 'backfill', measuredAt: at, receivedAt: state.now,
        unit: 'mmol/L', value: row.value, quality: 'valid', verified: false,
      })
      readings.push(row)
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
    permission: previous?.permission ?? 'allowed', notice: null, thresholds: null,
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
    case 'dismiss': return state.notice ? log(clearNotice(state), 'dismissed') : state
    case 'test': return preview(state, 'test')
    case 'permission':
      if (state.permission === action.value) return state
      return log({ ...clearNotice(state), permission: action.value }, `permission-${action.value}`)
    case 'restart': return terminal ? sample(begin(state.person, state)) : state
    case 'wait': return terminal ? log(begin(state.person, state), 'waiting') : state
  }
  if (terminal) return state
  switch (action.type) {
    case 'range': {
      const previous = state.thresholds?.range
      if (previous?.lower === action.range?.lower && previous?.upper === action.range?.upper) return state
      const thresholds = action.range && demoRules(state.monitor, action.range, state.sequence + 1)
      if (action.range && !thresholds) return state
      const notice = state.thresholds?.ticket ? null : state.notice
      return log({ ...state, thresholds, notice }, thresholds ? 'range-on' : 'range-off')
    }
    case 'simulate': {
      if (!state.thresholds) return state
      const { lower, upper } = state.thresholds.range
      const tenths = action.level === 'lower' ? lower * 10 - 1 : action.level === 'upper'
        ? upper * 10 + 1 : Math.round((lower * 10 + upper * 10) / 2)
      return sample(state, 1, tenths / 10)
    }
    case 'ack':
    case 'pause': {
      if (state.notice !== action.ticket.side || state.permission !== 'allowed') return state
      const thresholds = respondDemoRules(state, state.now, action.ticket, action.type)
      if (!thresholds) return state
      return log({ ...state, thresholds, notice: null }, `${action.type}-${action.ticket.side}`)
    }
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
