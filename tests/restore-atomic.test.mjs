import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore, IDBCursor } from 'fake-indexeddb'
import { installWebPlatform, useIndexedDbFactory, platform, DEFAULT_SETTINGS, parseCsv, parseJson, shouldAskWhose, toJson } from './build/api.mjs'
export async function run() {
 installWebPlatform(); useIndexedDbFactory(new IDBFactory()); const s=platform().storage
 const settings={...DEFAULT_SETTINGS,people:[{id:'person',name:'Local'}],activePerson:'person',theme:'dark'}
 await s.saveSettings(settings)
 const lab={id:'lab',name:'Local lab',owner:'person',results:[],updatedAt:10}
 const photo={id:'photo',labId:'lab',day:1,blob:new Blob(['fixture']),width:1,height:1,bytes:7}
 const med={id:'med',name:'Local',left:6,leftAt:20,dose:'',expires:null,updatedAt:20}
 await s.putLab(lab,false);await s.putLabPhoto(photo);await s.putMedicine(med,false)
 const incoming={measurements:[{id:'reading',kind:'bp',ts:1,person:'person',sys:120,dia:80,bpm:70,user:0,source:'manual'}],medicines:[{...med,left:99,updatedAt:1},{...med,id:'new-med'}],regimens:[],labs:[{...lab,id:'new-lab'}],tombstones:[{id:'lab',kind:'lab',at:15,by:'peer'}],settings:{people:settings.people,activePerson:'person',targetSys:125},skipped:0}
 const snapshot=async()=>({diary:await s.readDiary(settings),settings:await s.loadSettings(),photos:await s.labPhotos('lab')})
 const before=await snapshot()
 for(const store of ['readings','medicines','labs','meta']) {
  const original=IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put=function(...args){if(this.name===store)throw new Error('Injected '+store);return original.apply(this,args)}
  try{await assert.rejects(s.restoreBackup(incoming,settings),/Injected/)}finally{IDBObjectStore.prototype.put=original}
  assert.deepEqual(await snapshot(),before)
 }
 const del=IDBCursor.prototype.delete
 IDBCursor.prototype.delete=function(){throw new Error('Injected photo cascade')}
 try{await assert.rejects(s.restoreBackup(incoming,settings),/Injected photo/)}finally{IDBCursor.prototype.delete=del}
 assert.deepEqual(await snapshot(),before)
 console.log('  ok   failed restore rolls back readings, medicines, labs, settings, graves and photos')
 await s.putMeasurements([{...incoming.measurements[0],id:'a-recent',ts:100}],false)
 const done=await s.restoreBackup(incoming,settings)
 assert.deepEqual(done.measurements.map(m=>m.ts),[1,100]);
 assert.equal(done.added,1);assert.equal(done.addedMedicines,1);assert.equal(done.settingsRestored,true)
 assert.equal(done.medicines.find(x=>x.id==='med').left,6);assert.equal((await s.loadSettings()).targetSys,125);assert.equal((await s.loadSettings()).theme,'dark')
 assert.deepEqual(done.tombstones.find(t=>t.id==='lab'),incoming.tombstones[0]);assert.equal((await s.labPhotos('lab')).length,0)
 const repeat=await s.restoreBackup(incoming,settings);assert.equal(repeat.added,0);assert.equal(repeat.addedMedicines,0)
 console.log('  ok   successful restore preserves current stock/device theme and source deletion metadata; retry is idempotent')
 await assert.rejects(s.putLabPhoto(photo),/удалён/)
 await assert.rejects(s.putLabPhoto({...photo,labId:'missing'}),/удалён/)
 await s.putLab({...lab,id:'live'},false);await s.putLabPhoto({...photo,id:'live-photo',labId:'live'})
 IDBCursor.prototype.delete=function(){throw new Error('Injected delete photo')}
 try{await assert.rejects(s.deleteLab('live'),/Injected delete photo/)}finally{IDBCursor.prototype.delete=del}
 assert.ok((await s.allLabs()).some(l=>l.id==='live'));assert.equal((await s.labPhotos('live')).length,1)
 await s.deleteLab('live');assert.equal((await s.labPhotos('live')).length,0)
 console.log('  ok   late photo rejected; parent/photo deletion is atomic')

 useIndexedDbFactory(new IDBFactory())
 const initial = { ...DEFAULT_SETTINGS, people: [{ id:'initial', name:'Я', deviceUser:1 }], activePerson:'initial' }
 const imported = { ...initial, people: [{ id:'from-copy', name:'Я', deviceUser:1 }], activePerson:'from-copy' }
 const reading = { ...incoming.measurements[0], id:'current', person:undefined, user:1 }
 const empty = { measurements:[], medicines:[], regimens:[], labs:[], tombstones:[], settings:null, skipped:0 }
 await s.saveSettings(initial)
 await s.putMeasurements([reading], false)
 const foreign = { ...empty, settings:imported, measurements:[{ ...reading, id:'foreign', ts:2 }] }
 const added = await s.restoreBackup(foreign, initial)
 assert.deepEqual(added.settings.people.map(p => [p.id, p.deviceUser]), [['initial',1], ['from-copy',undefined]])
 assert.equal(added.settings.activePerson, 'initial')
 assert.equal(added.settingsRestored, false)
 assert.deepEqual(added.measurements.map(m => [m.id, m.person]), [['current',undefined], ['foreign','from-copy']])
 const preserved = await s.readDiary(initial)
 await assert.rejects(s.restoreBackup({ ...foreign, measurements:[reading] }, initial), /другого профиля/)
 await assert.rejects(s.restoreBackup({ ...empty, measurements:[{ ...reading, id:'unknown', person:'absent' }] }, initial), /однозначного владельца/)
 await assert.rejects(s.restoreBackup(parseCsv('datetime,sys,dia,user\n2026-08-10 07:05:00,108,76,0'), initial), /однозначного владельца/)
 await assert.rejects(s.restoreBackup({ ...foreign, tombstones:[{ id:'current', kind:'measurement', at:10 }] }, initial), /однозначно отнести/)
 await assert.rejects(s.restoreBackup({ ...empty, settings:{ ...initial, mergedPeople:{ initial:'from-copy' } } }, initial), /не совпадает/)
 await assert.rejects(s.restoreBackup({ ...empty, settings:{ ...initial, people:Array.from({ length:8 }, (_, i) => ({ id:'new'+i, name:'Member '+i })) } }, initial), /больше 8 профилей/)
 assert.deepEqual(await s.readDiary(initial), preserved)
 const old = await s.restoreBackup({ ...empty, measurements:[{ ...reading, id:'legacy', ts:3 }] }, initial)
 assert.equal(old.measurements.find(m => m.id === 'legacy').person, 'initial')
 console.log('  ok   owned local profile and incoming namesake coexist; unsafe ownership and over-capacity roll back')

 useIndexedDbFactory(new IDBFactory())
 await s.saveSettings(initial)
 const fromMerged = { ...foreign, settings:{ ...imported, mergedPeople:{ previous:'intermediate', intermediate:'from-copy' } },
  measurements:[{ ...reading, id:'redirected', person:'previous' }] }
 const restored = await s.restoreBackup(fromMerged, initial)
 assert.deepEqual(restored.settings.people.map(p => p.id), ['from-copy'])
 assert.deepEqual((await s.loadSettings()).mergedPeople, { previous:'from-copy', intermediate:'from-copy' })
 assert.equal(restored.measurements[0].person, 'from-copy')
 const peer = await s.mergeFamily({ ...empty, people:[{ id:'previous', name:'Old' }], measurements:[{ ...reading, id:'from-old-peer', person:'previous' }] }, restored.settings)
 assert.deepEqual(peer.people.map(p => p.id), ['from-copy'])
 assert.equal(peer.measurements.find(m => m.id === 'from-old-peer').person, 'from-copy')
 console.log('  ok   restore on a fresh diary persists flattened redirects used by subsequent family sync')

 useIndexedDbFactory(new IDBFactory())
 await s.saveSettings(initial)
 await s.importCgmHistory('initial', { source:'juggluco-tsv', format:1, sensor:'test', unit:'mg/dL',
  samples:[{ minute:1, measuredAt:1000, offsetMinutes:0, value:100, rate:null, trend:'STABLE' }] })
 const withCgm = await s.restoreBackup(foreign, initial)
 assert.deepEqual(withCgm.settings.people.map(p => p.id), ['initial','from-copy'])
 assert.equal(await s.countCgmSamples('initial'), 1)

 useIndexedDbFactory(new IDBFactory())
 const p1 = { ...initial, people:[{ ...initial.people[0], id:'p1' }], activePerson:'p1' }
 await s.saveSettings(p1)
 const oldP1 = { ...empty, settings:p1, measurements:[{ ...reading, id:'old-p1', person:'p1' }] }
 assert.equal((await s.restoreBackup(oldP1, p1)).measurements[0].person, 'p1')
 await assert.rejects(s.restoreBackup(oldP1, p1), /Старый профиль p1/)
 await assert.rejects(s.restoreBackup({ ...oldP1, settings:null }, p1), /однозначного владельца/)
 assert.deepEqual((await s.allMeasurements()).map(m => m.id), ['old-p1'])
 console.log('  ok   CGM history preserves its profile; reused legacy p1 requires family evidence once the diary has records')

 useIndexedDbFactory(new IDBFactory())
 const alias = { ...initial, mergedPeople:{ p1:'initial' } }
 await s.saveSettings(alias)
 await s.putMeasurements([{ ...reading, person:'initial' }], false)
 const foreignP1 = { ...oldP1, settings:{ ...p1, people:[{ id:'p1', name:'Unrelated' }] } }
 await assert.rejects(s.restoreBackup(foreignP1, alias), /Старый профиль p1/)
 assert.deepEqual((await s.allMeasurements()).map(m => m.id), ['current'])
 const confirmed = { ...oldP1, settings:{ ...p1, people:[...p1.people, ...initial.people] } }
 const withAlias = await s.restoreBackup(confirmed, alias)
 assert.equal(withAlias.measurements.find(m => m.id === 'old-p1').person, 'initial')
 assert.equal(withAlias.settings.mergedPeople.p1, 'initial')
 console.log('  ok   a legacy alias only accepts data from a backup with a shared unique profile ID')

 useIndexedDbFactory(new IDBFactory())
 await s.saveSettings(initial)
 const eight = Array.from({ length:8 }, (_, i) => ({ id:'member-' + i, name:'Member ' + i }))
 const chosen = eight[6].id
 const eightReadings = eight.map((person, i) => ({ ...reading, id:'reading-' + i, person:person.id, ts:i + 1 }))
 const file = toJson({ ...empty, settings:{ ...initial, people:eight, activePerson:chosen }, measurements:eightReadings })
 const onNewPhone = await s.restoreBackup(parseJson(file), initial)
 assert.deepEqual(onNewPhone.people.map(p => p.id), eight.map(p => p.id))
 assert.equal(onNewPhone.settings.activePerson, chosen)
 assert.equal((await s.loadSettings()).activePerson, chosen)
 assert.equal(shouldAskWhose(onNewPhone.settings), false)
 assert.deepEqual(onNewPhone.measurements.map(m => m.person), eightReadings.map(m => m.person))
 console.log('  ok   on an empty phone a full copy restores all eight profiles and selects the named person without merging')
 return 0
}
