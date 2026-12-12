const BUCKET_MINUTES = 15
const BUCKETS_PER_DAY = (24 * 60) / BUCKET_MINUTES

/** A canonical CGM observation in the selected window and source unit. */
export interface CgmProfilePoint {
  measuredAt: number
  value: number
}

interface DailyProfileOptions {
  timeZone: string
  minDaysPerBucket: number
}

export interface CgmDailyBucket {
  minuteOfDay: number
  days: number
  quantiles: { p5: number; p25: number; p50: number; p75: number; p95: number } | null
}

/** Hyndman–Fan Type 7; sorted is non-empty and probability is in [0, 1]. */
function quantile(sorted: readonly number[], probability: number): number {
  const index = (sorted.length - 1) * probability
  const lower = Math.floor(index)
  return sorted[lower] + (index - lower) * (sorted[Math.ceil(index)] - sorted[lower])
}

/**
 * Descriptive daily distribution. IDC's 2013 report describes a composite day
 * and smoothed 10th–90th bands (https://doi.org/10.1089/dia.2013.0051).
 * The 2019 consensus example uses 5th–95th bands (https://doi.org/10.2337/dci19-0028).
 * Fifteen-minute local buckets, one median per date, the supplied minimum,
 * and Type 7 (https://doi.org/10.2307/2684934) are implementation choices.
 * The upstream selector supplies the valid slots. This function does not
 * interpolate missing time or smooth across buckets.
 */
export function summarizeDailyProfile(
  samples: readonly CgmProfilePoint[],
  { timeZone, minDaysPerBucket }: DailyProfileOptions,
): CgmDailyBucket[] {
  if (typeof timeZone !== 'string' || !timeZone.trim() || /^[+-]/.test(timeZone.trim())) {
    throw new RangeError('An IANA time zone is required for a daily CGM profile')
  }
  if (!Number.isSafeInteger(minDaysPerBucket) || minDaysPerBucket < 1) {
    throw new RangeError('Minimum days per CGM bucket must be a positive integer')
  }
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  const buckets = Array.from({ length: BUCKETS_PER_DAY }, () => new Map<string, number[]>())
  for (const { measuredAt, value } of samples) {
    if (!Number.isSafeInteger(measuredAt) || !Number.isFinite(value) || value <= 0) {
      throw new RangeError('Daily CGM profile requires valid canonical observations')
    }
    const parts = formatter.formatToParts(measuredAt)
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)!.value
    const day = [part('year'), part('month'), part('day')].join('-')
    const minuteOfDay = 60 * Number(part('hour')) + Number(part('minute'))
    const bucket = buckets[Math.floor(minuteOfDay / BUCKET_MINUTES)]
    const values = bucket.get(day)
    if (values) values.push(value)
    else bucket.set(day, [value])
  }

  return buckets.map((bucket, index) => {
    const minuteOfDay = index * BUCKET_MINUTES
    const days = bucket.size
    if (days < minDaysPerBucket) return { minuteOfDay, days, quantiles: null }
    // Both occurrences of a repeated local time contribute to the median of
    // one date. A skipped local time has no value for that date.
    const values = [...bucket.values()].map(samplesOfDay => quantile(samplesOfDay.sort((a, b) => a - b), 0.5))
      .sort((a, b) => a - b)
    return {
      minuteOfDay, days,
      quantiles: {
        p5: quantile(values, 0.05), p25: quantile(values, 0.25), p50: quantile(values, 0.5),
        p75: quantile(values, 0.75), p95: quantile(values, 0.95),
      },
    }
  })
}
