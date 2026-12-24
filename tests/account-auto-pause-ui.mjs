/** Legacy destinations are simulated. No live accounts, files or cloud writes. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const fixture = `
import React, {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {installPlatform} from './src/platform/ports'
import {webPlatform} from './src/platform/web'
import {updateAccount, autoPaused} from './src/platform/web/account'
import {saveSettings, DEFAULT_SETTINGS} from './src/db/store'
import {useFamilySync} from './src/ui/useFamilySync'
import {useBackup} from './src/ui/useBackup'
import {FamilyScreen} from './src/ui/Family'
const mode = location.pathname.slice(1)
let token = mode === 'empty' ? null : 'synthetic_legacy_key_for_tests'
const calls = window.calls = {upload:0, list:0, automatic:0, manual:0}
const cloud = {...webPlatform.cloud, token:()=>token, setToken:t=>{token=t||null},
  canDownload:()=>true, list:async()=>{
    calls.list++
    if (mode === 'race' && !window.release) await new Promise(resolve=>window.release=resolve)
    return []
  }, upload:async()=>{calls.upload++}}
const backup = {...webPlatform.backup, isSupported:()=>true,
  target:async()=>mode === 'active' ? 'family.json' : null,
  write:async()=>{calls.automatic++;return 'ok'}}
const files = {...webPlatform.files, save: async()=>{calls.manual++;return true}}
installPlatform({...webPlatform, backup, cloud, files})
const state = {link:{device:'fixture'}, pendingJoin:true, revision:0, base:null}
const initial = {...DEFAULT_SETTINGS, people:[{id:'p', name:'Тест'}], activePerson:'p'}
const boxes = [{id:'item',name:'Тест',dose:'',left:3,expires:null}]
const empty = []
function App() {
  const [settings, setSettings] = useState(initial)
  const [active,setActive] = useState(false)
  const family = useFamilySync({ready:true, settings, onSettings:setSettings, onChanged:async()=>{}, accountActive:active})
  const copy = useBackup(empty,boxes,empty,empty,settings,setSettings,true,active)
  window.show = setActive
  window.leave = async()=>{ if(!await updateAccount(state,null)) throw Error('state'); setActive(false) }
  window.join = async()=>{ if(!await updateAccount(null,state)) throw Error('state') }
  window.fixtureStatus = {family:family.paused, active:family.accountActive, backup:copy.autoPaused, busy:family.busy}
  window.sync = family.syncNow
  window.save = copy.saveNow
  window.resume = copy.resumeAuto
  window.paused = autoPaused
  return <FamilyScreen family={family} onBack={()=>{}} onOpenBackup={()=>{}}/>
}
void (async()=>{
  await saveSettings(initial)
  if (mode !== 'race') await updateAccount(null,state)
  createRoot(document.querySelector('main')).render(<App/>)
})()
`
const script = (
  await build({
    stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
  })
).outputFiles[0].text
const css = ['app.css', 'modern.css', 'styles/appearance-colors.css', 'styles/appearance.css']
  .map((file) => readFileSync('src/' + file, 'utf8'))
  .join('\n')
const shell =
  '<!doctype html><html lang="ru" data-text="xlarge"><meta charset="utf-8"><style>' +
  css +
  '</style><body><main></main><script>' +
  script.replaceAll('</script', '<\\/script') +
  '</script></body></html>'
const browser = await chromium.launch()
try {
  for (const [mode, width] of [
    ['active', 320],
    ['active', 1280],
    ['empty', 360],
    ['race', 360],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 820 }, hasTouch: width < 600 })
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.route('**/*', (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({ contentType: 'text/html', body: shell })
        : route.abort()
    )
    page.setDefaultTimeout(5000)
    await page.goto('https://fixture.invalid/' + mode)
    await page.waitForFunction(() => window.show)
    if (mode === 'race') {
      await page.waitForFunction(() => window.release)
      await page.evaluate(async () => {
        await window.join()
        window.release()
      })
      await page.waitForFunction(() => window.fixtureStatus.family && !window.fixtureStatus.busy)
      assert.equal(await page.evaluate(() => window.calls.upload), 0)
    } else {
      if (mode === 'active')
        await page.waitForFunction(() => window.fixtureStatus.family && window.fixtureStatus.backup)
      await page.evaluate(() => window.show(true))
      await page.waitForFunction(() => window.fixtureStatus.active)
      await page.evaluate(async () => {
        await window.sync()
        await window.save()
      })
      assert.deepEqual(await page.evaluate(() => window.calls), { upload: 0, list: 0, automatic: 0, manual: 1 })
      assert.equal(await page.getByText('Возобновить семейный обмен').count(), 0)
      await page.evaluate(() => window.leave())
      await page.waitForFunction(() => !window.fixtureStatus.active)
      if (mode === 'active') {
        await page.evaluate(async () => {
          await window.sync()
          document.dispatchEvent(new Event('visibilitychange'))
        })
        assert.deepEqual(await page.evaluate(() => window.calls), { upload: 0, list: 0, automatic: 0, manual: 1 })
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await page.getByRole('button', { name: 'Возобновить семейный обмен' }).click()
        await page.waitForFunction(() => window.calls.upload === 1 && !window.fixtureStatus.busy)
        assert(await page.evaluate(() => window.paused('backup')))
        assert.equal(await page.evaluate(() => window.calls.automatic), 0)
        await page.evaluate(() => window.resume())
        await page.waitForFunction(() => window.calls.automatic === 1)
        assert.equal(await page.evaluate(() => window.paused('backup')), false)
      } else {
        assert.equal(await page.getByText('Возобновить семейный обмен').count(), 0)
        assert.equal(await page.evaluate(() => window.fixtureStatus.backup), false)
      }
    }
    assert.deepEqual(errors, [])
    console.log('account-auto-pause OK', mode, width)
    await page.close()
  }
} finally {
  await browser.close()
}
