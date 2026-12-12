/** Cross-check the Android monitor against the TypeScript implementation without a device or network. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const { outputFiles } = buildSync({
  entryPoints: [join(root, 'src/cgm/source-monitor.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node',
})
const { startCgmMonitor, stepCgmMonitor } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const vectors = []
const expected = []
const statuses = new Set()
const events = { opened: 0, recovered: 0, missed: 0, cancelled: 0 }
const identity = b => [b.person, b.source, b.session, b.generation]
let state = null

// Independent invariants catch shared mistakes in the two implementations.
function checkTransition(before, { state: after, status, event }) {
  if (status === 'start') {
    if (before) assert.ok(after.source.binding.generation >= before.source.binding.generation)
    return
  }
  assert.ok(after.checkedAt >= before.checkedAt)
  assert.ok(after.invalidThrough >= before.invalidThrough)
  assert.ok(!after.open || after.lastFreshAt !== null)
  if (!event) {
    assert.equal(after.open, before.open)
    return
  }
  assert.equal(event.generation, before.source.binding.generation)
  assert.equal(event.since, before.lastFreshAt + before.freshForMs + 1)
  assert.equal(event.observedAt, after.checkedAt)
  assert.ok(event.since <= event.observedAt)
  assert.equal(before.open, ['cancelled', 'recovered'].includes(event.kind))
  assert.equal(after.open, event.kind === 'opened')
  if (event.kind === 'opened') assert.ok(['stale', 'connection-lost'].includes(status))
  else if (event.kind === 'cancelled') assert.ok(['ended', 'access-revoked', 'waiting', 'warming'].includes(status))
  else assert.equal(status, 'live')
}

// Compare the entire checkpoint, not just the visible status. Zero represents an absent timestamp.
function vector(input, run) {
  vectors.push(input.join('\t'))
  let result
  try {
    result = run()
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    expected.push('invalid')
    return
  }
  checkTransition(state, result)
  state = result.state
  const { source: s } = state
  const { status, event } = result
  statuses.add(status)
  if (event) events[event.kind]++
  expected.push([
    ...identity(s.binding), s.startedAt, state.freshForMs, s.signal, s.activityAt,
    s.lastLive?.measuredAt ?? 0, s.lastLive?.receivedAt ?? 0, s.backfill, s.backfillAt,
    state.checkedAt, state.invalidThrough, state.lastFreshAt ?? 0, state.open, status,
    event?.kind ?? '-', event?.generation ?? 0, event?.since ?? 0, event?.observedAt ?? 0,
  ].join('\t'))
}

function start(binding, now, limit) {
  vector(['start', now, ...identity(binding), limit], () => ({
    state: startCgmMonitor(state, binding, now, limit), status: 'start',
  }))
}

function tick(now) {
  vector(['tick', now], () => stepCgmMonitor(state, now))
}

function frame(now, kind, detail, measuredAt = 0, receivedAt = now, binding = state.source.binding) {
  const value = kind === 'signal' ? { signal: detail } : kind === 'backfill' ? { active: detail } : { origin: detail }
  vector(['frame', now, ...identity(binding), receivedAt, kind, detail, measuredAt], () =>
    stepCgmMonitor(state, now, { ...value, kind, measuredAt, receivedAt, binding }))
}

const initial = { person: 'TEST_A', source: 'SOURCE', session: 'SESSION', generation: 1 }
const unsafe = Number.MAX_SAFE_INTEGER + 1
for (const binding of [
  { person: '\ufeff' }, { source: '\u00a0' }, { session: '' }, { generation: -1 }, { generation: unsafe },
]) start({ ...initial, ...binding }, 100, 10)
for (const value of [0, -1, unsafe]) {
  start(initial, value, 10)
  start(initial, 100, value)
}
start(initial, 100, 10)
for (const value of [0, -1, unsafe]) tick(value)
tick(100)
frame(101, 'signal', 'warming')
frame(102, 'backfill', true)
frame(115, 'sample', 'live', 110)
tick(112)
tick(115)
frame(116, 'sample', 'live', 115)
frame(117, 'sample', 'live', 116)
frame(118, 'signal', 'connection-lost')
tick(126)
for (const origin of ['import', 'backfill', 'replay']) frame(127, 'sample', origin, 127)
frame(127, 'backfill', false)
tick(127)
tick(128)
frame(130, 'sample', 'live', 129)
frame(150, 'sample', 'live', 150)
tick(161)
frame(95, 'signal', 'ended', 0, 170)
frame(166, 'signal', 'access-revoked', 0, 90)
frame(180, 'sample', 'live', 180)
start(initial, 180, 10)
start({ ...initial, person: 'TEST_B', generation: 2 }, 180, 10)
start(initial, 181, 10)
frame(182, 'sample', 'live', 182, 182, initial)
frame(182, 'signal', 'access-revoked', 0, 182, initial)
frame(182, 'sample', 'live', 182)
tick(193)
frame(190, 'signal', 'access-revoked')
assert.deepEqual(events, { opened: 3, recovered: 1, missed: 1, cancelled: 2 })

// Seeded sequences cover tied callbacks, invalid timestamps, clock rollback, stale timers,
// partial binding mismatches and session changes. All durations are artificial.
let seed = 0x7ad319
const random = max => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return Math.floor(seed / 2 ** 32 * max)
}
const pick = items => items[random(items.length)]
for (let generation = 3; generation < 203; generation++) {
  let time = Date.UTC(2026, 11, 12) + generation * 10_000
  const binding = { ...initial, person: pick(['TEST_A', 'TEST_B']), generation }
  const limit = 1 + random(30)
  start(binding, time, limit)
  for (let i = 0; i < 80; i++) {
    time += pick([-4, 0, 1, 5, 10, limit, limit + 1])
    const actor = random(5) ? binding : pick([
      { ...binding, person: 'OTHER' }, { ...binding, source: 'OTHER' },
      { ...binding, session: 'OTHER' }, { ...binding, generation: generation - 1 },
    ])
    const received = random(4) ? time : pick([time - 4, time + 1, state.source.activityAt, 0, unsafe])
    const measured = random(3) ? received : pick([received - 8, received + 1, state.lastFreshAt ?? 0, 0, unsafe])
    const kind = pick(['tick', 'sample', 'sample', 'sample', 'signal', 'backfill', 'tick'])
    if (kind === 'tick') tick(time)
    else if (kind === 'sample') {
      frame(time, kind, random(3) ? 'live' : pick(['import', 'replay', 'backfill', 'unknown']), measured, received, actor)
    } else if (kind === 'signal') {
      const signal = i > 65 ? pick(['ended', 'access-revoked']) : pick(['warming', 'waiting', 'connection-lost', 'unknown'])
      frame(time, kind, signal, 0, received, actor)
    } else frame(time, kind, pick([true, false, 'unknown']), 0, received, actor)
  }
}

const dir = mkdtempSync(join(tmpdir(), 'omron-cgm-parity-'))
try {
  const pkg = 'io.github.leonidan1988.omronbp.cgm'
  execFileSync('javac', ['--release', '21', '-Xlint:all', '-Werror', '-encoding', 'UTF-8', '-d', dir,
    join(root, 'android/app/src/main/java', ...pkg.split('.'), 'CgmMonitor.java'),
    join(root, 'tests/native/CgmParity.java'),
  ], { stdio: 'inherit' })
  const rows = execFileSync('java', ['-cp', dir, pkg + '.CgmParity'], {
    input: vectors.join('\n') + '\n', encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  }).trimEnd().split(/\r?\n/)
  assert.equal(rows.length, expected.length)
  for (const [i, line] of rows.entries()) {
    assert.equal(line, expected[i], 'CGM parity step ' + (i + 1) + ': ' + vectors[i])
  }
  statuses.delete('start')
  console.log('  ok   CGM Java/TypeScript parity', JSON.stringify({
    steps: vectors.length, statuses: [...statuses].sort(), events,
  }))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
