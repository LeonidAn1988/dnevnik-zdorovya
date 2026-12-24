// Cold and warm native-action delivery with synthetic data. Android scheduling
// is replaced at the platform boundary. Never touch a live diary or device.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const out=process.env.EVIDENCE_DIR ?? 'reviews/evidence/paths-astra/reminder-owners'
const app=`
import {createRoot} from 'react-dom/client'
import {notificationKey} from './tests/reminder-fixture'
window.notificationKey=notificationKey
import App from './src/App'
import * as db from './src/db/store'
import {installPlatform} from './src/platform/ports'
import {webPlatform} from './src/platform/web'
import {createGlucoseTimer} from './src/logic/glucoseTimers'
import {createMealTimer} from './src/logic/mealTimers'

installPlatform(webPlatform)
window.snapshot=async()=>({
  owner:(await webPlatform.storage.loadSettings()).activePerson,
  marks:Object.fromEntries((await db.getAllRegimens()).map(r=>[r.person,r.taken??[]]))
})
window.start=async only=>{
  const now=Date.now(), day=new Date().setHours(0,0,0,0)
  const people=[1,2].map(n=>({id:'p'+n,name:'Иван Петров',deviceUser:n,
    measurePlan:{days:null,from:day,times:['11:00']}}))
  const courses=people.map(({id})=>({id:'course-'+id,medicineId:'med',person:id,
    since:day-86400000,times:['08:00','12:00'],perTime:1,meal:'after',mealMinutes:30}))
  const mealTimers=[],glucoseTimers=[]
  for(const course of courses){
    mealTimers.push(createMealTimer(course,'Пример','dose',now,mealTimers,now,day+12*3600000))
    glucoseTimers.push(createGlucoseTimer(course.person,now,glucoseTimers))
  }
  await db.saveSettings({...db.DEFAULT_SETTINGS,onboarded:true,guideOffered:true,identityConfirmed:true,
    startTab:'overview',interfaceStyle:'journal',activePerson:'p1',people,mealTimers,glucoseTimers,
    mergedPeople:{former:'p2'},trackGlucose:true,measureRemindOn:true,remindersOn:true,
    remindersRepeat:false,reminderPeople:only?['p2']:undefined})
  await db.putMedicine({id:'med',name:'Пример',dose:'',left:50,leftAt:day-86400000,expires:null,stockUnit:'piece',doseUnit:'piece'})
  for(const course of courses){
    await db.putRegimen(course)
    await db.putLab({id:'lab-'+course.person,name:'Анализ',owner:course.person,results:[],schedule:{due:day+86400000,time:'09:00'}})
  }
  let held=false
  installPlatform({...webPlatform,reminders:{...webPlatform.reminders,isSupported:()=>true,
    onAction:handler=>{window.action=handler;return()=>{}},permission:async()=>'granted',
    exactTiming:async()=>true,schedule:async rows=>{window.queue=rows},cancelAll:async()=>{}},
    storage:{...webPlatform.storage,loadSettings:async()=>{
      if(!held){held=true;await new Promise(r=>window.release=r)}
      return webPlatform.storage.loadSettings()
    }}})
  createRoot(document.querySelector('#root')).render(<App/>)
}
`
const js=(await build({stdin:{contents:app,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,
  format:'iife',jsx:'automatic',loader:{'.md':'text','.webp':'dataurl'},logLevel:'error'})).outputFiles[0].text
const results=[]
const browser=await chromium.launch()
const day=Date.parse('2026-08-15T00:00:00+03:00')
const label=n=>'Иван Петров (кнопка '+n+')'
try {
  for(const mode of ['warm','cold','single-recipient','merged','removed','ownerless']){
    const page=await browser.newPage({hasTouch:true,viewport:{width:360,height:800},timezoneId:'Europe/Moscow',offline:true})
    page.setDefaultTimeout(7500)
    const errors=[]
    page.on('pageerror',error=>errors.push(String(error)))
    await page.route('**/*',route=>route.request().url()==='https://owner.invalid/'
      ?route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}):route.abort())
    await page.clock.setFixedTime(new Date(day+10*3600000))
    await page.goto('https://owner.invalid/')
    await page.addScriptTag({content:js})
    await page.evaluate(only=>window.start(only),mode==='single-recipient')
    await page.waitForFunction(()=>window.action && window.release)
    const doseKey=await page.evaluate(day=>window.notificationKey(day,'p2'),day)
    const action={kind:'taken',doseKey,day,slot:'08:00',person:mode==='removed'?'removed':mode==='ownerless'?undefined:mode==='merged'?'former':'p2'}
    const send=()=>page.evaluate(action=>window.action(action),action)
    if(mode==='cold')await send()
    await page.evaluate(()=>window.release())
    const captions={}
    if(mode!=='cold'){
      await page.locator('[data-nav=overview]').waitFor()
      await page.waitForFunction(()=>window.queue?.some(r=>r.kind==='dose'))
      const queue=await page.evaluate(()=>window.queue)
      for(const kind of ['dose','lab','measure','timer','glucose']){
        const rows=queue.filter(r=>r.kind===kind)
        const recipients=mode==='single-recipient'?[2]:[1,2]
        assert.deepEqual([...new Set(rows.map(r=>r.person))].sort(),recipients.map(n=>'p'+n),mode+' '+kind)
        captions[kind]=recipients.map(n=>{
          const row=rows.find(r=>r.person==='p'+n)
          assert.ok((row.title+' '+row.body).includes(label(n)),JSON.stringify(row))
          assert.ok((row.title+' '+row.details).includes(label(n)),JSON.stringify(row))
          return row.title+' — '+row.body
        })
      }
      await send()
    }
    const known=!['removed','ownerless'].includes(mode)
    if(known){
      await page.locator('[data-nav=intake]').waitFor()
      await page.locator('li[data-regimen=course-p2][data-planned="'+(day+8*3600000)+'"] .dose__undo').waitFor()
      await page.waitForFunction(async()=> (await window.snapshot()).owner==='p2')
    } else await page.getByText(/Не удалось определить владельца/).waitFor()
    const active=await page.locator('[aria-label^="Чей дневник:"]').first().getAttribute('aria-label')
    assert.ok(active.endsWith(label(known?2:1)),active)
    const snapshot=await page.evaluate(()=>window.snapshot())
    assert.deepEqual(snapshot,{owner:known?'p2':'p1',marks:{p1:[],p2:known?[day+8*3600000]:[]}})
    if(mode==='removed')assert.equal(await page.locator('.app').getAttribute('data-nav'),'overview')
    if(mode==='warm'){
      await page.evaluate(day=>window.action({kind:'open',day,about:'timer',person:'p2'}),day)
      const history=page.getByRole('dialog',{name:'История напоминаний'})
      for(const n of [1,2])await history.getByText(label(n),{exact:false}).first().waitFor()
    }
    assert.deepEqual(errors,[])
    results.push({mode,active,snapshot,captions})
    console.log('PASS',mode,active)
    await page.close()
  }
  mkdirSync(out,{recursive:true})
  writeFileSync(out+'/checks.json',JSON.stringify(results,null,2)+'\n')
} finally {await browser.close()}
