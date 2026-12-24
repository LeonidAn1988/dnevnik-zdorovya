import { chromium } from 'playwright'
import { buildSync } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'
process.env.TZ='Europe/Moscow'
const {FROZEN,seed,settle,settleAny,go}=await import('../tools/visual.mjs')
const out=fileURLToPath(new URL('../tools/out/fix-060/courses/',import.meta.url))
mkdirSync(out,{recursive:true})
const fixture=buildSync({stdin:{resolveDir:process.cwd(),contents:`
 import {dosing} from './src/logic/regimen'
 import {dosesOn,projectedLeft,markTakenAt,adherence} from './src/logic/medicines'
 import {buildReminders} from './src/logic/reminders'
 import {webStorage as db} from './src/platform/web/storage'
 window.logic = {dosing,dosesOn,projectedLeft,markTakenAt,adherence,buildReminders,db}
`},write:false,bundle:true,format:'iife'}).outputFiles[0].text
const styles=process.argv.slice(2)
const browser=await chromium.launch()
const names={future1:'Завтрашняя схема',future3:'Схема через три дня',owner:'Смена человека',move:'Перенос времени',stock:'Изменение дозы',demand:'Режим без часов',race:'Одновременно',create:'Новый препарат',replacement:'Другая коробка',stage:'По этапам',custom:'Особое время',revive:'Прерванное назначение'}
const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'})
const day=delta=>new Date(FROZEN).setHours(0,0,0,0)+delta*86400000
const localDate=t=>new Date(t+10800000).toISOString().slice(0,10)
const createButton='Завести курс приёма'
const initialize=async(p,style)=>{
 p.setDefaultTimeout(12000)
 await p.addInitScript({content:fixture})
 await p.context().route('**/*',r=>new URL(r.request().url()).origin==='http://localhost:5199'?r.continue():r.fulfill({ contentType:'application/json',body:'[]' }))
 await p.clock.install({time:new Date(FROZEN)})
 await p.goto('http://localhost:5199'); await settleAny(p); await seed(p,FROZEN)
 await p.evaluate(async ({names,style,today,now})=>{
 const d=await new Promise(resolve=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>resolve(r.result)})
 const old=await new Promise(resolve=>{const r=d.transaction('meta').objectStore('meta').get('settings');r.onsuccess=()=>resolve(r.result)})
 const tx=d.transaction(['medicines','regimens','meta'],'readwrite')
 const boxes=tx.objectStore('medicines'), courses=tx.objectStore('regimens')
 boxes.clear();courses.clear()
 const start=today-3*86400000, morning=today+8*3600000
 for(const [id,name] of Object.entries(names)){
   let box={id,name,dose:'',stockUnit:'piece',left:100,leftAt:start,expires:null}
   let course={id,medicineId:id,person:'p1',since:start,startedAt:start,planFrom:start,times:['08:00'],perTime:1,perDay:null,updatedAt:now-600000}
   if(id==='revive') course.times=['08:00','20:00']
   if(id.startsWith('future')) Object.assign(course,{meal:'before',mealMinutes:20})
   if(['owner','move','demand'].includes(id)){
      const result=logic.markTakenAt(box,course,[logic.dosing(box,course)],morning,morning+30000)
      box=result.box;course=result.regimen
   }
   if(id==='stock') course.autoDeduct=true
   boxes.put(box); if(!['create','replacement'].includes(id))courses.put(course)
 }
 tx.objectStore('meta').put({...old,interfaceStyle:style,textScale:style==='modern'?'xlarge':'normal',guideOffered:true,people:[{id:'p1',name:'Анна',deviceUser:1},{id:'p2',name:'Борис',deviceUser:2}],activePerson:'p1'},'settings')
 await new Promise((ok,fail)=>{tx.oncomplete=ok;tx.onerror=fail});d.close()
 },{names,style,today:day(0),now:FROZEN})
 await p.reload();await settle(p)
}
async function courses(p){
 await go(p,{tab:'Аптечка'})
 await p.getByRole('group',{name:'Разделы аптечки'}).getByRole('button',{name:/^Курсы/}).click()
 await button(p,createButton).waitFor()
}
async function open(p,id){
 if(!await button(p,createButton).isVisible())await courses(p)
 await p.locator('.pill__open').filter({has:p.getByText(names[id],{exact:true})}).click()
 await p.locator('.regimen-course-settings').waitFor()
}
async function pick(p,id){
 await p.getByRole('searchbox',{name:'Найти препарат в аптечке'}).fill(names[id])
 await p.getByRole('region',{name:'Препараты в аптечке'}).getByRole('button',{name:new RegExp(names[id])}).click()
}
async function submit(p,name='Сохранить'){
 await button(p,name).click()
 await button(p,createButton).waitFor()
}
async function changeTime(p){
 const form=p.locator('.regimen-course-settings')
 const morning=form.locator('button.chip[aria-pressed=true]').filter({hasText:'08:00'}).first()
 await morning.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}))
 await morning.click()
 await p.getByLabel('Своё время приёма',{exact:true}).first().fill('20:00')
 await button(p,'Добавить время').first().click()
}
async function snapshot(page,id) {
  return page.evaluate(async ({id,now}) => {
    const {db,dosing,dosesOn,projectedLeft,adherence,buildReminders} = window.logic
    const box=(await db.allMedicines()).find(item=>item.id===id)
    const rows=(await db.allRegimens()).filter(item=>item.medicineId===id)
    const joined=rows.map(row=>dosing(box,row))
    const slots=offset=>joined.flatMap(course=>dosesOn(course,now+offset*86400000,now))
    return {
      count:rows.length, left:box.left, projected:projectedLeft(box,joined,now),
      today:slots(0), tomorrow:slots(1), taken:adherence(joined,now-3*86400000,now).taken,
      courses:rows.map(r=>({person:r.person,times:r.times,first:r.planFrom,last:r.endsAt,stoppedAt:r.stoppedAt,
        perTime:r.perTime,marks:r.taken ?? [],scheduled:r.plan?.map(s=>s.times)})).sort((a,b)=>a.first-b.first),
      alerts:buildReminders(joined,now,{repeat:false,horizonDays:4,personOf:x=>x.person}).map(r=>[r.day,r.slot]),
    }
  },{id,now:FROZEN})
}

const dose=page=>page.locator('.regimen-course-settings .numfield input').first()
const effective=page=>page.getByLabel('Новая схема с',{exact:true})
async function conflictTest(page,context,id){
  await open(page,id)
  await dose(page).fill('2')
  const other=await context.newPage()
  other.setDefaultTimeout(8000)
  await other.clock.install({time:new Date(FROZEN)})
  await other.goto('http://localhost:5199')
  await settle(other)
  const stop=id==='revive'
  if(stop){
    await open(other,id)
    await submit(other,'Больше не принимаю')
  }else{
    await go(other,{tab:'Приём'})
    const row=other.locator('li').filter({has:other.getByText(names[id],{exact:true})})
    await button(row,'Принял').first().click()
    await button(row,'убрать отметку').first().waitFor()
  }
  const changed=await snapshot(page,id)
  await page.bringToFront()
  await button(page,'Сохранить').click()
  const reload=button(page,'Загрузить свежие данные')
  await reload.waitFor()
  assert.equal(await dose(page).inputValue(),'2')
  assert.deepEqual(await snapshot(page,id),changed)
  if(stop){
    assert.equal(await button(page,'Оставить мой ввод').count(),0)
    assert.equal(changed.alerts.length,0)
  }else{
    assert.equal(changed.taken,1)
    assert.equal(changed.courses[0].marks.length,1)
    assert.equal(changed.today[0].takenAt,day(0)+8*3600000)
  }
  await reload.click()
  assert.equal(await dose(page).inputValue(),'1')
  if(stop) await button(page,'Повторить курс').waitFor()
  await submit(page,'Отмена')
  await other.close()
  return changed
}

async function saveNew(page){
  if(await button(page,'Проверить назначение').isVisible()){
    await button(page,'Проверить назначение').click()
    await submit(page,'Добавить в расписание')
  }else await submit(page)
}

async function futureChange(page,offset){
  const id='future'+offset
  await open(page,id)
  await dose(page).fill('2')
  await page.getByLabel('Своё время приёма').fill('20:00')
  await effective(page).fill(localDate(day(offset)))
  await submit(page)
  const cards=page.locator('.pill__open').filter({has:page.getByText(names[id],{exact:true})})
  assert.equal(await cards.count(),2)
  assert.equal(await cards.filter({hasText:'С '+(15+offset)+' августа'}).count(),1)
  assert.equal(await cards.filter({hasText:'Приём прекращён'}).count(),0)
  const before=await snapshot(page,id)
  assert.equal(before.projected,96)
  assert.equal(before.courses[0].stoppedAt,day(offset))
  assert.equal(before.courses[0].last,day(offset-1))
  assert.equal(before.courses[1].first,day(offset))
  assert.equal(before.today.length,1)
  for(let i=1;i<=3;i++) {
    const alerts=before.alerts.filter(([at])=>at===day(i))
    assert.deepEqual(alerts.map(([,slot])=>slot),i<offset?['08:00']:['08:00','20:00'])
  }
  await go(page,{tab:'Приём'})
  const row=page.locator('li').filter({has:page.getByText(names[id],{exact:true})})
  await button(row,'Принял').click()
  await row.getByText(/Можно есть через/).waitFor()
  const timers=page.locator('[aria-label="Таймеры еды"]')
  await timers.getByText(names[id],{exact:true}).waitFor()
  const taken=await snapshot(page,id)
  assert.equal(taken.taken,1)
  assert.equal(taken.courses[0].marks.length,1)
  assert.equal(taken.courses[1].marks.length,0)
  assert.equal(taken.projected,96)
  await page.reload()
  await settle(page)
  await go(page,{tab:'Приём'})
  await timers.getByText(names[id],{exact:true}).waitFor()
  assert.deepEqual(await snapshot(page,id),taken)
  await courses(page)
  return taken
}

async function changedMedicine(page){
  await button(page,createButton).click()
  await pick(page,'create')
  await page.getByLabel('Своё время приёма').fill('20:00')
  await dose(page).fill('2')
  const original=await page.evaluate(async () => {
    const db=window.logic.db
    const original=(await db.allMedicines()).find(m=>m.id==='create')
    await db.saveMedicineEdit({...original,name:'Новая форма',dose:'20 мг',stockUnit:'ml',doseUnit:'ml'},original)
    return original
  })
  await button(page,'Сохранить').click()
  const reload=button(page,'Загрузить свежие данные')
  await reload.waitFor()
  assert(await button(page,'Сохранить').isDisabled())
  assert.equal(await dose(page).inputValue(),'2')
  assert.equal((await snapshot(page,'create')).count,0)
  await reload.click()
  await submit(page,'Отмена')
  await page.evaluate(async original=>{
    const db=window.logic.db
    const current=(await db.allMedicines()).find(m=>m.id==='create')
    await db.saveMedicineEdit(original,current)
  },original)
  await page.reload()
  await settle(page)
  await courses(page)
}

try {
  for(const style of styles.length ? styles : ['classic','modern','journal','rhythm','clear','orbit']){
    const context=await browser.newContext({locale:'ru-RU',timezoneId:'Europe/Moscow',hasTouch:style!=='journal',
      viewport:style==='journal'?{width:1280,height:910}:{width:style==='modern'?320:360,height:800}})
    const page=await context.newPage()
    const result={style,errors:[]}
    page.on('pageerror',e=>result.errors.push(e.message))
    const checks={}
    try {
      await initialize(page,style)
      await courses(page)
      if(style==='classic'){
        await changedMedicine(page)
        checks.revive=await conflictTest(page,context,'revive')
        checks.race=await conflictTest(page,context,'race')
        checks.future1=await futureChange(page,1)
        checks.future3=await futureChange(page,3)
      }

      checks.owner=await snapshot(page,'owner')
      await open(page,'owner')
      assert.equal(await page.getByRole('group',{name:'Кто принимает'}).count(),0)
      assert.equal(await page.locator('.course-medicine-choice').count(),0)
      await button(page,'Создать отдельный курс').click()
      await page.getByRole('group',{name:'Кто принимает'}).getByRole('button',{name:'Борис'}).click()
      await page.locator('.course-medicine-choice').click()
      await pick(page,'replacement')
      await saveNew(page)
      assert.deepEqual(await snapshot(page,'owner'),checks.owner)
      checks.replacement=await snapshot(page,'replacement')
      assert.equal(checks.replacement.courses[0].person,'p2')
      assert.deepEqual(checks.replacement.courses[0].marks,[])

      const before=await snapshot(page,'move')
      await open(page,'move')
      await changeTime(page)
      await submit(page,'Отмена')
      assert.deepEqual(await snapshot(page,'move'),before)
      await open(page,'move')
      await changeTime(page)
      await effective(page).fill(localDate(day(0)))
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      await submit(page)
      checks.move=await snapshot(page,'move')
      assert.equal(checks.move.count,2)
      assert.equal(checks.move.taken,1)
      assert.equal(checks.move.alerts[0][1],'20:00')
      assert.equal(checks.move.today.find(s=>s.time==='20:00').takenAt,null)
      assert.equal(checks.move.today.find(s=>s.time==='08:00').takenAt,day(0)+8*3600000)

      await open(page,'demand')
      await button(page,'По потребности').click()
      await effective(page).fill(localDate(day(0)))
      await submit(page)
      checks.demand=await snapshot(page,'demand')
      assert.equal(checks.demand.taken,1)
      assert.equal(checks.demand.alerts.length,0)

      const original=await snapshot(page,'stock')
      assert.equal(original.projected,96)
      await open(page,'stock')
      await dose(page).fill('2')
      assert.equal(await effective(page).inputValue(),localDate(day(1)))
      await effective(page).fill(localDate(day(0)))
      await button(page,'Сохранить').click()
      await page.getByText(/Часть новых приёмов сегодня/).waitFor()
      assert.deepEqual(await snapshot(page,'stock'),original)
      await effective(page).fill(localDate(day(1)))
      await submit(page)
      checks.stock=await snapshot(page,'stock')
      assert.equal(checks.stock.projected,96)
      assert.equal(checks.stock.courses[1].perTime,2)
      assert.equal(checks.stock.tomorrow.length,1)

      await open(page,'custom')
      await page.getByLabel('Своё время приёма').fill('14:35')
      await page.getByText(/войдёт в расписание/).waitFor()
      await submit(page)
      checks.custom=await snapshot(page,'custom')
      assert.deepEqual(checks.custom.courses[1].times,['08:00','14:35'])

      await open(page,'stage')
      await page.locator('summary').filter({hasText:'Курс по этапам'}).click()
      await button(page,'Добавить этап').click()
      await page.getByLabel('Своё время приёма').fill('15:05')
      await page.getByText(/войдёт в расписание/).waitFor()
      await submit(page)
      checks.stage=await snapshot(page,'stage')
      assert.deepEqual(checks.stage.courses[1].scheduled,[['08:00','15:05']])

      await button(page,createButton).click()
      await pick(page,'create')
      await page.getByLabel('Своё время приёма').fill('20:00')
      await button(page,'Добавить время').click()
      await button(page,'Через день').click()
      await page.getByLabel('Принимаю с',{exact:true}).fill(localDate(day(1)))
      await button(page,'Ограничен').click()
      await page.getByLabel('Курс, дней',{exact:true}).fill('1')
      const preview=page.locator('.rhythm__preview')
      assert.match(await preview.innerText(),/16 августа/)
      assert.doesNotMatch(await preview.innerText(),/сегодня|17 августа|18 августа|19 августа/)
      await button(page,'Сдвинуть на день').click()
      assert.match(await preview.innerText(),/нет приёмов/)
      await button(page,await button(page,'Проверить назначение').isVisible()?'Проверить назначение':'Сохранить').click()
      await page.getByRole('alert').filter({hasText:/нет приёмов/}).waitFor()
      assert.equal((await snapshot(page,'create')).count,0)
      await button(page,'Сдвинуть на день').click()
      if(style==='orbit'){
        for(const [days,form] of [[2,'дня'],[5,'дней'],[11,'дней'],[21,'день']]){
          await page.getByLabel('Курс, дней',{exact:true}).fill(String(days))
          await button(page,'Проверить назначение').click()
          assert((await page.getByRole('form',{name:'Проверка курса'}).innerText()).includes(days+' '+form+', до'))
          await button(page,'Изменить назначение').click()
        }
        await page.getByLabel('Курс, дней',{exact:true}).fill('1')
      }
      if(await button(page,'Проверить назначение').isVisible()){
        await button(page,'Проверить назначение').click()
        const review=await page.getByRole('form',{name:'Проверка курса'}).innerText()
        assert.match(review,/1 день, до 16 августа/)
        assert.doesNotMatch(review,/1 дней|17 августа|18 августа|19 августа/)
        await submit(page,'Добавить в расписание')
      }else await submit(page)
      checks.create=await snapshot(page,'create')
      assert.equal(checks.create.alerts.length,1)
      assert.equal(checks.create.alerts[0][1],'20:00')
      assert.equal(checks.create.tomorrow[0].time,'20:00')
      assert.equal(checks.create.today.length,0)
      await page.reload()
      await settle(page)
      for(const [id,value] of Object.entries(checks)) assert.deepEqual(await snapshot(page,id),value,id+' after reload')
      assert.deepEqual(result.errors,[])
      console.log('ok',style,Object.keys(checks).join(', '),'reload')
    } finally {
      writeFileSync(join(out,style+'.json'),JSON.stringify({...result,checks},null,2)+'\n')
      await context.close()
    }
  }
} finally { await browser.close() }
