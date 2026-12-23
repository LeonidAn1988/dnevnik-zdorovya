// npm run dev на localhost:5199. Только новый контекст Chromium и его временная IndexedDB.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { seed, settleAny } from '../tools/visual.mjs'

const evidence = process.argv.includes('--evidence')
async function capture(page, width, name) {
  if (evidence) {
    await page.evaluate(async () => {
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished)
      )
    })
    await page.screenshot({ path: 'reviews/evidence/orbit-app/' + name + '-' + width + '.png' })
  }
}

const origin = process.env.URL || 'http://localhost:5199'
const now = Date.parse('2026-08-15T10:30:00+03:00')
const profiles = [
  { width: 390, height: 844, theme: 'light', scale: 'normal', touch: true },
  { width: 320, height: 640, theme: 'dark', scale: 'xlarge', touch: true },
  { width: 1280, height: 840, theme: 'dark', scale: 'normal', touch: false },
  { width: 1024, height: 768, theme: 'light', scale: 'xlarge', touch: false },
]

async function setup(page, profile) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.continue()
    return route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.clock.install({ time: new Date(now) })
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await settleAny(page)
  await seed(page, now)
  await page.evaluate(
    async ({ theme, scale, now }) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('omron-bp')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const tx = db.transaction(['meta', 'regimens', 'medicines'], 'readwrite')
      const settings = tx.objectStore('meta').get('settings')
      settings.onsuccess = () =>
        tx.objectStore('meta').put(
          {
            ...settings.result,
            interfaceStyle: 'orbit',
            theme,
            textScale: scale,
            guideOffered: true,
            identityConfirmed: true,
            startTab: 'overview',
            remindersOn: false,
            sections: { bp: true, glucose: true, intake: true, cabinet: true, overview: true },
            people: [
              {
                id: 'p1',
                name: 'Владелец',
                deviceUser: 1,
                measurePlan: { times: ['06:00', '10:30'], from: new Date(now).setHours(0, 0, 0, 0), days: null },
              },
              { id: 'p2', name: 'Другой', deviceUser: 2 },
            ],
            glucoseTimers: [{ person: 'p1', startedAt: now - 7200000, dueAt: now, id: '20100011' }],
          },
          'settings'
        )
      for (const [id, dose, time, person] of [
        ['a', '5 мг', '10:30', 'p1'],
        ['b', '10 мг', '10:30', 'p1'],
        ['family', '25 мг', '10:30', 'p2'],
      ]) {
        tx.objectStore('medicines').put({
          id: 'box-' + id,
          name: 'Пример',
          dose,
          form: 'Таблетки',
          packSize: 20,
          stockUnit: 'piece',
          doseUnit: 'piece',
          left: 20,
          expires: null,
        })
        tx.objectStore('regimens').put({
          id: 'orbit-' + id,
          medicineId: 'box-' + id,
          person,
          times: [time],
          taken: [],
          since: new Date(now).setHours(0, 0, 0, 0),
          perTime: 1,
        })
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      db.close()
    },
    { ...profile, now }
  )
  await reload(page)
}

async function reload(page) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.locator('.orbit-home .day-dial').waitFor()
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

async function state(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('omron-bp')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const read = (table, id) =>
      new Promise((resolve, reject) => {
        const req = db.transaction(table).objectStore(table).get(id)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    const result = await Promise.all(
      ['a', 'b', 'family'].map(async (id) => {
        const [course, box] = await Promise.all([read('regimens', 'orbit-' + id), read('medicines', 'box-' + id)])
        return [course.taken ?? [], box.left]
      })
    )
    db.close()
    return result
  })
}

async function geometry(page) {
  const problems = await page.evaluate(() => {
    const issues = []
    if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('Ширина страницы превышает окно')
    for (const el of document.querySelectorAll('.orbit-home :is(button,[role=alert])')) {
      if (!el.getClientRects().length) continue
      const rect = el.getBoundingClientRect()
      if (rect.left < -1 || rect.right > innerWidth + 1) issues.push('Выход за край ' + el.innerText)
      if (el.matches('button') && (rect.width < 47.9 || rect.height < 47.9))
        issues.push('Мелкая кнопка ' + el.innerText)
      if (el.matches('button') && el.scrollWidth > el.clientWidth + 1) issues.push('Обрезан текст ' + el.innerText)
    }
    return issues
  })
  assert.deepEqual(problems, [])
}

const browser = await chromium.launch()
try {
  for (const profile of profiles) {
    const { width, height, theme, scale, touch } = profile
    const context = await browser.newContext({
      hasTouch: touch,
      viewport: { width, height },
      colorScheme: theme,
      locale: 'ru-RU',
      timezoneId: 'Europe/Moscow',
      reducedMotion: scale === 'xlarge' ? 'reduce' : 'no-preference',
      serviceWorkers: 'block',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text())
    })
    const activate = (el) => (touch ? el.tap() : el.click())
    const first = page.locator('.oh-focus [data-regimen="orbit-a"]')
    const marker = page.locator('.day-node').and(page.locator('[aria-label*="10:30"]')).first()
    const original = [
      [[], 20],
      [[], 20],
      [[], 20],
    ]
    const saved = [
      [[now], 19],
      [[], 20],
      [[], 20],
    ]
    const undone = [
      [[], 19],
      [[], 20],
      [[], 20],
    ]
    try {
      await setup(page, profile)
      await capture(page, width, 'today')
      assert.equal(await page.locator('html').getAttribute('data-interface'), 'orbit')
      assert.equal(await page.locator('.orbit-home').getAttribute('data-desktop'), String(!touch))
      await geometry(page)
      assert.deepEqual(await state(page), original)
      const title = await marker.getAttribute('aria-label')
      for (const token of ['5 мг', '10 мг', 'Давление', 'Сахар']) assert.ok(title.includes(token), title)
      assert.ok(!title.includes('25 мг'), 'Виден чужой курс')
      await activate(marker)
      const fan = page.locator('dialog.fan-layer[data-ready=true]')
      await fan.waitFor()
      if (scale === 'normal') await capture(page, width, 'fan')
      assert.equal(await fan.locator('[data-fan-item]').count(), 4)
      await activate(fan.locator('[data-fan-item="pill-orbit-a-10:30"]'))
      await fan.waitFor({ state: 'detached' })
      await first.and(page.locator('.oh-primary')).waitFor()
      await activate(first)
      await first.and(page.locator('[data-dose-action=undo]')).waitFor()
      assert.deepEqual(await state(page), saved)
      // Положение кнопки второй раз не используется для обратного действия в течение 500 мс.
      await first.evaluate((button) => button.click())
      assert.deepEqual(await state(page), saved)
      await reload(page)
      await first.and(page.locator('[data-dose-action=undo]')).waitFor()
      const position = (button) => ({
        y: button.getBoundingClientRect().top + scrollY,
        screenY: button.getBoundingClientRect().top,
        scrollY,
        card: button.closest('.oh-dose').offsetHeight,
        title: button.closest('.oh-dose').querySelector('strong').offsetHeight,
        focus: document.querySelector('.oh-focus').getBoundingClientRect().top + scrollY,
        status: document.querySelector('.reveal:has([role=alert])')?.dataset.open,
      })
      if (scale === 'xlarge') {
        // Reproduce a late display preference. Once the root uses the saved
        // size, the dose must not render a frame with the previous font.
        await page.evaluate(() => { delete document.documentElement.dataset.text })
        await page.waitForFunction(() => getComputedStyle(document.documentElement).fontSize === '16px' &&
          !document.getAnimations().some(a => a.transitionProperty === 'font-size'))
        const frames = await first.evaluate(async button => {
          const root = document.documentElement
          root.dataset.text = 'xlarge'
          // Pin the very first layout with a 21px root. A frame sampler
          // alone can miss the 0.01ms transition under CPU load.
          for (const animation of root.getAnimations()) {
            if (animation.transitionProperty === 'font-size') animation.finish()
          }
          const rows = []
          for (let i = 0; i < 8; i++) {
            if (getComputedStyle(root).fontSize === '21px') {
              rows.push({ y: button.getBoundingClientRect().top + scrollY,
                title: button.closest('.oh-dose').querySelector('strong').offsetHeight })
            }
            await new Promise(resolve => requestAnimationFrame(resolve))
          }
          return rows
        })
        assert.ok(frames.length > 1, 'Не применился очень крупный размер текста')
        const positions = frames.map(row => row.y)
        assert.ok(Math.max(...positions) - Math.min(...positions) < 2,
          'Отложенный перенос строки сдвинул кнопку при крупном тексте ' + JSON.stringify(frames))
      }
      if (touch) {
        // Exercise undo after a real scroll, with the control already within reach.
        await first.evaluate(button => scrollTo(0, button.getBoundingClientRect().top + scrollY - innerHeight / 2))
      }
      const before = await first.evaluate(position)
      if (touch) assert.ok(before.scrollY > 0)
      await activate(first)
      await first.and(page.locator('[data-dose-action=mark]')).waitFor()
      await page.getByText('Количество в аптечке не изменилось.', { exact: false }).waitFor()
      const after = await first.evaluate(position)
      assert.ok(
        Math.abs(after.y - before.y) < 2 && Math.abs(after.screenY - before.screenY) < 2 &&
          Math.abs(after.scrollY - before.scrollY) < 2,
        'Кнопка «Принял» сместилась после отмены ' + JSON.stringify({ before, after })
      )
      // Как в календаре, отмена снимает отметку. Повторное подтверждение не списывает вторую таблетку.
      assert.deepEqual(await state(page), undone)
      await reload(page)
      assert.deepEqual(await state(page), undone)
      await activate(first)
      await first.and(page.locator('[data-dose-action=undo]')).waitFor()
      assert.deepEqual(await state(page), saved)
      await activate(page.locator('.oh-all'))
      const sheet = page.locator('dialog.oh-sheet[open]')
      await sheet.waitFor()
      assert.equal(await sheet.locator('.oh-task').count(), 4)
      await geometry(page)
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
      await activate(page.locator('[data-watch]'))
      await activate(page.locator('[data-preview-time="1050"]'))
      assert.equal(await page.locator('[data-preview-value]').textContent(), '17:30')
      assert.equal(await page.locator('.day-dial [data-clock-minute]').getAttribute('data-clock-minute'), '1050')
      await activate(page.locator('[data-live]'))
      assert.equal(await page.locator('.day-dial [data-clock-minute]').getAttribute('data-clock-minute'), '630')
      assert.deepEqual(await state(page), saved)
      await geometry(page)
      if (width === 390) {
        // Only a deliberate link may satisfy a timer from a different minute.
        await page.evaluate(async (now) => {
          const db = await new Promise((resolve) => {
            const req = indexedDB.open('omron-bp')
            req.onsuccess = () => resolve(req.result)
          })
          const tx = db.transaction(['meta', 'readings'], 'readwrite')
          const settings = tx.objectStore('meta').get('settings')
          settings.onsuccess = () =>
            tx.objectStore('meta').put(
              {
                ...settings.result,
                sections: { overview: true, bp: false, intake: false, glucose: true, cabinet: false },
                glucoseTimers: [{ person: 'p1', startedAt: now - 7500000, dueAt: now - 300000, id: '20100011' }],
              },
              'settings'
            )
          tx.objectStore('readings').put({
            id: 'local-sugar',
            kind: 'glucose',
            source: 'manual',
            user: 1,
            person: 'p1',
            context: 'after-meal',
            ts: now - 60000,
            mmol: 6.3,
          })
          await new Promise((resolve) => (tx.oncomplete = resolve))
          db.close()
        }, now)
        await reload(page)
        if (origin === 'http://localhost:5199') {
          // Simulate one failed commit in the actual dev client, then retry.
          await page.evaluate(async () => {
            const { webPlatform: { storage } } = await import('/src/platform/web/index.ts')
            const original = storage.saveSettings.bind(storage)
            storage.saveSettings = async settings => {
              if (settings.glucoseTimers?.some(t => t.linkedReadingId)) {
                storage.saveSettings = original
                throw new Error('Synthetic commit failure')
              }
              return original(settings)
            }
          })
          await activate(page.locator('[data-link]'))
          await page.getByText(/Не удалось сохранить связь/).waitFor()
          assert.equal(await page.locator('[data-unlink]').count(), 0)
          console.log('✓ При отказе записи связь не подтверждается')
        }
        await activate(page.locator('[data-link]'))
        await page.locator('[data-unlink]').waitFor()
        await reload(page)
        await activate(page.locator('[data-unlink]'))
        await page.locator('[data-link]').waitFor()
        await reload(page)
        await page.locator('[data-link]').waitFor()
        console.log('✓ Связь с замером после еды и её отмена сохранены после перезапуска')
      }
      assert.deepEqual(errors, [])
      console.log('✓ Орбита', width, height, theme, scale, touch ? 'touch' : 'mouse')
    } catch (error) {
      console.error(
        profile,
        errors,
        await page
          .locator('body')
          .innerText()
          .then((s) => s.slice(0, 600))
      )
      throw error
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
