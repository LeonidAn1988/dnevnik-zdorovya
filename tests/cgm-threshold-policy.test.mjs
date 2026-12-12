import assert from 'node:assert/strict'
import { startCgmMonitor, stepCgmMonitor, startCgmThreshold, stepCgmThreshold } from './build/api.mjs'

// Arbitrary synthetic magnitudes and relative milliseconds exercise the
// comparisons and clocks only. They are not settings for a device or user.
const binding = { person: 'TEST', source: 'MOCK', session: 'S', generation: 1 }
const policy = {
  enabled: true, approved: true, binding, revision: 1, unit: 'mg/dL',
  comparison: 'gt', trigger: 4000, reset: 3000, priority: 'normal',
  first: 'evaluate', afterPause: 'evaluate', pauseForMs: 7,
  repeat: { afterMs: 5, acknowledgedForMs: null, priority: 'urgent' },
}
const sample = (at, value = 4500, patch = {}) => ({
  kind: 'sample', origin: 'live', verified: true, quality: 'valid', binding,
  measuredAt: at, receivedAt: at, unit: policy.unit, value, ...patch,
})
const signal = (at, signal) => ({ kind: 'signal', signal, binding, receivedAt: at })
const command = (kind, issuedAt, patch = {}) => ({ kind, binding, revision: 1, issuedAt, ...patch })
const restart = state => JSON.parse(JSON.stringify(state))
const monitor = () => startCgmMonitor(null, binding, 100, 10)
const start = patch => startCgmThreshold(monitor(), { ...policy, ...patch })
const step = stepCgmThreshold
const read = (state, at, value) => step(state, at, sample(at, value))
const foreign = [
  { ...binding, person: 'OTHER' }, { ...binding, source: 'OTHER' },
  { ...binding, session: 'OTHER' }, { ...binding, generation: 2 },
]

export function run() {
  const off = startCgmThreshold(monitor())
  assert.equal(read(off, 101).event, null)
  assert.equal(read(off, 101).status, 'live', 'The technical monitor is independent of opt-in')
  for (const key of Object.keys(policy)) {
    assert.equal(start({ [key]: undefined }).rule, null, 'Required field ' + key)
  }
  for (const invalid of [
    { enabled: false }, { approved: false }, { approved: 'true' }, { revision: 0 }, { revision: 1.5 },
    { unit: 'unknown' }, { comparison: 'unknown' }, { trigger: Infinity }, { trigger: 0 },
    { reset: NaN }, { reset: 4000 }, { reset: 4001 }, { comparison: 'lte' }, { priority: 'unknown' },
    { repeat: {} }, { repeat: { ...policy.repeat, afterMs: 0 } }, { repeat: { ...policy.repeat, afterMs: 1.5 } },
    { repeat: { ...policy.repeat, acknowledgedForMs: 0 } }, { repeat: { ...policy.repeat, priority: 'unknown' } },
    { pauseForMs: -1 }, { pauseForMs: Infinity },
    { first: 'unknown' }, { afterPause: 'unknown' }, ...foreign.map(binding => ({ binding })),
  ]) {
    assert.equal(start(invalid).rule, null)
    assert.equal(read(start(invalid), 101).event, null)
  }
  const alreadyLive = stepCgmMonitor(monitor(), 109, sample(104)).state
  const enabled = startCgmThreshold(alreadyLive, policy)
  assert.equal(step(enabled, 110).event, null)
  assert.equal(step(enabled, 110, sample(109)).event, null, 'No retroactive trigger at opt-in')
  assert.equal(read(enabled, 110).event.kind, 'opened')
  console.log('  ok   CGM threshold simulation: opt-in, binding, complete rule and activation fence')

  for (const [comparison, trigger, reset, outside, inside, inclusive] of [
    ['gt', 4000, 3000, 4001, 3999, false], ['gte', 4000, 3000, 4001, 3999, true],
    ['lt', 3000, 4000, 2999, 3001, false], ['lte', 3000, 4000, 2999, 3001, true],
  ]) {
    const config = { comparison, trigger, reset }
    const state = start(config)
    assert.equal(!!read(state, 101, trigger).event, inclusive)
    const opened = read(state, 101, outside)
    assert.deepEqual(opened.event, {
      kind: 'opened', generation: 1, revision: 1, episodeAt: 101, measuredAt: 101, observedAt: 101, priority: 'normal',
    })
    const band = read(restart(opened.state), 106, inside)
    assert.equal(band.event, null, 'No repeat inside the hysteresis band')
    assert.equal(band.state.episode.episodeAt, 101)
    assert.equal(read(band.state, 107, outside).event.kind, 'repeat')
    const cleared = read(band.state, 107, reset)
    assert.equal(cleared.event, null)
    assert.equal(cleared.state.episode, null)
    assert.equal(read(cleared.state, 108, outside).event.kind, 'opened')
    const blocked = read(start({ ...config, first: 'require-reset' }), 101, outside)
    assert.equal(blocked.event, null)
    assert.equal(read(read(blocked.state, 102, inside).state, 103, outside).event, null)
    assert.equal(read(read(blocked.state, 102, reset).state, 103, outside).event.kind, 'opened')
  }
  assert.equal(step(start({ unit: 'mmol/L', priority: 'urgent' }), 101,
    sample(101, 4500, { unit: 'mmol/L' })).event.priority, 'urgent')
  console.log('  ok   CGM threshold simulation: first sample, both directions, exact boundaries and reset')

  const opened = read(start(), 101).state
  for (const change of [{ revision: 2 }, ...foreign.map(binding => ({ binding }))]) {
    const rejected = step(opened, 112, command('pause', 112, change))
    assert.equal(rejected.gap, null)
    assert.equal(rejected.state, opened)
    assert.equal(step(rejected.state, 112).gap.kind, 'opened')
  }
  assert.equal(step(opened, 112, command('pause', 112)).gap, null)
  const buffered = step(start(), 105, sample(101, 4500, { receivedAt: 105 })).state
  for (const at of [102, 105, 109]) {
    assert.equal(step(buffered, 110, sample(at, 4500, { receivedAt: 110 })).event, null)
  }
  assert.equal(step(buffered, 110, sample(102, 3000, { receivedAt: 110 })).state.episode.episodeAt, 101)
  assert.equal(read(buffered, 110).event.kind, 'repeat')
  assert.equal(step(opened, 106).event, null, 'Elapsed time alone cannot repeat')
  assert.equal(read(opened, 105).event, null)
  const repeated = read(restart(opened), 106)
  assert.equal(repeated.event.kind, 'repeat')
  assert.equal(repeated.event.priority, 'urgent')
  assert.equal(repeated.event.episodeAt, 101)
  assert.equal(read(restart(repeated.state), 106).event, null)
  assert.equal(read(read(start({ repeat: null }), 101).state, 110).event, null)
  const firstAction = { episodeAt: 101, emittedAt: 101 }
  const oldAction = step(repeated.state, 107, command('ack', 107, firstAction))
  assert.equal(oldAction.state.episode.acknowledgedAt, null, 'A previous notification cannot silence a repeat')
  for (const change of [{ revision: 2 }, { episodeAt: 100 }, { issuedAt: 101 }, ...foreign.map(binding => ({ binding }))]) {
    const wrong = step(opened, 102, command('ack', 102, { ...firstAction, ...change }))
    assert.equal(read(wrong.state, 106).event.kind, 'repeat')
  }
  const ack = step(opened, 102, command('ack', 102, firstAction)).state
  const missed = read(restart(ack), 116)
  assert.equal(missed.gap.kind, 'missed')
  assert.equal(missed.event, null, 'Acknowledgement persists across a missed timer')
  const cleared = read(missed.state, 117, 3000)
  const reopened = read(cleared.state, 118)
  assert.equal(reopened.event.episodeAt, 118)
  const oldAck = step(reopened.state, 119, command('ack', 119, firstAction))
  assert.equal(read(oldAck.state, 123).event.kind, 'repeat')
  const timed = read(start({ repeat: { ...policy.repeat, acknowledgedForMs: 6 } }), 101).state
  const timedAck = step(timed, 102, command('ack', 102, firstAction)).state
  const duplicateAck = step(timedAck, 104, command('ack', 104, firstAction)).state
  assert.equal(duplicateAck.episode.acknowledgedAt, 102)
  assert.equal(read(duplicateAck, 107).event, null)
  assert.equal(step(duplicateAck, 108).event, null)
  assert.equal(step(duplicateAck, 108, sample(107, 4500, { receivedAt: 108 })).event, null)
  assert.equal(read(restart(duplicateAck), 108).event.kind, 'repeat')
  console.log('  ok   CGM threshold simulation: no timer repeats, restart, acknowledgement and old actions')

  const paused = step(opened, 102, command('pause', 102)).state
  assert.equal(read(paused, 108).event, null)
  assert.equal(step(restart(paused), 109).event, null)
  assert.equal(step(paused, 110, sample(108, 4500, { receivedAt: 110 })).event, null)
  assert.equal(read(paused, 109).event.kind, 'repeat')
  const duringNormal = read(paused, 104, 3000).state
  const duringCrossing = read(duringNormal, 105).state
  assert.equal(duringCrossing.episode, null)
  assert.equal(read(duringCrossing, 109).event.kind, 'opened')
  const strict = read(start({ afterPause: 'require-reset' }), 101).state
  const muted = step(strict, 102, command('pause', 102)).state
  assert.equal(read(read(muted, 104, 3000).state, 109).event, null)
  assert.equal(read(read(muted, 109, 3000).state, 110).event.kind, 'opened')
  const pausedAck = step(ack, 103, command('pause', 103)).state
  assert.equal(read(pausedAck, 110).event, null)
  assert.equal(read(step(opened, 103, command('pause', 102)).state, 106).event.kind, 'repeat')
  console.log('  ok   CGM threshold simulation: pause, buffered sample, resume and reset after pause')

  for (const ignored of [
    { origin: 'import' }, { origin: 'backfill' }, { origin: 'replay' }, { verified: false }, { verified: 'true' },
    { unit: 'mmol/L' }, { quality: 'invalid' }, { quality: undefined }, { measuredAt: 101 }, { receivedAt: 107 },
    { value: NaN }, { value: 0 }, { value: -1 }, { value: Infinity }, { value: '4500' },
    ...foreign.map(binding => ({ binding })),
  ]) {
    const ignoredRepeat = step(opened, 106, sample(106, 4500, ignored))
    assert.equal(ignoredRepeat.event, null)
    assert.equal(ignoredRepeat.state.monitor.lastFreshAt, 101)
    const ignoredReset = step(ack, 106, sample(106, 3000, ignored))
    assert.equal(ignoredReset.state.episode.acknowledgedAt, 102)
    assert.equal(read(ignoredReset.state, 107).event, null)
  }
  const delayed = step(opened, 120, sample(107, 4500, { receivedAt: 120 }))
  assert.equal(delayed.status, 'stale')
  assert.equal(delayed.event, null)
  assert.equal(delayed.gap.kind, 'opened')
  const rolledBack = step(opened, 99, sample(99))
  assert.equal(rolledBack.status, 'clock-rollback')
  assert.equal(rolledBack.event, null)
  assert.equal(step(restart(rolledBack.state), 106, sample(101)).event, null)
  const staleAck = step(opened, 120, command('ack', 120, firstAction))
  assert.equal(staleAck.state.episode.acknowledgedAt, null)
  for (const kind of ['connection-lost', 'warming', 'waiting', 'ended', 'access-revoked']) {
    const stopped = step(opened, 106, signal(106, kind))
    assert.equal(stopped.event, null)
    assert.equal(step(stopped.state, 107).event, null)
    assert.equal(step(stopped.state, 107, sample(105, 4500, { receivedAt: 107 })).event, null)
    if (kind === 'ended' || kind === 'access-revoked') {
      assert.equal(stopped.state.rule, null)
      assert.equal(stopped.state.episode, null)
      assert.equal(read(stopped.state, 110).event, null)
      assert.equal(step(opened, 99, signal(99, kind)).state.rule, null)
    }
  }
  const disabled = step(opened, 102, command('disable', 102)).state
  assert.equal(disabled.rule, null)
  assert.equal(read(disabled, 110).event, null)
  assert.equal(step(opened, 102, command('disable', 102, { revision: 2 })).state.rule.revision, 1)
  const rebound = startCgmMonitor(opened.monitor, { ...binding, generation: 2 }, 102, 10)
  assert.equal(step({ ...opened, monitor: rebound }, 103, sample(103, 4500, { binding: rebound.source.binding })).state.rule, null)
  console.log('  ok   CGM threshold simulation: trust, units, freshness, rollback, disconnect and revocation')
  return 0
}
