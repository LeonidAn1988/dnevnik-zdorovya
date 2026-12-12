/** Test the actual standalone HTML over file://, without a server or a diary bootstrap. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, webkit } from 'playwright'

function generate(directory) {
  execFileSync('python3', ['tools/build_review.py', '--kind', 'linx-demo', '--output-root', directory, '--no-index'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit',
  })
  const project = join(directory, 'дневник-здоровья')
  const files = readdirSync(project).filter(file => file.endsWith('.html'))
  assert.equal(files.length, 1, 'Expected exactly one standalone demo')
  return join(project, files[0])
}

// Installed before the bundle on both initial load and reload. Record even attempts
// caught by application code, including reads from a real diary storage API.
function guardDemo() {
  const effects = []
  const forbid = name => () => {
    effects.push(name)
    throw new Error('Unexpected offline demo effect: ' + name)
  }
  document.addEventListener('securitypolicyviolation', event => effects.push('CSP ' + event.effectiveDirective))
  for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches', 'openDatabase', 'Notification']) {
    Object.defineProperty(window, name, { get: forbid(name) })
  }
  for (const name of ['storage', 'bluetooth', 'vibrate', 'serviceWorker', 'sendBeacon']) {
    Object.defineProperty(navigator, name, { get: forbid(name) })
  }
  Object.defineProperty(document, 'cookie', { get: forbid('cookie read'), set: forbid('cookie write') })
  window.linxEffects = effects
}

async function check(browser, url, width, colorScheme) {
  const label = `${browser.browserType().name()} ${width}px ${colorScheme}`
  // WebKit's offline emulation also blocks file:// navigation itself. Keep
  // network interception and CSP active, toggle offline only for local loads.
  const isWebKit = browser.browserType().name() === 'webkit'
  const context = await browser.newContext({
    viewport: { width, height: 844 }, hasTouch: true, isMobile: true, locale: 'ru-RU',
    timezoneId: 'Europe/Moscow', colorScheme, offline: !isWebKit, serviceWorkers: 'block', acceptDownloads: false,
  })
  try {
    const errors = []
    await context.addInitScript(guardDemo)
    const permitted = request => request.url().startsWith('data:') ||
      (request.isNavigationRequest() && request.method() === 'GET' && request.url() === url)
    context.on('request', request => {
      if (!permitted(request)) errors.push('Unexpected request: ' + request.resourceType())
    })
    await context.route('**/*', route => permitted(route.request()) ? route.continue() : route.abort())
    await context.routeWebSocket('**/*', socket => {
      errors.push('Unexpected WebSocket')
      return socket.close()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error' || /content security policy|content-security-policy/i.test(message.text())) {
        errors.push(message.text().slice(0, 250))
      }
    })
    page.on('download', () => errors.push('Unexpected download'))
    page.on('popup', () => errors.push('Unexpected popup'))

    const root = page.locator('#example .linx-example')
    const tab = async name => {
      const target = root.locator(`[data-demo-tab="${name}"]`)
      await target.tap()
      await root.locator(`[data-demo-tab="${name}"][aria-pressed=true]`).waitFor()
    }
    const action = name => root.locator(`[data-demo-action="${name}"]`).tap()
    const notice = async kind => {
      const shown = root.locator(`[data-demo-notice="${kind}"]`)
      await shown.waitFor()
      assert.equal(await root.locator('[data-demo-notice]').count(), 1)
      assert.doesNotMatch(await shown.innerText(), /ммоль|мг\/дл/i)
    }
    const journal = async () => {
      await tab('journal')
      assert.equal(await root.locator('select[data-demo-filter]').inputValue(), 'all')
      const rows = await root.locator('li[data-demo-event]').evaluateAll(items => items.map(el => ({
        kind: el.dataset.demoEvent, time: el.querySelector('time').textContent,
      })))
      assert.ok(rows.length > 0)
      for (const [i, row] of rows.entries()) {
        assert.match(row.time, /^\d\d:\d\d$/)
        if (i) assert.ok(row.time <= rows[i - 1].time, 'Newest journal entries must come first')
      }
      return rows
    }
    const fits = async stage => {
      const clipped = await root.evaluate(async el => {
        await document.fonts.ready
        const issues = []
        if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('page')
        const controls = 'button, summary, select, label, h3, footer, [role=region], [data-demo-event], [data-demo-notice], [data-demo-status]'
        for (const node of el.querySelectorAll(controls)) {
          if (!node.clientWidth) continue
          const box = node.getBoundingClientRect()
          if (box.left < -1 || box.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 2 ||
              (node.matches('button, summary, [data-demo-event]') && node.scrollHeight > node.clientHeight + 2)) {
            issues.push(node.dataset.demoAction || node.dataset.demoTab || node.dataset.demoEvent || node.tagName)
          }
        }
        return issues
      })
      assert.deepEqual(clipped, [], `${label} ${stage} layout`)
    }
    const pref = key => root.locator(`input[role=switch][data-demo-pref="${key}"]`)
    const defaults = async () => {
      await root.locator('[data-demo-status="live"]').waitFor()
      assert.equal(await root.locator('[data-demo-status] time').innerText(), '10:30')
      assert.equal(await root.locator('[data-demo-notice]').count(), 0)
      assert.equal(await root.locator('tbody tr').count(), 10)
      assert.equal(await root.locator('[data-origin=backfill]').count(), 0)
      await tab('alerts')
      for (const key of ['gap', 'recovery']) assert.equal(await pref(key).isChecked(), false)
      assert.equal(await root.locator('select[data-demo-permission]').inputValue(), 'allowed')
    }
    const isolated = async () => {
      assert.deepEqual(await page.evaluate(() => window.linxEffects), [], label)
      assert.deepEqual(errors, [], label)
    }

    await page.goto(url)
    if (isWebKit) await context.setOffline(true)
    await root.waitFor()
    assert.match(await root.innerText(), /LinX 1\.7\.1/)
    assert.match(await root.innerText(), /Тестовые данные/)
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
    assert.match(policy, /default-src 'none'/)
    assert.match(policy, /script-src 'sha256-/)
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), colorScheme)
    const font = await root.evaluate(async el => {
      const family = getComputedStyle(el.querySelector('button')).fontFamily
      if (!family.includes('Diary Sans')) return /system-ui|sans-serif/i.test(family)
      const faces = await document.fonts.load('16px "Diary Sans"', 'Связь')
      return faces.length > 0 && faces.every(face => face.status === 'loaded')
    })
    assert.equal(font, true, 'Expected an available local font')
    await fits('initial')
    await defaults()
    const baseline = await journal()
    await tab('alerts')
    for (const key of ['gap', 'recovery']) {
      await pref(key).tap()
      await root.locator(`input[data-demo-pref="${key}"]:checked`).waitFor()
    }
    await fits('alerts')
    await tab('sync')
    await action('lose')
    await root.locator('[data-demo-status="connection-lost"]').waitFor()
    await notice('gap')
    await fits('gap')
    await action('backfill')
    await root.locator('[data-demo-action="backfill"]:disabled').waitFor()
    assert.equal(await root.locator('tbody tr').count(), 22)
    assert.equal(await root.locator('[data-origin=backfill]').count(), 12)
    assert.match(await root.locator('[data-demo-status="connection-lost"]').innerText(), /Поток ещё не восстановлен/)
    await notice('gap')
    await fits('backfill')
    await action('restore')
    await root.locator('[data-demo-status="live"]').waitFor()
    await notice('recovery')
    const events = await journal()
    const recent = ['preview-recovery', 'recovered', 'sample', 'backfill', 'preview-gap', 'opened',
      'lost', 'recovery-on', 'gap-on']
    assert.deepEqual(events.map(row => row.kind), [...recent, ...baseline.map(row => row.kind)])
    await fits('journal')
    await isolated()
    if (isWebKit) await context.setOffline(false)
    await page.reload()
    if (isWebKit) await context.setOffline(true)
    await defaults()
    assert.deepEqual(await journal(), baseline, 'Reload must discard settings and synthetic events')
    await isolated()
    console.log(`  ok   LinX offline ${label}: local fonts, touch, gap, backfill, recovery, journal, reload and isolation`)
  } finally {
    await context.close()
  }
}

if (process.argv.length > 3) throw new Error('Expected at most one HTML file path')
const temporary = process.argv[2] ? null : mkdtempSync(join(tmpdir(), 'omron-linx-offline-'))
try {
  const file = temporary ? generate(temporary) : resolve(process.argv[2])
  assert.ok(statSync(file).isFile(), 'Expected an HTML file')
  const url = pathToFileURL(file).href
  for (const engine of [chromium, webkit]) {
    if (engine === webkit && !existsSync(engine.executablePath())) {
      console.log('  skip LinX offline WebKit: engine not installed')
      continue
    }
    const browser = await engine.launch()
    try {
      await check(browser, url, 390, 'light')
      await check(browser, url, 360, 'dark')
    } finally {
      await browser.close()
    }
  }
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true })
}
