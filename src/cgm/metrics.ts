import { sameCgmSample, type CgmHistory, type CgmSample } from './juggluco'

export const CGM_METRICS_VERSION = 1
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** NIH, Diabetes in America, Appendix 1, glucose conversion table. */
export const MMOL_PER_MG_DL = 0.0555

export type CgmCadenceMinutes = 1 | 5
export type CgmZone = 'veryLow' | 'low' | 'inRange' | 'high' | 'veryHigh'
export type CgmInsufficiency = 'unknown-cadence' | 'unknown-calendar-days' | 'short-window'
  | 'no-valid-samples' | 'low-coverage' | 'too-few-samples-for-variability'

export interface CgmReportWindow {
  from: number
  to: number
  /** Complete local dates in the report zone, established by the caller. */
  calendarDays?: number
}

export interface CgmZoneSummary {
  durationMs: number
  /** Percentage of covered time, from 0 to 100. */
  percent: number
}

export interface CgmOccupiedSlot {
  measuredAt: number
  value: number
  durationMs: number
}

export interface CgmSummary {
  unit: CgmHistory['unit']
  cadenceMinutes: CgmCadenceMinutes | null
  durationMs: number
  coveredMs: number | null
  coveragePercent: number | null
  sampleCount: number
  conflictingSlots: number
  zones: Record<CgmZone, CgmZoneSummary> | null
  timeBelowRangePercent: number | null
  timeInRangePercent: number | null
  timeAboveRangePercent: number | null
  mean: number | null
  sd: number | null
  cvPercent: number | null
  gmiPercent: number | null
  gmiMmolMol: number | null
  /** Sufficiency of data only. The caller still needs an applicable clinical profile. */
  eligibleForPatternAssessment: boolean
  insufficiency: CgmInsufficiency[]
}

// Battelino et al. 2019, table 2, and ADA Standards of Care 2026, table 6.2.
// The published cutoffs are applied in the source unit before display conversion.
const CUTOFFS = {
  'mg/dL': [54, 70, 180, 250],
  'mmol/L': [3, 3.9, 10, 13.9],
} as const

function zoneOf(value: number, unit: CgmHistory['unit']): CgmZone {
  const [veryLow, low, inRange, high] = CUTOFFS[unit]
  if (value < veryLow) return 'veryLow'
  if (value < low) return 'low'
  if (value <= inRange) return 'inRange'
  if (value <= high) return 'high'
  return 'veryHigh'
}

function windowDuration({ from, to, calendarDays }: CgmReportWindow): number {
  const durationMs = to - from
  if (![from, to, durationMs].every(Number.isSafeInteger) || durationMs <= 0) {
    throw new RangeError('CGM window must have increasing integer timestamps in milliseconds')
  }
  // Calendar days are supplied in the chosen zone. Across clock changes a window
  // of complete dates need not have exactly calendarDays * 24 elapsed hours.
  if (calendarDays !== undefined && (!Number.isSafeInteger(calendarDays) || calendarDays < 0 ||
      Math.abs(durationMs - calendarDays * DAY_MS) > DAY_MS)) {
    throw new RangeError('CGM window does not match the stated complete calendar dates')
  }
  return durationMs
}

/** Use the same observed points for aggregate metrics and the daily profiles. */
export function selectCgmSlots(
  samples: readonly CgmSample[],
  window: CgmReportWindow,
  cadenceMinutes: CgmCadenceMinutes,
): { samples: CgmOccupiedSlot[]; conflictingSlots: number } {
  windowDuration(window)
  if (cadenceMinutes !== 1 && cadenceMinutes !== 5) throw new RangeError('Unsupported CGM cadence')
  const { from, to } = window
  const step = cadenceMinutes * MINUTE_MS
  const slotStart = (measuredAt: number) => Math.floor(measuredAt / step) * step
  const slots = new Map<number, CgmSample>()
  const byMinute = new Map<number, CgmSample>()
  const conflicts = new Set<number>()
  for (const sample of samples) {
    if (!Number.isSafeInteger(sample.measuredAt) || sample.measuredAt < from || sample.measuredAt >= to ||
        !Number.isSafeInteger(sample.minute) || sample.minute < 0 || !Number.isFinite(sample.value) || sample.value <= 0) continue

    const start = slotStart(sample.measuredAt)
    const inSlot = slots.get(start)
    const sameMinute = byMinute.get(sample.minute)
    if (!inSlot) slots.set(start, sample)
    else if (!sameCgmSample(inSlot, sample)) conflicts.add(start)
    if (!sameMinute) byMinute.set(sample.minute, sample)
    else if (!sameCgmSample(sameMinute, sample)) {
      conflicts.add(start)
      conflicts.add(slotStart(sameMinute.measuredAt))
    }
  }

  // Nominal UTC slots are counted once. Unoccupied slots remain missing.
  const observed = [...slots].filter(([start]) => !conflicts.has(start))
    .sort(([a], [b]) => a - b)
    .map(([start, { measuredAt, value }]) => ({
      measuredAt, value, durationMs: Math.min(to, start + step) - Math.max(from, start),
    }))
  return { samples: observed, conflictingSlots: conflicts.size }
}

/** One confirmed-cadence CGM series. Actual timestamps select the half-open window. */
export function summarizeCgm(
  history: Pick<CgmHistory, 'unit' | 'samples'>,
  window: CgmReportWindow,
  cadenceMinutes: CgmCadenceMinutes | null = null,
): CgmSummary {
  const { unit, samples } = history
  const { calendarDays } = window
  const durationMs = windowDuration(window)
  if (!Object.hasOwn(CUTOFFS, unit)) throw new TypeError('Unknown CGM glucose unit')

  const insufficiency: CgmInsufficiency[] = []
  if (cadenceMinutes === null) insufficiency.push('unknown-cadence')
  if (calendarDays === undefined) insufficiency.push('unknown-calendar-days')
  else if (calendarDays < 14) insufficiency.push('short-window')

  const summary: CgmSummary = {
    unit, cadenceMinutes, durationMs, insufficiency,
    coveredMs: null, coveragePercent: null, sampleCount: 0, conflictingSlots: 0, zones: null,
    timeBelowRangePercent: null, timeInRangePercent: null, timeAboveRangePercent: null,
    mean: null, sd: null, cvPercent: null, gmiPercent: null, gmiMmolMol: null,
    eligibleForPatternAssessment: false,
  }
  if (cadenceMinutes === null) return summary

  const { samples: observed, conflictingSlots } = selectCgmSlots(samples, window, cadenceMinutes)
  const coveredMs = observed.reduce((sum, item) => sum + item.durationMs, 0)
  summary.coveredMs = coveredMs
  summary.coveragePercent = 100 * (coveredMs / durationMs)
  summary.sampleCount = observed.length
  summary.conflictingSlots = conflictingSlots
  if (!coveredMs) {
    insufficiency.push('no-valid-samples')
    return summary
  }

  // This comparison deliberately bypasses display rounding at the 70% cutoff.
  if (BigInt(coveredMs) * 10n < BigInt(durationMs) * 7n) insufficiency.push('low-coverage')
  if (observed.length < 2) insufficiency.push('too-few-samples-for-variability')

  const zoneMs: Record<CgmZone, number> = { veryLow: 0, low: 0, inRange: 0, high: 0, veryHigh: 0 }
  let accumulatedMs = 0
  let mean = 0
  for (const { value, durationMs: ms } of observed) {
    zoneMs[zoneOf(value, unit)] += ms
    accumulatedMs += ms
    mean += (value - mean) * (ms / accumulatedMs)
  }
  const percent = (ms: number) => 100 * (ms / coveredMs)
  const summarizeZone = (ms: number): CgmZoneSummary => ({ durationMs: ms, percent: percent(ms) })
  summary.zones = {
    veryLow: summarizeZone(zoneMs.veryLow), low: summarizeZone(zoneMs.low), inRange: summarizeZone(zoneMs.inRange),
    high: summarizeZone(zoneMs.high), veryHigh: summarizeZone(zoneMs.veryHigh),
  }
  summary.timeBelowRangePercent = percent(zoneMs.veryLow + zoneMs.low)
  summary.timeInRangePercent = percent(zoneMs.inRange)
  summary.timeAboveRangePercent = percent(zoneMs.high + zoneMs.veryHigh)
  summary.mean = mean

  if (observed.length >= 2) {
    // Population SD for the observed series, weighted at clipped window edges.
    const variance = observed.reduce((sum, { value, durationMs: ms }) => sum + (value - mean) ** 2 * (ms / coveredMs), 0)
    summary.sd = Math.sqrt(variance)
    summary.cvPercent = 100 * (summary.sd / mean)
  }

  summary.eligibleForPatternAssessment = insufficiency.length === 0
  if (summary.eligibleForPatternAssessment) {
    // Bergenstal et al. 2018, table 1: the two GMI regression equations.
    const meanMgDl = unit === 'mg/dL' ? mean : mean / MMOL_PER_MG_DL
    const meanMmol = unit === 'mmol/L' ? mean : mean * MMOL_PER_MG_DL
    summary.gmiPercent = 3.31 + 0.02392 * meanMgDl
    summary.gmiMmolMol = 12.71 + 4.70587 * meanMmol
  }
  return summary
}
