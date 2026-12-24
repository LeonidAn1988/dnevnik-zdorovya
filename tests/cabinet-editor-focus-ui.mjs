// node tests/cabinet-editor-focus-ui.mjs [--full] [--evidence]
// Проверки редакторов на локальном Vite. Везде только данные временного контекста.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { openCabinet, styles } from './cabinet-layout-fixture.mjs'

const full = process.argv.includes('--full')
const capture = process.argv.includes('--evidence')
const folder = 'tools/out/fix-060/layout/editor'
if (capture) mkdirSync(folder, { recursive: true })
const browser = await chromium.launch()
const profiles = full
  ? styles.flatMap(style => ['dark', 'light'].flatMap(theme => [
    { style, theme, scale: 'normal', width: 1280 },
    { style, theme, scale: 'xlarge', width: 320 },
  ]))
  : [
    { style: 'orbit', theme: 'light', scale: 'normal', width: 1280 },
    { style: 'clear', theme: 'dark', scale: 'xlarge', width: 320 },
    { style: 'orbit', theme: 'dark', scale: 'xlarge', width: 360 },
  ]
const results = []
const button = (root, name) => root.getByRole('button', { name, exact: true })
const frame = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
async function check(profile) {
  const name = Object.values(profile).join('-')
  const { page, context, press, section, errors } = await openCabinet(browser, profile)
  const result = { name, tabs: 0, errors }
  results.push(result)
  const shot = async label => {
    if (capture) await page.screenshot({ path: folder + '/' + name + '-' + label + '.png', animations: 'disabled' })
  }
  const visible = async (target, reason) => {
    await frame(page)
    const actual = await target.evaluate(el => {
      const r = el.getBoundingClientRect()
      const x = r.x + r.width / 2
      const hits = [r.top + 2, r.bottom - 2].map(y => {
        const over = document.elementFromPoint(x, y)
        return over && el.contains(over) ? null : over?.className ?? 'outside'
      })
      const label = el.closest('.numfield, .field')?.querySelector('.numfield__label, :scope > span')
      if (label) {
        const box = label.getBoundingClientRect()
        const above = document.elementFromPoint(box.x + box.width / 2, box.top + 2)
        if (!above || !label.contains(above)) hits.push('Скрыта подпись ' + label.innerText)
      }
      return { hits, y: Math.round(r.y), text: (el.innerText || el.value || el.ariaLabel || '').slice(0, 50) }
    })
    assert.deepEqual(actual.hits, [null, null], reason + ' ' + JSON.stringify(actual))
  }
  const active = async field => {
    assert(await field.evaluate(e => e === document.activeElement), 'Фокус ' + field)
    await visible(field, 'Перекрытие поля')
  }
  const open = async (root, text) => {
    const header = root.locator('summary').filter({ hasText: text }).first()
    if (!await header.evaluate(e => e.parentElement.open)) await press(header)
  }
  const quantity = async label => {
    const field = page.locator('.medicine-remaining input').first()
    await field.fill('1100')
    await press(button(page, label + ': уменьшить'))
    assert.equal(await field.inputValue(), '1099,90')
    await press(button(page, label + ': увеличить'))
    assert.equal(await field.inputValue(), '1100,00')
    await field.fill('12345,67')
    for (const focused of [true, false]) {
      if (!focused) await field.blur()
      assert(await field.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'Обрезан остаток')
    }
    await field.fill('-3')
    assert.equal(await field.getAttribute('aria-invalid'), 'true')
    await field.fill('12')
    assert.equal(await field.getAttribute('aria-invalid'), null)
  }
  const warnings = async (root, submit, label) => {
    await open(root, 'Назначение и напоминания')
    await open(root, 'Когда предупреждать об этом препарате')
    for (const text of ['До конца запаса, дней', 'До конца годности, дней']) {
      const field = root.getByLabel(text, { exact: true })
      await field.fill('366')
      await press(button(root, submit))
      const alert = root.getByRole('alert').filter({ hasText: 'Срок предупреждения' })
      await alert.waitFor()
      await active(field)
      await visible(alert, 'Не видно пояснения ' + text)
      assert.equal(await field.getAttribute('aria-invalid'), 'true')
      assert.equal(await field.getAttribute('aria-describedby'), await alert.getAttribute('id'))
      await shot(label + (text.includes('годности') ? '-expiry' : '-stock'))
      await field.fill('7')
      await alert.waitFor({ state: 'hidden' })
      assert.equal(await field.getAttribute('aria-invalid'), null)
    }
  }
  try {
    const item = page.locator('.pill__open').filter({ hasText: 'Синтетический' }).last()
    await item.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const top = await page.evaluate(() => scrollY)
    assert(top > 0)
    await press(item)
    await press(button(page, 'Поправить остаток'))
    await quantity('Сколько осталось')
    await press(button(page.locator('.pill__left-edit'), 'Отмена'))
    await press(button(page, 'Изменить'))
    const title = page.getByRole('heading', { name: 'Изменить препарат', exact: true })
    await title.waitFor()
    await visible(title, 'Заголовок после открытия')
    assert.equal(await page.evaluate(() => scrollY), 0)
    if (profile.width === 1280) await active(page.getByRole('combobox', { name: 'Название или поиск препарата' }))
    await shot('edit')
    await open(page, 'Сведения о препарате')
    await quantity('Осталось')
    await warnings(page, 'Сохранить', 'edit')
    if (profile.width === 1280) {
      await page.getByLabel('Примечание', { exact: true }).focus()
      for (const key of ['Shift+Tab', 'Tab']) {
        if (key === 'Tab') await page.locator('.form-actions--top button').first().focus()
        let reachedStock = false
        for (let i = 0; i < 32; i++) {
          await page.keyboard.press(key)
          // У встроенного поля месяца Chromium ставит :focus на внутреннюю
          // кнопку календаря. Для обхода формы нужен внешний activeElement.
          const focused = await page.evaluateHandle(() => document.activeElement)
          if (!await focused.evaluate(e => !!e.closest('form'))) break
          await visible(focused, key + ' ' + i)
          if (await focused.evaluate(e => e.matches('.medicine-remaining input'))) reachedStock = true
          await focused.dispose()
          result.tabs++
        }
        assert(reachedStock, key + ' пропустил поле остатка')
      }
    }
    await page.goBack()
    await page.locator('.app[data-nav="cabinet/card"]').waitFor()
    await page.goBack()
    await page.locator('.cabinet__add').waitFor()
    await frame(page)
    assert(Math.abs(await page.evaluate(() => scrollY) - top) <= 1, 'Потеря позиции списка')
    await section('Курсы')
    await press(page.locator('.pill__open').filter({ hasText: 'Конкор' }).first())
    const meal = page.getByLabel('Через сколько минут после еды', { exact: true })
    assert.equal(await meal.getAttribute('placeholder'), '—')
    assert(await meal.evaluate(el => document.getElementById(el.getAttribute('aria-describedby'))?.innerText.includes('оставить пустым')))
    await meal.fill('1440')
    assert(await meal.evaluate(el => el.clientWidth >= el.scrollWidth - 1))
    const badge = page.locator('label.badge').filter({ hasText: 'Списывать без подтверждения' })
    assert(await badge.evaluate(e => e.getBoundingClientRect().right <= e.parentElement.getBoundingClientRect().right + 1))
    await open(page, 'Курс по этапам')
    const addStage = button(page, 'Добавить этап')
    for (let i = 0; i < 2; i++) {
      if (profile.width === 1280) await addStage.press('Enter')
      else await press(addStage)
      await active(page.locator('[data-stage-dose="' + i + '"]'))
      await visible(page.getByText('Этап ' + (i + 1), { exact: true }), 'Заголовок этапа')
      await shot('stage-' + i)
      await page.keyboard.press(i ? 'Tab' : 'Enter')
      await active(page.locator('[data-stage-days="' + i + '"]'))
      assert(await page.evaluate(() => scrollX === 0 && document.documentElement.scrollWidth <= innerWidth))
    }
    await press(button(page, 'Убрать').last())
    await active(page.locator('[data-stage-dose="0"]'))
    await press(button(page, 'Отмена'))
    await press(page.locator('.cabinet__add'))
    const query = page.getByLabel('Найти препарат в аптечке', { exact: true })
    assert.equal(await query.getAttribute('placeholder'), 'Поиск')
    await press(button(page, 'Добавить новый препарат'))
    const dialog = page.getByRole('dialog', { name: 'Новый препарат для курса' })
    await dialog.getByRole('combobox', { name: 'Название или поиск препарата' }).fill('Синтетический препарат')
    await press(button(dialog, 'Продолжить с этим названием вручную'))
    await warnings(dialog, 'Добавить в аптечку', 'dialog')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await press(page.locator('.sheet__row').filter({ hasText: 'Синтетический' }).first())
    await visible(page.locator('.course-medicine-name'), 'Название выбранного лекарства')
    await shot('chosen')
    assert.deepEqual(errors, [])
    console.log(name, 'ok', result.tabs)
  } catch (error) {
    await shot('failed').catch(() => {})
    result.error = String(error.stack).split('\n').slice(0, 12).join('\n')
    console.error(name, result.error)
  } finally { await context.close() }
}
try {
  let index = 0
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (index < profiles.length) await check(profiles[index++])
  }))
  if (capture) writeFileSync(folder + '/results.json', JSON.stringify(results, null, 2))
  assert.equal(results.filter(r => r.error || r.errors.length).length, 0)
} finally { await browser.close() }
