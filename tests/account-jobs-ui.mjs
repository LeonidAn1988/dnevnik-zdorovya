import { build } from 'esbuild'
import { chromium } from 'playwright'
import { readFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'

// Android calls are simulated here, the native scheduling logic is tested separately.
const bridge = `
  export const Capacitor={getPlatform:()=>location.pathname==='/phone'?'android':'web',
    isPluginAvailable:name=>name==='AccountSyncJobs'}
  window.commands=[]
  let bound
  export function registerPlugin(name) {
    if(name!=='AccountSyncJobs')throw Error('wrong plugin')
    return Object.fromEntries(['status','request','start','stop'].map(method=>[method, async args=>{
      if(Object.keys(args).join()!=='device'||!/^[AB]{43}$/.test(args.device))throw Error('payload')
      window.commands.push(method)
      if(window.offline && method==='status')throw Error('unavailable')
      if(method==='start' && !window.refuse)bound=args.device
      if(method==='stop' && bound===args.device)bound=undefined
      return {enabled:bound===args.device, ...(window.receipt||{})}
    }]))
  }
`
const entry = `
  import {createRoot} from 'react-dom/client'
  import {useBackgroundSync} from './src/account/useBackgroundSync'
  import {AccountPanel} from './src/ui/AccountPanel'
  function Panel({device}) {
    const background=useBackgroundSync(device)
    return <AccountPanel account={{background, status:{connected:true,peer:true,revision:7,endpoint:'https://relay.example.test'}}}
      familyConnected={false} autoBackup={false}/>
  }
  const root=createRoot(document.getElementById('root'))
  window.render=id=>root.render(<Panel device={id?.repeat(43)}/>)
  window.render('A')
`
const bundle = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' },
  jsx: 'automatic',
  format: 'iife',
  bundle: true,
  write: false,
  plugins: [
    {
      name: 'android',
      setup(b) {
        b.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: 'bridge', namespace: 'mock' }))
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: bridge }))
      },
    },
  ],
})
const css = ['src/app.css', 'src/styles/online.css'].map((p) => readFileSync(p, 'utf8')).join('\n')
const browser = await chromium.launch()
const errors = []
try {
  for (const mode of ['phone', 'desktop']) {
    const page = await browser.newPage({
      hasTouch: mode === 'phone',
      viewport: { width: mode === 'phone' ? 320 : 1280, height: 800 },
      locale: 'ru-RU',
    })
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body:
          '<!DOCTYPE html><html lang="ru" data-text="xlarge"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
          css +
          '</style><div class="app" id="root"></div></html>',
      })
    )
    await page.goto('https://localhost/' + mode)
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.locator('.account-panel').waitFor()
    const panel = page.locator('.account-background')
    const read = () => page.evaluate(() => window.commands)
    if (mode === 'desktop') {
      assert.equal(await panel.count(), 0)
      assert.deepEqual(await read(), [])
      continue
    }
    const click = (label) => panel.getByRole('button', { name: label, exact: true }).click()
    const on = 'Включить обмен в фоне',
      off = 'Отключить обмен в фоне'
    await panel.getByText('Выключена на этом телефоне').waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('omron:diary-write')))
    assert.deepEqual(await read(), ['status'])
    await page.evaluate(() => (window.refuse = true))
    await click(on)
    await panel.getByRole('alert').waitFor()
    await page.evaluate(() => (window.refuse = false))
    await click(on)
    await panel.getByText('Включена на этом телефоне').waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('omron:diary-write')))
    await page.waitForFunction(() => window.commands.includes('request'))
    for (const [result, text] of [
      ['done', 'Дневник сверен'],
      ['retry', 'не завершилась'],
      ['invalid', 'проверить данные'],
      ['review', 'расхождения'],
      ['reminders', 'Проверьте напоминания'],
    ]) {
      await page.evaluate((result) => {
        window.receipt = { result, lastRun: Date.now() }
        document.dispatchEvent(new Event('visibilitychange'))
      }, result)
      await panel.getByText(text, { exact: false }).first().waitFor()
      for (const [width, theme] of [
        [320, 'dark'],
        [390, 'light'],
        [768, 'dark'],
      ]) {
        await page.setViewportSize({ width, height: 860 })
        await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
        assert(
          await panel.evaluate(
            (el) =>
              document.documentElement.scrollWidth <= innerWidth + 1 &&
              [el, ...el.querySelectorAll('button,p,h3')].every((e) => e.scrollWidth <= e.clientWidth + 1) &&
              el.querySelector('button').getBoundingClientRect().height >= 48
          )
        )
        if (process.env.ACCOUNT_EVIDENCE && width < 700 && result === 'done') {
          mkdirSync(process.env.ACCOUNT_EVIDENCE, { recursive: true })
          await panel.screenshot({ path: process.env.ACCOUNT_EVIDENCE + '/mode-' + width + '.png' })
        }
      }
    }
    await page.evaluate(() => {
      window.offline = true
      window.dispatchEvent(new Event('focus'))
    })
    await panel.getByText('Режим неизвестен').waitFor()
    await click(off)
    await panel.getByText('Выключена на этом телефоне').waitFor()
    await page.evaluate(() => {
      window.offline = false
    })
    await click(on)
    await panel.getByText('Включена на этом телефоне').waitFor()
    await page.evaluate(() => window.render('B'))
    await panel.getByText('Выключена на этом телефоне').waitFor()
    assert.deepEqual((await read()).slice(-2), ['stop', 'status'])
    await page.evaluate(() => window.render())
    await panel.waitFor({ state: 'detached' })
    assert.equal((await read()).filter((v) => v === 'start').length, 3)
  }
  assert.deepEqual(errors, [])
  console.log(
    'OK · explicit Android consent, denied scheduling, receipt states, stop on status failure, replacement, touch/xlarge, desktop'
  )
} finally {
  await browser.close()
}
