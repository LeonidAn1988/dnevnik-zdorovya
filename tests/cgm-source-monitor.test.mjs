import assert from 'node:assert/strict'
import { startCgmMonitor, stepCgmMonitor } from './build/api.mjs'

// Relative times in synthetic milliseconds. No assumed sampling interval.
const binding = { person: 'TEST_PERSON', session: 'TEST_SESSION', generation: 1, source: 'TEST_SOURCE' }
const initial = () => startCgmMonitor(null, binding, 100, 10)
const restart = state => JSON.parse(JSON.stringify(state))
const sample = (measuredAt, receivedAt = measuredAt, origin = 'live') =>
  ({ binding, kind: 'sample', origin, measuredAt, receivedAt })
const signal = (signal, receivedAt) => ({ binding, kind: 'signal', signal, receivedAt })
const step = stepCgmMonitor

export function run() {
  const waiting = initial()
  assert.throws(() => startCgmMonitor(null, binding, 100, 0), RangeError)
  assert.throws(() => step(waiting, NaN), RangeError)
  const warming = step(waiting, 110, signal('warming', 110))
  assert.equal(step(warming.state, 300).event, null)
  const delayed = step(warming.state, 200, sample(115, 200))
  assert.equal(delayed.status, 'stale')
  assert.equal(step(delayed.state, 220).event, null, 'Never armed by a stale first frame')

  const first = step(waiting, 115, sample(110, 115))
  assert.equal(first.status, 'live')
  assert.equal(step(first.state, 120).event, null)
  const expired = step(first.state, 121)
  assert.equal(expired.status, 'stale')
  assert.deepEqual(expired.event, { kind: 'opened', generation: 1, since: 121, observedAt: 121 })
  const again = step(restart(expired.state), 130)
  assert.equal(again.event, null, 'No duplicate after restart')
  const caughtUp = step(again.state, 131, sample(130, 131))
  assert.deepEqual(caughtUp.event, { kind: 'recovered', generation: 1, since: 121, observedAt: 131 })
  assert.equal(caughtUp.state.open, false)
  assert.equal(step(caughtUp.state, 131, sample(130, 131)).event, null)
  assert.equal(step(caughtUp.state, 150).event.since, 141, 'Separate episode after recovery')

  const missed = step(restart(first.state), 135, sample(132, 134))
  assert.deepEqual(missed.event, { kind: 'missed', generation: 1, since: 121, observedAt: 135 })
  assert.equal(missed.state.open, false)
  assert.equal(step(restart(missed.state), 136, sample(132, 134)).event, null)
  console.log('  ok   CGM monitor: first live, expiry boundary, restart, recovery and missed timer')

  const loss = step(first.state, 116, signal('connection-lost', 116))
  assert.equal(loss.status, 'connection-lost')
  assert.equal(loss.event, null, 'Connection status is separate from the data deadline')
  const onTime = step(loss.state, 120, sample(120))
  assert.equal(onTime.status, 'live')
  assert.equal(onTime.event, null)
  assert.equal(step(onTime.state, 121).event, null, 'Timer for the previous reading is obsolete')
  assert.equal(step(onTime.state, 131).event.since, 131)
  const tooLate = step(first.state, 150, sample(130, 150))
  assert.deepEqual(tooLate.event, { kind: 'opened', generation: 1, since: 121, observedAt: 150 })
  assert.equal(step(restart(tooLate.state), 151).event, null, 'Delayed live data cannot shift the original gap')
  for (const ignored of [
    sample(110, 123), sample(130, 123), sample(122, 123, 'import'), sample(122, 123, 'backfill'),
    sample(122, 123, 'replay'), { binding, kind: 'backfill', active: true, receivedAt: 123 },
    { ...sample(122, 123), binding: { ...binding, person: 'OTHER' } },
  ]) {
    const before = step(loss.state, 123, ignored)
    assert.equal(before.event, null)
    assert.equal(step(before.state, 124).event.since, 121)
    const during = step(expired.state, 123, ignored)
    assert.equal(during.event, null)
    assert.equal(during.state.open, true)
  }
  const older = step(expired.state, 150, sample(130, 150))
  assert.equal(older.state.open, true)
  assert.deepEqual(step(older.state, 155, sample(151, 155)).event,
    { kind: 'recovered', generation: 1, since: 121, observedAt: 155 })
  const rollback = step(restart(expired.state), 119, sample(118, 119))
  assert.equal(rollback.status, 'clock-rollback')
  assert.equal(rollback.event, null)
  assert.deepEqual(rollback.state.source, expired.state.source)
  assert.equal(step(rollback.state, 122).status, 'stale')
  const rolledWhileFresh = step(first.state, 112)
  const caughtClock = step(restart(rolledWhileFresh.state), 115)
  assert.equal(caughtClock.status, 'clock-rollback', 'The previous live sample cannot revive on catch-up')
  assert.equal(step(caughtClock.state, 116, sample(115, 116)).status, 'clock-rollback')
  assert.equal(step(caughtClock.state, 117, sample(116, 117)).status, 'live')
  for (const reason of ['ended', 'access-revoked']) {
    for (const received of [95, 108]) {
      const terminal = signal(reason, received)
      const stopped = step(first.state, 95, terminal)
      assert.equal(stopped.status, reason)
      assert.equal(step(restart(stopped.state), 119, sample(119)).status, reason)
      const foreign = { ...terminal, binding: { ...binding, generation: 0 } }
      assert.equal(step(first.state, 95, foreign).status, 'clock-rollback')
      assert.equal(step(restart(expired.state), 95, terminal).event.kind, 'cancelled')
    }
  }
  for (const invalid of [NaN, 0, 100.5]) {
    assert.equal(step(first.state, 116, signal('access-revoked', invalid)).status, 'live')
  }
  const lateWait = step(expired.state, 125, signal('waiting', 115))
  assert.equal(lateWait.state.open, true, 'An equal-time signal cannot disarm the last accepted reading')
  assert.equal(lateWait.event, null)
  console.log('  ok   CGM monitor: loss, ignored frames, stale callbacks and clock rollback')

  for (const reason of ['ended', 'access-revoked', 'warming', 'waiting']) {
    const at = reason === 'access-revoked' ? 119 : 125
    const stop = step(expired.state, at, signal(reason, at))
    assert.equal(stop.status, reason)
    assert.equal(stop.event.kind, 'cancelled')
    assert.equal(stop.state.open, false)
    assert.equal(step(stop.state, 135).event, null)
    if (reason === 'ended' || reason === 'access-revoked') {
      assert.equal(step(stop.state, 135, sample(134)).status, reason)
    }
  }
  assert.equal(startCgmMonitor(expired.state, binding, 150, 1000), expired.state)
  const nextBinding = { ...binding, generation: 2 }
  const next = startCgmMonitor(expired.state, nextBinding, 150, 10)
  assert.equal(next.open, false)
  assert.equal(step(next, 160, sample(160)).status, 'waiting')
  const resumed = step(next, 161, { ...sample(161), binding: nextBinding })
  assert.equal(resumed.event, null)
  assert.equal(step(resumed.state, 175).event.generation, 2)
  console.log('  ok   CGM monitor: suspension, terminal states and binding generations')
  return 0
}
