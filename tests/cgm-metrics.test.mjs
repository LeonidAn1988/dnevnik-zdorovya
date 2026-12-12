import assert from 'node:assert/strict'
import { selectCgmSlots, summarizeCgm } from './build/api.mjs'

const minute = 60_000
const start = Date.UTC(2026, 2, 1)
const sample = (value, measuredAt, elapsed) => ({
  value, measuredAt, minute: elapsed, offsetMinutes: 0, rate: null, trend: 'NOT_DETERMINED',
})
const row = (value, elapsed) => sample(value, start + elapsed * minute, elapsed)
const mgdl = samples => ({ unit: 'mg/dL', samples })
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`)
const zoneNames = ['veryLow', 'low', 'inRange', 'high', 'veryHigh']

export function run() {
  // Two missing slots are outside the range denominator, inside coverage.
  const example = [53, 54, 69, 70, 180, 181, 250, 251].map(row)
  const window = { from: start, to: start + 10 * minute }
  const metrics = summarizeCgm(mgdl(example), window, 1)
  assert.equal(metrics.coveredMs, 480_000)
  assert.equal(metrics.coveragePercent, 80)
  assert.deepEqual(zoneNames.map(k => metrics.zones[k]), [
    { durationMs: 60_000, percent: 12.5 }, { durationMs: 120_000, percent: 25 }, { durationMs: 120_000, percent: 25 },
    { durationMs: 120_000, percent: 25 }, { durationMs: 60_000, percent: 12.5 },
  ])
  assert.deepEqual([metrics.timeBelowRangePercent, metrics.timeInRangePercent, metrics.timeAboveRangePercent], [37.5, 25, 37.5])
  assert.equal(metrics.gmiPercent, null)
  assert.equal(metrics.eligibleForPatternAssessment, false)
  assert.deepEqual(summarizeCgm(mgdl([example[5], ...example.toReversed()]), window, 1), metrics)
  assert.deepEqual(summarizeCgm(mgdl(example), { ...window, calendarDays: 0 }, 1).insufficiency, ['short-window'])
  console.log('  ok   CGM: inclusive mg/dL cutoff examples, gap coverage, replay and order independence')

  const mmolValues = [2.9, 3.0, 3.8, 3.9, 10.0, 10.1, 13.9, 14.0]
  const mmol = summarizeCgm({ unit: 'mmol/L', samples: mmolValues.map(row) }, window, 1)
  for (const zone of zoneNames) assert.deepEqual(mmol.zones[zone], metrics.zones[zone])
  assert.equal(mmol.unit, 'mmol/L')
  console.log('  ok   CGM: native mmol/L boundaries are classified without conversion or display rounding')

  const edgeWindow = { from: start + 30_000, to: start + 210_000 }
  const edgeSamples = [
    sample(50, start + 29_999, 99), sample(100, edgeWindow.from, 0), sample(200, start + 130_000, 2),
    sample(100, start + 200_000, 3), sample(500, edgeWindow.to, 4),
  ]
  const edges = summarizeCgm(mgdl(edgeSamples), edgeWindow, 1)
  assert.equal(edges.durationMs, 180_000)
  assert.equal(edges.coveredMs, 120_000)
  assert.equal(edges.sampleCount, 3)
  close(edges.coveragePercent, 200 / 3)
  assert.deepEqual([edges.mean, edges.sd, edges.timeInRangePercent, edges.timeAboveRangePercent], [150, 50, 50, 50])
  close(edges.cvPercent, 100 / 3)
  assert.deepEqual(selectCgmSlots(edgeSamples, edgeWindow, 1).samples.map(point => [point.measuredAt - start, point.durationMs]), [
    [30_000, 30_000], [130_000, 60_000], [200_000, 30_000],
  ])
  const sparse = summarizeCgm(mgdl([row(100, 1), row(200, 11)]), { from: start, to: start + 15 * minute }, 5)
  assert.equal(sparse.coveredMs, 10 * minute)
  assert.equal(sparse.sampleCount, 2)
  assert.ok(sparse.insufficiency.includes('low-coverage'))
  console.log('  ok   CGM: exact half-open window; clip first/last slots; weight SD and range percentages')

  const conflicting = summarizeCgm(mgdl([
    row(100, 0), sample(110, start + 1000, 1), row(105, 2), sample(105, start + 3 * minute, 2),
    row(200, 4), { ...row(200, 4), rate: 1, trend: 'RISING' }, row(0, 5), row(Number.NaN, 6),
  ]), window, 1)
  assert.equal(conflicting.conflictingSlots, 3)
  assert.equal(conflicting.sampleCount, 1)
  assert.equal(conflicting.coveredMs, minute)
  assert.equal(conflicting.mean, 200)
  assert.equal(conflicting.sd, null)
  assert.equal(conflicting.cvPercent, null)
  assert.ok(conflicting.insufficiency.includes('too-few-samples-for-variability'))
  const missing = summarizeCgm(mgdl([]), window, 1)
  assert.deepEqual([missing.coveredMs, missing.coveragePercent, missing.zones, missing.mean], [0, 0, null, null])
  assert.ok(missing.insufficiency.includes('no-valid-samples'))
  const unknown = summarizeCgm(mgdl(example), window)
  assert.deepEqual([unknown.coveredMs, unknown.coveragePercent, unknown.gmiPercent], [null, null, null])
  assert.ok(unknown.insufficiency.includes('unknown-cadence'))
  console.log('  ok   CGM: conflicting UTC slots and reused source indexes excluded; missing cadence or variability stays unknown')

  const full = { from: start, to: start + 14 * 24 * 60 * minute, calendarDays: 14 }
  const exact = Array.from({ length: 14_112 }, (_, i) => row(i % 2 ? 200 : 100, i))
  const sufficient = summarizeCgm(mgdl(exact), full, 1)
  assert.equal(sufficient.coveragePercent, 70)
  assert.equal(sufficient.eligibleForPatternAssessment, true)
  assert.deepEqual(sufficient.insufficiency, [])
  close(sufficient.mean, 150)
  close(sufficient.sd, 50)
  close(sufficient.gmiPercent, 6.898)
  assert.equal(sufficient.gmiPercent.toFixed(1), '6.9') // Bergenstal et al., table 1.

  const justBelow = summarizeCgm(mgdl(exact.slice(1)), full, 1)
  assert.equal(justBelow.coveredMs, 14_111 * minute)
  assert.equal(justBelow.coveragePercent.toFixed(1), '70.0')
  assert.equal(justBelow.eligibleForPatternAssessment, false)
  assert.equal(justBelow.gmiPercent, null)
  assert.deepEqual(justBelow.insufficiency, ['low-coverage'])

  const unverifiedDays = summarizeCgm(mgdl(exact), { from: full.from, to: full.to }, 1)
  assert.equal(unverifiedDays.coveragePercent, 70)
  assert.equal(unverifiedDays.gmiMmolMol, null)
  assert.equal(unverifiedDays.eligibleForPatternAssessment, false)
  assert.deepEqual(unverifiedDays.insufficiency, ['unknown-calendar-days'])
  const mmolMean = summarizeCgm({ unit: 'mmol/L', samples: exact.map(r => ({ ...r, value: 10 })) }, full, 1)
  assert.equal(mmolMean.mean, 10)
  assert.equal(mmolMean.gmiMmolMol.toFixed(1), '59.8') // Bergenstal et al., table 1.
  close(mmolMean.gmiPercent, 7.619909909909909) // NIH inverse conversion to mg/dL.
  console.log('  ok   CGM: 14 days and exact 70%; GMI table values, no promotion by display rounding')

  for (const [fromISO, toISO, hours] of [
    ['2026-03-23T00:00:00+01:00', '2026-04-06T00:00:00+02:00', 335],
    ['2026-10-19T00:00:00+02:00', '2026-11-02T00:00:00+01:00', 337],
  ]) {
    const from = Date.parse(fromISO), to = Date.parse(toISO)
    const samples = Array.from({ length: hours * 12 }, (_, i) => sample(100, from + i * 5 * minute, i * 5))
    const report = summarizeCgm(mgdl(samples), { from, to, calendarDays: 14 }, 5)
    assert.equal(report.durationMs, hours * 60 * minute)
    assert.equal(report.coveredMs, report.durationMs)
    assert.equal(report.coveragePercent, 100)
    assert.equal(report.eligibleForPatternAssessment, true)
  }
  assert.throws(() => summarizeCgm(mgdl(example), { ...window, calendarDays: 14 }, 1), RangeError)
  assert.throws(() => summarizeCgm(mgdl(example), { from: start, to: start }, 1), RangeError)
  console.log('  ok   CGM: 14 calendar dates can span 335 or 337 elapsed hours across DST')
  return 0
}
