// Touch checks for the actual app in a disposable browser with synthetic records.
// Reproduce the schedule of tools/ux-path-baseline.mjs and tools/ux-path-guards.mjs.
// No devices or network. Never overwrite the original evidence.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { seed, settle, settleAny } from '../tools/visual.mjs'

const out = process.env.EVIDENCE_DIR ?? 'reviews/evidence/paths-astra/intake-fixed/paths'
const origin = 'https://intake-path.invalid/'
const fixture = '2026-08-15T20:00:00+03:00' // Standard evening slot is due, not yet marked.
const frozen = new Date(fixture)
const bundle = await build({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import {createRoot} from 'react-dom/client'
    import App from './src/App'
    import {installWebPlatform,webPlatform} from './src/platform/web'
    installWebPlatform()
    window.configure = async fields => {
      const current = await webPlatform.storage.loadSettings()
      await webPlatform.storage.saveSettings({...current, ...fields, guideOffered:true,
        identityConfirmed:true, startTab:'overview', theme:'light', remindersOn:false, measureRemindOn:false})
    }
    createRoot(document.querySelector('#root')).render(<App />)
  ` },
  bundle:true, jsx:'automatic', format:'iife', write:false, logLevel:'error',
  define:{ 'process.env.NODE_ENV':'"production"' },
  loader:{ '.md':'text', '.webp':'dataurl', '.css':'empty' },
})
const styles = ['app.css','modern.css','styles/appearance-colors.css','styles/appearance.css','styles/cgm-demo.css']
  .map(name => readFileSync('src/' + name, 'utf8')).join('\n')
const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><style>${styles}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replaceAll('</script','<\\/script')}</script></html>`
const fonts = new Map(['Literata','Roboto','RobotoCondensed'].map(name =>
  [origin + 'fonts/' + name + '.ttf', readFileSync('public/fonts/' + name + '.ttf')]))

async function frame(page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

// Unlike locator.tap(), a coordinate tap never scrolls an element into view.
// Check the actual hit target, including overlaps with either navigation bar.
async function tapAtCenter(page, locator) {
  const [x,y] = await locator.evaluate(el => {
    const r = el.getBoundingClientRect()
    const x = r.x + r.width / 2
    const y = r.y + r.height / 2
    if (!el.contains(document.elementFromPoint(x,y))) throw new Error('Target is occluded')
    return [x,y]
  })
  await page.touchscreen.tap(x,y)
}

// A control can fit inside the viewport while being under sticky navigation.
async function measure(page, target) {
  await frame(page)
  return target.evaluate(el=>{
    const top=document.querySelector('header.concept-header').getBoundingClientRect().bottom
    const bottom=document.querySelector('.concept-navigation').getBoundingClientRect().top
    const box=el.getBoundingClientRect()
    return {
      scrollY, top, bottom, overflowX:Math.max(0,document.documentElement.scrollWidth-innerWidth),
      y:box.y, endY:box.bottom, height:box.height,
      centerHittable:el.contains(document.elementFromPoint(box.x+box.width/2, box.y+box.height/2)),
      fullyVisible:box.top>=top && box.bottom<=bottom && box.left>=0 && box.right<=innerWidth,
    }
  })
}

async function audit(browser, style, width, scale) {
  const viewport = { width, height:780 }
  const context = await browser.newContext({
    viewport, hasTouch:true, isMobile:true, deviceScaleFactor:1, locale:'ru-RU',
    timezoneId:'Europe/Moscow', colorScheme:'light', serviceWorkers:'block',
    permissions:[], offline:true, acceptDownloads:false,
  })
  const errors = []
  try {
    await context.route('**/*', route => {
      const req = route.request()
      if (req.method() === 'GET' && req.isNavigationRequest() && req.url() === origin)
        return route.fulfill({ contentType:'text/html', body:html })
      if (req.resourceType() === 'font' && fonts.has(req.url()))
        return route.fulfill({ contentType:'font/ttf', body:fonts.get(req.url()) })
      errors.push('Unexpected request: ' + req.resourceType())
      return route.abort()
    })
    await context.routeWebSocket('**/*', socket => {
      errors.push('Unexpected WebSocket')
      return socket.close()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    const shot = async label => {
      const filename = `${style}-${width}-${label}.png`
      await page.screenshot({path:out + '/' + filename, animations:'disabled'})
      return filename
    }
    await page.clock.setFixedTime(frozen)
    await page.goto(origin)
    await settleAny(page)
    await seed(page, frozen.getTime())
    await page.evaluate(patch => window.configure(patch), {interfaceStyle:style, textScale:scale})
    await page.reload()
    await settle(page)
    await page.locator(`html[data-interface="${style}"] .concept-intake[data-today]`).waitFor()
    const first = page.locator('[data-dose-action=mark]:visible').first()
    const due = page.locator('[data-regimen="r-m1"][data-planned="'+frozen.getTime()+'"]')
    const mark = due.locator('[data-dose-action=mark]')
    const undo = due.locator('.dose__undo')
    const before = await measure(page,mark)
    assert.equal(await first.evaluate(el=>el.closest('.dose').dataset.planned),String(frozen.getTime()))
    assert.equal(before.overflowX,0)
    assert.ok(before.fullyVisible && before.centerHittable, JSON.stringify(before))
    await tapAtCenter(page,mark)
    await undo.waitFor()
    const marked=await measure(page,undo)
    await shot('undo')
    assert.ok(marked.fullyVisible && marked.centerHittable,JSON.stringify(marked))
    assert.ok(Math.abs(before.scrollY-marked.scrollY)<=2,JSON.stringify([marked]))
    await tapAtCenter(page,undo)
    await mark.waitFor()
    // Replace only the disposable fixture, leaving one exact group plus later doses.
    const setup=async (time,timer=false)=>{
      await page.clock.setFixedTime(new Date('2026-08-15T'+time+':00+03:00'))
      await page.evaluate(async timer=>{
        const db=await new Promise(resolve=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>resolve(r.result)})
        const tx=db.transaction(['medicines','regimens'],'readwrite')
        const boxes=tx.objectStore('medicines'), plans=tx.objectStore('regimens')
        boxes.clear()
        plans.clear()
        const day=new Date().setHours(0,0,0,0)
        for(const [id,slot] of [['a','19:00'],['b','19:00'],['c','21:00'],['d','21:00']]){
          boxes.put({id,name:'Пример '+id,dose:'5 мг',left:20,stockUnit:'piece',doseUnit:'piece',leftAt:day})
          plans.put({id,medicineId:id,person:'p1',times:[slot],since:day,startedAt:day,meal:'any',perTime:1,
            ...(timer && id==='a'?{meal:'before',mealMinutes:20}:{})})
        }
        await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)})
        db.close()
      },timer)
      await page.reload()
      await settle(page)
      await page.locator('[data-regimen=a]').waitFor()
      const rest=page.locator('.concept-rest-day:not([open]) summary')
      if(!timer && await rest.isVisible())await rest.tap()
    }
    const recorded=()=>page.evaluate(async()=>{
      const db=await new Promise(resolve=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>resolve(r.result)})
      const tx=db.transaction('regimens')
      const plans=await new Promise(resolve=>{const r=tx.objectStore('regimens').getAll();r.onsuccess=()=>resolve(r.result)})
      db.close()
      return plans.flatMap(r=>(r.taken??[]).map(at=>r.id+':'+new Date(at).getHours()))
    })
    await setup('18:15')
    const ordinary=page.locator('[data-dose-action=mark]:visible')
    assert.deepEqual(await ordinary.evaluateAll(buttons=>buttons.map(b=>b.closest('li').dataset.regimen)),['a','b'])
    const bulk=page.getByRole('button',{name:/Принял всё/})
    assert.equal(await bulk.count(),1)
    assert.match(await bulk.getAttribute('aria-label'),/19:00.*Пример a.*Пример b/)
    const failNextWrite = id => page.evaluate(id=>{
      const original=IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put=function(...args){
        if(this.name==='regimens' && args[0].id===id){
          IDBObjectStore.prototype.put=original
          throw new DOMException('Synthetic quota failure','QuotaExceededError')
        }
        return original.apply(this,args)
      }
    },id)
    const failures=[]
    const checkFailure=async (id,reason='quota')=>{
      await page.getByText('Последнее изменение не сохранилось',{exact:true}).first().waitFor()
      await page.locator('.intake [role=alert]').filter({hasText:'Пример '+id}).waitFor()
      assert.deepEqual(await recorded(),[])
      await page.getByRole('button',{name:'Понятно',exact:true}).first().tap()
      failures.push({id,reason})
    }
    // Fail the first individual transaction. The batch must stop and allow
    // retrying just the missing records, without claiming success.
    if(style==='clear' && width===320) {
      await failNextWrite('a')
      await bulk.tap()
      await checkFailure('a')
      assert.equal(await ordinary.count(),2)
    }
    await bulk.tap()
    await page.locator('[data-regimen=b] .dose__undo').waitFor()
    const grouped=await recorded()
    assert.deepEqual(grouped,['a:19','b:19'])
    const early=page.locator('[data-regimen=c] [data-dose-action=early]')
    const dialog=page.getByRole('dialog',{name:'Ранняя отметка'})
    await early.tap()
    await dialog.getByRole('button',{name:'Отмена'}).tap()
    await dialog.waitFor({state:'hidden'})
    assert.deepEqual(await recorded(),grouped)
    if(style==='journal' && width===320) {
      await page.evaluate(()=>window.configure({
        people:[{id:'p1',name:'Анна',deviceUser:1},{id:'other',name:'Борис'}],activePerson:'p1',
      }))
    }
    await setup('16:00')
    assert.equal(await ordinary.count(),0)
    assert.equal(await bulk.count(),0)
    await early.tap()
    assert.match(await dialog.innerText(),/Пример c/)
    assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false)
    if(width===320) {
      // Let the OS tap highlight disappear before capturing the sheet.
      await page.waitForTimeout(350)
      await shot('confirm')
    }
    const confirm=dialog.getByRole('button',{name:'Записать приём на 21:00'})
    if(style==='journal' && width===320) {
      // Simulate a second writer changing the saved course while the user
      // is reading a confirmation for the previous schedule/person.
      const replaceCourse=patch=>page.evaluate(async patch=>{
        const db=await new Promise(resolve=>{const r=indexedDB.open('omron-bp');r.onsuccess=()=>resolve(r.result)})
        const tx=db.transaction('regimens','readwrite')
        const plans=tx.objectStore('regimens'), course=plans.get('c')
        course.onsuccess=()=>plans.put({...course.result,...patch})
        await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)})
        db.close()
      },patch)
      for (const [reason,patch] of [['owner',{person:'other'}],['time',{times:['22:30']}]]){
        await replaceCourse(patch)
        await confirm.tap()
        await checkFailure('c',reason)
        await replaceCourse({person:'p1',times:['21:00']})
        await early.tap()
      }
    }
    if(style==='clear' && width===320) {
      await failNextWrite('c')
      await confirm.tap()
      await checkFailure('c')
      assert.equal(await ordinary.count(),0)
      await early.tap()
    }
    if (width===320) await confirm.tap()
    else await confirm.evaluate(b=>{b.click();b.click()})
    const earlyUndo = page.locator('[data-regimen=c] .dose__undo')
    await earlyUndo.waitFor()
    assert.ok(await earlyUndo.evaluate(el=>document.activeElement===el),
      'Early confirmation lost focus to '+await page.evaluate(()=>document.activeElement.outerHTML.slice(0,200)))
    const earlyMarks=await recorded()
    assert.deepEqual(earlyMarks,['c:21'])
    assert.equal(await ordinary.count(),0)
    await page.reload()
    await settle(page)
    assert.deepEqual(await recorded(),earlyMarks)
    if(style==='clear'){
      await setup('19:15',true)
      const a=page.locator('li[data-regimen=a]'), b=page.locator('li[data-regimen=b]')
      await a.locator('[data-dose-action=mark]').tap()
      await a.getByRole('button',{name:'Отменить таймер'}).tap()
      await b.locator('[data-dose-action=mark]').focus()
      await page.keyboard.press('Enter')
      await b.locator('.dose__undo').waitFor()
      assert.equal(await b.locator('.dose__undo').evaluate(el=>el===document.activeElement),true)
      await b.locator('.dose__undo').tap()
      await a.locator('.dose__undo').tap()
      await a.locator('[data-dose-action=mark]').waitFor()
      assert.deepEqual(await recorded(),[])
    }
    assert.deepEqual(errors,[])
    console.log(style,width,'undo y',marked.y,'scroll delta',marked.scrollY-before.scrollY,grouped,earlyMarks)
    return {style,width,scale,before,marked,grouped,earlyMarks,failures}
  }finally{await context.close()}
}

mkdirSync(out,{recursive:true})
const browser=await chromium.launch()
const runs=[]
try {
  for(const style of ['clear','journal','rhythm']){
    for(const [width,scale] of [[320,'xlarge'],[360,'normal']])runs.push(await audit(browser,style,width,scale))
  }
  writeFileSync(out+'/checks.json',JSON.stringify(runs,null,2)+'\n')
}finally{await browser.close()}
