// Synthetic, offline WebView. Use the actual Android TS adapter and application.
// No account service or real NotificationManager is contacted.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const contents = `
import {createRoot} from 'react-dom/client'
import App from './src/App'
import * as db from './src/db/store'
import {installPlatform} from './src/platform/ports'
import {webPlatform} from './src/platform/web'
import {updateAccount} from './src/platform/web/account'
import {capacitorReminders} from './src/platform/capacitor/reminders'
import {backgroundDoses,prepareBackgroundReminders} from './src/account/backgroundReminders'
const day = new Date().setHours(0,0,0,0)
const settings = {...db.DEFAULT_SETTINGS,onboarded:true,guideOffered:true,identityConfirmed:true,startTab:'overview',
  interfaceStyle:'journal',activePerson:'p1',people:[{id:'p1',name:'Один'},{id:'p2',name:'Два'}],
  remindersOn:true,remindersRepeat:true,reminderPeople:['p2']}
const box = {id:'b',name:'Тест',dose:'',left:50,leftAt:day-86400000,expires:null,stockUnit:'piece',doseUnit:'piece'}
const course = {id:'c',medicineId:'b',person:'p2',since:day-86400000,times:['08:00'],perTime:1}
const other = {...course,id:'other',person:'p1'}
installPlatform({...webPlatform,reminders:capacitorReminders})
const read=async()=>({medicines:await db.getAllMedicines(),regimens:await db.getAllRegimens()})
window.snapshot=async()=> (await read()).regimens.map(r=>[r.id,r.taken?.length||0])
window.begin=async()=>{
  await db.saveSettings(settings)
  await db.putMedicine(box)
  await db.putRegimen(course)
  await db.putRegimen(other)
}
window.mount=()=>createRoot(document.querySelector('#root')).render(<App/>)
window.edit=async action=>{
  if(action==='dose')await db.putRegimen({...course,perTime:2})
  if(action==='drug')await db.putMedicine({...box,dose:'10 мг'})
  if(action==='add')await db.putRegimen({...course,id:'extra'})
  if(action==='taken')await db.putRegimen({...course,taken:[day+8*3600000]})
  if(action==='stop')await db.putRegimen({...course,stoppedAt:Date.now()})
}
window.check=async()=>{
  const base=await read()
  const state={link:{device:'device-id',secret:'must-not-cross-the-bridge'},revision:7,base}
  await updateAccount(null,state)
  await prepareBackgroundReminders(state,true)
  const before=window.diaryReminders
  await window.edit('dose')
  await prepareBackgroundReminders(state,false)
  const after=window.diaryReminders
  const updated=await read()
  const off=backgroundDoses(updated,{...settings,remindersOn:false},Date.now())
  const later=backgroundDoses(updated,settings,day+(8*60+50)*60000)
  const stopped=backgroundDoses({...updated,regimens:updated.regimens.map(r=>({...r,stoppedAt:day+8*3600000}))},settings,day+9*3600000)
  const stale=await prepareBackgroundReminders({...state,revision:6},false).then(()=>false,()=>true)
  return {before,after,off,later,stopped,stale}
}
`
const script = (await build({
  stdin: { contents, resolveDir: process.cwd(), loader:'tsx' },
  bundle:true, write:false, format:'iife', jsx:'automatic', loader:{'.md':'text','.webp':'dataurl'}, logLevel:'error',
  plugins:[{name:'android',setup(b){
    b.onResolve({filter:/^@capacitor\/(local-notifications|core)$/},args=>
      args.importer.endsWith('/capacitor/reminders.ts') ? {path:args.path,namespace:'mock'} : undefined)
    b.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:args.path.endsWith('/core')
      ? 'export const registerPlugin=()=>({createMedsChannel:async()=>({bypassDnd:false})}); export const Capacitor={isNativePlatform:()=>false}'
      : 'export const LocalNotifications=window.notifications'}))
  }}],
})).outputFiles[0].text
const browser=await chromium.launch()
try {
  for (const edit of ['plan','unchanged','dose','drug','add','taken','stop','legacy']) {
    const page=await browser.newPage({offline:true,viewport:{width:360,height:800},hasTouch:true,timezoneId:'Europe/Moscow'})
    page.setDefaultTimeout(7500)
    const errors=[]
    page.on('pageerror',e=>errors.push(String(e)))
    await page.route('**/*',r=>r.request().url()==='https://localhost/'
      ? r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}) : r.abort())
    await page.clock.setFixedTime(new Date('2026-08-15T07:59:00+03:00'))
    await page.goto('https://localhost/')
    await page.evaluate(()=>{
      window.pending=new Map()
      window.notifications={
        checkPermissions:async()=>({display:'granted'}),
        checkExactNotificationSetting:async()=>({exact_alarm:'granted'}),
        listChannels:async()=>({channels:[]}),registerActionTypes:async()=>{},
        getPending:async()=>({notifications:[...pending.values()]}),
        getDeliveredNotifications:async()=>({notifications:[]}),
        cancel:async({notifications})=>notifications.forEach(n=>pending.delete(n.id)),
        schedule:async({notifications})=>notifications.forEach(n=>pending.set(n.id,n)),
        addListener:async(_,handle)=>{window.action=handle;return {remove(){}}},
      }
    })
    await page.addScriptTag({content:script})
    assert.deepEqual(errors,[])
    await page.evaluate(()=>window.begin())
    if (edit==='plan') {
      const {before,after,off,later,stopped,stale}=await page.evaluate(()=>window.check())
      assert.ok(before.wanted.length>0 && before.wanted.every(row=>row.kind==='dose'&&row.person==='p2'))
      assert.notEqual(after.wanted[0].doseKey,before.wanted[0].doseKey)
      assert.ok(later.alive.includes(after.wanted[0].doseKey))
      assert.equal(stopped.alive.length+stopped.wanted.length+off.alive.length+off.wanted.length,0)
      assert.ok(stale)
      assert.doesNotMatch(JSON.stringify(before),/must-not-cross|device-id/)
    } else {
      await page.evaluate(()=>window.mount())
      await page.waitForFunction(()=>window.action && window.pending.size)
      await page.evaluate(async edit=>{
        window.original=[...pending.values()].find(n=>n.extra.kind==='dose')
        if (edit==='legacy') delete original.extra.doseKey
        await window.edit(edit)
      },edit)
      await page.clock.setFixedTime(new Date('2026-08-15T08:01:00+03:00'))
      await page.evaluate(()=>action({actionId:'snooze',notification:original}))
      if (edit==='unchanged') await page.waitForFunction(()=>pending.has(20_000_000+original.id))
      else await page.locator('[data-nav=intake]').waitFor()
      assert.equal(await page.evaluate(()=>pending.has(20_000_000+original.id)),edit==='unchanged')
      await page.evaluate(()=>action({actionId:'taken',notification:original}))
      if (edit==='unchanged') await page.waitForFunction(async()=> (await snapshot()).some(([id,count])=>id==='c'&&count===1))
      else await page.getByText(/Напоминание устарело/).waitFor()
      const marks=await page.evaluate(()=>snapshot())
      assert.equal(marks.find(([id])=>id==='c')[1],['unchanged','taken'].includes(edit)?1:0)
      assert.ok(marks.filter(([id])=>id!=='c').every(([,count])=>count===0))
    }
    assert.deepEqual(errors,[])
    console.log('PASS account reminder',edit)
    await page.close()
  }
} finally { await browser.close() }
