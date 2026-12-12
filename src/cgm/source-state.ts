/** Technical state for one selected CGM source. The transport must already have validated its input. */
export interface CgmSourceBinding {
  readonly person: string
  readonly session: string
  readonly generation: number
  readonly source: string
}

const SOURCE_SIGNALS = ['waiting', 'warming', 'connection-lost', 'ended', 'access-revoked'] as const
type SourceSignal = typeof SOURCE_SIGNALS[number]

export type CgmSourceStatus = SourceSignal | 'live' | 'stale'

interface LiveObservation {
  readonly measuredAt: number
  readonly receivedAt: number
}

export interface CgmSourceState {
  readonly binding: CgmSourceBinding
  readonly startedAt: number
  readonly signal: SourceSignal | 'receiving'
  readonly activityAt: number
  readonly lastLive: LiveObservation | null
  readonly backfill: boolean
  readonly backfillAt: number
}

export type CgmSourceEvent = {
  readonly binding: CgmSourceBinding
  readonly receivedAt: number
} & (
  | { readonly kind: 'sample'; readonly origin: 'live' | 'backfill' | 'import' | 'replay'; readonly measuredAt: number }
  | { readonly kind: 'signal'; readonly signal: SourceSignal }
  | { readonly kind: 'backfill'; readonly active: boolean }
)

function isTimestamp(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function sameCgmSource(left: CgmSourceBinding, right: CgmSourceBinding): boolean {
  return left.person === right.person && left.session === right.session &&
    left.generation === right.generation && left.source === right.source
}

/** Rebinding always has a new generation, including reconnecting with the same IDs. */
export function startCgmSource(
  current: CgmSourceState | null,
  binding: CgmSourceBinding,
  startedAt: number,
): CgmSourceState {
  if (!binding.person.trim() || !binding.session.trim() || !binding.source.trim() ||
      !Number.isSafeInteger(binding.generation) || binding.generation < 0 || !isTimestamp(startedAt)) {
    throw new RangeError('Invalid CGM source binding')
  }
  if (current && binding.generation <= current.binding.generation) return current
  return {
    binding: { ...binding }, startedAt, signal: 'waiting', activityAt: startedAt,
    lastLive: null, backfill: false, backfillAt: startedAt,
  }
}

/** receivedAt is set by the local adapter when receiving the event. All times are Unix milliseconds. */
export function applyCgmSourceEvent(
  state: CgmSourceState,
  event: CgmSourceEvent,
  now: number,
): CgmSourceState {
  if (!sameCgmSource(state.binding, event.binding) || !isTimestamp(now) ||
      !isTimestamp(event.receivedAt) || state.signal === 'access-revoked') return state
  // Verified terminal events are bound to a generation. A wall clock change
  // must not resurrect a session by discarding its end or access revocation.
  const revoked = event.kind === 'signal' && event.signal === 'access-revoked'
  const terminal = revoked || (event.kind === 'signal' && event.signal === 'ended')
  if (!terminal && (event.receivedAt < state.startedAt || event.receivedAt > now)) return state

  if (event.kind === 'signal') {
    if (!SOURCE_SIGNALS.includes(event.signal) ||
        (state.signal === 'ended' && !revoked) ||
        (!terminal && (event.receivedAt < state.activityAt ||
          (state.lastLive && event.receivedAt === state.activityAt)))) return state
    return {
      ...state, signal: event.signal, activityAt: Math.max(state.activityAt, event.receivedAt),
      backfill: terminal ? false : state.backfill,
    }
  }
  if (state.signal === 'ended') return state

  if (event.kind === 'backfill') {
    return typeof event.active === 'boolean' && event.receivedAt > state.backfillAt
      ? { ...state, backfill: event.active, backfillAt: event.receivedAt }
      : state
  }
  if (event.kind !== 'sample' || event.origin !== 'live' ||
      !isTimestamp(event.measuredAt) || event.measuredAt > event.receivedAt ||
      event.receivedAt < state.activityAt ||
      (state.signal !== 'receiving' && event.measuredAt <= state.activityAt) ||
      (state.lastLive && event.measuredAt <= state.lastLive.measuredAt)) return state

  return {
    ...state, signal: 'receiving', activityAt: event.receivedAt,
    lastLive: { measuredAt: event.measuredAt, receivedAt: event.receivedAt },
  }
}

/** The freshness limit is defined by the confirmed source contract. Age is measured from the sample time. */
export function cgmSourceStatus(state: CgmSourceState, now: number, freshForMs: number): CgmSourceStatus {
  if (!isTimestamp(now) || !Number.isSafeInteger(freshForMs) || freshForMs <= 0) {
    throw new RangeError('Invalid CGM status clock')
  }
  if (state.signal !== 'receiving') return state.signal
  const last = state.lastLive
  return last && now >= last.receivedAt && now - last.measuredAt <= freshForMs ? 'live' : 'stale'
}
