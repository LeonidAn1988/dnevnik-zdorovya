import assert from 'node:assert/strict'
import { createCgmDemo, stepCgmDemo } from './build/api.mjs'

const minute = 60_000
const person = 'SYNTHETIC_OWNER'
const step = (state, type) => stepCgmDemo(state, { type })
const prefer = (state, key, value = true) => stepCgmDemo(state, { type: 'preference', key, value })
const permission = (state, value) => stepCgmDemo(state, { type: 'permission', value })
const kinds = state => state.events.map(entry => entry.kind)
const enabled = state => prefer(prefer(state, 'gap'), 'recovery')
const off = { gap: false, recovery: false }

function frozen(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value)
    for (const nested of Object.values(value)) frozen(nested)
  }
  return value
}

function checkWindow(state) {
  assert.ok(state.readings.length > 0 && state.readings.length <= 31)
  let previous = state.now - 30 * minute - 1
  for (const row of state.readings) {
    assert.ok(row.at > previous && row.at <= state.now)
    assert.equal((state.now - row.at) % minute, 0)
    assert.ok(Number.isFinite(row.value) && row.value > 0)
    previous = row.at
  }
  assert.equal(state.monitor.checkedAt, state.now)
  assert.equal(state.monitor.open, state.gap)
}

export function run() {
  const initial = frozen(createCgmDemo(person))
  assert.deepEqual(initial, createCgmDemo(person))
  assert.equal(new Date(initial.now).toISOString().slice(11, 16), '10:30')
  assert.equal(initial.person, person)
  assert.equal(initial.status, 'live')
  assert.equal(initial.monitor.lastFreshAt, initial.now)
  assert.equal(initial.gap, false)
  assert.equal(initial.notice, null)
  assert.equal(initial.permission, 'allowed')
  assert.deepEqual(initial.preferences, off)
  assert.deepEqual(kinds(initial).filter(k => k === 'opened' || k === 'recovered'), ['recovered', 'opened'])
  assert.equal(initial.readings.length, 10)
  checkWindow(initial)
  const next = step(initial, 'next')
  assert.equal(next.now, initial.now + minute)
  assert.equal(next.readings.length, initial.readings.length + 1)
  assert.equal(next.readings.at(-1).at, next.now)
  const second = createCgmDemo('SECOND')
  assert.deepEqual(step({ ...enabled(initial), person: 'SECOND' }, 'lose'), second)
  assert.deepEqual(step(enabled(initial), 'reset'), initial)
  assert.deepEqual(initial, createCgmDemo(person))
  console.log('  ok   CGM demo: fixed timeline, profile boundary and repeatable reset')

  const lost = frozen(step(enabled(initial), 'lose'))
  assert.equal(lost.now, initial.now + 6 * minute)
  assert.equal(lost.status, 'connection-lost')
  assert.equal(lost.gap, true)
  assert.equal(lost.notice, 'gap')
  assert.deepEqual(kinds(lost).slice(0, 3), ['preview-gap', 'opened', 'lost'])
  assert.equal(step(lost, 'lose'), lost)
  assert.equal(step(lost, 'miss'), lost)
  const filled = frozen(step(lost, 'backfill'))
  assert.equal(filled.status, 'connection-lost')
  assert.equal(filled.gap, true)
  assert.equal(filled.monitor.lastFreshAt, initial.now)
  assert.equal(filled.readings.at(-1).at, filled.now)
  assert.equal(filled.readings.length, initial.readings.length + 12)
  assert.deepEqual(filled.readings.filter(row => row.origin === 'live'), initial.readings)
  assert.equal(filled.readings.filter(row => row.origin === 'backfill').length, 12)
  assert.equal(filled.readings.at(-1).origin, 'backfill')
  assert.equal(filled.notice, 'gap')
  assert.equal(kinds(filled)[0], 'backfill')
  assert.equal(step(filled, 'backfill'), filled)
  checkWindow(filled)
  const restored = step(filled, 'restore')
  assert.equal(restored.gap, false)
  assert.equal(restored.status, 'live')
  assert.equal(restored.monitor.lastFreshAt, restored.now)
  assert.equal(restored.readings.at(-1).origin, 'live')
  assert.equal(restored.notice, 'recovery')
  assert.deepEqual(kinds(restored).slice(0, 3), ['preview-recovery', 'recovered', 'sample'])
  assert.equal(step(restored, 'restore'), restored)
  assert.deepEqual(step(filled, 'next'), restored)
  const missed = step(restored, 'miss')
  assert.equal(missed.status, 'live')
  assert.equal(missed.gap, false)
  assert.equal(missed.notice, null)
  assert.deepEqual(kinds(missed).slice(0, 2), ['missed', 'sample'])
  assert.equal(step(missed, 'backfill').monitor.lastFreshAt, missed.now)
  console.log('  ok   CGM demo: one gap, idempotent backfill, fresh recovery and missed interval')

  const stale = step(enabled(initial), 'silent')
  assert.equal(stale.status, 'stale')
  assert.equal(stale.monitor.source.signal, 'receiving')
  assert.equal(stale.gap, true)
  assert.equal(stale.notice, 'gap')
  assert.deepEqual(kinds(stale).slice(0, 3), ['preview-gap', 'opened', 'recovery-on'])
  assert.equal(step(stale, 'silent'), stale)
  assert.equal(step(step(stale, 'backfill'), 'restore').notice, 'recovery')
  const waiting = step(step(stale, 'end'), 'wait')
  assert.equal(waiting.status, 'waiting')
  assert.deepEqual(waiting.readings, [])
  assert.deepEqual(waiting.preferences, off)
  const warming = step(enabled(waiting), 'warm')
  assert.equal(warming.status, 'warming')
  for (const stage of [waiting, warming]) {
    assert.equal(stage.monitor.lastFreshAt, null)
    assert.equal(stage.notice, null)
    for (const type of ['backfill', 'lose', 'silent', 'miss', 'restore', 'wait']) assert.equal(step(stage, type), stage)
    const first = step(stage, 'next')
    assert.equal(first.status, 'live')
    assert.equal(first.notice, null)
    const history = step(step(first, 'silent'), 'backfill')
    assert.equal(history.readings[0].at, first.now, 'No invented samples before the first measurement')
  }
  console.log('  ok   CGM demo: silent timeout, waiting and warm-up stay distinct from a confirmed signal loss')

  const quiet = step(initial, 'lose')
  assert.equal(quiet.notice, null)
  assert.equal(kinds(quiet)[0], 'skipped')
  assert.equal(quiet.events[0].signal, 'gap')
  assert.equal(step(quiet, 'restore').events[0].signal, 'recovery')
  assert.equal(prefer(quiet, 'gap').notice, null, 'No retrospective preview')
  assert.equal(step(prefer(quiet, 'recovery'), 'restore').notice, 'recovery')
  assert.equal(prefer(lost, 'gap', false).notice, null)
  assert.equal(prefer(lost, 'recovery', false).notice, 'gap')
  assert.equal(step(prefer(lost, 'recovery', false), 'restore').notice, null)
  const preview = step(initial, 'test')
  assert.equal(preview.notice, 'test')
  assert.deepEqual(preview.preferences, off)
  assert.equal(kinds(preview)[0], 'preview-test')
  const dismissed = step(preview, 'dismiss')
  assert.equal(dismissed.notice, null)
  assert.equal(kinds(dismissed)[0], 'dismissed')
  assert.equal(step(dismissed, 'dismiss'), dismissed)
  for (const reason of ['denied', 'muted']) {
    const blocked = permission(preview, reason)
    assert.equal(blocked.notice, null)
    assert.equal(kinds(blocked)[0], 'permission-' + reason)
    const blockedLoss = step(enabled(blocked), 'lose')
    for (const [signal, s] of [['test', step(blocked, 'test')], ['gap', blockedLoss], ['recovery', step(blockedLoss, 'restore')]]) {
      assert.equal(s.events[0].signal, signal)
      assert.equal(s.notice, null)
      assert.equal(kinds(s)[0], 'blocked-' + reason)
    }
    let truncated = blockedLoss
    for (let i = 0; i < 99; i++) truncated = step(truncated, 'test')
    assert.deepEqual(truncated.events.at(-1), blockedLoss.events[0])
    assert.equal(truncated.events.at(-1).signal, 'gap')
    const allowed = permission(blockedLoss, 'allowed')
    assert.equal(allowed.notice, null)
    assert.equal(step(allowed, 'restore').notice, 'recovery')
  }
  console.log('  ok   CGM demo: prospective settings, in-app test, permission and channel blocks')

  for (const [action, status] of [['end', 'ended'], ['revoke', 'access-revoked']]) {
    const stopped = step(lost, action)
    assert.equal(stopped.status, status)
    assert.equal(stopped.gap, false)
    assert.equal(stopped.notice, null)
    assert.deepEqual(stopped.preferences, off)
    for (const ignored of ['next', 'lose', 'restore', 'backfill', 'miss', 'end', 'revoke']) {
      assert.equal(step(stopped, ignored), stopped)
    }
    assert.equal(prefer(stopped, 'gap'), stopped)
    const restarted = step(permission(stopped, 'denied'), 'restart')
    assert.equal(restarted.monitor.source.binding.generation, initial.monitor.source.binding.generation + 1)
    assert.notEqual(restarted.monitor.source.binding.session, initial.monitor.source.binding.session)
    assert.equal(restarted.status, 'live')
    assert.equal(restarted.readings.length, 1)
    assert.equal(restarted.monitor.lastFreshAt, restarted.now)
    assert.equal(restarted.permission, 'denied')
    assert.deepEqual(restarted.preferences, off)
    assert.equal(restarted.notice, null)
    assert.equal(step(restarted, 'restart'), restarted)
    assert.deepEqual(step(restarted, 'reset'), initial)
  }
  const cleared = step(lost, 'clear')
  assert.deepEqual(cleared, { ...lost, events: [] })
  assert.ok(step(cleared, 'restore').events.at(-1).id > lost.events[0].id)
  console.log('  ok   CGM demo: terminal states, explicit restart without consent and journal-only clear')

  let full = step(initial, 'backfill')
  const first = full.readings[0].at
  while (full.now < first + 30 * minute) full = step(full, 'next')
  assert.equal(full.readings.length, 31)
  assert.equal(full.readings[0].at, first, 'Exact boundary stays visible')
  full = step(full, 'next')
  assert.equal(full.readings[0].at, first + minute)
  for (let i = 0; i < 500; i++) {
    const action = ['next', 'miss', 'lose', 'backfill', 'restore'][i % 5]
    const lastFresh = full.monitor.lastFreshAt
    full = step(full, action)
    checkWindow(full)
    if (action === 'backfill') {
      assert.equal(full.readings.length, 31, 'Refill begins at the window boundary even after earlier holes')
      assert.equal(full.monitor.lastFreshAt, lastFresh)
    }
  }
  assert.equal(full.events.length, 100)
  for (const [i, event] of full.events.entries()) {
    const suppressed = event.kind === 'skipped' || event.kind.startsWith('blocked-')
    assert.deepEqual(Object.keys(event).sort(), suppressed ? ['at', 'id', 'kind', 'signal'] : ['at', 'id', 'kind'])
    assert.equal(event.id, full.sequence - i)
    assert.ok(event.at <= (i === 0 ? full.now : full.events[i - 1].at))
  }
  assert.equal(JSON.stringify(full.events).includes(person), false)
  console.log('  ok   CGM demo: inclusive 30-minute window and latest 100 technical events, no readings or owner')
  return 0
}
