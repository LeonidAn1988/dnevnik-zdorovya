/**
 * Isolated, offline regression for the real picker, header, course form and
 * confirmation. Run from the repository root with node tests/person-labels-ui.mjs.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const people = [
  { id: 'one', name: 'Анна Орлова' },
  { id: 'two', name: 'Анна Петрова' },
  { id: 'three', name: 'Алексей Иванов' },
  { id: 'four', name: 'Алексей Иванов' },
  { id: 'five', name: 'Анна', deviceUser: 1 },
  { id: 'six', name: 'Анна', deviceUser: 2 },
]
const labels = ['Анна Орлова', 'Анна Петрова', 'Алексей Иванов (профиль 3)',
  'Алексей Иванов (профиль 4)', 'Анна (кнопка 1)', 'Анна (кнопка 2)']

const css = ['app', 'modern', 'styles/appearance-colors', 'styles/appearance']
  .map(file => readFileSync('src/' + file + '.css', 'utf8')).join('\n')
  .replaceAll(/url\(['"]?\/fonts\/([\w.-]+\.ttf)['"]?\)/g,
    (_, file) => 'url(data:font/ttf;base64,' + readFileSync('public/fonts/' + file, 'base64') + ')')
const harness = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PersonSwitch, CabinetPersonFilter, People, PersonScreen } from './src/ui/People'
import { ConceptHeader } from './src/ui/ConceptHeader'
import { RegimenForm } from './src/ui/RegimenForm'
const family = ${JSON.stringify(people)}
const box = { id:'box', name:'Пример', stockUnit:'piece', doseUnit:'piece', left:10, leftAt:Date.now() }
window.picks = []
window.filters = []
window.saved = []
function Test() {
  const [people, setPeople] = useState(family)
  const [activePerson, change] = useState(family[0].id)
  const [filter, select] = useState(null)
  const [screen, show] = useState('overview')
  const [review, setReview] = useState(false)
  const [selected, setSelected] = useState(null)
  const style = document.documentElement.dataset.interface
  window.show = show
  window.onlyFirst = () => setPeople(family.slice(0, 1))
  const settings = {people, activePerson, intakeTimes:{morning:'08:00',day:'13:00',evening:'19:00',night:'21:00'}}
  const details = {settings, measurements:[], regimens:[], labs:[], onChange:patch=>setPeople(patch.people), onBack:()=>setSelected(null)}
  if (screen === 'people') return <main className="app app--concept">
    {selected
      ? <PersonScreen {...details} person={people.find(p=>p.id===selected)} familyOutdated={0}/>
      : <People {...details} onOpenPerson={setSelected}/>}
  </main>
  const picker = screen === 'overview'
    ? <PersonSwitch compact settings={{people, activePerson}} onChange={patch => {
        window.picks.push(patch.activePerson)
        change(patch.activePerson)
      }}/>
    : <CabinetPersonFilter compact people={people} selected={filter} onPick={id => {
        window.filters.push(id)
        select(id)
      }}/>
  return <main className="app app--concept" data-style={style} data-screen={screen}>
    {screen === 'course'
      ? <div className="card">
          <RegimenForm medicines={[box]} medicineId={box.id} people={people} activePerson={activePerson}
            intakeSlots={[]} guided reviewing={review} onReview={() => setReview(true)}
            onEditReview={() => setReview(false)} onSave={async next => window.saved.push(next.person)}
            onOwnerChange={id => window.owner=id} onCancel={()=>{}} onAddMedicine={()=>{}}/>
        </div>
      : <ConceptHeader style={style} title={screen === 'overview' ? 'Сегодня' : 'Аптечка'}
          route={screen} person={picker} nested={false} onSettings={()=>{}}/>}
  </main>
}
createRoot(document.querySelector('#root')).render(<Test/>)`
const script = (await build({
  stdin: { contents: harness, resolveDir: process.cwd(), loader: 'tsx' },
  jsx: 'automatic', bundle: true, format: 'iife', write: false, loader: {'.webp':'dataurl'},
})).outputFiles[0].text
const button = (root, name) => root.getByRole('button', { name, exact: true })
async function checkFit(page) {
  const clipped = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.sheet__name,.filterbtn__value,[role=group] button,.course-review dd')]
    return nodes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.textContent.trim())
  })
  assert.deepEqual(clipped, [], 'Distinctive parts of the label must fit')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}
async function checkOptions(page, container, titles, selected) {
  for (const title of titles) {
    const choice = button(container, title)
    // Select by accessible name. The visible label must carry the same clue.
    assert.equal(await choice.count(), 1, title)
    assert.equal((await choice.innerText()).replace('✓','').trim(), title)
    assert.equal(await choice.getAttribute('aria-pressed'), String(title === selected))
    const rect = await choice.boundingBox()
    assert.ok(rect.height >= 48 && rect.width >= 48, title + ' ' + JSON.stringify(rect))
  }
  await checkFit(page)
}
async function pick(page, label, old, next, options) {
  const trigger = button(page, label + ': ' + old)
  await trigger.tap()
  const modal = page.getByRole('dialog', { name: label })
  await modal.waitFor()
  await modal.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  await checkOptions(page, modal, options, old)
  await button(modal, next).tap()
  await modal.waitFor({state:'hidden'})
  const selected = button(page, label + ': ' + next)
  await selected.waitFor()
  assert.equal((await selected.innerText()).trim(), next)
  await checkFit(page)
}

async function run(browser, style, width, scale) {
  const page = await browser.newPage({ viewport: {width, height:780}, hasTouch:true, isMobile:true,
    offline:true, serviceWorkers:'block', locale:'ru-RU', timezoneId:'Europe/Moscow' })
  const errors = []
  page.setDefaultTimeout(4000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.route('**/*', route => { errors.push(route.request().resourceType()); return route.abort() })
  try {
    await page.setContent(`<!doctype html><html lang="ru" data-interface="${style}" data-theme="light" data-text="${scale}">
      <meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><div id="root"></div></html>`)
    await page.addScriptTag({content:script})
    await page.locator('header').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await pick(page, 'Чей дневник', labels[0], labels[3], labels)
    await pick(page, 'Чей дневник', labels[3], labels[5], labels)
    await pick(page, 'Чей дневник', labels[5], labels[0], labels)
    const trigger = button(page, 'Чей дневник: ' + labels[0])
    await trigger.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({state:'hidden'})
    assert.ok(await trigger.evaluate(el => document.activeElement === el))

    await page.evaluate(() => window.show('cabinet'))
    await pick(page, 'Чьи лекарства', 'Все', labels[2], ['Все', ...labels])
    await pick(page, 'Чьи лекарства', labels[2], 'Все', ['Все', ...labels])
    assert.deepEqual(await page.evaluate(() => window.filters), ['three', null])
    assert.deepEqual(await page.evaluate(() => window.picks), ['four', 'six', 'one'])

    await page.evaluate(() => window.show('people'))
    const list = page.locator('.pills .pill__name')
    await list.first().waitFor()
    assert.deepEqual(await list.allInnerTexts(), labels)
    await page.locator('.pills').getByRole('button', {name:/Алексей Иванов \(профиль 4\)/}).tap()
    await page.getByRole('heading', {name:labels[3]}).waitFor()
    const field = page.getByPlaceholder('как называть в дневнике')
    assert.equal(await field.inputValue(), 'Алексей Иванов', 'Display suffix does not enter the stored name')
    await field.fill('Алексей Иванов, брат')
    await page.getByRole('heading', {name:'Алексей Иванов, брат'}).waitFor()
    await field.fill('Алексей Иванов')
    await page.getByRole('heading', {name:labels[3]}).waitFor()

    await page.evaluate(() => window.show('course'))
    const owners = page.getByRole('group', {name:'Кто принимает'})
    await owners.waitFor()
    await checkOptions(page, owners, labels, labels[0])
    await button(owners, labels[3]).tap()
    await checkOptions(page, owners, labels, labels[3])
    assert.equal(await page.evaluate(() => window.owner), 'four')
    await button(page, 'По потребности').tap()
    const review = button(page, 'Проверить назначение')
    const save = button(page, 'Сохранить приём')
    const displayed = page.locator('.course-review__facts dd').first()
    await review.tap()
    assert.equal(await displayed.innerText(), labels[3])
    await checkFit(page)
    assert.deepEqual(await page.evaluate(() => window.saved), [])
    await save.tap()
    assert.deepEqual(await page.evaluate(() => window.saved), ['four'])

    // Simulate an exchange that removes the selected person during review.
    await button(page, 'Изменить назначение').tap()
    await button(owners, labels[2]).tap()
    await button(page, 'По потребности').tap()
    await review.tap()
    assert.equal(await displayed.innerText(), labels[2])
    await page.evaluate(() => window.onlyFirst())
    await page.getByRole('alert').filter({hasText:'Выбранного человека больше нет'}).waitFor()
    assert.ok(await save.isDisabled())
    assert.equal(await displayed.innerText(), 'Профиль недоступен')
    await page.locator('.course-review').evaluate(form => form.requestSubmit())
    assert.deepEqual(await page.evaluate(() => window.saved), ['four'])
    await button(page, 'Изменить назначение').tap()
    assert.ok(await review.isDisabled())
    await button(owners, labels[0]).tap()
    await review.tap()
    assert.equal(await displayed.innerText(), labels[0])
    await save.tap()
    assert.deepEqual(await page.evaluate(() => window.saved), ['four', 'one'])
    assert.deepEqual(errors, [])
    console.log('ok', style, width, scale)
  } finally { await page.context().close() }
}

const browser = await chromium.launch()
try {
  for (const style of ['journal', 'rhythm', 'clear']) {
    await run(browser, style, 360, 'normal')
    await run(browser, style, 320, 'xlarge')
  }
} finally { await browser.close() }
