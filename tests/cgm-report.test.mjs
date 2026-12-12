import assert from 'node:assert/strict'
import { cgmCsv, cgmDayInput, cgmTrace, cgmWindow, parseCsv } from './build/api.mjs'

const MS = 60_000
const sample = (minute, value, measuredAt = minute * MS) => ({ minute, measuredAt, offsetMinutes: 345, value, rate: null, trend: 'STABLE' })

export function run() {
  const end = new Date(2026, 9, 28, 12).getTime()
  const lastDay = cgmDayInput(end)
  const window = cgmWindow(lastDay, 14)
  assert.equal(lastDay, '2026-10-28')
  assert.equal(window.from, +new Date(2026, 9, 15))
  assert.equal(window.to, +new Date(2026, 9, 29))
  assert.equal(window.calendarDays, 14)
  const march = cgmWindow('2026-03-29', 1)
  assert.equal(march.to - march.from, +new Date(2026, 2, 30) - +new Date(2026, 2, 29))
  console.log('  ok   archive dates select complete local calendar days through clock changes')

  const samples = Array.from({ length: 1_000 }, (_, i) => sample(i, i === 492 ? 51 : i === 509 ? 303 : 100))
  const trace = cgmTrace(samples, { from: 0, to: 1_000 * MS }, 50)
  assert.equal(trace.low, 51)
  assert.equal(trace.high, 303)
  assert.ok(trace.points.includes(samples[492]) && trace.points.includes(samples[509]))
  assert.ok(trace.points.length <= 101)
  assert.equal(trace.last, samples[999])
  const edge = cgmTrace(samples.slice(0, 3), { from: 0, to: 2 * MS })
  assert.deepEqual(edge.points, samples.slice(0, 2), 'right edge never invents an extra point')
  assert.equal(edge.last, samples[1])
  const sameTime = cgmTrace([sample(0, 110), sample(1, 150, 0), sample(2, 70, 0)], { from: 0, to: MS })
  assert.equal(sameTime.lastAmbiguous, true)
  assert.equal(sameTime.low, 70)
  assert.equal(sameTime.high, 150)
  console.log('  ok   the chart retains extremes and excludes the right edge')

  const context = { profileName: '="Имя, вторая строка"\nновая строка', reference: '5f000000000a', period: { from: 0, to: 2 * MS }, timeZone: 'UTC' }
  const csv = cgmCsv({ sensor: 'PRIVATE-FULL-SERIAL', source: 'juggluco-tsv', format: 1, unit: 'mmol/L', samples: [sample(1, 5.4)] }, context)
  assert.equal(csv[0], '\uFEFF')
  assert.equal(csv.split('\r\n')[0].slice(1), 'measured_at_utc,source_offset_minutes,sensor_minute,cgm_glucose,unit,source,source_format,profile,series_reference,period_from_utc,period_to_utc_exclusive,report_time_zone')
  assert.ok(csv.includes("1970-01-01T00:01:00.000Z,345,1,5.4,mmol/L,juggluco-tsv,1,\"'=\"\"Имя, вторая строка\"\"\nновая строка\""))
  assert.ok(csv.endsWith(',5f000000000a,1970-01-01T00:00:00.000Z,1970-01-01T00:02:00.000Z,UTC'))
  assert.ok(!csv.includes('PRIVATE-FULL-SERIAL'))
  assert.throws(() => parseCsv(csv), /отчёт из архива датчика.*исходный TSV/, 'archive export cannot become manual diary readings')
  for (const prefix of ['', '\uFEFF']) {
    const stream = prefix + 'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmmol/L\tRate\tChangeLabel\r\n'
    assert.throws(() => parseCsv(stream), /выберите профиль.*Импорт CGM из Juggluco/)
  }
  console.log('  ok   lossless times/units, escaped profile name and CGM-only CSV columns')
  return 0
}
