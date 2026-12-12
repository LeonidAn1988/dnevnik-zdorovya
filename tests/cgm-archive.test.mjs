import assert from 'node:assert/strict'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { DEFAULT_SETTINGS, installWebPlatform, platform, useIndexedDbFactory } from './build/api.mjs'

const midnight = Date.UTC(2026, 9, 25)
const minute = 60_000
const alice = { id: 'alice', name: 'Synthetic A' }
const bob = { id: 'bob', name: 'Synthetic B' }
const settings = { ...DEFAULT_SETTINGS, people: [alice, bob], activePerson: alice.id }
const reading = { id: 'legacy-bp', kind: 'bp', ts: midnight, sys: 120, dia: 80, person: bob.id }
const schema = { source: 'juggluco-tsv', format: 1, unit: 'mg/dL' }
const sample = (n, ts) => ({ minute: n, measuredAt: ts, offsetMinutes: 120, value: 100 + n, rate: null, trend: 'NOT_DETERMINED' })
const alpha = 'alpha-2345'
const latest = 'latest-2345'

async function seedV8(factory) {
  const open = factory.open('omron-bp', 8)
  await new Promise((resolve, reject) => {
    open.onupgradeneeded = () => {
      const db = open.result
      db.createObjectStore('meta').put(settings, 'settings')
      db.createObjectStore('regimens', { keyPath: 'id' })
      db.createObjectStore('readings', { keyPath: 'id' }).add(reading)
      const claims = db.createObjectStore('cgmSessions', { keyPath: 'sensor' })
      claims.createIndex('person', 'person')
      const samples = db.createObjectStore('cgmSamples', { keyPath: ['sensor', 'minute'] })
      samples.createIndex('person', 'person')
      for (const [sensor, person, rows] of [
        [alpha, 'alice', [sample(1, midnight + minute), sample(2, midnight - minute), sample(3, midnight), sample(4, midnight + minute)]],
        [latest, 'alice', [sample(0, midnight + 2 * minute)]],
        ['other', 'bob', [sample(0, midnight)]],
        ['orphan', 'removed', [sample(0, midnight)]],
      ]) {
        claims.add({ sensor, person, unit: schema.unit })
        for (const row of rows) samples.add({ ...row, sensor, person, ...schema, importedAt: midnight })
      }
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => { open.result.close(); resolve() }
  })
}

export async function run() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange')
  Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: IDBKeyRange })
  try {
    const factory = new IDBFactory()
    await seedV8(factory)
    installWebPlatform()
    useIndexedDbFactory(factory)
    const storage = platform().storage
    const window = { from: midnight, to: midnight + minute }

    assert.deepEqual(await storage.allMeasurements(), [reading])
    const stored = await storage.listCgmSeries(alice.id)
    const byReference = ({ reference, ...series }) => {
      assert.match(reference, /^[a-f0-9]{12}$/)
      return series
    }
    assert.deepEqual(stored.map(byReference), [
      { sensor: latest, ...schema, count: 1, firstAt: midnight + 2 * minute, lastAt: midnight + 2 * minute },
      { sensor: alpha, ...schema, count: 4, firstAt: midnight - minute, lastAt: midnight + minute },
    ])
    const bobSeries = await storage.listCgmSeries(bob.id)
    assert.deepEqual(bobSeries.map(byReference), [
      { sensor: 'other', ...schema, count: 1, firstAt: midnight, lastAt: midnight },
    ])
    const oldRef = stored[1].reference
    assert.equal(new Set([...stored, ...bobSeries].map(item => item.reference)).size, 3)
    assert.deepEqual(await storage.listCgmSeries(alice.id), stored)
    useIndexedDbFactory(factory)
    assert.deepEqual(await storage.listCgmSeries(alice.id), stored)
    assert.deepEqual(await storage.readCgmSeries(alice.id, alpha, window, oldRef),
      { sensor: alpha, ...schema, samples: [sample(3, midnight)] })
    const full = await storage.readCgmSeries(alice.id, alpha, { from: midnight - minute, to: midnight + 2 * minute })
    assert.deepEqual(full.samples
      .map(row => row.minute), [2, 3, 1, 4], 'UTC ordering is independent of the primary minute key')
    assert.deepEqual(await storage.importCgmHistory(alice.id, full), { added: 0, identical: 4 })
    assert.deepEqual(await storage.listCgmSeries(alice.id), stored)
    assert.deepEqual((await storage.readCgmSeries(alice.id, alpha, { from: 0, to: 1 })).samples, [])
    await assert.rejects(storage.readCgmSeries(alice.id, alpha, { from: NaN, to: midnight }), /корректный период/)
    await assert.rejects(storage.readCgmSeries(alice.id, alpha, { from: window.to, to: window.from }), /корректный период/)
    assert.equal(await storage.readCgmSeries(bob.id, alpha, window, oldRef), null)
    assert.equal(await storage.readCgmSeries(alice.id, 'missing', window), null)
    assert.deepEqual(await storage.listCgmSeries('removed'), [])
    assert.equal(await storage.readCgmSeries('removed', 'orphan', window), null)
    await assert.rejects(storage.clearCgmHistory('removed', []), /Архив изменился/)
    assert.equal(await storage.countCgmSamples('removed'), 1, 'An invisible orphan must not be deleted')

    const [, stale] = await Promise.all([
      storage.clearCgmHistory(alice.id, stored),
      storage.readCgmSeries(alice.id, alpha, window, oldRef),
    ])
    assert.equal(stale, null, 'A read queued after clearing cannot return the prior series')
    assert.deepEqual(await storage.listCgmSeries(alice.id), [])
    const replacement = { sensor: alpha, ...schema, samples: [sample(17, midnight)] }
    await storage.importCgmHistory(alice.id, replacement)
    const [reimported] = await storage.listCgmSeries(alice.id)
    assert.notEqual(reimported.reference, oldRef)
    assert.equal(await storage.readCgmSeries(alice.id, alpha, window, oldRef), null)
    assert.deepEqual(await storage.readCgmSeries(alice.id, alpha, window, reimported.reference), replacement)
    await storage.clearCgmHistory(alice.id, [reimported])
    await storage.importCgmHistory(bob.id, replacement)
    assert.equal(await storage.readCgmSeries(alice.id, alpha, window), null)
    assert.deepEqual(await storage.readCgmSeries(bob.id, alpha, window), replacement)
    await storage.deletePerson(alice.id, settings)
    assert.deepEqual(await storage.listCgmSeries(alice.id), [])
    assert.equal(await storage.readCgmSeries(alice.id, alpha, window), null)
    console.log('  ok   v8 → v9 preserves history; local labels are stable and stale labels cannot read a reimported series')
    return 0
  } finally {
    if (previous) Object.defineProperty(globalThis, 'IDBKeyRange', previous)
    else delete globalThis.IDBKeyRange
  }
}
