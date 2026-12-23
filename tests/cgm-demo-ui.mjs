/** Real App in disposable Chromium contexts. Every external side effect fails the test. */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const harness = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './src/App'
import { DEFAULT_SETTINGS } from './src/db/store'
import { installPlatform } from './src/platform/ports'
import { webPlatform } from './src/platform/web'

window.effects = []
const forbid = name => () => {
  window.effects.push(name)
  throw new Error('Forbidden demo side effect: ' + name)
}
const guard = (port, names) => ({
  ...webPlatform[port],
  ...Object.fromEntries(names.map(name => [name, forbid(port + '.' + name)])),
})
window.Notification = class {
  static permission = 'default'
  static requestPermission = forbid('Notification.requestPermission')
  constructor() { forbid('Notification')() }
}
Object.defineProperty(navigator, 'bluetooth', { value: {
  requestDevice: forbid('requestDevice'), getDevices: forbid('getDevices'), getAvailability: async () => false,
} })
Object.defineProperty(navigator, 'share', { value: forbid('share') })
Object.defineProperty(navigator, 'vibrate', { value: forbid('vibrate') })
installPlatform({
  ...webPlatform,
  reminders: guard('reminders', ['schedule', 'cancelAll', 'preview', 'previewLoop', 'requestPermission',
    'requestExactTiming', 'requestQuietModeBypass', 'openSoundSettings', 'openBatterySettings']),
  bluetooth: guard('bluetooth', ['pickDevice', 'knownDevices']),
  files: guard('files', ['save', 'print']),
  cloud: guard('cloud', ['upload', 'remove', 'download', 'setToken']),
  storage: guard('storage', ['importCgmHistory', 'clearCgmHistory', 'putMeasurements', 'addNewMeasurements',
    'clearMeasurements', 'deleteMeasurement', 'restoreMeasurement']),
})
const db = webPlatform.storage
const stamp = Date.UTC(2025, 11, 1, 10)
async function start() {
  if (!await db.loadSettings()) {
    await db.saveSettings({
      ...DEFAULT_SETTINGS, onboarded: true, guideOffered: true, identityConfirmed: true,
      people: [{ id: 'a', name: 'Анна' }, { id: 'b', name: 'Борис' }], activePerson: 'a',
      trackGlucose: true, startTab: 'glucose', interfaceStyle: window.demoStyle,
      textScale: innerWidth < 400 ? 'xlarge' : 'normal', theme: innerWidth < 400 ? 'dark' : 'light',
      notificationHistory: [
        { id:'sentinel', kind:'dose', at:stamp, person:'a', title:'PRIVATE-HISTORY', body:'PRIVATE-TEXT' },
      ],
    })
    await db.putMeasurements(['a', 'b'].map((person, i) => ({
      id:'PRIVATE-POINT-' + person, person, user:i + 1, kind:'glucose', ts:stamp + i,
      mmol:5.1 + i, context:'fasting', source:'manual',
    })))
    for (const person of ['a', 'b']) {
      const row = { sensor:'PRIVATE-ARCHIVE-' + person, source:'juggluco-tsv', format:1, unit:'mg/dL',
        samples:[{ minute:1, measuredAt:stamp, value:person === 'a' ? 157 : 167, offsetMinutes:0, rate:null, trend:'STABLE' }] }
      await db.importCgmHistory(person, row, await db.previewCgmHistory(person, row))
    }
  }
  window.snapshot = async () => {
    const settings = await db.loadSettings()
    const archive = []
    for (const person of ['a', 'b']) {
      for (const series of await db.listCgmSeries(person)) {
        const history = await db.readCgmSeries(person, series.sensor, {from:0,to:Number.MAX_SAFE_INTEGER}, series.reference)
        archive.push({person, series, history})
      }
    }
    const { notificationHistory, remindersOn, reminderSound, remindersRepeat, reminderPeople, glucoseTimers } = settings
    return { archive, readings: await db.allMeasurements(), notificationHistory, remindersOn, reminderSound,
      remindersRepeat, reminderPeople, glucoseTimers }
  }
  window.demoBack = () => webPlatform.nav.back()
  createRoot(document.querySelector('#root')).render(<App />)
}
void start()
`
const script = (await build({
  stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
  bundle: true, write: false, format: 'iife', jsx: 'automatic', logLevel: 'error',
  loader: { '.md': 'text', '.webp': 'dataurl', '.css': 'empty' },
})).outputFiles[0].text
const css = ['src/app.css', 'src/modern.css', 'src/styles/appearance-colors.css', 'src/styles/appearance.css',
  'src/styles/cgm-demo.css'].map(path => readFileSync(path, 'utf8').replace(/^@import.*$/gm, '')).join('\n')
const doc = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><style>${css}</style><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script>`
const output = process.env.CGM_DEMO_SHOTS
if (output) mkdirSync(output, { recursive: true })
const url = 'https://cgm-demo.invalid/'
const browser = await chromium.launch()
try {
  for (const [width, style] of [[320, 'journal'], [320, 'rhythm'], [320, 'clear'], [1280, 'journal']]) {
    const mobile = width === 320
    const context = await browser.newContext({
      viewport: { width, height: 900 }, hasTouch: mobile, locale: 'ru-RU', timezoneId: 'Europe/Moscow',
      serviceWorkers: 'block', acceptDownloads: false,
    })
    await context.addInitScript(value => { window.demoStyle = value }, style)
    const errors = []
    await context.route('**/*', route => {
      const request = route.request()
      const target = request.url()
      if (request.method() === 'GET' && request.isNavigationRequest() && target === url) {
        return route.fulfill({ contentType: 'text/html', body: doc })
      }
      if (request.resourceType() === 'font' && target.startsWith(url) &&
          /^fonts\/(Literata|Roboto|RobotoCondensed)\.ttf$/.test(target.slice(url.length))) {
        return route.fulfill({ contentType: 'font/ttf', path: 'public/' + target.slice(url.length) })
      }
      errors.push('Unexpected request: ' + request.resourceType())
      return route.abort()
    })
    await context.routeWebSocket('**/*', socket => {
      errors.push('Unexpected WebSocket')
      return socket.close()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('download', () => errors.push('Unexpected download'))
    page.on('popup', () => errors.push('Unexpected popup'))
    const dialog = page.locator('dialog.cgm-demo[open]')
    const opener = page.locator('button[data-cgm-demo="open"]')
    const press = locator => mobile ? locator.tap() : locator.click()
    const open = async () => {
      await press(opener)
      await dialog.waitFor()
      assert.equal(await dialog.evaluate(el => el.matches(':modal') && el.contains(document.activeElement)), true)
      assert.match(await dialog.innerText(), /LinX\s+1\.7\.1/i)
    }
    const tab = async name => {
      const target = dialog.locator(`button[data-demo-tab="${name}"]`)
      if (await target.getAttribute('aria-pressed') !== 'true') await press(target)
      await dialog.locator(`button[data-demo-tab="${name}"][aria-pressed="true"]`).waitFor()
      assert.equal(await dialog.locator('[data-demo-tab][aria-pressed="true"]').count(), 1)
    }
    const action = async name => {
      const target = dialog.locator(`[data-demo-action="${name}"]`)
      const more = dialog.locator('details[data-scenarios]:not([open]) > summary')
      if (!await target.isVisible() && await more.isVisible()) await press(more)
      await press(target)
    }
    const status = name => dialog.locator(`[data-demo-status="${name}"]`).waitFor()
    const resultFocused = async () => {
      assert.equal(await dialog.getByRole('region').evaluate(node =>
        document.activeElement === node && node.scrollTop === 0), true)
    }
    const notice = async name => {
      if (!name) return dialog.locator('[data-demo-notice]').waitFor({ state: 'hidden' })
      const shown = dialog.locator(`[data-demo-notice="${name}"]`)
      await shown.waitFor()
      assert.equal(await dialog.locator('[data-demo-notice]').count(), 1)
      assert.doesNotMatch(await shown.innerText(), /Анна|Борис|PRIVATE-|ммоль|мг\/дл/i)
    }
    const pref = key => dialog.locator(`input[type="checkbox"][role="switch"][data-demo-pref="${key}"]`)
    const settings = async (enabled, permissionValue = 'allowed') => {
      await tab('alerts')
      const toggles = dialog.getByRole('switch')
      assert.equal(await toggles.count(), 2)
      for (const key of ['gap', 'recovery']) assert.equal(await pref(key).isChecked(), enabled)
      assert.equal(await permission.inputValue(), permissionValue)
    }
    const toggle = async key => {
      const input = pref(key)
      const was = await input.isChecked()
      const label = input.locator('xpath=ancestor::label[1]')
      await press(await label.count() ? label : input)
      assert.equal(await input.isChecked(), !was)
    }
    const permission = dialog.locator('select[data-demo-permission]')
    const filter = dialog.locator('select[data-demo-filter]')
    const entries = async (group = 'all') => {
      await tab('journal')
      await filter.selectOption(group)
      return dialog.locator('li[data-demo-event]').evaluateAll(items => items.map(el => el.dataset.demoEvent))
    }
    const fits = async (state, capture = true) => {
      const clipped = await dialog.evaluate(async el => {
        await document.fonts.ready
        // The global sheet entrance animation starts outside the viewport.
        await Promise.all(el.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity)
          .map(a => a.finished.catch(() => {})))
        const problems = []
        const box = el.getBoundingClientRect()
        if (box.left < -1 || box.right > innerWidth + 1 || box.top < -1 || box.bottom > innerHeight + 1) problems.push('bounds')
        if (el.scrollWidth > el.clientWidth + 1) problems.push('dialog')
        for (const item of el.querySelectorAll('button, summary, select, label, [data-demo-event], [data-demo-notice], [data-demo-status]')) {
          if (!item.clientWidth) continue
          const rect = item.getBoundingClientRect()
          if (item.scrollWidth > item.clientWidth + 2 || rect.left < box.left - 1 || rect.right > box.right + 1 ||
              (item.matches('button, summary, select, label') && (rect.height < 48 || rect.width < 48)) ||
              (item.matches('button, summary, [data-demo-event]') && item.scrollHeight > item.clientHeight + 2)) {
            problems.push(item.dataset.demoAction || item.dataset.demoEvent || item.dataset.demoTab || item.tagName)
          }
        }
        return problems
      })
      assert.deepEqual(clipped, [], `${state} at ${width}px`)
      assert.doesNotMatch(await dialog.innerText(), /PRIVATE-/)
      if (output && capture && style === 'journal') await dialog.screenshot({ path: `${output}/${state}-${width}.png`, animations: 'disabled' })
    }
    const snapshot = () => page.evaluate(() => window.snapshot())
    const isolated = async () => {
      assert.deepEqual(await snapshot(), initial, 'Demo touched diary readings, archives or reminder history')
      assert.deepEqual(await page.evaluate(() => window.effects), [])
      assert.deepEqual(errors, [])
    }
    const closed = async () => {
      await page.locator('dialog.cgm-demo').waitFor({ state: 'detached' })
      assert.equal(await opener.evaluate(el => document.activeElement === el), true, 'Focus returned to the opener')
    }
    const close = async () => { await action('close'); await closed() }

    await page.goto(url)
    await opener.waitFor()
    await page.locator(`.app[data-style="${style}"]`).waitFor()
    const initial = await snapshot()
    assert.equal(initial.readings.length, 2)
    assert.equal(initial.archive.length, 2)
    assert.equal(initial.notificationHistory[0].id, 'sentinel')
    if (mobile) await page.locator('html[data-theme="dark"][data-text="xlarge"]').waitFor()
    assert.ok(await opener.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height >= 48))
    if (output && style === 'journal') await opener.screenshot({ path: `${output}/entry-${width}.png` })
    await open()
    await tab('sync')
    await status('live')
    assert.match(await dialog.innerText(), /Анна/i)
    await notice(null)
    await fits('sync')
    // The sample before the gap expires at 10:51. The next six minutes remain fillable.
    const advance = n => dialog.locator('[data-demo-action="next"]').evaluate((button, count) => {
      for (let i = 0; i < count; i++) button.click()
    }, n)
    const edge = async (start, missing) => {
      await dialog.locator('.linx-trace__times span').first().filter({ hasText:start }).waitFor()
      assert.equal(await dialog.locator('tbody tr').count(), 31 - missing)
      const holes = dialog.locator('figure svg rect')
      assert.equal(await holes.count(), missing ? 1 : 0)
      assert.equal(await dialog.locator('[data-demo-action="backfill"]').count(), missing ? 1 : 0)
      if (missing) {
        assert.equal(await holes.getAttribute('x'), '6')
        assert.ok(Math.abs(Number(await holes.getAttribute('width')) - 488 * missing / 30) < .01)
      }
    }
    const resetDemo = async () => { await action('reset'); await action('confirm-reset'); await status('live') }
    await advance(21)
    await edge('10:21', 6)
    await action('backfill')
    await edge('10:21', 0)
    assert.equal(await dialog.locator('figure [data-origin="backfill"]').count(), 6)
    await resetDemo()
    await advance(26)
    await edge('10:26', 1)
    await action('next')
    await edge('10:27', 0)
    await resetDemo()
    const tableButton = dialog.locator('details').filter({ has: page.locator('table') }).locator('summary')
    const rows = dialog.locator('tbody tr')
    await press(tableButton)
    await dialog.getByRole('table').waitFor()
    const initialRowCount = await rows.count()
    assert.ok(initialRowCount > 1)
    assert.ok(await dialog.locator('figure svg rect').count() > 0, 'Initial gap remains visible')
    await press(tableButton)
    await settings(false)
    const baseline = await entries()
    const checkSignals = async (kind, reason, expected) => {
      const shown = dialog.locator(`li[data-demo-event="${kind}"]`)
      assert.deepEqual(await shown.evaluateAll(items => items.map(el => el.dataset.demoSignal)), expected)
      const labels = { test:'Пробное уведомление', gap:'Сигнал о перерыве', recovery:'Сигнал о восстановлении' }
      for (const [i, signal] of expected.entries()) {
        const line = await shown.nth(i).innerText()
        assert.ok(line.includes(labels[signal]) && line.includes(reason), line)
      }
    }
    await checkSignals('skipped', 'Сигнал выключен', ['recovery', 'gap'])
    assert.ok(baseline.includes('opened') && baseline.includes('recovered'))
    await tab('sync')
    await action('next')
    assert.equal(await rows.count(), initialRowCount + 1)
    await action('lose')
    await status('connection-lost')
    await resultFocused()
    await page.keyboard.press('Enter')
    assert.equal(await rows.count(), initialRowCount + 1, 'Enter did not activate an unrelated command')
    await notice(null)
    await action('restore')
    await status('live')
    await notice(null)

    await tab('alerts')
    await toggle('gap')
    await toggle('recovery')
    await settings(true)
    await fits('alerts')
    for (const blocked of ['denied', 'muted']) {
      await tab('alerts')
      await permission.selectOption(blocked)
      await action('test')
      await notice(null)
      await tab('sync')
      await action('lose')
      await notice(null)
      await action('restore')
      await notice(null)
      await entries('alerts')
      await checkSignals('blocked-' + blocked, blocked === 'denied' ? 'Нет разрешения' : 'настройках канала',
        ['recovery', 'gap', 'test'])
      await fits('blocked-' + blocked, false)
    }
    await tab('alerts')
    await permission.selectOption('allowed')
    await action('test')
    await notice('test')
    await action('dismiss')
    await resultFocused()
    await notice(null)
    await tab('sync')
    await action('lose')
    await status('connection-lost')
    await notice('gap')
    assert.equal(await dialog.locator('.linx-value').count(), 0)
    const beforeGap = await dialog.locator('.linx-status p').first().innerText()
    assert.match(beforeGap, /До перерыва.+6 мин назад/)
    await fits('gap')
    const beforeFill = await rows.count()
    await action('backfill')
    await status('connection-lost')
    await resultFocused()
    assert.match(await dialog.innerText(), /До перерыва.+мин назад/)
    assert.equal(await dialog.locator('.linx-value').count(), 0)
    assert.equal(await dialog.locator('.linx-status p').first().innerText(), beforeGap)
    assert.match(await dialog.innerText(), /Поток ещё не восстановлен/)
    assert.equal(await rows.filter({ hasText: 'из истории' }).count(), await rows.count() - beforeFill)
    await notice('gap')
    assert.ok(await rows.count() > beforeFill)
    assert.equal(await dialog.locator('[data-demo-action="backfill"]').isDisabled(), true)
    const sync = await entries('sync')
    assert.ok(sync.includes('backfill') && sync.includes('lost') && sync.includes('opened'))
    assert.ok(!sync.includes('preview-gap'))
    const alerts = await entries('alerts')
    assert.equal(alerts.filter(kind => kind === 'preview-gap').length, 1)
    assert.ok(alerts.includes('preview-test') && !alerts.includes('backfill'))
    await tab('sync')
    await action('restore')
    await status('live')
    await dialog.locator('.linx-value strong').waitFor()
    await notice('recovery')
    await action('dismiss')
    await action('miss')
    await status('live')
    await notice(null)
    const journal = await entries()
    assert.ok(journal.includes('missed') && journal.includes('preview-recovery') && journal.includes('recovered'))
    await fits('journal')
    await page.keyboard.press('Escape')
    await closed()
    await isolated()

    // A close keeps this profile's draft in memory, even through the native back handler.
    await open()
    await settings(true)
    assert.deepEqual(await entries(), journal)
    await page.evaluate(() => window.demoBack())
    await closed()
    await open()
    await settings(true)
    await tab('journal')
    await action('clear')
    await press(dialog.getByRole('button', { name: 'Отмена', exact: true }))
    assert.equal(await dialog.locator('[data-demo-action="clear"]').evaluate(el => el === document.activeElement), true)
    await action('clear')
    assert.ok(await dialog.locator('li[data-demo-event]').count() > 0)
    await action('confirm-clear')
    await resultFocused()
    assert.equal(await dialog.locator('li[data-demo-event]').count(), 0)
    await settings(true)
    await tab('sync')
    await action('end')
    await status('ended')
    await action('wait')
    await status('waiting')
    await settings(false)
    await tab('sync')
    await action('warm')
    await status('warming')
    await notice(null)
    assert.equal(await dialog.locator('figure').count(), 0)
    await fits('warming')
    await action('next')
    await status('live')
    assert.equal(await rows.count(), 1)
    await action('silent')
    await status('stale')
    assert.equal(await dialog.locator('.linx-value').count(), 0)
    await notice(null)
    assert.match(await dialog.innerText(), /Причина задержки неизвестна/)
    const silent = await entries('sync')
    assert.ok(silent.includes('warming') && silent.includes('opened') && !silent.includes('lost'))
    await tab('sync')
    await action('restore')
    await status('live')
    await action('backfill')
    await status('live')
    assert.equal(await rows.count(), 8)
    await action('end')
    await action('restart')
    await status('live')
    await settings(false)
    await toggle('gap')
    await tab('sync')
    await action('lose')
    await notice('gap')
    await action('revoke')
    await status('access-revoked')
    await notice(null)
    await fits('revoked')
    await action('restart')
    await status('live')
    await settings(false)
    await tab('sync')
    await action('reset')
    await action('confirm-reset')
    await status('live')
    assert.deepEqual(await entries(), baseline)
    await isolated()

    // Profile changes and a page reload must discard preferences and simulated events.
    await settings(false)
    await toggle('gap')
    await toggle('recovery')
    await permission.selectOption('denied')
    await close()
    await open()
    await settings(true, 'denied')
    await close()
    await press(page.getByRole('button', { name: 'Чей дневник: Анна' }).filter({ visible: true }).first())
    await press(page.getByRole('dialog', { name: 'Чей дневник' }).getByRole('button', { name: 'Борис' }))
    await page.getByRole('button', { name: 'Чей дневник: Борис' }).filter({ visible: true }).first().waitFor()
    await open()
    assert.match(await dialog.innerText(), /Борис/i)
    assert.doesNotMatch(await dialog.innerText(), /Анна/i)
    await settings(false)
    assert.deepEqual(await entries(), baseline)
    await tab('alerts')
    await toggle('gap')
    await close()
    await isolated()
    await page.reload()
    await open()
    await settings(false)
    assert.deepEqual(await entries(), baseline)
    await tab('alerts')
    const lower = dialog.locator('[data-demo-limit=lower]')
    const upper = dialog.locator('[data-demo-limit=upper]')
    assert.equal(await lower.inputValue(), '')
    assert.equal(await upper.inputValue(), '')
    await lower.fill('8,1')
    await upper.fill('4.0')
    await action('enable-range')
    assert.equal(await lower.getAttribute('aria-invalid'), 'true')
    assert.match(await dialog.innerText(), /Верхняя граница должна быть больше/)
    await lower.fill('4,0')
    await upper.fill('8.1')
    await action('enable-range')
    await dialog.locator('[data-demo-range]').waitFor()
    await notice(null)
    await action('sample-lower')
    await notice('lower')
    await resultFocused()
    await fits('lower')
    await action('ack')
    await notice(null)
    await action('sample-upper')
    await notice('upper')
    await fits('upper')
    await action('pause')
    await notice(null)
    await action('sample-upper')
    await notice(null)
    assert.match(await dialog.innerText(), /на паузе до/)
    await tab('sync')
    await fits('with-limits')
    assert.ok(await dialog.evaluate(el => el.querySelector('.linx-head').getBoundingClientRect().top >=
      el.getBoundingClientRect().top - 1), 'The demo label and close button remain visible after switching tabs')
    assert.equal(await dialog.locator('figure .linx-trace__limit').count(), 2)
    assert.equal(await dialog.locator('figure [data-limit=lower]').count(), 1)
    assert.equal(await dialog.locator('figure [data-limit=upper]').count(), 2)
    const thresholdLog = await entries()
    for (const kind of ['range-on', 'preview-lower', 'ack-lower', 'preview-upper', 'pause-upper']) {
      assert.equal(thresholdLog.filter(event => event === kind).length, 1)
    }
    await tab('alerts')
    await action('sample-inside')
    await action('sample-lower')
    await notice('lower')
    await isolated()
    if (mobile && style === 'journal') {
      // Exercise shared CSS on the same React subtree, without writing any settings.
      for (const style of ['classic', 'modern', 'clear', 'rhythm', 'journal']) {
        for (const theme of ['light', 'dark']) {
          await dialog.evaluate((el, { style, theme }) => {
            document.documentElement.dataset.interface = style
            document.documentElement.dataset.theme = theme
            const app = el.closest('.app')
            app.dataset.style = style
            app.classList.toggle('app--concept', ['journal', 'rhythm', 'clear'].includes(style))
          }, { style, theme })
          for (const name of ['sync', 'alerts', 'journal']) {
            await tab(name)
            await fits(`${style} ${theme} ${name}`, false)
          }
        }
      }
      console.log('CGM demo: 30 CSS combinations at 320px with xlarge text, 48px controls and no clipping.')
    }
    await tab('alerts')
    await action('disable-range')
    await notice(null)
    assert.equal(await lower.inputValue(), '')
    await fits('range-disabled')
    await close()
    await isolated()
    console.log(`CGM demo ${style} ${width}px: modal navigation, permission, interruptions, recovery, journal, reset, owner isolation and zero external effects passed.`)
    await context.close()
  }
} finally {
  await browser.close()
}
