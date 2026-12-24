import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { installWebPlatform, useIndexedDbFactory, DEFAULT_SETTINGS, saveSettings, loadSettings, saveSettingsChange, pendingSettingsBase, platform } from './build/api.mjs'

export async function run() {
  installWebPlatform()
  useIndexedDbFactory(new IDBFactory())
  const first = { ...DEFAULT_SETTINGS, targetSys: 120, activePerson: 'a', people: [
    { id: 'a', name: 'Первый', deviceUser: 1 }, { id: 'b', name: 'Второй', deviceUser: 2 },
  ] }
  await saveSettings(first)
  const updated = { ...first, targetSys: 135,
    people: first.people.map(p => ({ ...p, deviceUser: 3 - p.deviceUser })),
    glucoseTimers: [{ id: 'timer', person: 'a', startedAt: 10, dueAt: 20 }] }
  await saveSettings(updated)
  const switched = await saveSettingsChange(first, { ...first, activePerson: 'b' })
  assert.deepEqual(switched, { ...updated, activePerson: 'b' })
  assert.deepEqual(await loadSettings(), switched)
  // An explicit choice can confirm the same person shown in the stale tab.
  assert.deepEqual(await saveSettingsChange(first, first, true), updated)
  assert.deepEqual(await saveSettingsChange(updated, switched), switched)
  assert.equal(pendingSettingsBase(first, { ...first, activePerson: 'b' }, first), undefined)
  assert.deepEqual(pendingSettingsBase(first, { ...first, activePerson: 'b', textScale: 'large' },
    { ...updated, textScale: 'large' }), updated)
  const conflict = { name: 'ProfileChangedError' }
  await assert.rejects(saveSettingsChange(first, { ...first, targetSys: 132, density: 'compact' }), conflict)
  await assert.rejects(saveSettingsChange(first, { ...first, people: first.people.map(p => ({ ...p, name: 'Человек' })) }), conflict)
  assert.deepEqual(await loadSettings(), switched)
  await Promise.all([saveSettingsChange(switched, { ...switched, theme: 'dark' }),
    saveSettingsChange(switched, { ...switched, density: 'compact' })])
  const latest = await loadSettings()
  assert.deepEqual(latest, { ...switched, theme: 'dark', density: 'compact' })
  const noTimer = { ...latest }
  delete noTimer.glucoseTimers
  await saveSettingsChange(latest, noTimer)
  assert.deepEqual(await saveSettingsChange(latest, { ...latest, textScale: 'large' }), { ...noTimer, textScale: 'large' })
  const after = await loadSettings()
  const survivor = await platform().storage.deletePerson('a', after)
  await assert.rejects(saveSettingsChange(after, { ...after, activePerson: 'a' }), conflict)
  assert.deepEqual(await loadSettings(), survivor)
  const stock = { kind: 'stock', id: 'm', title: 'Остаток', body: 'Тест', at: 100 }
  const done = await saveSettingsChange(survivor, { ...survivor, notificationHistory: [{ ...stock, readAt: 101 }] })
  assert.deepEqual(await saveSettingsChange(survivor, { ...survivor, notificationHistory: [{ ...stock, at: 110 }] }), done)
  await assert.rejects(saveSettingsChange(survivor, { ...survivor, notificationHistory: [{ ...stock, body: 'Другой' }] }), conflict)
  console.log('  ok   concurrent settings, independent patches, deleted timer, roster conflict and removed owner')
  return 0
}
