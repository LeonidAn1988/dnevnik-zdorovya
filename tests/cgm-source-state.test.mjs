import assert from 'node:assert/strict'
import { applyCgmSourceEvent, cgmSourceStatus, startCgmSource } from './build/api.mjs'

const start = Date.UTC(2026, 11, 5, 8)
const freshFor = 3 * 60_000
const at = seconds => start + seconds * 1000
const binding = { person: 'synthetic-person', session: 'synthetic-session', generation: 1, source: 'synthetic-source' }
const initial = () => startCgmSource(null, binding, start)
const status = (state, seconds) => cgmSourceStatus(state, at(seconds), freshFor)

const sample = (measured, received, origin = 'live') => ({
  kind: 'sample', origin, binding, measuredAt: at(measured), receivedAt: at(received),
})
const signal = (signal, received) => ({ kind: 'signal', signal, binding, receivedAt: at(received) })
const backfill = (active, received) => ({ kind: 'backfill', active, binding, receivedAt: at(received) })

/** Replays fixture frames synchronously without accessing a device, network, or wall clock. */
function replay(initialState, ...frames) {
  let state = initialState
  return frames.map(([seconds, event]) => {
    state = applyCgmSourceEvent(state, event, at(seconds))
    return state
  })
}

export function run() {
  const waiting = initial()
  assert.equal(status(waiting, 1), 'waiting')
  const [warming, filling, fromHistory, fromImport, fromReplay, live, done] = replay(waiting,
    [1, signal('warming', 1)],
    [2, backfill(true, 2)],
    [20, sample(19, 20, 'backfill')],
    [21, sample(20, 21, 'import')],
    [22, sample(21, 22, 'replay')],
    [25, sample(23, 24)],
    [26, backfill(false, 26)],
  )
  assert.equal(status(warming, 1), 'warming')
  assert.equal(filling.backfill, true)
  for (const historical of [fromHistory, fromImport, fromReplay]) {
    assert.equal(historical, filling, 'Historical data does not advance transport state or freshness')
    assert.equal(historical.lastLive, null)
  }
  assert.equal(live.backfill, true, 'A verified live sample may arrive during backfill')
  assert.deepEqual(live.lastLive, { measuredAt: at(23), receivedAt: at(24) })
  assert.equal(status(live, 25), 'live')
  assert.equal(done.backfill, false)
  assert.equal(done.lastLive, live.lastLive)
  assert.equal(applyCgmSourceEvent(done, backfill(true, 4), at(27)), done)
  console.log('  ok   CGM source: waiting and explicit warmup, backfill flag independent of live state')

  const [first, duplicate, reordered, oldReceipt, replayed, repeatedAtNewTime] = replay(waiting,
    [100, sample(80, 100)],
    [101, sample(80, 101)],
    [120, sample(79, 120)],
    [121, sample(90, 99)],
    [140, sample(140, 140, 'replay')],
    [150, sample(150, 150, 'backfill')],
  )
  assert.equal(status(first, 100), 'live')
  assert.equal(status(first, 260), 'live')
  assert.equal(status(first, 261), 'stale', 'Freshness is based on measuredAt and expires past the exact limit')
  assert.equal(status(first, 99), 'stale', 'A clock moved before the confirmed receipt cannot report fresh data')
  for (const ignored of [duplicate, reordered, oldReceipt, replayed, repeatedAtNewTime]) assert.equal(ignored, first)
  console.log('  ok   CGM source: duplicate and out-of-order frames cannot renew or rewind freshness')

  for (const invalid of [
    { ...sample(10, 10), measuredAt: NaN },
    { ...sample(10, 10), measuredAt: at(10) + 0.1 },
    { ...sample(10, 10), measuredAt: 0 },
    { ...sample(10, 10), receivedAt: Infinity },
    sample(11, 10),
    sample(100, 100),
    sample(-1, 10),
    signal('warming', 99),
    signal('bogus', 10),
    backfill('true', 10),
  ]) assert.equal(applyCgmSourceEvent(waiting, invalid, at(20)), waiting)
  assert.equal(applyCgmSourceEvent(waiting, sample(1, 2), 0), waiting)
  assert.throws(() => cgmSourceStatus(live, at(30), 0), RangeError)
  assert.throws(() => startCgmSource(null, { ...binding, generation: -1 }, start), RangeError)
  console.log('  ok   CGM source: invalid timestamps, future frames and invalid status inputs rejected')

  const [lost, staleBuffered, historical, resumed, delayedLoss, ended, lateLive, afterRevoke, afterWaiting] = replay(first,
    [101, signal('connection-lost', 101)],
    [102, sample(101, 102)],
    [103, sample(103, 103, 'backfill')],
    [106, sample(105, 106)],
    [107, signal('connection-lost', 104)],
    [111, signal('ended', 111)],
    [112, sample(112, 112)],
    [115, signal('access-revoked', 110)],
    [116, signal('waiting', 116)],
  )
  assert.equal(status(lost, 101), 'connection-lost')
  assert.equal(staleBuffered, lost)
  assert.equal(historical, lost)
  assert.equal(status(resumed, 106), 'live')
  assert.equal(delayedLoss, resumed)
  assert.equal(status(ended, 111), 'ended')
  assert.equal(lateLive, ended)
  assert.equal(status(afterRevoke, 115), 'access-revoked')
  assert.equal(afterRevoke.activityAt, ended.activityAt)
  assert.equal(afterWaiting, afterRevoke)
  const [revoked, receivedAfterRevocation] = replay(live,
    [27, signal('access-revoked', 21)],
    [28, sample(28, 28)],
  )
  assert.equal(revoked.backfill, false)
  assert.equal(receivedAfterRevocation, revoked)
  console.log('  ok   CGM source: explicit loss and genuine recovery, terminal completion and access revocation')

  const newBinding = { person: 'another-person', session: 'next-session', generation: 2, source: 'another-source' }
  const selected = startCgmSource(afterRevoke, newBinding, at(120))
  assert.equal(status(selected, 120), 'waiting')
  assert.equal(selected.lastLive, null)
  assert.equal(startCgmSource(selected, binding, at(121)), selected)
  assert.equal(startCgmSource(selected, { ...newBinding, person: binding.person }, at(121)), selected)
  for (const wrongBinding of [
    { ...newBinding, person: binding.person },
    { ...newBinding, session: binding.session },
    { ...newBinding, source: binding.source },
    { ...newBinding, generation: binding.generation },
    { ...newBinding, generation: 3 },
  ]) {
    assert.equal(applyCgmSourceEvent(selected, { ...sample(126, 128), binding: wrongBinding }, at(129)), selected)
    assert.equal(applyCgmSourceEvent(selected, { ...signal('access-revoked', 128), binding: wrongBinding }, at(129)), selected)
    assert.equal(applyCgmSourceEvent(selected, { ...backfill(true, 128), binding: wrongBinding }, at(129)), selected)
  }
  assert.equal(applyCgmSourceEvent(selected, signal('ended', 131), at(132)), selected)
  const newLive = applyCgmSourceEvent(selected, { ...sample(126, 128), binding: newBinding }, at(129))
  assert.equal(status(newLive, 129), 'live')
  console.log('  ok   CGM source: isolation by person, session, generation and source through switch')
  return 0
}
