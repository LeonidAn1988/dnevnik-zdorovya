import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// UI only. Synthetic events are passed directly as props, never into the user's diary.
const entry = `
  import { createRoot } from 'react-dom/client'
  import { flushSync } from 'react-dom'
  import { LinxSettings, LinxBanner } from './src/ui/LinxLive'
  const root = createRoot(document.querySelector('main'))
  const now = Date.UTC(2026, 9, 1, 10, 4)
  const live = {
    name: 'Тестовый профиль', available: true, android: innerWidth < 500,
    busy: false, other: false, granted: false, background: true, installed: true, enabled: false,
    events: [], notices: 'off', now, status: 'Обмен выключен',
  }
  window.actions = []
  for (const name of ['permission','refresh','start','stop','toggleNotices','dismiss','checkDelivery']) {
    live[name] = () => window.actions.push(name)
  }
  window.show = (patch, event) => {
    Object.assign(live, patch)
    if (event) live.events = [{postedAt: now - 72000, receivedAt: now - 71000, nonce: 'synthetic', ...event}]
    flushSync(() => root.render(<>
      <LinxBanner live={live}/>
      <section className="card stack account-panel no-print"><LinxSettings live={live}/></section>
    </>))
  }
  window.show({})
`
const { outputFiles } = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' },
  jsx: 'automatic',
  format: 'iife',
  bundle: true,
  write: false,
})
const styles = Array.from(
  readFileSync('src/main.tsx', 'utf8').matchAll(/import ['"]\.\/(.+?\.css)['"]/g),
  ([, path]) => path
)
assert(styles.includes('styles/linx-live.css'), 'The app must load the LinX stylesheet')
const css = styles.map((path) => readFileSync('src/' + path, 'utf8')).join('\n')

// Keep the real hook, receiver preferences and browser storage across reloads.
// The transport is silent and the OS notification API is a permission stub.
async function checkPersistence(browser) {
  const entry = `
    import { createRoot } from 'react-dom/client'
    import { useLinxLive } from './src/account/useLinxLive'
    import { LinxSettings } from './src/ui/LinxLive'
    window.Notification = { permission:'granted', requestPermission:async()=>'granted' }
    const account = { backgroundDevice:'test', connected:true, peer:true }
    function Panel() {
      return <LinxSettings live={useLinxLive(account, false, 'person', 'Тестовый профиль')} />
    }
    createRoot(document.querySelector('main')).render(<Panel />)
  `
  const bundle = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' },
    jsx: 'automatic',
    format: 'iife',
    bundle: true,
    write: false,
    plugins: [
      {
        name: 'local-only',
        setup(b) {
          b.onResolve({ filter: /^(\.\.\/platform\/web\/account|\.\/transport)$/ }, (args) => ({
            path: args.path,
            namespace: 'stub',
          }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `
          export const liveAccount = async () => ({})
          export const activePair = async () => 'A'.repeat(43)
          export class AccountError extends Error {}
          export const sendEvent=()=>{}, validAccountLink=()=>true
          export const watchRecent=()=>new Promise(()=>{})
        `,
          }))
        },
      },
    ],
  })
  const page = await browser.newPage()
  page.on('pageerror', (err) => errors.push(err.message))
  const url = 'https://linx-panel.test/'
  await page.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta charset="utf-8"><main></main>',
        })
      : route.abort()
  )
  const open = async () => {
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.locator('summary').click()
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(url)
  await open()
  await button('Включить приём LinX').click()
  await button('Включить уведомления браузера').click()
  await button('Выключить уведомления браузера').waitFor()
  await page.reload()
  await open()
  await button('Выключить уведомления браузера').waitFor()
  assert.match(await page.locator('main').innerText(), /Уведомления браузера включены/)
  await button('Остановить приём LinX').click()
  await button('Включить приём LinX').waitFor()
  await page.reload()
  await open()
  await button('Включить приём LinX').waitFor()
  assert.equal(await button('Выключить уведомления браузера').count(), 0)
  await page.close()
}

const browser = await chromium.launch()
const errors = []
let checked = 0
try {
  for (const width of [320, 1280]) {
    const phone = width === 320
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      locale: 'ru-RU',
      timezoneId: 'UTC',
      hasTouch: phone,
    })
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => route.abort())
    await page.setContent(
      '<!doctype html><html lang="ru" data-text="xlarge"><meta charset="utf-8"><body><main class="app app--concept"></main></body></html>'
    )
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ content: outputFiles[0].text })
    const show = (patch, sample) =>
      page.evaluate(([state, data]) => window.show(state, data), [patch, sample])
    const button = (name) => page.getByRole('button', { name, exact: true })
    const activate = (locator) => (phone ? locator.tap() : locator.click())
    const panel = page.locator('.linx-settings')
    const banner = page.locator('.linx-banner')
    const start = button(phone ? 'Включить передачу LinX' : 'Включить приём LinX')
    const stop = button(phone ? 'Остановить передачу LinX' : 'Остановить приём LinX')
    const permission = button('Настроить доступ в Android')
    const notices = button('Включить уведомления браузера')
    assert.equal(await panel.getAttribute('open'), null)
    await activate(panel.locator('summary'))
    await show({ available: false })
    assert.match(await panel.innerText(), /Подключите второе устройство/)
    assert.equal(await start.count(), 0)
    await show({ available: true })
    if (phone) {
      await activate(button('Проверить доставку на компьютер'))
      await show({ testing: true })
      assert(await button('Ждём ответ компьютера…').isDisabled())
      await show({ testing: false, background: false })
      assert.match(await panel.innerText(), /включите фоновую/)
      assert.equal(await permission.count(), 0)
      await show({ background: true, installed: false })
      assert.match(await panel.innerText(), /Android 10/)
      await show({ installed: true })
      assert.match(await panel.innerText(), /ко всем уведомлениям/)
      assert.equal(await start.count(), 0)
      await activate(permission)
      await show({ granted: true, listenerReady: false })
      assert.match(await panel.innerText(), /ещё не подключил/)
      assert.equal(await start.count(), 0)
      await show({ listenerReady: true })
      assert.match(await panel.innerText(), /только этого человека/)
    } else assert.equal(await permission.count(), 0)
    await activate(button('Проверить подключение LinX'))
    await show({ busy: true })
    assert(await start.isDisabled())
    await show({ busy: false })
    await activate(start)
    await show({ enabled: true, status: 'Ждём сообщение', lastAt: Date.UTC(2026, 9, 1, 9, 54) })
    assert.match(await panel.innerText(), /09:54:00/)
    assert.equal(await banner.count(), 0)
    if (phone) assert.equal(await notices.count(), 0)
    else {
      assert.match(await panel.innerText(), /после перезапуска браузера/)
      assert.match(await panel.innerText(), /Уведомления браузера выключены/)
      await activate(notices)
      await show({ notices: 'on' })
      assert.match(await panel.innerText(), /Уведомления браузера включены/)
      await activate(button('Выключить уведомления браузера'))
      await show({ notices: 'denied' })
      assert.match(await panel.innerText(), /настройках сайта/)
      await show({ notices: 'unsupported' })
      assert.match(await panel.innerText(), /не поддерживает/)
      await show({ notices: 'on' })
    }
    await show({}, { alert: 'low' })
    const low = await banner.innerText()
    assert.match(low, /о низком сахаре/)
    assert.doesNotMatch(low, /ммоль|мг\/дл/)
    assert.match(low, /10:02:48 · 1 мин назад/)
    await activate(button('Скрыть сообщение LinX'))
    await show({}, { alert: 'none', value: 3.2, unit: 'mmol/L' })
    assert.match(await banner.innerText(), /3,2 ммоль\/л/)
    assert.match(await banner.innerText(), /Время замера неизвестно/)
    assert.doesNotMatch(await banner.innerText(), /низком|высоком/)
    await show({}, { alert: 'signal' })
    assert.match(await banner.innerText(), /о потере сигнала/)
    assert.doesNotMatch(await banner.innerText(), /ммоль/)
    await show({}, { alert: 'none', value: 123, unit: 'mg/dL' })
    assert.match(await banner.innerText(), /123 мг\/дл/)
    await show({ other: true })
    assert.equal(await banner.count(), 0)
    assert.doesNotMatch(await panel.innerText(), /Тестовый профиль|09:54:00/)
    await activate(button('Отключить LinX для другого профиля'))
    await show({ other: false }, { alert: 'high' })
    assert.match(await banner.innerText(), /о высоком сахаре/)
    await show(
      { name: 'А'.repeat(60), error: 'Сеть недоступна' },
      { alert: 'none', value: 12.4, unit: 'mmol/L', measuredAt: Date.UTC(2026, 9, 1, 10, 2) }
    )
    assert.match(await banner.innerText(), /Замер в 10:02:00/)
    assert.equal(await panel.getByRole('alert').innerText(), 'Сеть недоступна')
    const postedAt = Date.UTC(2026, 9, 1, 10, 3)
    await show({
      events: [
        { nonce: 'a', alert: 'low', postedAt },
        { nonce: 'b', alert: 'signal', postedAt: postedAt + 1000 },
        { nonce: 'c', alert: 'none', postedAt: postedAt + 2000, unit: 'mmol/L', value: 5.8 },
      ],
      interrupted: true,
    })
    assert.equal(await banner.locator('.linx-row').count(), 3)
    assert.equal(await banner.locator('[data-linx=low] .linx-banner-value').count(), 0)
    assert.match(await banner.innerText(), /Нет связи с сервером/)
    for (const style of ['journal', 'rhythm', 'clear', 'orbit']) {
      for (const theme of ['light', 'dark']) {
        const failures = await page.evaluate(
          ([style, theme]) => {
            Object.assign(document.documentElement.dataset, { interface: style, theme })
            document.querySelector('main').dataset.style = style
            const errors = []
            if (document.documentElement.scrollWidth > innerWidth) errors.push('page')
            for (const e of document.querySelectorAll(
              'summary, button, .linx-settings, .linx-banner, .linx-message'
            )) {
              if (e.matches('summary,button') && e.getBoundingClientRect().height < 48)
                errors.push('tap ' + e.tagName)
              if (e.scrollWidth > e.clientWidth + 1) errors.push('clip ' + e.tagName)
            }
            return errors
          },
          [style, theme]
        )
        assert.deepEqual(failures, [], [width, style, theme, failures].join(' '))
        checked++
      }
    }
    await activate(stop)
    await show({ enabled: false })
    assert.equal(await banner.count(), 0)
    assert.deepEqual(await page.evaluate(() => window.actions), [
      ...(phone ? ['checkDelivery', 'permission'] : []),
      'refresh',
      'start',
      ...(phone ? [] : ['toggleNotices', 'toggleNotices']),
      'dismiss',
      'stop',
      'stop',
    ])
    await page.close()
  }
  await checkPersistence(browser)
  assert.deepEqual(errors, [])
  console.log(
    'LinX panel and banner OK · consent, reload, browser notices, alerts, profile isolation, ' +
      checked +
      ' layouts'
  )
} finally {
  await browser.close()
}
