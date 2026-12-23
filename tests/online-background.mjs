import assert from 'node:assert/strict'
import { build } from 'esbuild'

const output = await build({
  entryPoints: ['src/online/background.ts'],
  write: false,
  bundle: true,
  format: 'esm',
})
const { BackgroundSession } = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64')
)
globalThis.document = { hidden: false }
const host = { id: 'a', revision: 2, paired: true }
const packet = () => ({ writer: host, owner: 'one', text: 'synthetic', bp: true, glucose: false })
const active = { active: true, id: 'a', expiresAt: Date.now() + 900000 }
let calls = []
let response = active
let activity
const service = {
  async start(p) {
    calls.push('start')
    assert.deepEqual(p, packet())
    return response
  },
  async update(p) {
    calls.push('update')
    assert.deepEqual(p, packet())
    return response
  },
  async stop() {
    calls.push('stop')
    return { active: false }
  },
  async status() {
    calls.push('status')
    return response
  },
}
const run = (check) => new BackgroundSession((a) => (activity = a), service, check)
const granted = async () => true
await run(async () => false).start(packet)
assert.match(activity.message, /уведомления/)
document.hidden = true
await run(granted).start(packet)
document.hidden = false
await run(granted).start(() => undefined)
assert.equal(calls.length, 0)
let allow
const permission = new Promise((resolve) => (allow = resolve))
const session = run(() => permission)
const pending = session.start(packet)
session.stop()
allow(true)
await pending
assert.deepEqual(calls, ['stop'])
calls = []
const link = run(granted)
await link.start(packet)
await link.start(packet)
assert.equal(link.running, true)
await link.refresh({ ...host }, packet())
await link.refresh(host, packet())
response = { ...active, revision: 7 }
await link.refresh(host)
assert.equal(host.revision, 7)
response = { ...active, revision: 3 }
await link.refresh(host)
assert.equal(host.revision, 7)
assert.deepEqual(calls, ['start', 'update', 'status', 'status'])
response = { ...active, id: 'other', revision: 30 }
await link.refresh(host)
assert.equal(host.revision, 7)
assert.equal(link.running, false)
assert.equal(calls.at(-1), 'stop')
response = active
await link.start(packet)
response = { active: false, id: 'a', revision: 9, error: 'expired' }
await link.refresh(host)
assert.equal(host.revision, 9)
assert.match(activity.message, /закончилось/)
response = active
await link.start(packet)
const delayed = link.refresh(host)
link.stop()
await delayed
assert.equal(link.running, false)
assert.equal(activity.active, false)
console.log('OK · explicit permission, delayed consent, revocation, owner isolation, expiry, version handoff')
