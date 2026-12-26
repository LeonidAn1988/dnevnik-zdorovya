import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import {
  installWebPlatform, useIndexedDbFactory, DEFAULT_SETTINGS, saveSettings,
  addNewMeasurements, getAllMeasurements, putMeasurements, deleteMeasurement,
  deviceMeasurementId, glucoseMeterIds, parseGlucoseMeasurement, readAllGlucoseRecords,
} from './build/api.mjs'

const packet = (n, value) => Uint8Array.of(7, n, 0, 234, 7, 8, 10, 7, 5, 0, 0, 0, value, 192, 17)
const meter = packets => {
  const receive = {}
  return {
    async getCharacteristic(uuid) {
      return {
        async startNotifications(callback) { receive[uuid.slice(4, 8)] = callback },
        async stopNotifications() {},
        async writeValue() {
          packets.forEach(receive['2a18'])
          receive['2a52'](Uint8Array.of(6, 0, 1, 1))
        },
      }
    },
  }
}

export async function run() {
  installWebPlatform()
  const fresh = async () => {
    useIndexedDbFactory(new IDBFactory())
    await saveSettings({ ...DEFAULT_SETTINGS, activePerson: 'a', people: [
      { id: 'a', name: 'Анна' }, { id: 'b', name: 'Борис' },
    ] })
  }
  async function reading(person, device, value, n = 1) {
    const record = parseGlucoseMeasurement(packet(n, value))
    const key = await glucoseMeterIds(device)
    return { kind: 'glucose', id: key(record), ts: record.date.getTime(), mmol: record.mmol,
      user: 1, person, device, source: 'device', context: 'unknown' }
  }
  const a = await reading('a', 'meter-A', 55)
  const b = await reading('b', 'meter-B', 67)
  const second = await reading('a', 'meter-A', 55, 2)
  assert.equal(a.ts, b.ts)
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.id, second.id)
  assert.equal(a.id.includes(a.device), false)
  await assert.rejects(glucoseMeterIds(''), /не распознан/)
  await fresh()
  const results = await Promise.all([[a, a], [b], [a, b]].map(rows => addNewMeasurements(rows)))
  assert.equal(results.flat().length, 2)
  assert.deepEqual((await getAllMeasurements()).map(x => [x.person, x.mmol]).sort(), [['a', 5.5], ['b', 6.7]])
  assert.deepEqual(await addNewMeasurements([{ ...a, user: 2, context: 'after-meal' }]), [])
  assert.equal((await addNewMeasurements([second])).length, 1)
  await deleteMeasurement(a.id)
  assert.deepEqual(await addNewMeasurements([a, b, second]), [])
  assert.equal((await getAllMeasurements()).length, 2)

  await fresh()
  await addNewMeasurements([a])
  for (const [incoming, error] of [
    [{ ...a, mmol: 5.6 }, /отличается/], [{ ...a, person: 'b' }, /принадлежит/],
    [{ ...a, device: 'substituted' }, /источники/], [{ ...a, person: undefined }, /профиль/],
    [{ ...a, person: 'deleted' }, /Состав семьи/],
  ]) {
    await assert.rejects(addNewMeasurements([b, incoming]), error)
    assert.deepEqual((await getAllMeasurements()).map(x => x.id), [a.id])
  }
  await assert.rejects(addNewMeasurements([b, { ...b, mmol: 6.8 }]), /отличается/)
  assert.equal((await getAllMeasurements()).length, 1)
  const [original] = await getAllMeasurements()
  assert.equal(original.meterMmol, 5.5)
  await putMeasurements([{ ...original, mmol: 5.8, note: 'проверено' }], true, true, original, 'a')
  assert.deepEqual((await addNewMeasurements([a, b])).map(x => x.id), [b.id])
  const corrected = (await getAllMeasurements()).find(x => x.id === a.id)
  assert.equal(corrected.mmol, 5.8)
  assert.equal(corrected.meterMmol, 5.5)
  assert.equal(corrected.note, 'проверено')
  await assert.rejects(addNewMeasurements([{ ...a, mmol: 5.8 }]), /отличается/)
  await fresh()
  const legacy = { ...a, user: 2, id: deviceMeasurementId('glucose', 2, a.ts), context: 'fasting', note: 'уточнено' }
  await putMeasurements([legacy], false)
  assert.deepEqual(await addNewMeasurements([a]), [])
  assert.deepEqual(await getAllMeasurements(), [legacy])
  assert.equal((await addNewMeasurements([b])).length, 1)
  await assert.rejects(addNewMeasurements([{ ...a, mmol: 5.6 }]), /отличается/)
  await assert.rejects(addNewMeasurements([{ ...a, person: 'b' }]), /принадлежит/)
  await deleteMeasurement(legacy.id)
  const stats = { ambiguousDeletions: 0 }
  const other = { ...a, ts: a.ts + 1000, id: a.id + 'next' }
  assert.deepEqual((await addNewMeasurements([a, a, b, second, other], true, stats)).map(x => x.id), [other.id])
  assert.equal(stats.ambiguousDeletions, 2)
  assert.deepEqual((await getAllMeasurements()).map(x => x.id), [b.id, other.id])
  assert.deepEqual(await addNewMeasurements([b], true, stats), [])
  assert.equal(stats.ambiguousDeletions, 0)
  const same = packet(1, 55)
  assert.equal((await readAllGlucoseRecords(meter([same, same]), () => {})).length, 1)
  await assert.rejects(readAllGlucoseRecords(meter([same, packet(1, 60)]), () => {}), /разные измерения/)
  console.log('  ok   same-second meters, replays, conflicts, batch rollback, old keys and tombstones')
  return 0
}
