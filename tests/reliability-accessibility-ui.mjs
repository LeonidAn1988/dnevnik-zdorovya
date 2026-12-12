import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {mkdirSync,writeFileSync} from 'node:fs'
const out='reviews/evidence/reliability';mkdirSync(out,{recursive:true})
const source=`import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{MedicineCard}from'./src/ui/MedicineCard';import{Course}from'./src/ui/Course';import{Entry}from'./src/ui/Entry';import{GlucoseEntry}from'./src/ui/Glucose';import{MedicineForm}from'./src/ui/MedicineForm';import{RegimenForm}from'./src/ui/RegimenForm';
const old=new Date(2026,9,10).getTime(),box={id:'m',name:'Синтетический препарат',dose:'',stockUnit:'ml',doseUnit:'ml',left:10,leftAt:old,packSize:20,expires:null};
const save=async r=>{window.saved=r};function Courses(){const[person,select]=useState('a'),[plans,setPlans]=useState({a:{times:['08:00'],days:7,from:old},b:{times:['08:00','20:00'],days:30,from:old},infinite:{times:['08:00'],days:null,from:old}});window.currentPerson=person;window.select=select;window.remote=p=>setPlans(s=>({...s,[person]:p}));return <Course key={person} draftKey={person} plan={plans[person]} readings={[]} onChange={p=>{window.saved=p;setPlans(s=>({...s,[person]:p}))}}/>}
function Card(){const[item,setItem]=useState(box);return <MedicineCard stock={{box:item,intakes:[]}} editLeft onBack={()=>{}} onEdit={()=>{}} onDelete={()=>{}} onSave={async item=>{window.writes=(window.writes||0)+1;if(window.failSave)throw Error('Тест: запись отклонена');if(window.holdSave)await new Promise(r=>window.releaseSave=r);window.saved=item;setItem(item)}}/>}const root=createRoot(document.getElementById('root'));window.show=kind=>root.render(kind==='card'?<Card/>:kind==='course'?<Courses/>:kind==='entry'?<Entry user={null} onAdd={save}/>:kind==='glucose'?<GlucoseEntry user={null} targets={{low:3.9,fastingMax:7,postMealMax:10}} onAdd={save}/>:kind==='medicine'?<MedicineForm medicine={box} onSave={save} onCancel={()=>{}}/>:<RegimenForm medicines={[{...box,stockUnit:'piece',doseUnit:'piece'}]} medicineId='m' people={[{id:'p',name:'Тест'}]} activePerson='p' intakeSlots={[{time:'08:00',title:'Утром'}]} onSave={save} onCancel={()=>{}} onAddMedicine={()=>{}}/>);`
const bundle=(await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.md':'text','.webp':'dataurl'},logLevel:'error'})).outputFiles[0].text
const browser=await chromium.launch(),checks=[],failures=[]
async function test(name,kind,fn){const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,timezoneId:'Europe/Moscow'}),page=await ctx.newPage(),errors=[];page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(String(e)));try{await page.clock.install({time:new Date('2026-10-18T08:00:00+03:00')});await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));await page.goto('https://audit-fixes.invalid')
 // The spinbutton must have a real scrolling viewport for its visual and
 // committed positions to agree. Bare HTML makes every cell visible at once.
 await page.addStyleTag({path:'src/app.css'})
 await page.addScriptTag({content:bundle});await page.evaluate(k=>window.show(k),kind);await fn(page);assert.deepEqual(errors,[]);checks.push(name);console.log('ok',name)}catch(e){failures.push({name,error:String(e),errors,body:await page.locator('body').innerText()});console.log('FAIL',name,String(e));}finally{await ctx.close()}}
try{
for(const kind of ['entry','glucose']) await test(kind+': invalid submit focuses value; arrows increase/decrease',kind,async p=>{
 const field=p.getByRole('spinbutton',{name:kind==='entry'?'Верхнее':'Сахар',exact:true});await field.waitFor()
 assert.ok(await field.evaluate(el=>el.dataset.wheelAxis==='x' ? el.scrollWidth>el.clientWidth : el.scrollHeight>el.clientHeight))
 await p.getByRole('button',{name:'Добавить',exact:true}).click()
 assert.equal(await field.evaluate(e=>e===document.activeElement),true);
 await field.press('ArrowUp');assert.equal(await field.getAttribute('aria-valuenow'),kind==='entry'?'121':'5.6');
 await field.press('ArrowDown');assert.equal(await field.getAttribute('aria-valuenow'),kind==='entry'?'120':'5.5');
 if(kind==='entry'){const pulse=p.getByRole('spinbutton',{name:'Пульс',exact:true});await pulse.press('ArrowUp');assert.equal(await pulse.getAttribute('aria-valuenow'),'71');await pulse.press('ArrowDown');assert.equal(await pulse.getAttribute('aria-valuenow'),'70');await pulse.press('ArrowRight');assert.equal(await pulse.getAttribute('aria-valuenow'),'71');}
})
}finally{await browser.close();writeFileSync(out+'/a11y-focus.json',JSON.stringify({checks,failures},null,2));process.exitCode=failures.length?1:0}
