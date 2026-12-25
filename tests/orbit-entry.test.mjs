import assert from 'node:assert/strict'
import { measurementTime, emptyOrbitInput, orbitKey, orbitFocus, orbitTarget, orbitAmbiguous, orbitStatus } from './build/api.mjs'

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

  const glucose = text => type(emptyOrbitInput('gl'), text)
  for (const raw of ['0,6', '5,6', '5.6', '12', '10,2', '50,0']) {
    const v = glucose(raw)
    assert(valid(v))
    assert.equal(v.mmol, raw.replace('.', ','))
  }
  for (const raw of ['0,5', '5,', '5,,6', '5,67', '50,1', '56', '01', '']) assert(!valid(glucose(raw)), raw)
  assert.equal(orbitKey(glucose('5.67'), 'back').mmol, '5,6')
  console.log('  ok   Явная десятичная часть, одинаковый ввод точки и запятой')

  combinations()
  return 0
}
