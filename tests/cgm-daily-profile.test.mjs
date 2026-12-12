import assert from 'node:assert/strict'
import { selectCgmSlots, summarizeDailyProfile } from './build/api.mjs'

const quarter = 15 * 60_000
const point = (iso, value) => ({ measuredAt: Date.parse(iso), value })
const profile = (samples, timeZone = 'UTC', minDaysPerBucket = 1) => summarizeDailyProfile(samples, { timeZone, minDaysPerBucket })

function completeQuarters(start, end) {
  const samples = []
  for (let ts = Date.parse(start); ts < Date.parse(end); ts += quarter) samples.push({ measuredAt: ts, value: 100 })
  return samples
}

export function run() {
  const canonical = [
    point('2026-10-01T10:01:00Z', 100),
    point('2026-10-01T10:05:00Z', 100),
    point('2026-10-01T10:10:00Z', 100),
    point('2026-10-02T10:14:00Z', 150),
    point('2026-10-03T10:14:00Z', 200),
    point('2026-10-03T10:15:00Z', 250),
  ]
  const utc = profile(canonical, 'UTC', 3)
  assert.equal(utc.length, 96)
  assert.deepEqual(utc[40], { minuteOfDay: 600, days: 3, quantiles: { p5: 105, p25: 125, p50: 150, p75: 175, p95: 195 } })
  assert.deepEqual(utc[41], { minuteOfDay: 615, days: 1, quantiles: null })
  assert.deepEqual(utc[42], { minuteOfDay: 630, days: 0, quantiles: null })
  assert.deepEqual(profile([], 'UTC', 1).map(bucket => bucket.days), Array(96).fill(0))
  assert.equal(profile([point('2026-10-01T00:00:00Z', 100)], 'Asia/Kathmandu')[23].minuteOfDay, 345)
  assert.equal(profile([point('2026-10-01T00:00:00Z', 100)], 'Asia/Kathmandu')[23].days, 1)

  const spring = completeQuarters('2026-03-28T23:00:00Z', '2026-03-29T22:00:00Z')
  const berlinSpring = profile(spring, 'Europe/Berlin')
  assert.equal(spring.length, 92)
  assert.equal(berlinSpring.filter(bucket => bucket.quantiles !== null).length, 92)
  assert.deepEqual(berlinSpring.slice(8, 12).map(bucket => bucket.quantiles), [null, null, null, null])
  assert.equal(berlinSpring[0].days, 1)
  assert.equal(berlinSpring[95].days, 1)

  const fall = completeQuarters('2026-10-24T22:00:00Z', '2026-10-25T23:00:00Z')
  const berlinFall = profile(fall, 'Europe/Berlin')
  assert.equal(fall.length, 100)
  assert.deepEqual(berlinFall.map(bucket => bucket.days), Array(96).fill(1))
  const repeated = [
    point('2026-10-25T00:00:00Z', 100),
    point('2026-10-25T01:00:00Z', 200),
  ]
  const fallbackOnly = profile(repeated, 'Europe/Berlin', 2)
  assert.deepEqual(fallbackOnly[8], { minuteOfDay: 120, days: 1, quantiles: null })
  const twoDays = profile([...repeated, point('2026-10-26T01:00:00Z', 300)], 'Europe/Berlin', 2)
  assert.deepEqual(twoDays[8], { minuteOfDay: 120, days: 2, quantiles: { p5: 157.5, p25: 187.5, p50: 225, p75: 262.5, p95: 292.5 } })

  const raw = { ...point('2026-10-01T10:01:00Z', 100), minute: 1, offsetMinutes: 0, rate: null, trend: 'NOT_DETERMINED' }
  const window = { from: raw.measuredAt - 60_000, to: raw.measuredAt + 120_000 }
  const selected = selectCgmSlots([raw, { ...raw, value: 110 },
    { ...raw, measuredAt: raw.measuredAt + 60_000, minute: 2, value: 200 }], window, 1)
  assert.equal(selected.conflictingSlots, 1)
  assert.equal(profile(selected.samples)[40].quantiles.p50, 200)

  assert.throws(() => profile([], 'Invalid/Zone'), RangeError)
  assert.throws(() => profile([], ''), /IANA/)
  assert.throws(() => profile([], '+01:00'), /IANA/)
  assert.throws(() => profile([], 'UTC', 0), /positive integer/)
  assert.throws(() => profile([{ measuredAt: 0, value: NaN }]), /canonical/)
  console.log('  ok   daily CGM profile: Type 7, equal date weights, minimum days, 23/25-hour dates')
  return 0
}
