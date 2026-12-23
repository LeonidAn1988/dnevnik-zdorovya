import { stepCgmMonitor, type CgmMonitorState } from '../cgm/source-monitor'
import { startCgmThreshold, stepCgmThreshold, type CgmThresholdState } from '../cgm/threshold-policy'

// Only the disposable walkthrough can create these rules. Inputs are fictional
// tenths of mmol/L. Never apply this repeat interval or policy to a real source.
const MINUTE = 60_000
export const DEMO_REPEAT_MIN = 5
export const DEMO_PAUSE_MIN = 10

export type DemoRange = { readonly lower: number; readonly upper: number }
export type DemoSide = keyof DemoRange
type Rule = Omit<CgmThresholdState, 'monitor'>
export type PreviewFrame = Exclude<Parameters<typeof stepCgmThreshold>[2], { issuedAt: number } | undefined>
export interface PreviewTicket {
  readonly binding: CgmMonitorState['source']['binding']
  readonly side: DemoSide
  readonly revision: number
  readonly episodeAt: number
  readonly emittedAt: number
  readonly repeat: boolean
}

interface Pair {
  readonly range: DemoRange
  readonly lower: Rule
  readonly upper: Rule
  readonly fence: number
  readonly ticket: PreviewTicket | null
  readonly seen: Pick<PreviewTicket, 'side' | 'episodeAt'> | null
}

type Session = { readonly monitor: CgmMonitorState; readonly thresholds: Pair | null }

export function validDemoRange({ lower, upper }: DemoRange) {
  return Number.isInteger(lower * 10) && Number.isInteger(upper * 10) &&
    lower >= 0.2 && upper <= 99.9 && upper > lower
}

function ruleState({ monitor: _monitor, ...state }: CgmThresholdState): Rule {
  return state
}

export function demoRules(monitor: CgmMonitorState, range: DemoRange, revision: number): Pair | null {
  const { binding } = monitor.source
  if (binding.source !== 'demo' || !validDemoRange(range)) return null
  // At equality the reading is within the range. On this one-decimal scale,
  // the first tick outside opens the episode and equality resets it.
  function rule(side: DemoSide) {
    const low = side === 'lower'
    return ruleState(startCgmThreshold(monitor, {
      binding, revision, enabled: true, approved: true, unit: 'mmol/L',
      comparison: low ? 'lte' : 'gte', trigger: (range[side] * 10 + (low ? -1 : 1)) / 10,
      reset: range[side], first: 'evaluate', afterPause: 'evaluate', priority: 'normal',
      pauseForMs: DEMO_PAUSE_MIN * MINUTE,
      repeat: { priority: 'normal', afterMs: DEMO_REPEAT_MIN * MINUTE, acknowledgedForMs: null },
    }))
  }
  const lower = rule('lower')
  const upper = rule('upper')
  if (!lower.rule || !upper.rule) return null
  return { range: { ...range }, lower, upper, fence: monitor.checkedAt, ticket: null, seen: null }
}

/** One shared stream, one technical event and at most one threshold preview. */
export function advanceDemoRules(
  { monitor, thresholds: pair }: Session, now: number, input: PreviewFrame | undefined, permitted: boolean,
) {
  // A replay, an invalid value and an action embedded in a frame cannot
  // trigger a threshold, restore the stream or act as a gap timer.
  const ignored = input && ('issuedAt' in input || (input.kind === 'sample' && (
    input.unit !== 'mmol/L' || input.quality !== 'valid' || input.verified !== true ||
    !Number.isInteger(input.value * 10) || input.value <= 0
  )))
  const frame: PreviewFrame | undefined = ignored
    ? { kind: 'sample', binding: monitor.source.binding, origin: 'replay', value: 0, unit: 'mmol/L',
        quality: 'invalid', verified: false, measuredAt: now, receivedAt: now }
    : input
  if (!pair || monitor.source.binding.source !== 'demo') {
    const result = stepCgmMonitor(monitor, now, frame)
    return { monitor: result.state, status: result.status, gap: result.event, thresholds: null, decision: null }
  }
  const low = stepCgmThreshold({ ...pair.lower, monitor }, now, frame)
  const high = stepCgmThreshold({ ...pair.upper, monitor }, now, frame)
  const { status, gap } = low
  const checked = { monitor: low.state.monitor, status, gap }
  if (status === 'ended' || status === 'access-revoked') return { ...checked, thresholds: null, decision: null }

  // The opposite rule cannot reinterpret a queued sample taken before
  // either rule's last decision, even if it advances the freshness checkpoint.
  const buffered = frame?.kind === 'sample' && frame.measuredAt <= pair.fence
  const lower = buffered ? pair.lower : ruleState(low.state)
  const upper = buffered ? pair.upper : ruleState(high.state)
  const updated = { ...pair, lower, upper }
  const ticket = permitted && status === 'live' && pair.ticket && updated[pair.ticket.side].episode ? pair.ticket : null
  const seen = pair.seen && updated[pair.seen.side].episode ? pair.seen : null
  const event = buffered ? null : low.event ?? high.event
  if (!event) return { ...checked, thresholds: { ...updated, ticket, seen }, decision: null }

  const side: DemoSide = low.event ? 'lower' : 'upper'
  const { episodeAt, revision, observedAt } = event
  const repeat = seen?.side === side && seen.episodeAt === episodeAt
  const next = {
    ...updated, fence: observedAt,
    ticket: permitted ? { binding: monitor.source.binding, side, revision, episodeAt, emittedAt: observedAt, repeat } : null,
    seen: permitted ? { side, episodeAt } : seen,
  }
  return { ...checked, thresholds: next, decision: { side, repeat } }
}

/** Only an action on the current preview can acknowledge or pause its side. */
export function respondDemoRules(
  { monitor, thresholds: pair }: Session, now: number, ticket: PreviewTicket, kind: 'ack' | 'pause',
) {
  const active = pair?.ticket
  // Only the button on this in-memory preview can act. A reset reuses the
  // fictional clock and profile, so comparing timestamps alone is insufficient.
  if (!pair || !active || active !== ticket || now !== monitor.checkedAt ||
      monitor.source.binding.source !== 'demo') return null
  const step = stepCgmThreshold({ ...pair[ticket.side], monitor }, now, { ...ticket, kind, issuedAt: now })
  if (step.status !== 'live' || !step.state.rule ||
      (kind === 'ack' ? step.state.episode?.acknowledgedAt !== now : step.state.pausedUntil === null)) return null
  return { ...pair, ticket: null, [ticket.side]: ruleState(step.state) }
}
