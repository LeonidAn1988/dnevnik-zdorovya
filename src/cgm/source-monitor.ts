import {
  applyCgmSourceEvent, cgmSourceStatus, startCgmSource,
  type CgmSourceBinding, type CgmSourceEvent, type CgmSourceState, type CgmSourceStatus,
} from './source-state'

/** Private checkpoint for one source. Save atomically with the resulting journal entry. */
export interface CgmMonitorState {
  readonly source: CgmSourceState
  readonly freshForMs: number
  readonly checkedAt: number
  readonly invalidThrough: number
  readonly lastFreshAt: number | null
  readonly open: boolean
}

/** A local technical journal entry, without a profile, source ID or reading. */
export interface CgmGapEvent {
  readonly kind: 'opened' | 'recovered' | 'missed' | 'cancelled'
  readonly generation: number
  readonly since: number
  readonly observedAt: number
}

interface MonitorStep {
  readonly state: CgmMonitorState
  readonly status: CgmSourceStatus | 'clock-rollback'
  readonly event: CgmGapEvent | null
}

/** The freshness limit is an input of the binding, never inferred from imported data. */
export function startCgmMonitor(
  current: CgmMonitorState | null,
  binding: CgmSourceBinding,
  startedAt: number,
  freshForMs: number,
): CgmMonitorState {
  const source = startCgmSource(current?.source ?? null, binding, startedAt)
  if (current && source === current.source) return current
  cgmSourceStatus(source, startedAt, freshForMs) // Validate the contract before arming.
  return { source, freshForMs, checkedAt: startedAt, invalidThrough: startedAt, lastFreshAt: null, open: false }
}

/**
 * Call on a timer/resume (no frame) or when ingesting a frame. A gap means
 * no fresh validated data available to this monitor, regardless of the cause.
 * Only "opened" describes a new ongoing gap. A missed timer followed by fresh
 * data produces a single historical entry instead of an obsolete warning.
 */
export function stepCgmMonitor(
  previous: CgmMonitorState,
  now: number,
  frame?: CgmSourceEvent,
): MonitorStep {
  const { freshForMs, checkedAt, lastFreshAt, open } = previous
  const source = frame ? applyCgmSourceEvent(previous.source, frame, now) : previous.source
  const status = cgmSourceStatus(source, now, freshForMs)
  const terminal = status === 'ended' || status === 'access-revoked'
  // After rollback, even catching up to the old wall clock cannot make an
  // earlier sample fresh again. A new measurement must cross that fence.
  if (now < checkedAt && !terminal) {
    return { state: { ...previous, invalidThrough: checkedAt }, status: 'clock-rollback', event: null }
  }
  if (status === 'live' && source.lastLive && source.lastLive.measuredAt <= previous.invalidThrough) {
    return { state: { ...previous, checkedAt: now }, status: 'clock-rollback', event: null }
  }

  const state = { ...previous, source, checkedAt: Math.max(checkedAt, now) }
  const paused = terminal || status === 'waiting' || status === 'warming'
  const fresh = status === 'live' && source.lastLive !== previous.source.lastLive ? source.lastLive : null
  const next = paused ? null : fresh?.measuredAt ?? lastFreshAt
  let event: CgmGapEvent | null = null
  if (lastFreshAt !== null && (open || now - lastFreshAt > freshForMs)) {
    let kind: CgmGapEvent['kind'] | null = null
    if (paused) kind = open ? 'cancelled' : null
    else if (fresh) kind = open ? 'recovered' : 'missed'
    // History and rejected callbacks must not trigger a new incident. The
    // next timer tick still checks the original deadline.
    else if (!open && (!frame || (source !== previous.source && frame.kind !== 'backfill'))) kind = 'opened'
    if (kind) event = {
      kind, generation: source.binding.generation,
      since: lastFreshAt + freshForMs + 1, observedAt: state.checkedAt,
    }
  }
  return {
    state: { ...state, lastFreshAt: next, open: !paused && !fresh && (open || event?.kind === 'opened') },
    status, event,
  }
}
