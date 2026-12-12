import { stepCgmMonitor, type CgmMonitorState } from './source-monitor'
import type { CgmSourceBinding, CgmSourceEvent } from './source-state'
import type { CgmHistory } from './juggluco'

/**
 * Isolated simulation of ONE rule. No delivery, clinical defaults or settings.
 * The caller owns validation of the source and policy. Approval and quality are
 * local assertions and must never be copied from an external payload.
 */
export interface CgmThresholdRule {
  readonly enabled: boolean
  readonly approved: boolean
  readonly binding: CgmSourceBinding
  /** Unique per rule and activation within this binding. */
  readonly revision: number
  readonly unit: CgmHistory['unit']
  readonly comparison: 'lt' | 'lte' | 'gt' | 'gte'
  readonly trigger: number
  /** Inclusive reset point on the opposite side of the hysteresis band. */
  readonly reset: number
  readonly priority: 'normal' | 'urgent'
  readonly first: 'evaluate' | 'require-reset'
  readonly afterPause: 'evaluate' | 'require-reset'
  readonly repeat: null | {
    readonly afterMs: number
    readonly priority: 'normal' | 'urgent'
    /** Null suppresses repeats until a fresh reset. */
    readonly acknowledgedForMs: number | null
  }
  readonly pauseForMs: number
}

type Frame = Exclude<CgmSourceEvent, { kind: 'sample' }> | (Extract<CgmSourceEvent, { kind: 'sample' }> & {
  readonly unit: CgmHistory['unit']
  readonly value: number
  readonly verified: boolean
  readonly quality: 'valid' | 'invalid'
})

type Command = {
  readonly binding: CgmSourceBinding
  readonly revision: number
  readonly issuedAt: number
} & ({ readonly kind: 'ack'; readonly episodeAt: number; readonly emittedAt: number } |
     { readonly kind: 'pause' | 'disable' })

interface Episode {
  readonly episodeAt: number
  readonly lastEmittedAt: number
  readonly acknowledgedAt: number | null
}

export interface CgmThresholdState {
  readonly monitor: CgmMonitorState
  readonly rule: CgmThresholdRule | null
  readonly enabledAt: number
  readonly pausedUntil: number | null
  readonly armed: boolean
  readonly episode: Episode | null
}

interface ThresholdEvent {
  readonly kind: 'opened' | 'repeat'
  readonly generation: number
  readonly revision: number
  readonly episodeAt: number
  readonly measuredAt: number
  readonly observedAt: number
  readonly priority: CgmThresholdRule['priority']
}

function matches(a: CgmSourceBinding, b: CgmSourceBinding): boolean {
  return !!a && a.person === b.person && a.session === b.session &&
    a.generation === b.generation && a.source === b.source
}

function positiveMs(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function validRule(rule: CgmThresholdRule, monitor: CgmMonitorState): boolean {
  const { signal, binding } = monitor.source
  const { trigger, reset, comparison, first, afterPause, repeat } = rule
  return rule.enabled === true && rule.approved === true && matches(rule.binding, binding) &&
    signal !== 'ended' && signal !== 'access-revoked' &&
    Number.isSafeInteger(rule.revision) && rule.revision > 0 &&
    (rule.unit === 'mg/dL' || rule.unit === 'mmol/L') &&
    Number.isFinite(trigger) && trigger > 0 && Number.isFinite(reset) && reset > 0 &&
    (((comparison === 'gt' || comparison === 'gte') && reset < trigger) ||
      ((comparison === 'lt' || comparison === 'lte') && reset > trigger)) &&
    (rule.priority === 'normal' || rule.priority === 'urgent') &&
    (first === 'evaluate' || first === 'require-reset') &&
    (afterPause === 'evaluate' || afterPause === 'require-reset') &&
    (repeat === null || (!!repeat && positiveMs(repeat.afterMs) &&
      (repeat.priority === 'normal' || repeat.priority === 'urgent') &&
      (repeat.acknowledgedForMs === null || positiveMs(repeat.acknowledgedForMs)))) &&
    positiveMs(rule.pauseForMs)
}

/** Activate at monitor.checkedAt. Resume with the saved state, including the monitor. */
export function startCgmThreshold(
  monitor: CgmMonitorState,
  candidate?: CgmThresholdRule | null,
): CgmThresholdState {
  const rule = candidate && validRule(candidate, monitor)
    ? { ...candidate, binding: { ...candidate.binding }, repeat: candidate.repeat && { ...candidate.repeat } } : null
  return {
    monitor, rule, enabledAt: monitor.checkedAt, pausedUntil: null,
    armed: rule?.first === 'evaluate', episode: null,
  }
}

function acceptedFrame(input: Frame, rule: CgmThresholdRule | null): CgmSourceEvent {
  if (input.kind !== 'sample' || input.origin !== 'live') return input
  if (input.verified === true && input.quality === 'valid' && Number.isFinite(input.value) && input.value > 0 &&
      (input.unit === 'mg/dL' || input.unit === 'mmol/L') && (!rule || input.unit === rule.unit)) return input
  // Use the monitor's ignored-frame path. A rejected frame isn't a timer tick.
  return { ...input, origin: 'replay' }
}

function crossed(rule: CgmThresholdRule, value: number): boolean {
  switch (rule.comparison) {
    case 'lt': return value < rule.trigger
    case 'lte': return value <= rule.trigger
    case 'gt': return value > rule.trigger
    case 'gte': return value >= rule.trigger
  }
}

/** No timer can emit a threshold event. Only an accepted new live sample can. */
export function stepCgmThreshold(previous: CgmThresholdState, now: number, input?: Frame | Command) {
  const { rule, episode } = previous
  const command = input && 'issuedAt' in input
  // An action isn't a timer. In particular a prompt left from another profile
  // must not open an incident or advance the current profile's checkpoint.
  if (command && (!rule || !matches(input.binding, previous.monitor.source.binding) ||
      !matches(input.binding, rule.binding) || input.revision !== rule.revision)) {
    const { status } = stepCgmMonitor(previous.monitor, now)
    return { state: previous, status, gap: null, event: null }
  }
  const frame: CgmSourceEvent | undefined = command
    ? { kind: 'sample', binding: input.binding, receivedAt: now, origin: 'replay', measuredAt: now }
    : input && acceptedFrame(input, rule)
  const { state: monitor, status, event: gap } = stepCgmMonitor(previous.monitor, now, frame)
  const state = { ...previous, monitor }
  const result = (next: CgmThresholdState, event: ThresholdEvent | null = null) =>
    ({ state: next, status, gap, event })

  if (!rule || !validRule(rule, monitor)) return result(startCgmThreshold(monitor))
  if (command) {
    if (input.kind === 'disable') return result(startCgmThreshold(monitor))
    if (input.issuedAt !== now || status !== 'live') return result(state)
    if (input.kind === 'ack' && episode && input.episodeAt === episode.episodeAt &&
        input.emittedAt === episode.lastEmittedAt) {
      if (episode.acknowledgedAt !== null) return result(state)
      return result({ ...state, episode: { ...episode, acknowledgedAt: now } })
    }
    if (input.kind === 'pause') {
      const pausedUntil = now + rule.pauseForMs
      if (!positiveMs(pausedUntil)) return result(startCgmThreshold(monitor))
      return result({ ...state, pausedUntil, armed: state.armed && rule.afterPause === 'evaluate' })
    }
    return result(state)
  }

  if (input?.kind !== 'sample' || status !== 'live' || monitor.lastFreshAt === previous.monitor.lastFreshAt ||
      monitor.lastFreshAt !== input.measuredAt || input.measuredAt <= state.enabledAt) return result(state)
  if (episode && input.measuredAt <= episode.lastEmittedAt) return result(state)

  // Acknowledgement persists across disconnects, pauses and restarts.
  // Backlogged samples measured during a pause cannot emit.
  const paused = state.pausedUntil !== null && input.measuredAt < state.pausedUntil
  const reset = rule.reset > rule.trigger ? input.value >= rule.reset : input.value <= rule.reset
  if (reset) {
    return result({ ...state, episode: null, armed: !paused || rule.afterPause === 'evaluate' })
  }
  if (paused || !state.armed || !crossed(rule, input.value)) return result(state)
  let priority = rule.priority
  if (episode) {
    const repeat = rule.repeat
    if (!repeat || input.measuredAt - episode.lastEmittedAt < repeat.afterMs) return result(state)
    if (episode.acknowledgedAt !== null && (repeat.acknowledgedForMs === null ||
        input.measuredAt - episode.acknowledgedAt < repeat.acknowledgedForMs)) return result(state)
    priority = repeat.priority
  }

  const episodeAt = episode?.episodeAt ?? input.measuredAt
  return result({ ...state, episode: { episodeAt, lastEmittedAt: now, acknowledgedAt: null } }, {
    kind: episode ? 'repeat' : 'opened', generation: rule.binding.generation, revision: rule.revision,
    episodeAt, measuredAt: input.measuredAt, observedAt: now, priority,
  })
}
