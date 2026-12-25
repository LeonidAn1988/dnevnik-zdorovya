import { chromium } from 'playwright'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
const out=process.env.EVIDENCE_DIR ?? 'reviews/evidence/ux-modes/wheels';mkdirSync(out,{recursive:true})
const source=`
 import React,{useState} from 'react'
 import {createRoot} from 'react-dom/client'
 import {WheelField} from './src/ui/WheelField'
 import {GlucoseEntry} from './src/ui/Glucose'
 import {Entry} from './src/ui/Entry'
 function Forms(){
   const onAdd=async reading=>window.saved.push(reading)
   return <><GlucoseEntry user={1} targets={{low:4,fastingMax:7,postMealMax:9}} onAdd={onAdd}/>
     <Entry user={1} onAdd={onAdd}/></>
 }
 function Demo(){
   const [v,setV]=useState('120')
   const [p,setP]=useState('72')
   return <form className="card" onSubmit={event=>{event.preventDefault();window.submitted={v,p}}}>
     <WheelField label="Верхнее" value={v} onChange={setV} min={40} max={250} start={120}/>
     <WheelField label="Пульс" value={p} onChange={setP} min={30} max={220} start={70} axis="x"/>
   </form>
 }
 window.saved=[]
 createRoot(document.getElementById('root')).render(location.pathname==='/forms'?<Forms/>:<Demo/>)
`
const css = ['src/app.css','src/modern.css','src/styles/appearance-colors.css','src/styles/appearance.css'].map(path=>readFileSync(path,'utf8')).join('\n')
const style = process.env.STYLE || 'clear'
const js=(await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'iife',write:false,jsx:'automatic',logLevel:'error'})).outputFiles[0].text
async function fixture(route) {
 const path = new URL(route.request().url()).pathname
 if(path.startsWith('/fonts/')) return route.fulfill({contentType:'font/ttf',body:readFileSync('public'+path)})
 return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-interface="${style}" data-theme="light"><head><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`})
}
const browser=await chromium.launch(),checks=[]
try {
 const page=await browser.newPage({viewport:{width:360,height:800},hasTouch:true,reducedMotion:'reduce'})
 await page.route('https://wheel-scale.invalid/**',fixture)
 await page.goto('https://wheel-scale.invalid');await page.evaluate(()=>document.fonts.ready);await page.getByRole('spinbutton',{name:'Верхнее'}).press('ArrowUp')
 for(const scale of [100,131.25,200,100]) {
  await page.evaluate(scale=>document.documentElement.style.fontSize=scale+'%',scale)
  await page.waitForTimeout(350)
  const metrics=await page.locator('.wheel').evaluateAll(ws=>ws.map(w=>{
   const sel=w.querySelector('[data-selected="true"]'),list=w.querySelector('.wheel__list'),marker=w.querySelector('.wheel__marker');const a=sel.getBoundingClientRect(),b=list.getBoundingClientRect(),c=marker.getBoundingClientRect();const horizontal=w.classList.contains('wheel--x');const cs=getComputedStyle(sel);const ctx=document.createElement('canvas').getContext('2d');ctx.font=`${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;const text=ctx.measureText(sel.textContent);
   return {value:list.getAttribute('aria-valuenow'),centerError:horizontal?Math.abs(a.left+a.width/2-b.left-b.width/2):Math.abs(a.top+a.height/2-b.top-b.height/2),step:horizontal?a.width:a.height,marker:horizontal?c.width:c.height,ink:horizontal?text.width:text.actualBoundingBoxAscent+text.actualBoundingBoxDescent}
  }))
  assert.deepEqual(metrics.map(m=>m.value),['121','72'])
  for(const m of metrics){assert.ok(m.centerError<1,JSON.stringify(m));assert.equal(m.step,m.marker);assert.ok(m.ink<=m.step,JSON.stringify(m));assert.ok(m.step>=44)}
  checks.push({scale,metrics});await page.screenshot({path:`${out}/${style}-${scale}.png`,fullPage:true})
 }
 await page.evaluate(()=>{
  const wheel=document.querySelector('.wheel--y .wheel__list')
  wheel.scrollTop+=48;wheel.dispatchEvent(new Event('scroll'))
  document.documentElement.style.fontSize='200%'
 })
 await page.waitForTimeout(400)
 assert.equal(await page.getByRole('spinbutton',{name:'Верхнее'}).getAttribute('aria-valuenow'),'121','Resizing during a pending scroll must not reinterpret the value using the old row height')
 checks.push({resizeDuringScroll:'preserves 121'})
 // A previous gesture is still waiting for its 120 ms debounce when a user
 // explicitly selects a number. During the new smooth animation its offset
 // is intermediate, so the old timer must never emit it as the chosen value.
 // Real Playwright input can arrive late on a busy machine. Advance the
 // browser timers explicitly, testing both sides of the settle boundary.
 for (const [delay,base,target] of [[70,'120','130'],[160,'121','131']]) {
  const gesture=await browser.newPage({viewport:{width:360,height:800},hasTouch:true,reducedMotion:'no-preference'})
  await gesture.route('https://wheel-scale.invalid/**',fixture)
  await gesture.clock.install({time:new Date('2026-08-15T10:00:00Z')})
  await gesture.clock.pauseAt(new Date('2026-08-15T10:30:00Z'))
  await gesture.goto('https://wheel-scale.invalid')
  const spin=gesture.getByRole('spinbutton',{name:'Верхнее'})
  await spin.waitFor()
  await gesture.evaluate(()=>document.fonts.ready)
  await spin.focus()
  await gesture.clock.runFor(400)
  await spin.evaluate(node=>{
    node.scrollTop+=node.querySelector('.wheel__item').offsetHeight
    node.dispatchEvent(new Event('scroll'))
  })
  await gesture.clock.runFor(delay)
  assert.equal(await spin.getAttribute('aria-valuenow'),base,'Value before PageUp at '+delay+' ms')
  await spin.press('PageUp')
  assert.equal(await spin.getAttribute('aria-valuenow'),target)
  await gesture.clock.runFor(90)
  assert.equal(await spin.getAttribute('aria-valuenow'),target,'An old scroll settle cannot override PageUp')
  await gesture.clock.resume()
  await gesture.waitForFunction(()=>{
    const node=document.querySelector('.wheel--y .wheel__list')
    const selected=node.querySelector('[data-selected=true]').getBoundingClientRect()
    const box=node.getBoundingClientRect()
    return Math.abs(selected.top+selected.height/2-box.top-box.height/2)<1
  },null,{timeout:5000})
  await gesture.waitForTimeout(400)
  assert.equal(await spin.getAttribute('aria-valuenow'),target)
  assert.equal(await spin.locator('[data-selected=true]').innerText(),target)
  const submitted=await gesture.evaluate(()=>{
    document.querySelector('form').requestSubmit()
    return window.submitted
  })
  assert.deepEqual(submitted,{v:target,p:'72'})
  checks.push({delay,base,afterPageUp:target,centered:true,submitted})
  await gesture.close()
 }
 // Submit in the same task as the movement, before both the scroll event and its debounce.
 const forms=await browser.newPage({viewport:{width:360,height:800},hasTouch:true,reducedMotion:'reduce'})
 await forms.route('https://wheel-scale.invalid/**',fixture)
 await forms.goto('https://wheel-scale.invalid/forms')
 const glucose=forms.locator('[data-measure-entry=glucose]')
 const pressure=forms.locator('[data-measure-entry=bp]')
 const choose=async (form,label,value)=>form.getByRole('spinbutton',{name:label}).evaluate((node,value)=>{
   Array.from(node.querySelectorAll('.wheel__item')).find(item=>item.textContent===value).click()
 },value)
 const moveAndSave=async (form,label,steps,dispatch)=>form.getByRole('spinbutton',{name:label}).evaluate((node,{steps,dispatch})=>{
   const item=node.querySelector('.wheel__item')
   if (node.closest('.wheel--x')) node.scrollLeft+=steps*item.offsetWidth
   else node.scrollTop+=steps*item.offsetHeight
   if(dispatch) node.dispatchEvent(new Event('scroll'))
   node.closest('form').requestSubmit()
   return window.saved
 },{steps,dispatch})
 await forms.waitForTimeout(300)
 await forms.locator('.wheel__list').evaluateAll(nodes => nodes.forEach(node => node.dispatchEvent(new Event('scroll'))))
 await forms.waitForTimeout(180)
 assert.equal(await forms.locator('.wheel__list[aria-valuenow]').count(),0,'Centering must not invent pressure, pulse or glucose')
 await glucose.locator('.chips button').first().tap()
 await choose(glucose,'Сахар','5,4')
 await forms.waitForTimeout(300)
 assert.deepEqual(await moveAndSave(glucose,'Сахар',10,true),[],'Do not submit stale glucose while the wheel is moving')
 await glucose.getByRole('alert').filter({hasText:'барабан'}).waitFor()
 await glucose.locator('[aria-valuenow="6.4"]').waitFor()
 await glucose.evaluate(form=>form.requestSubmit())
 assert.equal(await forms.evaluate(()=>window.saved[0]?.mmol),6.4)
 await choose(pressure,'Верхнее','120')
 await choose(pressure,'Нижнее','80')
 await choose(pressure,'Пульс','70')
 for(const [label,steps,target] of [['Верхнее',5,'125'],['Нижнее',2,'82'],['Пульс',4,'74']]) {
   assert.equal((await moveAndSave(pressure,label,steps,false)).length,1,label)
   await pressure.locator('[aria-valuenow="'+target+'"]').waitFor()
 }
 await pressure.evaluate(form=>form.requestSubmit())
 assert.deepEqual(await forms.evaluate(()=>window.saved.map(r=>r.kind==='bp'?[r.sys,r.dia,r.bpm]:r.mmol)),[6.4,[125,82,74]])
 await forms.waitForTimeout(450)
 assert.equal(await forms.locator('.wheel__list[aria-valuenow]').count(),0,'No delayed scroll may refill a saved form')
 checks.push({immediateSubmit:'blocked',retry:[6.4,125,82,74]})
 await forms.close()
 console.log('Wheel geometry: values preserved, centered and legible at 100%, 131.25%, 200% and back');writeFileSync(`${out}/result-${style}.json`,JSON.stringify(checks,null,2))
} finally {await browser.close()}
