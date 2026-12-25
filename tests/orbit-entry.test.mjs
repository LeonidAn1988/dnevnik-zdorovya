import assert from 'node:assert/strict'
import { orbitOriginal, orbitCorrectionKey, orbitCorrectionStatus, measurementTime, emptyOrbitInput, orbitKey, orbitFocus, orbitTarget, orbitAmbiguous, orbitStatus } from './build/api.mjs'

const blank = () => emptyOrbitInput('bp')
const valid = state => orbitStatus(state).valid
const values = state => [state.sys, state.dia, state.bpm]

function type(s, text, choice) {
  for (const key of text) {
    s = orbitKey(s, key)
    if (choice && s.fork) s = orbitKey(s, choice)
  }
  return s
}

// Подсказку даём движку только при явной развилке. Проверяем не просто
// возможность записи, а точное совпадение каждой цифры со строкой прибора.
function combinations() {
  const exhaustive = process.env.ORBIT_ALL_PULSES === '1'
  const pulses = exhaustive ? Array.from({length: 231}, (_, i) => String(i + 20)) : ['20', '99', '100', '250']
  let pairs = 0, rejected = 0, readings = 0
  for (let sys = 40; sys <= 300; sys++) {
    const upper = type(blank(), String(sys))
    assert.equal(orbitTarget(upper), 'dia')
    assert.equal(valid(upper), false)
    for (let dia = 20; dia <= 250; dia++) {
      const pair = type(upper, String(dia), 'third')
      if (dia >= sys) {
        assert(!valid(pair), 'Перепутанные поля ' + sys + '/' + dia)
        rejected++
        continue
      }
      assert.equal(valid(pair), true)
      assert.deepEqual(values(pair), [String(sys), String(dia), ''])
      pairs++
      for (const pulse of pulses) {
        const full = type(pair, pulse, 'first')
        if (!valid(full) || full.sys !== String(sys) || full.dia !== String(dia) || full.bpm !== pulse) {
          assert.fail('Изменились цифры ' + sys + '/' + dia + ' ' + pulse + ' → ' + JSON.stringify(full))
        }
        readings++
      }
    }
  }
  assert.equal(pairs, 37925)
  assert.equal(rejected, 22366)
  assert.equal(readings, pairs * pulses.length)
  console.log('  ok   Все пары без пульса', pairs, 'с пульсом', readings, 'недопустимые пары', rejected)
}

function glucoseEntry() {
  const empty = () => emptyOrbitInput('gl')
  const input = text => type(empty(), text)
  const back = state => orbitKey(state, 'back')
  const expectValue = (state, expected, raw) => {
    assert(valid(state), raw)
    assert.equal(state.mmol, expected, raw)
  }

  // Перебор по длине включает все ведущие нули. Допустимы только 06…99 и 100…500.
  let total = 0, accepted = 0
  for (let length = 1; length <= 4; length++) {
    for (let n = 0; n < 10 ** length; n++) {
      const raw = String(n).padStart(length, '0')
      const state = input(raw)
      const allowed = (length === 2 && n >= 6) || (length === 3 && n >= 100 && n <= 500)
      if (allowed) {
        expectValue(state, Math.floor(n / 10) + ',' + n % 10, raw)
        accepted++
      } else {
        assert(!valid(state), 'Недопустимый ввод сахара ' + raw)
      }
      total++
    }
  }
  assert.equal(total, 11110)
  assert.equal(accepted, 495)
  console.log('  ok   Автозапятая сахара, проверено цифровых строк', total, 'допустимых', accepted)

  for (let n = 6; n <= 500; n++) {
    const digits = String(n).padStart(2, '0')
    const expected = digits.slice(0, -1) + ',' + digits.at(-1)
    for (const separator of [',', '.']) {
      const raw = expected.replace(',', separator)
      const explicit = input(raw)
      expectValue(explicit, expected, raw)
      const unfinished = back(explicit)
      assert.equal(unfinished.mmol, expected.slice(0, -1), raw)
      assert(!valid(unfinished), raw)
      expectValue(orbitKey(unfinished, raw.at(-1)), expected, raw)
      assert(!valid(orbitKey(explicit, '0')), 'Лишняя точность ' + raw + '0')
    }
  }
  console.log('  ok   Все 495 значений с явной точкой и запятой, удаление и повторный ввод десятых')

  for (const raw of ['', '0,5', '5,', '12.', '50,', '50,1', '05,6', '5,,6', '5..6', '5.,6', '5,.6', '5,6.', '5,67', '12.34',
    '-56', '−56', '+56', '1e2', '1Е2', '5/6', '12-3']) {
    assert(!valid(input(raw)), 'Незавершённое или ошибочное число «' + raw + '»')
  }
  const auto = Object.freeze(input('123'))
  const two = back(auto)
  expectValue(two, '1,2', '123 → 12')
  const one = back(two)
  assert(!valid(one))
  assert.deepEqual(back(one), empty())
  expectValue(orbitKey(one, '0'), '1,0', '10')
  expectValue(back(input('5.67')), '5,6', '5.67 → 5.6')
  expectValue(back(input('1234')), '12,3', '1234 → 123')
  // Текстовое поле старого оформления передаёт буквальное число, не клавиши.
  const legacy = mmol => ({ ...empty(), mmol })
  expectValue(back(legacy('123')), '12', '123 в обычной форме после удаления цифры')
  assert.equal(back(legacy('12345')).mmol, '1234')
  expectValue(back(back(legacy('5,678'))), '5,6', 'Исправление избыточной точности')
  expectValue(type(legacy('12'), ',3'), '12,3', 'Продолжение обычного ввода')

  // После замены старый способ расстановки запятой не должен влиять на новый.
  for (const original of [auto, Object.freeze(input('12,3'))]) {
    const editing = orbitFocus(original, 'mmol')
    assert(!valid(editing))
    expectValue(type(editing, '06'), '0,6', 'Замена на 06')
    expectValue(type(editing, '500'), '50,0', 'Замена на 500')
    expectValue(type(editing, '10.2'), '10,2', 'Замена на 10.2')
    assert(!valid(type(editing, '5')))
  }
  for (const state of [auto, input('5,6'), input('5,'), input('056'), input('1234'), input('5,,6')]) {
    const cleared = orbitKey(state, 'clear')
    assert.deepEqual(cleared, empty())
    expectValue(type(cleared, '56'), '5,6', '56 после сброса')
  }
  console.log('  ok   Лишние знаки, возврат через автоматическую запятую, замена числа и сброс')
}

function corrections() {
  const bp = (sys, dia, bpm) => Object.freeze(orbitOriginal({ kind:'bp', sys, dia, bpm }))
  const glucose = mmol => Object.freeze(orbitOriginal({ kind:'glucose', mmol }))
  const change = (initial, keys, state = initial) => [...keys].reduce((s,k) => orbitCorrectionKey(s, initial, k), state)
  const replace = (initial, field, keys) => change(initial, keys, { ...orbitFocus(initial, field), single:true })
  const valid = (initial, state) => orbitCorrectionStatus(state, initial).valid
  const base = bp(128,82,72)
  const pair = change(base, '9863')
  assert.deepEqual(values(pair), ['98','63',''])
  assert(!valid(base, pair), 'Нельзя убрать старый пульс незаметно')
  const omitted = orbitCorrectionKey(pair, base, 'noPulse')
  assert(valid(base, omitted))
  assert(!valid(base, change(base, '7', omitted)))
  assert(!valid(base, change(base, ['7','back'], omitted)))
  const fork = change(base, '220201')
  assert(!valid(base, fork))
  assert.equal(orbitCorrectionKey(fork, base, 'noPulse'), fork)
  for (const [choice, wanted] of [['first', ['220','20','120']], ['third', ['220','201','20']]]) {
    const next = change(base, [choice, '2', '0'], fork)
    assert(valid(base, next))
    assert.deepEqual(values(next), wanted)
  }
  for (const pulse of [null, 20, 72, 100, 250]) {
    const old = bp(260, 100, pulse)
    for (let n = 20; n <= 250; n++) {
      const next = replace(old,'dia',String(n))
      assert(valid(old, next))
      assert.deepEqual(values(next), ['260',String(n),String(pulse ?? '')])
    }
    assert(!valid(old, replace(old, 'dia', '701')), 'Лишняя цифра попала в пульс')
    assert(!valid(old, replace(old, 'sys', '98')))
    assert(!valid(old, replace(old, 'bpm', '7')))
    assert.deepEqual(values(replace(old,'bpm','250')), ['260','100','250'])
  }
  const old = bp(96, 62, 18)
  assert(valid(old, replace(old,'sys','98')), 'Чужое поле старой записи прибора изменилось')
  assert(!valid(old, replace(old,'bpm','19')))
  for (let n = 6; n <= 500; n++) {
    const text = String(n).padStart(2, '0')
    const before = glucose(n/10)
    const display = text.slice(0,-1)+','+text.slice(-1)
    assert.equal(before.mmol, display)
    assert.equal(before.glucoseKeys, text)
    const after = change(glucose(5.6), text)
    assert.equal(after.mmol, display)
    assert(valid(before,after))
  }
  assert.equal(change(glucose(12), ['back']).mmol, '1,2')
  const precise = glucose(5.678)
  assert.equal(precise.mmol, '5,678')
  assert(valid(precise, precise))
  assert.equal(change(precise, '56').mmol, '5,6')
  for (const bad of ['5','00','05','501','12,','3.14','1e2','-56','1,,2']) {
    assert(!valid(precise, change(precise, bad)), bad)
  }
  console.log('  ok   Правка «Подряд» · 495 показаний сахара, 1155 замен нижнего, старые показания и защита пульса')
}

export function run() {
  const now = new Date(2026, 9, 15, 13, 30, 45).getTime()
  assert.equal(measurementTime('2026-10-15T13:30', now), now - 45000)
  for (const raw of ['', '2026-02-30T13:30', '2026-10-15T13:31']) assert.equal(measurementTime(raw, now), null)
  if (process.env.TZ === 'Europe/Berlin') assert.equal(measurementTime('2026-03-29T02:25', now), null)
  console.log('  ok   Неверная дата, пропущенный час и замер в будущем')
  for (const [raw, sys, dia, bpm] of [
    ['9863', '98', '63', ''], ['9863102', '98', '63', '102'],
    ['1288272', '128', '82', '72'], ['165104', '165', '104', ''],
    ['165104102', '165', '104', '102'], ['22020072', '220', '200', '72'],
    ['300250250', '300', '250', '250'], ['4020', '40', '20', ''],
  ]) {
    const s = type(blank(), raw)
    assert.deepEqual(values(s), [sys, dia, bpm])
    assert(valid(s))
  }
  for (const raw of ['98104', '98104102', '9898', '128128', '128821', '1288219', '12882251', '12882729', '30182', '0']) {
    assert(!valid(type(blank(), raw)), raw)
  }
  console.log('  ok   Две и три цифры, отсутствие пульса, недописанный пульс и неверная пара')

  const low = Object.freeze(type(blank(), '22020'))
  assert(orbitAmbiguous(low))
  assert(valid(low))
  const fork = Object.freeze(orbitKey(low, '1'))
  assert(!valid(fork))
  assert.equal(fork.fork, '1')
  assert.deepEqual(orbitKey(fork, 'back'), low)
  assert.equal(orbitFocus(fork, 'bpm'), fork)
  for (const choice of ['first', 'third']) {
    const resolved = type(orbitKey(fork, choice), '20')
    assert(valid(resolved))
    assert.deepEqual(values(resolved), choice === 'first' ? ['220', '20', '120'] : ['220', '201', '20'])
  }
  assert.deepEqual(values(type(orbitKey(low, 'next'), '120')), ['220', '20', '120'])
  assert(!valid(type(orbitKey(type(blank(), '12810'), 'next'), '285')))
  console.log('  ok   Развилка 22020120, явная граница и отмена выбора')

  const original = Object.freeze(type(blank(), '1288272'))
  const editing = orbitFocus(original, 'sys')
  assert(!valid(editing))
  const changed = type(editing, '98')
  assert(valid(changed))
  assert.deepEqual(values(changed), ['98', '82', '72'])
  assert(!valid(type(orbitFocus(changed, 'dia'), '104')))
  const noPulse = orbitKey(orbitKey(original, 'back'), 'back')
  assert(valid(noPulse))
  assert.deepEqual(values(noPulse), ['128', '82', ''])
  assert.deepEqual(values(orbitKey(noPulse, 'back')), ['128', '8', ''])
  assert.deepEqual(orbitKey(original, 'clear'), blank())
  const overflow = type(blank(), '128821209')
  assert(overflow.reject)
  assert(!valid(overflow))
  assert(valid(orbitKey(overflow, 'back')))
  assert.deepEqual(values(type(orbitFocus(overflow, 'bpm'), '71')), ['128', '82', '71'])
  console.log('  ok   Замена одного поля, возврат через границу и защита от лишней цифры')

  glucoseEntry()
  corrections()
  combinations()
  return 0
}
