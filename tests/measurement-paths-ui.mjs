// Real storage, touch gestures and browser history in fresh, offline contexts.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { seed, settle, settleAny } from '../tools/visual.mjs'

const out = process.env.EVIDENCE_DIR ?? 'reviews/evidence/pathfix/measurement'
const origin = 'https://measurement-path.invalid/'
const fixture = '2026-08-15T20:00:00+03:00' // Standard evening slot is due, not yet marked.
const frozen = new Date(fixture)
const bundle = await build({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import {createRoot} from 'react-dom/client'
    import App from './src/App'
    import {installWebPlatform,webPlatform} from './src/platform/web'
    installWebPlatform()
    webPlatform.reminders.isSupported=()=>true
    webPlatform.reminders.onAction=handler=>{window.action=handler;return()=>{}}
    const {storage}=webPlatform
    const read=storage.allMeasurements.bind(storage)
    window.rows=read
    storage.allMeasurements=async()=>{
      if(window.failRead){ window.failRead=false;throw new Error('test: refresh') }
      return read()
    }
    window.race=async (id,note='Обновление на другом экране')=>{
      const row=(await read()).find(r=>r.id===id)
      await storage.putMeasurements([{...row,note}])
    }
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

    const people = [{id:'p1',name:'Анна',deviceUser:1},{id:'p2',name:'Анна',deviceUser:2}]
    await page.evaluate(patch => window.configure(patch), {interfaceStyle:style,textScale:scale,people,activePerson:'p1'})
    await page.reload()
    await settle(page)
    const overview=page.locator('.app[data-nav=overview]')
    const sugar=page.locator('[data-entry-shortcut=glucose]')
    const form=page.locator('form[data-measure-entry=glucose]')
    const undo=page.locator('.removed-reading')
    const receipt=page.locator('.reading-receipt')
    const btn=(loc,name)=>loc.getByRole('button',{name,exact:true})
    const rowById=id=>page.evaluate(async id=>(await window.rows()).find(r=>r.id===id),id)
    const back=async()=>{await page.evaluate(()=>history.back());await frame(page)}
    async function enter(shortcut,kind){
      await shortcut.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      await frame(page)
      const top=await page.evaluate(()=>scrollY)
      await tapAtCenter(page,shortcut)
      await page.locator('form[data-measure-entry='+kind+']').waitFor()
      await frame(page)
      assert.equal(await page.evaluate(()=>scrollY),0,'fresh form must start at top')
      assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'H2')
      return top
    }
    await page.waitForFunction(()=>window.action)
    await page.evaluate(()=>window.action({kind:'open',about:'glucose',day:Date.now(),slot:'timer',person:'p1'}))
    await form.getByRole('button',{name:/после еды/i,pressed:true}).waitFor()
    const today=page.locator('nav.tabs [data-group=today]')
    if (await today.isVisible()) await today.tap()
    else {
      await page.locator('.concept-navigation__sections').tap()
      await page.locator('.concept-sections button[data-group=today]').first().tap()
    }
    await overview.waitFor()
    const before=await enter(sugar,'glucose')
    assert.equal(await form.locator('.chips [aria-pressed=true]').count(),0,'timer hint leaked into manual entry')
    const wheel=form.getByRole('spinbutton',{name:'Сахар',exact:true})
    const initial=await measure(page,wheel)
    assert.ok(initial.fullyVisible && initial.centerHittable,'wheel visible at entry')
    const geometry=await form.evaluate(f=>{
      const choices=f.querySelector('.chips').getBoundingClientRect()
      const action=f.querySelector('button[type=submit]').getBoundingClientRect()
      const demo=document.querySelector('[data-cgm-demo="open"]')
      return {choicesStart:choices.y,choicesEnd:choices.bottom,action:action.top,demo:demo?.getBoundingClientRect().top}
    })
    assert.ok(geometry.choicesEnd<=geometry.action,'button follows the full choice set')
    assert.ok(geometry.demo > geometry.action,'demo is separate and follows the form')
    await shot('sugar')
    await back()
    await overview.waitFor()
    await frame(page)
    assert.ok(await sugar.evaluate(el=>el===document.activeElement),'restored focus to shortcut')
    const returned=await page.evaluate(()=>scrollY)
    assert.ok(Math.abs(returned-before)<3,'wrong return position '+returned+' vs '+before)
    await enter(sugar,'glucose')
    await wheel.press('ArrowUp')
    const countBefore = (await page.evaluate(()=>window.rows())).length
    await btn(form,'Добавить').tap()
    await form.getByRole('alert').filter({hasText:/Выберите момент/}).waitFor()
    assert.equal(await wheel.getAttribute('aria-valuenow'),'5.6')
    assert.equal((await page.evaluate(()=>window.rows())).length,countBefore)
    await shot('moment')
    await btn(form,'Натощак').tap()
    await page.evaluate(()=>window.failRead=true)
    await btn(form,'Добавить').tap()
    await receipt.waitFor()
    await page.getByText('Изменение сохранено',{exact:true}).waitFor()
    assert.match(await receipt.innerText(),/Анна.*кнопка 1/)
    assert.match(await receipt.innerText(),/5,6 ммоль/)
    const added=await page.evaluate(async ()=>(await window.rows()).filter(r=>r.kind==='glucose'&&r.ts===Date.now()&&r.person==='p1'))
    assert.equal(added.length,1)
    const id=added[0].id
    const edit=btn(receipt,'Исправить запись')
    const editor=receipt.locator('form')
    await edit.tap()
    await editor.locator('input.numfield__input').fill('6,2')
    await btn(editor,'Сохранить').tap()
    await edit.waitFor()
    assert.equal((await rowById(id)).mmol,6.2)
    assert.match(await receipt.innerText(),/6,2 ммоль/)
    await shot('saved')
    // A competing edit in another tab must not be overwritten.
    await edit.tap()
    await editor.locator('input.numfield__input').fill('7,3')
    await page.evaluate(id=>window.race(id),id)
    await btn(editor,'Сохранить').tap()
    await editor.getByRole('alert').filter({hasText:/Измерение изменилось/}).waitFor()
    assert.equal((await rowById(id)).note,'Обновление на другом экране')
    assert.equal((await rowById(id)).mmol,6.2)
    await back()
    await edit.waitFor()
    assert.equal(await page.evaluate(()=>history.state?.omron),1,'closing editor preserves return entry')
    await back()
    await overview.waitFor()
    await enter(sugar,'glucose')
    const listEditor=page.locator('.editrow')
    await page.getByRole('button',{name:/^Изменить замер от/}).first().tap()
    await page.evaluate(id=>window.race(id,'Поправка перед удалением'),id)
    await btn(listEditor,'Удалить запись').tap()
    await listEditor.getByRole('alert').filter({hasText:/Удаление отменено/}).waitFor()
    assert.equal((await rowById(id)).note,'Поправка перед удалением')
    assert.equal(await undo.count(),0)
    await btn(listEditor,'Отмена').tap()
    const remove=async()=>{
      await page.getByRole('button',{name:/^Изменить замер от/}).first().tap()
      await btn(page.locator('.editrow'),'Удалить запись').tap()
      await undo.waitFor()
      assert.match(await undo.innerText(),/Анна.*кнопка 1.*сахар.*20:00/)
    }
    await remove()
    await shot('undo')
    await btn(undo,'Вернуть').tap()
    await undo.waitFor({state:'detached'})
    assert.equal((await rowById('restored:'+id)).person,'p1')
    await remove()
    await page.locator('header .personbar button').first().tap()
    await page.locator('dialog[open] button').filter({hasText:'кнопка 2'}).tap()
    await page.locator('header .personbar').filter({hasText:'кнопка 2'}).waitFor()
    await undo.waitFor({state:'detached'})
    assert.equal(await receipt.count(),0)
    await back()
    await overview.waitFor()
    const pressure=page.locator('[data-entry-shortcut=bp]')
    await enter(pressure,'bp')
    const bp=page.locator('form[data-measure-entry=bp]')
    await shot('pressure')
    const lines=await page.locator('header.concept-header h1').evaluate(el=>el.offsetHeight/parseFloat(getComputedStyle(el).lineHeight))
    assert.ok(lines<1.2,'pressure title broke inside the word')
    for(const name of ['Верхнее','Нижнее']) await bp.getByRole('spinbutton',{name,exact:true}).press('ArrowUp')
    await btn(bp,'Добавить').tap()
    await receipt.waitFor()
    assert.match(await receipt.innerText(),/Анна.*кнопка 2/)
    await edit.tap()
    await editor.locator('input.numfield__input').first().fill('129')
    await btn(editor,'Сохранить').tap()
    await edit.waitFor()
    assert.match(await receipt.innerText(),/129\/81/)
    const records=await page.evaluate(async ()=>(await window.rows()).filter(r=>r.kind==='bp'&&r.person==='p2'&&r.ts===Date.now()))
    assert.equal(records.length,1)
    assert.equal(records[0].sys,129)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
    assert.deepEqual(errors,[])
    return {style,width,scale,before,returned,initial,geometry}
  } catch(error) {
    const page=context.pages()[0]
    await page?.screenshot({path:out+'/'+style+'-'+width+'-error.png'}).catch(()=>{})
    throw error
  } finally {await context.close()}
}

mkdirSync(out,{recursive:true})
const browser=await chromium.launch()
const results=[]
try {
  for(const style of ['journal','rhythm','clear']){
    for(const [width,scale] of [[360,'normal'],[320,'xlarge']]){
      const row=await audit(browser,style,width,scale)
      results.push(row)
      console.log(style,width,'passed',row.before,row.returned)
    }
  }
  writeFileSync(out+'/checks.json',JSON.stringify(results,null,2))
} finally {await browser.close()}
