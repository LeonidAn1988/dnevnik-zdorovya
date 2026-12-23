import assert from 'node:assert/strict'
import { build } from 'esbuild'

const output = await build({
  entryPoints: ['src/online/snapshot.ts'],
  write: false,
  bundle: true,
  format: 'esm',
})
const { project, decodeSnapshot, linkStatus, DAY } = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64')
)
const now = Date.now()
const sugar = { person: 'owner', kind: 'glucose', ts: now, mmol: 6.7, note: 'private', id: 'local' }
const bp = { person: 'owner', kind: 'bp', ts: now - 120, sys: 120, dia: 74, bpm: null, deviceId: 'device' }
const samples = [{ ts: now - 10000, value: 93, unit: 'mg/dL', sensor: 'sensor' }]
const list = [
  sugar,
  bp,
  { ...sugar, person: 'other' },
  { ...sugar, person: undefined },
  { ...bp, ts: now - DAY },
  { ...bp, ts: now + 1 },
]
const snapshot = project('owner', list, samples, true, true, now)
assert.deepEqual(snapshot, {
  version: 1,
  sentAt: now,
  glucose: [{ ts: now, mmol: 6.7 }],
  pressure: [{ ts: now - 120, sys: 120, dia: 74, bpm: null }],
  archive: [{ ts: now - 10000, value: 93, unit: 'mg/dL' }],
})
assert.deepEqual(decodeSnapshot(JSON.stringify(snapshot)), snapshot)
assert.equal(decodeSnapshot('not json'), null)
for (const patch of [
  { sentAt: -2 },
  { pressure: [null] },
  { version: 2 },
  { pressure: [{ ...bp, ts: now + 1 }] },
  { glucose: [{ ...sugar, mmol: '3,5' }] },
  { archive: [{ ...samples[0], unit: 'x' }] },
  { glucose: Array(101).fill(sugar) },
]) {
  assert.equal(decodeSnapshot(JSON.stringify({ ...snapshot, ...patch })), null)
}
for (const enabled of [false, true]) {
  const view = project('owner', list, samples, !enabled, enabled, now)
  assert.equal(view.pressure.length, Number(!enabled))
  assert.equal(view.glucose.length, Number(enabled))
  assert.equal(view.archive.length, Number(enabled))
}
assert.equal(project('owner', [], [], true, true, now).glucose.length, 0)
assert.equal(linkStatus(snapshot, now + 45001), 'stale')
assert.equal(linkStatus(snapshot, now - 16000), 'clock')
assert.equal(linkStatus(snapshot, now + 45000), 'recent')
console.log('OK · владелец, отсутствие лишних полей, время, границы окна, типы и состав дневников')
const background = { ...snapshot, background: true, heartbeatAt: now + 240000 }
assert.equal(linkStatus(background, now + 240001), 'recent')
assert.equal(linkStatus(background, now + 290000), 'stale')
const nativePoint = { ...samples[0], ts: now + 239000, receivedAt: now + 239999 }
const decoded = decodeSnapshot(JSON.stringify({ ...background, nativePoint }))
assert.equal(decoded.sentAt, now)
assert.equal(decoded.nativePoint.ts, nativePoint.ts)
assert.equal(decoded.nativePoint.sensor, undefined)
for (const patch of [
  { heartbeatAt: undefined },
  { background: undefined },
  { heartbeatAt: now - 1 },
  { heartbeatAt: now + 3600000 },
  { nativePoint: { ...nativePoint, unit: 'x' } },
  { nativePoint: { ...nativePoint, receivedAt: now } },
  { nativePoint: { ...nativePoint, ts: now - 1 } },
  { nativePoint: { ...nativePoint, receivedAt: now + 250000 } },
])
  assert.equal(decodeSnapshot(JSON.stringify({ ...background, ...patch })), null)
