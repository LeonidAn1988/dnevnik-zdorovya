// Проверяются те же правила и геометрия, которыми пользуется экран, без React и браузера.
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './src/orbit/model'
    export * from './src/orbit/day-ring'
    export * from './src/orbit/fan'
    export { openingMinute, newVisit } from './src/orbit/opening'
    export { skyAt, lightAt } from './src/orbit/Landscape'
  `,
  },
  bundle: true,
  format: 'esm',
  write: false,
  logLevel: 'error',
})
const { today, point, pack, markerRadius, neighbours, choices, fanLayout, openingMinute, newVisit, skyAt, lightAt } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
)

const at = (hours, minutes = 0, seconds = 0) => new Date(2026, 7, 15, hours, minutes, seconds).getTime()
// Анимация охватывает только уже прошедшее время. Проверяем каждую
// минуту суток, в том числе за минуту до и сразу после полуночи.
assert.equal(openingMinute(0, 0), null)
for (let to = 1; to < 1440; to++) {
  assert.equal(openingMinute(to, 0), 0)
  assert.equal(openingMinute(to, 200), 0)
  let last = 0
  for (let ms = 220; ms < 4500; ms += 16) {
    const current = openingMinute(to, ms)
    if (current === null) break
    assert(current >= last && current <= to)
    last = current
  }
  assert(to - last < 4)
  assert.equal(openingMinute(to, 4500), null)
}
assert.equal(newVisit(at(7), at(7,14,59)), false)
assert.equal(newVisit(at(7), at(7,15)), true)
assert.equal(newVisit(at(23,59), at(24)), true)
const light = hour => lightAt(hour, skyAt(hour, true).night)
for (let m = 0; m <= 300; m++) {
  const hour = m / 60
  const sky = skyAt(hour, true)
  assert.equal(sky.hour, hour)
  assert.equal(sky.night, 1)
  assert.equal(light(hour).sun, 0)
  if (m) assert(light(hour).moonX < light((m - 1) / 60).moonX)
}
assert.equal(light(12).sun, 1)
assert.equal(light(21).sun, 0)
assert.deepEqual(skyAt(24,true).style, skyAt(0,true).style)
for (const key of ['moonX', 'moonY', 'reflection']) assert.equal(light(24)[key], light(0)[key])
console.log('✓ Орбита. Старт во все 1440 минут суток, фон, ночное небо и траектория через полночь.')
const base = {
  person: 'p1',
  now: at(12, 1),
  medicines: [],
  readings: [],
  glucoseTimers: [],
  mealTimers: [],
  sections: { bp: true, glucose: true, intake: true, cabinet: true, overview: true },
}
const dose = (regimenId, extra = {}) => ({
  regimenId,
  boxId: 'box-' + regimenId,
  person: 'p1',
  name: 'Одинаковое название',
  dose: '5 мг',
  times: ['08:00', '08:00'],
  perTime: 1,
  taken: [],
  ...extra,
})
const bp = (id, ts, person = 'p1') => ({ kind: 'bp', id, ts, person, sys: 121, dia: 78 })
const sugar = (id, ts, person = 'p1') => ({ kind: 'glucose', id, ts, person, context: 'after-meal', mmol: 5.7 })
const timer = (id, dueAt, person = 'p1') => ({ id, dueAt, person })
const schedule = {
  ...base,
  plan: { times: ['08:00', '08:00', '20:00'], days: null, from: at(0) },
  medicines: [
    dose('r1', { taken: [at(8, 3)] }),
    dose('r2', { dose: '10 мг' }),
    dose('r3', { person: 'p2' }),
    dose('r4', { autoDeduct: true, name: 'Авто' }),
    dose('r5', { endsAt: at(-24) }),
    dose('r6', { since: at(24) }),
  ],
  glucoseTimers: [
    timer('g1', at(8, 0, 45)),
    timer('other', at(8), 'p2'),
    { ...timer('off', at(11)), cancelledAt: at(9) },
  ],
  readings: [
    bp('p', at(8, 21)),
    bp('future', at(20)),
    bp('other', at(8), 'p2'),
    bp('yesterday', at(-2)),
    sugar('g', at(8, 0, 4)),
    sugar('other-g', at(8), 'p2'),
  ],
  mealTimers: [timer('now', at(12, 5)), timer('old', at(9)), timer('family', at(12), 'p2')],
}
const model = today(schedule)
assert.equal(model.total, 5)
assert.equal(model.done, 3)
assert.deepEqual(model.automatic, ['Авто'])
assert.deepEqual(
  model.timers.map((t) => t.id),
  ['now']
)
assert.deepEqual(
  model.records.map((t) => t.id),
  ['p', 'g']
)
assert.deepEqual(
  model.groups.map((g) => g.time),
  ['08:00', '20:00']
)
const morning = model.groups[0].items
assert.deepEqual(
  morning.map((t) => [t.kind, t.done]),
  [
    ['pill', true],
    ['pill', false],
    ['bp', true],
    ['glucose', true],
  ]
)
assert.ok(morning[0].doseLabel.includes('5 мг') && morning[1].doseLabel.includes('10 мг'))
assert.equal(morning[0].planned, at(8))
assert.equal(morning[0].takenAt, at(8, 3), 'Для отмены нужен ключ фактической отметки')
assert.equal(schedule.medicines[0].taken.length, 1)
assert.ok(!model.groups[1].done, 'Замер из будущего не закрывает вечернее окно')
assert.deepEqual(
  choices(model.groups, [0, 1]).map((item) => item.id),
  morning.map((item) => item.id)
)

for (let mask = 0; mask < 8; mask++) {
  const bp = !!(mask & 1),
    glucose = !!(mask & 2),
    intake = !!(mask & 4)
  const day = today({ ...schedule, sections: { ...base.sections, bp, glucose, intake } })
  assert.equal(day.total, 2 * bp + glucose + 2 * intake)
  assert.equal(day.done, Number(bp) + glucose + intake)
  assert.equal(day.records.length, Number(bp) + glucose)
  assert.equal(day.timers.length, Number(intake))
  assert.equal(day.automatic.length, Number(intake))
}
const afterMeal = {
  ...base,
  glucoseTimers: [timer('one', at(9)), timer('two', at(10))],
  readings: [sugar('a', at(10)), sugar('b', at(11)), { ...sugar('fast', at(9)), context: 'fasting' }],
}
const exact = together('a')
assert.equal(exact.done, 1, 'Точный замер уже закреплён за другим временем')
assert.equal(exact.groups[0].items[0].candidate.id, 'b')
assert.equal(together('b').done, 2)
assert.equal(together('wrong').done, 1)
function together(id) {
  const [first, second] = afterMeal.glucoseTimers
  return today({ ...afterMeal, glucoseTimers: [{ ...first, linkedReadingId: id }, second] })
}
assert.equal(together('b').groups[0].items[0].linked, true)
assert.equal(together('fast').done, 1, 'Связь с замером другого контекста не засчитывается')
const duplicates = today({
  ...base,
  medicines: [dose('b', { name: '  ПРИМЕР  ' }), dose('a', { name: 'Пример', maker: 'Аптека' })],
}).groups[0].items
assert.ok(duplicates.every((t) => t.similar && t.detail.includes('Проверьте курс')))
assert.ok(duplicates[0].doseLabel.endsWith('курс 2 из 2'))
assert.ok(duplicates[1].doseLabel.endsWith('курс 1 из 2'))
assert.ok(duplicates[1].detail.includes('Аптека'))
const timed = today({
  ...base,
  medicines: [dose('before', { meal: 'before', mealMinutes: 30, autoDeduct: true })],
})
assert.equal(timed.total, 1)
assert.equal(timed.done, 0)
assert.equal(today({ ...base, medicines: [dose('midnight', { times: ['23:59'] })], now: at(24) }).day, at(24))

for (const [hour, x, y] of [
  [6, 36, 180],
  [12, 180, 36],
  [18, 324, 180],
  [0, 180, 324],
]) {
  const pt = point(hour * 15, markerRadius)
  assert.equal(Math.round(pt.x), x)
  assert.equal(Math.round(pt.y), y)
}
for (const size of [242, 264, 320, 390, 540]) {
  for (const angles of [[0, 0.25, 1, 1.25, 1.5, 359.75], Array.from({ length: 96 }, (_, n) => n * 3.75)]) {
    const nodes = pack(angles, size)
    assert.deepEqual(
      nodes.flatMap((n) => n.ids).sort((a, b) => a - b),
      angles.map((_, n) => n)
    )
    const pos = nodes.map((n) => point(n.angle, markerRadius))
    for (const [i, p] of pos.entries())
      for (const other of pos.slice(i + 1)) {
        assert.ok((Math.hypot(p.x - other.x, p.y - other.y) * size) / 360 >= 51.99, 'Метки слипаются')
      }
  }
}
const spots = [
  { x: 0, y: 0 },
  { x: 55, y: 0 },
  { x: 110, y: 0 },
]
assert.deepEqual(neighbours(spots, 360, 'touch'), [[1], [0, 2], [1]])
assert.deepEqual(neighbours(spots, 360, 'mouse'), [[], [], []])
assert.deepEqual(neighbours(spots, 450, 'touch'), [[], [], []])
const dial = { left: 0, top: 60, width: 320, height: 320 }
const trigger = { left: 136, top: 68, width: 48, height: 48 }
const fan = fanLayout(dial, trigger, 320, 640, 4)
assert.ok(fan && fan.positions.every((p) => Math.min(p.x, 320 - p.x, p.y, 640 - p.y) >= fan.diameter / 2))
assert.equal(fanLayout(dial, trigger, 220, 320, 4), null, 'На узком экране доступен список вместо пересечений')
console.log('✓ Орбита. Владельцы, 8 сочетаний разделов, дозы, история, таймеры, геометрия, веер.')
