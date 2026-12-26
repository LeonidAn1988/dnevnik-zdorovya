import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { go } from '../tools/visual.mjs';
import { resolve, extname } from 'node:path';
const root = resolve('dist');
async function serve(prefix = '/') {
 const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  try { const name=path.startsWith(prefix)?path.slice(prefix.length)||'index.html':''; if(!name || name.includes('..'))throw Error('missing');
   const type={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.json':'application/json','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.ttf':'font/ttf','.txt':'text/plain'}[extname(name)]||'application/octet-stream';
   res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-cache'}).end(await readFile(resolve(root,name)));
  } catch{if(!res.headersSent)res.writeHead(404);res.end();}
 });
 await new Promise((ok,fail)=>{server.on('error',fail);server.listen(0,'127.0.0.1',ok);});
 return {server,url:'http://127.0.0.1:'+server.address().port+prefix};
}
const hosts=await Promise.all([serve('/dnevnik-zdorovya/'),serve(),serve(),serve(),serve(),serve(),serve(),serve()]);
const evidencePath=process.argv[2] ? resolve(process.argv[2]) : null;
const testDirectory=await mkdtemp(resolve(tmpdir(),'diary-transfer-test-'));
const browser=await chromium.launch();
const context=await browser.newContext({hasTouch:true,viewport:{width:360,height:800},acceptDownloads:true});
const errors=[], network=[];
context.on('page',p=>p.on('pageerror',err=>errors.push(err.message)));
await context.route('**/*',route=>{
 const url=new URL(route.request().url());
 if(url.hostname==='127.0.0.1')return route.continue();
 network.push(url.origin);return route.abort();
});
async function seed(page,conflict=false) {
 await page.evaluate(async ({conflict})=>{
  const schema={readings:['id',[['kind','kind'],['ts','ts'],['user','user']]],meta:[null,[]],medicines:['id',[]],regimens:['id',[]],labs:['id',[]],tombstones:['id',[]],labPhotos:['id',[['labId','labId']]],cgmSessions:['sensor',[['person','person'],['reference','reference',true]]],cgmSamples:[['sensor','minute'],[['person','person'],['personSensorMeasuredAt',['person','sensor','measuredAt']]]]};
  const db=await new Promise((ok,fail)=>{const r=indexedDB.open('omron-bp',9);r.onupgradeneeded=()=>{for(const[name,[keyPath,indexes]]of Object.entries(schema)){const s=r.result.createObjectStore(name,{keyPath});for(const [n,p,unique]of indexes)s.createIndex(n,p,{unique:!!unique});}};r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
  const person='synthetic-person', lab='synthetic-lab';const time=Date.now()-3_600_000;
  await new Promise((ok,fail)=>{
   const tx=db.transaction(Object.keys(schema),'readwrite');const s=n=>tx.objectStore(n);
   s('readings').put({id:conflict?'unrelated-target-reading':'source-pressure',kind:'bp',ts:time,person,user:1,source:'manual',sys:124,dia:78,bpm:66,ihb:false,mov:false});
   s('medicines').put({id:'supply',name:'Synthetic',left:5,expires:null,dose:''});
   s('regimens').put({id:'course',medicineId:'supply',person,since:time,times:['09:00'],perTime:1,taken:{}});
   s('labs').put({id:lab,name:'Synthetic',owner:person,results:[{id:'result',day:time,values:[3.5],updatedAt:time}],updatedAt:time});
   s('tombstones').put({id:'deleted-reading',kind:'measurement',at:time});
   const bytes=new Uint8Array([0,44,55,66,201,255]);s('labPhotos').put({id:'photo',labId:lab,resultId:'result',day:time,width:2,height:3,bytes:bytes.length,blob:new Blob([bytes],{type:'image/png'}),updatedAt:time});
   s('cgmSessions').put({sensor:'cgm',person,unit:'mmol/L',source:'juggluco',format:'omron-cgm/v1',reference:'0123456789ab'});
   s('cgmSamples').put({sensor:'cgm',minute:1200,person,source:'juggluco',format:'omron-cgm/v1',unit:'mmol/L',importedAt:time,measuredAt:time,mmol:5.8});
   s('meta').put({people:[{id:person,name:'Synthetic'}],activePerson:person,textScale:'xlarge',theme:'dark',pairingKey:'0f'.repeat(16),mealTimers:[{id:'t',person}],notificationHistory:[{id:'n',person}],guideOffered:true,optional:undefined},'settings');
   s('meta').put({link:{endpoint:'https://synthetic.invalid',id:'account-fixture-id',device:'device-fixture-id',owner:true,token:'SECRET-ACCOUNT-TOKEN-QA',key:'SECRET-ACCOUNT-KEY-QA'},revision:7,base:{measurements:[],settings:{},people:[]}},'account.sync.v1');
   s('meta').put(['deleted-person'],'deletedProfiles');s('meta').put(true,'account.pause.family');s('meta').put('synthetic-install','install');
   tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);
  });db.close();
  localStorage.setItem('theme',conflict?'light':'dark');localStorage.setItem('textScale','xlarge');localStorage.setItem('density','wide');localStorage.setItem('interfaceStyle','clear');
  localStorage.setItem('omron.yandex-token','SECRET-DISK-TOKEN-QA');localStorage.setItem('omron.backup-password','SECRET-BACKUP-PASSWORD-QA');localStorage.setItem('unrelated-project-key','never-transfer');
 },{conflict});
}
async function snapshot(page){return page.evaluate(async()=>{
 const db=await new Promise((ok,fail)=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
 const names=Array.from(db.objectStoreNames), tx=db.transaction(names,'readonly');
 const stores=await Promise.all(names.map(async name=>{
  const s=tx.objectStore(name);const [keys,values]=await Promise.all([s.getAllKeys(),s.getAll()].map(r=>new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);})));return {name,keys,values};
 }));
 db.close();for(const store of stores)for(const value of store.values)if(value?.blob){value.blob={type:value.blob.type,bytes:[...new Uint8Array(await value.blob.arrayBuffer())]};}
 return {version:db.version,stores,local:Object.fromEntries(['theme','textScale','density','interfaceStyle','omron.yandex-token','omron.backup-password','omron.update-checked','diary.online.v1.generation'].map(key=>[key,localStorage.getItem(key)]))};
});}
const helper='origin-migration.html';const password='synthetic-copy-password-strong';
const src=await context.newPage();await src.goto(hosts[0].url+helper);await seed(src);const before=await snapshot(src);

await src.fill('#export-password',password);await src.fill('#export-repeat',password);
const downloadPromise=src.waitForEvent('download');await src.click('#export-button');const download=await downloadPromise;
const file=resolve(testDirectory,'encrypted.json');await download.saveAs(file);assert.match(await src.locator('#export-result').textContent(),/Файл сформирован и проверен/);
const archive=await readFile(file,'utf8');assert.equal(JSON.parse(archive).format,'omron-origin-transfer/v1');
for(const sentinel of ['SECRET-ACCOUNT-TOKEN-QA','SECRET-DISK-TOKEN-QA','source-pressure','synthetic-person','SECRET-BACKUP-PASSWORD-QA','never-transfer'])assert.ok(!archive.includes(sentinel),'unencrypted fixture');
assert.deepEqual(await snapshot(src),before,'source data preserved');
async function importFile(page,pw=password){await page.setInputFiles('#import-file',file);await page.fill('#import-password',pw);await page.check('#replace-device');await page.click('#import-button');await page.waitForFunction(()=>!document.getElementById('import-button').disabled);return page.locator('#import-result').textContent();}
const target=await context.newPage();await target.goto(hosts[1].url+helper);
assert.match(await importFile(target,'wrong-password-attempt'),/Пароль неверен/);
assert.equal(await target.evaluate(async()=>(await indexedDB.databases()).length),0);
assert.match(await importFile(target),/Все записи и настройки сверены/);
assert.deepEqual(await snapshot(target),before,'all DB stores, Blob bytes, local settings, account state');
assert.equal(await target.evaluate(()=>localStorage.getItem('unrelated-project-key')),null);
assert.match(await importFile(target),/Все записи и настройки сверены/);
assert.deepEqual(await snapshot(target),before,'idempotent second restore');

const populated=await context.newPage();await populated.goto(hosts[2].url+helper);await seed(populated,true);const targetBefore=await snapshot(populated);
assert.match(await importFile(populated),/отличающиеся настройки/);assert.deepEqual(await snapshot(populated),targetBefore);
await populated.evaluate(()=>localStorage.setItem('theme','dark'));const populatedBefore=await snapshot(populated);
assert.match(await importFile(populated),/На новом адресе уже есть другая база/);assert.deepEqual(await snapshot(populated),populatedBefore);
const empty=await context.newPage();await empty.goto(hosts[3].url+helper);await seed(empty);await empty.evaluate(async()=>{const db=await new Promise((ok,fail)=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});await new Promise((ok,fail)=>{const tx=db.transaction(Array.from(db.objectStoreNames),'readwrite');for(const n of db.objectStoreNames)tx.objectStore(n).clear();tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);});db.close();localStorage.clear();});
assert.match(await importFile(empty),/Все записи и настройки сверены/);assert.deepEqual(await snapshot(empty),before);
async function openFreshHelper(host) {
 const page=await context.newPage();await page.goto(host.url,{waitUntil:'load'});
 const link=page.getByRole('link',{name:'Перенести прежний дневник',exact:true});await link.waitFor();
 assert.equal(await link.getAttribute('href'),'./origin-migration.html');assert.equal(await link.getAttribute('target'),null);
 const before=await snapshot(page);assert.equal(before.stores.find(s=>s.name==='meta').keys.length,2,'app init should create just install and settings');
 assert.equal(before.stores.find(s=>s.name==='meta').values[1].onboarded,false);
 assert.equal(before.stores.find(s=>s.name==='meta').values[1].interfaceStyle,'rhythm');
 assert.equal(await page.locator('html').getAttribute('data-interface'),'rhythm');
 assert.equal(before.local.interfaceStyle,null,'first-launch preview must not write a preference');
 await page.getByRole('button',{name:'Дальше',exact:true}).click();
 await page.locator('.appearance-choice:has([data-style="orbit"])').click();
 await page.locator('html[data-interface=orbit]').waitFor();
 await page.getByRole('button',{name:'Назад',exact:true}).click();
 await link.waitFor();
 assert.deepEqual(await snapshot(page),before,'unconfirmed appearance must not prevent migration');
 assert.ok(before.stores.filter(s=>s.name!=='meta').every(s=>!s.keys.length));
 await link.click();await page.waitForURL(host.url+helper);return page;
}
const started=await openFreshHelper(hosts[4]);
assert.match(await importFile(started),/Все записи и настройки сверены/);
assert.deepEqual(await snapshot(started),before,'fresh first-launch placeholder replaced by exact source');
const customized=await openFreshHelper(hosts[5]);
await customized.evaluate(async()=>{
 const db=await new Promise((ok,fail)=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
 await new Promise((ok,fail)=>{const tx=db.transaction('meta','readwrite');const store=tx.objectStore('meta');const r=store.get('settings');r.onsuccess=()=>store.put({...r.result,targetSys:136},'settings');tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);});db.close();
 localStorage.setItem('interfaceStyle','clear');
});
const customizedBefore=await snapshot(customized);
assert.match(await importFile(customized),/другая база/);assert.deepEqual(await snapshot(customized),customizedBefore,'customized settings retained');
const medical=await openFreshHelper(hosts[6]);
await medical.evaluate(async()=>{
 const db=await new Promise((ok,fail)=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
 await new Promise((ok,fail)=>{const tx=db.transaction('readings','readwrite');tx.objectStore('readings').put({id:'target-independent-reading',kind:'bp',ts:Date.now(),sys:125,dia:78,bpm:66});tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);});db.close();
 localStorage.setItem('interfaceStyle','clear');
});
const medicalBefore=await snapshot(medical);
assert.match(await importFile(medical),/другая база/);assert.deepEqual(await snapshot(medical),medicalBefore,'independent medical data retained');
const settingsPage=await context.newPage();await settingsPage.goto(hosts[7].url,{waitUntil:'load'});
await settingsPage.getByRole('button',{name:'Начать',exact:true}).click();await settingsPage.locator('nav.tabs').waitFor();
await go(settingsPage,{tool:'Настройки',open:'Копии и восстановление'});
const backupLink=settingsPage.getByRole('link',{name:'Полный перенос дневника на другой адрес',exact:true});
await backupLink.waitFor();assert.equal(await backupLink.getAttribute('href'),'./origin-migration.html');assert.equal(await backupLink.getAttribute('target'),null);
assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
if(evidencePath) await writeFile(evidencePath,JSON.stringify({freshDefaultTarget:true,customizedTargetRetained:true,medicalTargetRetained:true,onboardingLinkInScope:true,backupLinkInScope:true,result:'passed',stores:before.stores.length,records:before.stores.reduce((n,s)=>n+s.keys.length,0),encrypted:true,wrongPasswordNoWrite:true,allRecordsAndSettingsExact:true,sourceUnchanged:true,existingTargetUnchanged:true,secondImportIdempotent:true,emptyExistingTarget:true,blockedExternalRequests:network.length,pageErrors:errors.length},null,2));
console.log('Full origin transfer passed: all nine stores, local settings, Blob bytes, account state; conflicting target and wrong password unchanged.');
await context.close();await browser.close();for(const host of hosts)host.server.close();await rm(testDirectory,{recursive:true,force:true});
