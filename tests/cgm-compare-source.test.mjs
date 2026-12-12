import assert from 'node:assert/strict'
import { compareCgmSource, parseJugglucoStream } from './build/api.mjs'

const first = Date.parse('2025-11-02T05:10:00Z')
const second = first + 3_600_000
const end = second + 3_001
const binding = { person: 'TEST_OWNER', source: 'TEST_SOURCE', session: 'TEST_SESSION', generation: 7 }
const link = {
  confirmed: true, binding, sensor: 'TEST_ARCHIVE', reference: '012345abcdef',
  unit: 'mg/dL', from: first, to: end,
}

// Two UTC instants share a local clock reading at the end of daylight saving.
function parse(rows, unit = link.unit) {
  const head = ['Sensorid', 'nr', 'UnixTime', 'YYYY-mm-ddTHH:MM:SS', 'TZ', 'Min', unit, 'Rate', 'ChangeLabel']
  const lines = rows.map(([at, value, minute], index) => {
    const offset = at < second ? -4 : -5
    const local = new Date(at + offset * 3_600_000).toISOString().slice(0, 19)
    return [link.sensor, index + 1, at / 1000, local, offset, minute, value, 'NaN', 'STABLE'].join('\t')
  })
  return parseJugglucoStream([head.join('\t'), ...lines].join('\n'), end)[0]
}

const history = parse([
  [first, 110, 42], [second, 119, 41], [second + 1000, 120, 45],
  [second + 2000, 121, 46], [end - 1, 122, 47],
])
const reading = (id, measured, value, origin = 'live', unit = link.unit) =>
  ({ id, measured, received: end + 1000, value, origin, unit })
const readings = [
  reading('A', first, '110.0000'), reading('B', second, '119.000001', 'backfill'),
  reading('C', second + 1001, '120'), reading('D', second + 2000, '121', 'import'),
  reading('E', end - 1, '122', 'replay'), reading('F', first + 1, '110', 'import'),
]
const range = { from: first, to: end, complete: true }
const archive = { ...range, history, person: binding.person, reference: link.reference, total: 5 }
const source = { ...range, binding, unit: link.unit, readings, total: 6 }
const counts = { matched: 1, different: 1, archiveOnly: 3, sourceOnly: 1 }
const empty = { matched: 0, different: 0, archiveOnly: 0, sourceOnly: 0 }

function frozen(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value)
    for (const item of Object.values(value)) frozen(item)
  }
  return value
}

export function run() {
  frozen([link, archive, source])
  assert.deepEqual(compareCgmSource(link, archive, source), counts)
  const reversed = { ...source, readings: [...source.readings].reverse() }
  assert.deepEqual(compareCgmSource(link, archive, reversed), counts)
  const mmol = { ...link, unit: 'mmol/L' }
  const mmolHistory = parse([[first, '6.0', 10], [second, '6.3', 11]], mmol.unit)
  const mmolRows = [reading('M1', first, '6', 'backfill', mmol.unit), reading('M2', second, '6.30', 'live', mmol.unit)]
  assert.deepEqual(compareCgmSource(mmol, { ...archive, history: mmolHistory, total: 2 },
    { ...source, unit: mmol.unit, readings: mmolRows, total: 2 }), { ...empty, matched: 2 })
  const noArchive = { ...archive, history: { ...history, samples: [] }, total: 0 }
  const noSource = { ...source, readings: [], total: 0 }
  assert.deepEqual(compareCgmSource(link, noArchive, noSource), empty)
  assert.deepEqual(compareCgmSource(link, archive, noSource), { ...empty, archiveOnly: 5 })
  assert.deepEqual(compareCgmSource(link, noArchive, source), { ...empty, sourceOnly: 3 })
  console.log('  ok   CGM comparison: exact UTC, repeated wall time, decimal equality, exclusions and read-only counts')

  for (const patch of [
    { confirmed: false }, { confirmed: 'true' }, { sensor: 'ANOTHER' }, { reference: '012345abcdee' },
    { unit: 'mmol/L' }, { binding: null }, { binding: { ...binding, generation: 8 } },
  ]) assert.throws(() => compareCgmSource({ ...link, ...patch }, archive, source), /mismatched/)
  for (const patch of [
    { person: 'ANOTHER' }, { source: 'ANOTHER' }, { session: 'ANOTHER' }, { generation: 8 },
  ]) assert.throws(() => compareCgmSource(link, archive, { ...source, binding: { ...binding, ...patch } }), /mismatched/)
  for (const patch of [
    { person: 'ANOTHER' }, { reference: '012345abcdee' }, { history: null },
    ...[{ sensor: 'OTHER' }, { source: 'OTHER' }, { unit: 'mmol/L' }, { format: 2 }]
      .map(change => ({ history: { ...history, ...change } })),
  ]) assert.throws(() => compareCgmSource(link, { ...archive, ...patch }, source), /mismatched/)
  assert.throws(() => compareCgmSource(link, archive, { ...source, unit: 'mmol/L' }), /mismatched/)
  console.log('  ok   CGM comparison: explicit confirmation, owner, session, generation, archive reference and units')

  for (const patch of [{ complete: undefined }, { complete: false }, { complete: 1 }, { total: undefined },
    { total: 1 }, { from: first - 1 }, { to: end + 1 }]) {
    assert.throws(() => compareCgmSource(link, { ...archive, ...patch }, source), RangeError)
    assert.throws(() => compareCgmSource(link, archive, { ...source, ...patch }), RangeError)
  }
  for (const patch of [{ from: -1 }, { from: NaN }, { to: first }, { to: end + 0.1 }]) {
    assert.throws(() => compareCgmSource({ ...link, ...patch }, { ...archive, ...patch }, { ...source, ...patch }), RangeError)
  }
  const many = Array.from({ length: 513 }, (_, i) => reading('row-' + i, first + i, '110'))
  const paged = { ...source, total: 513, readings: many }
  assert.deepEqual(compareCgmSource(link, noArchive, paged), { ...empty, sourceOnly: 513 })
  assert.throws(() => compareCgmSource(link, noArchive, { ...paged, readings: many.slice(0, 512) }), RangeError)
  assert.throws(() => compareCgmSource(link, archive, { ...source, readings: readings.slice(0, 5) }), RangeError)
  console.log('  ok   CGM comparison: complete snapshots only, identical half-open windows and page truncation')

  const badArchive = patch => ({ ...archive, history: { ...history,
    samples: [{ ...history.samples[0], ...patch }, ...history.samples.slice(1)] } })
  const badSource = patch => ({ ...source, readings: [{ ...readings[0], ...patch }, ...readings.slice(1)] })
  for (const at of [first - 1, end, first + 0.5, NaN]) {
    assert.throws(() => compareCgmSource(link, badArchive({ measuredAt: at }), source), RangeError)
    assert.throws(() => compareCgmSource(link, archive, badSource({ measured: at })), RangeError)
  }
  const ambiguous = parse([[first, 110, 42], [first, 110, 43]])
  assert.throws(() => compareCgmSource(link, { ...archive, history: ambiguous, total: 2 }, source), /Ambiguous/)
  assert.throws(() => compareCgmSource(link, archive, badSource({ measured: second })), /Ambiguous/)
  for (const patch of [{ minute: 41 }, { value: NaN }, { value: -1 }, { value: 110.1 }]) {
    assert.throws(() => compareCgmSource(link, badArchive(patch), source))
  }
  for (const patch of [
    { unit: 'mmol/L' }, { id: 'B' }, { id: '' }, { received: first - 1 }, { origin: 'unknown' },
    ...[110, '0', '0.000', '1e2', '110.0000001', '0110', '110,0', '110 ', 'NaN'].map(value => ({ value })),
  ]) {
    assert.throws(() => compareCgmSource(link, archive, badSource(patch)), error => {
      assert.doesNotMatch(error.message, /TEST_|012345abcdef|110|119|\d{10}/)
      return true
    })
  }
  console.log('  ok   CGM comparison: ambiguous timestamps, duplicate keys, invalid decimals and private diagnostics')
  return 0
}
