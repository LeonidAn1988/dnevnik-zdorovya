// Demonstration only. No Android bridge, network, account or real measurements.
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  stdin: { contents: `
    export * from './src/cgm/demo'
    export * from './src/notifications/cgm-preview'
    export { parseJugglucoStream } from './src/cgm/juggluco'
    export { project, decodeSnapshot } from './src/online/snapshot'
  `, resolveDir: process.cwd() },
  bundle: true, format: 'esm', write: false,
}).outputFiles[0].contents
const {
  createCgmDemo, stepCgmDemo, demoRules, validDemoRange, advanceDemoRules, respondDemoRules,
  DEMO_REPEAT_MIN, DEMO_PAUSE_MIN, parseJugglucoStream, project, decodeSnapshot,
} = await import('data:text/javascript;base64,' + Buffer.from(bundle).toString('base64'))

const init = createCgmDemo('LOCAL-TEST')
const configure = (state, range = { lower: 4, upper: 8 }) => stepCgmDemo(state, { type: 'range', range })
const sample = (state, level) => stepCgmDemo(state, { type: 'simulate', level })
const step = (state, type) => stepCgmDemo(state, { type })
const respond = (state, type, ticket = state.thresholds.ticket) => stepCgmDemo(state, { type, ticket })
const block = (state, value) => stepCgmDemo(state, { type: 'permission', value })
const restore = state => JSON.parse(JSON.stringify(state))
const active = configure(init)
const binding = init.monitor.source.binding
const at = init.now
const frame = (value, offset, extras = {}) => ({
  kind: 'sample', origin: 'live', measuredAt: at + offset, receivedAt: at + offset, binding,
  unit: 'mmol/L', quality: 'valid', verified: true, value, ...extras,
})
const feed = (state, value, offset, extras) => advanceDemoRules(state, at + offset, frame(value, offset, extras), true)

assert.equal(init.thresholds, null)
assert.equal(sample(init, 'upper'), init)
for (const [lower, upper] of [[NaN, 3], [0, 7], [4, 4], [4, 4.01], [7, 4], [4, Infinity], [1, 100]]) {
  assert.equal(configure(init, { lower, upper }), init)
}
assert.equal(demoRules({ ...init.monitor, source: { ...init.monitor.source, binding: { ...binding, source: 'linx' } } },
  { lower: 4, upper: 8 }, 1), null)

// Every representable boundary, including the smallest allowed interval of one tenth.
for (let tenth = 2; tenth < 999; tenth++) {
  const lower = tenth / 10
  const upper = (tenth + 1) / 10
  assert.ok(validDemoRange({ lower, upper }))
  const state = configure(init, { lower, upper })
  const low = feed(state, (tenth - 1) / 10, 1)
  assert.equal(low.decision.side, 'lower')
  const inside = feed(low, lower, 2)
  assert.equal(inside.thresholds.lower.episode, null)
  assert.equal(inside.decision, null)
  const high = feed(inside, (tenth + 2) / 10, 3)
  assert.equal(high.decision.side, 'upper')
  const again = feed(high, upper, 4)
  assert.equal(again.thresholds.upper.episode, null)
  assert.equal(again.decision, null)
}
console.log('PASS: demo limits off by default, invalid inputs, 997 adjacent pairs and inclusive reset')

// Real parser and online projection, with fictional readings exactly matching a live interval.
const ts = at + 60_000
const [history] = parseJugglucoStream([
  'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmmol/L\tRate\tChangeLabel',
  ['SYNTHETIC', 1, ts / 1000, '2026-01-01T10:31:00', 0, 1, '9.0', '+0', 'STABLE'].join('\t'),
].join('\n'), ts)
const snapshot = decodeSnapshot(JSON.stringify(project(init.person, [],
  [{ ts: history.samples[0].measuredAt, unit: history.unit, value: history.samples[0].value }], true, true, ts)))
const [archived] = snapshot.archive
assert.equal(archived.value, 9)
for (const extras of [
  { origin: 'import' }, { origin: 'backfill' }, { origin: 'replay' }, { origin: 'online' },
  { ...archived, origin: undefined, verified: undefined }, { verified: false }, { quality: 'invalid' },
  { unit: 'mg/dL' }, { issuedAt: ts }, { measuredAt: ts + 1 }, { receivedAt: ts + 1 },
  { binding: { ...binding, generation: 0 } }, { binding: { ...binding, person: 'ANOTHER' } },
]) {
  const result = feed(active, archived.value, ts - at, extras)
  assert.equal(result.monitor.lastFreshAt, at)
  assert.equal(result.decision, null)
  assert.equal(result.gap, null)
}
const gap = step(active, 'silent')
const backfill = step(gap, 'backfill')
assert.equal(backfill.gap, true)
assert.equal(backfill.thresholds.ticket, null)
assert.equal(backfill.monitor.lastFreshAt, at)
console.log('PASS: unverified, replayed, imported, backfilled and projected archive samples remain silent')

// Delayed measurement predates the last decision. Only the monitor can advance.
const delayed = feed(active, 3, 4, { measuredAt: at + 1 })
const buffered = feed(delayed, 9, 5, { measuredAt: at + 2 })
assert.equal(buffered.monitor.lastFreshAt, at + 2)
assert.equal(buffered.decision, null)
assert.equal(buffered.thresholds.upper.episode, null)
assert.ok(buffered.thresholds.lower.episode)
const fresh = feed(buffered, 9, 6)
assert.equal(fresh.decision.side, 'upper')
assert.equal(fresh.thresholds.lower.episode, null)
assert.equal(feed(fresh, 3, 6).decision, null)
assert.equal(feed(fresh, 3, 5).status, 'clock-rollback')
assert.equal(feed(fresh, 3, 5).thresholds.ticket, null)

for (const side of ['lower', 'upper']) {
  const opposite = side === 'lower' ? 'upper' : 'lower'
  const first = sample(active, side)
  const ticket = first.thresholds.ticket
  assert.equal(first.notice, side)
  assert.equal(ticket.repeat, false)
  const second = sample(first, opposite)
  assert.equal(second.notice, opposite)
  assert.equal(second.thresholds[side].episode, null)
  assert.equal(configure(first, null).notice, null)
  const amended = sample(configure(first, { lower: 3, upper: 7 }), side)
  const reloaded = sample(configure(step(first, 'reset')), side)
  const restarted = step(step(first, 'revoke'), 'restart')
  assert.equal(restarted.thresholds, null)
  const other = sample(configure(createCgmDemo('ANOTHER')), side)
  for (const kind of ['pause', 'ack']) {
    for (const state of [second, amended, reloaded, other]) {
      assert.equal(respond(state, kind, ticket), state)
      assert.equal(respondDemoRules(state, state.now, ticket, kind), null)
    }
    for (const change of [{ revision: -1 }, { episodeAt: -1 }, { emittedAt: -1 }, { side: opposite },
      { binding: { ...binding, person: 'ANOTHER' } }, { binding: { ...binding, generation: 2 } }]) {
      assert.equal(respondDemoRules(first, first.now, { ...ticket, ...change }, kind), null)
    }
  }
  let repeated = first
  for (let i = 1; i <= DEMO_REPEAT_MIN; i++) repeated = sample(restore(repeated), side)
  assert.equal(repeated.thresholds.ticket.repeat, true)
  assert.equal(respond(repeated, 'ack', ticket), repeated)
  assert.equal(respond(repeated, 'pause', ticket), repeated)
  let ack = respond(repeated, 'ack')
  for (let i = 0; i < DEMO_PAUSE_MIN * 2; i++) ack = sample(restore(ack), side)
  assert.equal(ack.notice, null)
  assert.equal(sample(sample(ack, 'inside'), side).notice, side)
  let pause = respond(first, 'pause')
  assert.equal(sample(pause, opposite).notice, opposite)
  for (let i = 1; i < DEMO_PAUSE_MIN; i++) {
    pause = sample(restore(pause), side)
    assert.equal(pause.notice, null)
  }
  assert.equal(sample(pause, side).notice, side)
  for (const permission of ['muted', 'denied']) {
    const hidden = sample(block(active, permission), side)
    assert.equal(hidden.notice, null)
    assert.equal(hidden.thresholds.ticket, null)
    let visible = block(hidden, 'allowed')
    assert.equal(visible.notice, null)
    for (let i = 0; i < DEMO_REPEAT_MIN; i++) visible = sample(visible, side)
    assert.equal(visible.notice, side)
    assert.equal(visible.thresholds.ticket.repeat, false)
  }
  const enabled = stepCgmDemo(active, { type: 'preference', key: 'recovery', value: true })
  const resumed = sample(step(enabled, 'lose'), side)
  assert.equal(resumed.notice, side)
  assert.deepEqual(resumed.events.slice(0, 3).map(e => e.kind), ['preview-' + side, 'recovered', 'sample'])
  assert.equal(JSON.stringify(resumed.events).includes('LOCAL-TEST'), false)
}
console.log('PASS: both sides, delayed input, recovery priority, hidden first warning, stale actions, pause, repeats and restart')
