import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { installWebPlatform, useIndexedDbFactory, platform, DEFAULT_SETTINGS, MAX_PEOPLE, mergeDiary } from './build/api.mjs'

export async function run() {
  installWebPlatform();useIndexedDbFactory(new IDBFactory())
  const store=platform().storage, settings={...DEFAULT_SETTINGS,people:[{id:'family-first',name:'Первый'}]}
  await store.saveSettings(settings)
  const med={id:'m',name:'Старое',left:10,dose:'',expires:null,updatedAt:1,leftAt:1,stockUpdatedAt:1}
  await store.putMedicine(med,false)
  const stale=await store.readDiary(settings)
  const incoming={...stale,labs:[{id:'lab',name:'Анализ',owner:'family-first',results:[],updatedAt:2}],people:[...settings.people,{id:'family-second',name:'Второй'}]}
  await store.putMedicine({...med,name:'Свежая правка',left:6,updatedAt:10,leftAt:10,stockUpdatedAt:10},false)
  const merged=await store.mergeFamily(incoming,settings)
  assert.equal(merged.medicines[0].left,6);assert.equal(merged.medicines[0].name,'Свежая правка')
  let current=await store.readDiary(settings)
  assert.equal(current.medicines[0].left,6);assert.equal(current.labs.length,1);assert.equal(current.people.length,2)
  console.log('  ok   atomic merge retains a committed local edit; coherent upload snapshot includes it')

  const untouched=JSON.stringify(current)
  assert.equal(await store.mergeFamily({...incoming,labs:[{id:'cancel',name:'cancel',owner:'family-first',results:[]}]},settings,()=>false),null)
  assert.equal(JSON.stringify(await store.readDiary(settings)),untouched)
  const original=IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put=function(...args){if(this.name==='labs')throw new DOMException('Injected quota','QuotaExceededError');return original.apply(this,args)}
  try{await assert.rejects(store.mergeFamily({...incoming,medicines:[{...med,left:99,updatedAt:99,stockUpdatedAt:99}]},settings),/Injected quota/)}finally{IDBObjectStore.prototype.put=original}
  assert.equal(JSON.stringify(await store.readDiary(settings)),untouched)
  console.log('  ok   cancellation writes nothing; failure rolls back every store and people')

  await store.putLabPhoto({id:'photo',labId:'lab',data:'data:image/jpeg;base64,AA==',bytes:1,addedAt:1})
  const grave={id:'lab',kind:'lab',at:42,by:'peer'}
  await store.mergeFamily({measurements:[],medicines:[],regimens:[],labs:[],tombstones:[grave]},settings)
  current=await store.readDiary(settings)
  assert.equal(current.labs.length,0);assert.deepEqual(current.tombstones.find(x=>x.id==='lab'),grave);assert.equal((await store.labPhotos('lab')).length,0)
  // A write queued concurrently with merge must not be overwritten by its stale input.
  await Promise.all([store.mergeFamily(incoming,settings),store.putMedicine({...med,left:4,name:'Последнее',updatedAt:100,stockUpdatedAt:100,leftAt:100},false)])
  assert.equal((await store.readDiary(settings)).medicines[0].left,4)
  console.log('  ok   tombstone metadata preserved, photos cascaded, concurrent final local write retained')

  const knownPeople = (await store.readDiary(settings)).people
  const people = [...knownPeople, ...Array.from({ length: MAX_PEOPLE - knownPeople.length }, (_, index) => ({ id: `at-limit-${index}`, name: `Участник ${index + knownPeople.length + 1}` }))]
  const fullSettings = { ...settings, people }
  await store.saveSettings(fullSettings)
  const atLimit = await store.readDiary(fullSettings)
  const ninth = { id: 'legacy-ninth', name: 'Девятый' }
  const unsafe = {
    measurements: [{ id: 'ninth-reading', kind: 'glucose', ts: 1, mmol: 6, user: 1, person: ninth.id, source: 'manual' }],
    medicines: [{ ...med, id: 'new-at-limit' }], regimens: [], labs: [], tombstones: [grave], people: [ninth],
  }
  const staleSettings = { ...fullSettings, people: people.slice(0, -1) }
  assert.equal(mergeDiary({ ...atLimit, people: staleSettings.people }, unsafe).people.length, MAX_PEOPLE)
  await assert.rejects(store.mergeFamily(unsafe, staleSettings), { name: 'FamilyPeopleCapacityError' })
  assert.deepEqual(await store.readDiary(fullSettings), atLimit, 'Rejected roster must leave all entities untouched')

  const redirected = mergeDiary(atLimit, unsafe, { [ninth.id]: 'family-first' })
  assert.deepEqual(redirected.people, people)
  assert.equal(redirected.measurements.find(item => item.id === 'ninth-reading').person, 'family-first')

  const legacy = { ...atLimit, people: [...people, ninth] }
  const mergedLegacy = mergeDiary(legacy, unsafe)
  assert.deepEqual(mergedLegacy.people, legacy.people)
  assert.equal(mergedLegacy.measurements.find(item => item.id === 'ninth-reading').person, ninth.id)
  assert.throws(() => mergeDiary(legacy, { ...unsafe, people: [{ id: 'tenth', name: 'Десятый' }] }), { name: 'FamilyPeopleCapacityError' })
  console.log('  ok   family capacity is atomic, redirects count by owner, legacy profiles are preserved')

  useIndexedDbFactory(new IDBFactory())
  const removedProfile = { id: 'removed', name: 'Удалённый' }
  const beforeDeletion = { ...settings, people: [...settings.people, removedProfile] }
  await store.saveSettings(beforeDeletion)
  const afterDeletion = await store.deletePerson(removedProfile.id, beforeDeletion)
  const stalePeer = {
    ...unsafe,
    people: [removedProfile],
    measurements: [{ ...unsafe.measurements[0], id: 'legitimate-reading', person: 'family-first' }],
  }
  const afterDeletionDiary = await store.readDiary(afterDeletion)
  // Even a stale in-memory fallback still showing the removed profile cannot bypass this check.
  await assert.rejects(store.mergeFamily(stalePeer, beforeDeletion), { name: 'FamilyDeletedPersonError' })
  assert.deepEqual(await store.readDiary(afterDeletion), afterDeletionDiary)

  const restored = await store.restoreBackup({
    measurements: [], medicines: [], regimens: [], labs: [], tombstones: [], skipped: 0,
    settings: { people: [removedProfile], activePerson: removedProfile.id },
  }, afterDeletion)
  assert.ok(restored.people.some(person => person.id === removedProfile.id))
  const afterRestore = await store.mergeFamily(stalePeer, restored.settings)
  assert.ok(afterRestore.people.some(person => person.id === removedProfile.id))
  assert.equal(afterRestore.measurements.find(item => item.id === 'legitimate-reading').person, 'family-first')
  console.log('  ok   stale peer cannot recreate local deletion or commit unrelated rows; explicit restore enables exchange')

  const empty = { measurements: [], medicines: [], regimens: [], labs: [], tombstones: [], people: [] }
  const stable = { id: 'shared-stable', name: 'Участник' }
  const legacyPerson = { id: 'p1', name: 'Леонид', deviceUser: 1 }
  const reading = { ...unsafe.measurements[0], id: 'legacy-reading', person: 'p1', user: 1 }
  const legacyPeer = { ...empty, people: [legacyPerson], measurements: [reading] }
  const legacyBootstrap = mergeDiary(empty, legacyPeer)
  assert.deepEqual(legacyBootstrap.people, [legacyPerson], 'A declared profile can initialize an empty diary')
  assert.equal(legacyBootstrap.measurements[0].person, 'p1')
  assert.throws(() => mergeDiary(empty, { ...legacyPeer, people: [] }), { name: 'FamilyProfileConflict' })
  assert.throws(() => mergeDiary(legacyBootstrap, legacyPeer), { name: 'FamilyProfileConflict' }, 'One common legacy ID is ambiguous')
  const verifiedLegacy = { ...legacyBootstrap, people: [legacyPerson, stable] }
  assert.throws(() => mergeDiary(verifiedLegacy, { ...legacyPeer, people: [{ ...legacyPerson, name: 'Другой человек' }, stable] }), { name: 'FamilyProfileConflict' })
  assert.throws(() => mergeDiary({ ...empty, people: [stable] }, legacyPeer, { p1: stable.id }), { name: 'FamilyProfileConflict' })
  assert.equal(mergeDiary(verifiedLegacy, { ...legacyPeer, people: [legacyPerson, stable] }).log.updatedMeasurements, 0)
  console.log('  ok   a legacy p1 needs an explicit source and corroboration before sharing an existing owner')

  useIndexedDbFactory(new IDBFactory())
  const former = { id: 'former', name: 'Старый профиль' }
  const target = { id: 'target', name: 'Объединённый профиль' }
  const own = { id: 'local-owner', name: 'Местный профиль', deviceUser: 1 }
  const remote = { id: 'remote-owner', name: 'Другой профиль', deviceUser: 2 }
  const localSettings = { ...DEFAULT_SETTINGS, people: [own, target, former], activePerson: own.id }
  await store.saveSettings(localSettings)
  const combined = await store.mergePeopleData({ loser: former.id, winner: target.id }, localSettings)
  const withoutTarget = await store.deletePerson(target.id, combined)
  const originalDiary = await store.readDiary(withoutTarget)
  const legitimate = { ...empty, people: [own], measurements: [{ ...reading, id: 'accepted-first', person: own.id }] }
  const staleRedirect = { ...empty, people: [former], measurements: [{ ...reading, person: former.id }] }
  await assert.rejects(store.mergeFamily([legitimate, staleRedirect], withoutTarget), { name: 'FamilyProfileConflict' })
  assert.deepEqual(await store.readDiary(withoutTarget), originalDiary, 'An absent canonical target aborts all sources')

  const ownerless = { ...reading, id: 'ownerless-local', user: 2, person: undefined }
  const owned = { ...reading, id: 'owned-shared-id', person: own.id, updatedAt: 1 }
  await store.putMeasurements([ownerless, owned], false)
  const remoteReading = { ...ownerless, id: 'ownerless-in-source' }
  const remoteDiary = { ...empty, people: [remote], measurements: [remoteReading] }
  const resolved = await store.mergeFamily(remoteDiary, withoutTarget)
  assert.equal(resolved.people.find(person => person.id === remote.id).deviceUser, undefined)
  assert.equal(resolved.measurements.find(item => item.id === ownerless.id).person, undefined)
  assert.equal(resolved.measurements.find(item => item.id === remoteReading.id).person, remote.id)

  const beforeCollision = await store.readDiary(withoutTarget)
  const conflicting = { ...remoteDiary, measurements: [{ ...owned, person: remote.id, updatedAt: 20 }] }
  await assert.rejects(store.mergeFamily([legitimate, conflicting], withoutTarget), { name: 'FamilyProfileConflict' })
  assert.deepEqual(await store.readDiary(withoutTarget), beforeCollision, 'A record ID collision aborts all sources')
  const validEdit = { ...legitimate, measurements: [{ ...owned, mmol: 7, updatedAt: 21 }] }
  assert.equal((await store.mergeFamily(validEdit, withoutTarget)).measurements.find(item => item.id === owned.id).mmol, 7)
  const course = { id: 'course-shared-id', person: own.id, medicineId: med.id, times: ['08:00'], perTime: 1 }
  const lab = { id: 'lab-shared-id', owner: own.id, name: 'Проба', results: [] }
  const beforeMerging = { ...empty, people: [own, remote], medicines: [med], regimens: [course], labs: [lab] }
  assert.throws(() => mergeDiary(beforeMerging, { ...beforeMerging, regimens: [{ ...course, person: remote.id }] }), { name: 'FamilyProfileConflict' })
  assert.throws(() => mergeDiary(beforeMerging, { ...beforeMerging, labs: [{ ...lab, owner: remote.id }] }), { name: 'FamilyProfileConflict' })
  console.log('  ok   absent redirect target and owner collisions roll back all sources; only source roster owns legacy incoming rows')
  return 0
}
