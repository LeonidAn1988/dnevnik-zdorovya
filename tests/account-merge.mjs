import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const output = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: [
      "export {mergeAccount} from './src/account/merge'",
      "export {markTakenAt,undoTaken,setLeft} from './src/logic/medicines'",
      "export {dosings} from './src/logic/regimen'",
      "export {splitSchedule} from './src/logic/courseEdit'",
    ].join('\n'),
  },
  platform: 'node',
  bundle: true,
  write: false,
  format: 'esm',
})
const api = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64')
)
const day = new Date(2026, 9, 15).getTime(),
  hour = 3600000,
  morning = day + 8 * hour,
  evening = day + 20 * hour
const person = 'person-A',
  owner = { id: person, name: 'Тест' },
  other = { id: 'person-B', name: 'Тест' }
const box = { id: 'box', name: 'Препарат', dose: '2', left: 10, expires: null, stockUpdatedAt: day, leftAt: day }
const course = {
  id: 'rx',
  person,
  medicineId: box.id,
  since: day,
  times: ['08:00', '20:00'],
  perTime: 1,
  scheduleUpdatedAt: day,
}
const reading = {
  id: 'r',
  kind: 'bp',
  person,
  ts: morning,
  user: 0,
  sys: 110,
  dia: 70,
  bpm: 60,
  ihb: false,
  mov: false,
  source: 'manual',
}
const lab = { id: 'lab', name: 'Тест', owner: person, results: [{ id: 'initial', day, values: [2] }] }
const photo = { id: 'photo', labId: lab.id, day, bytes: 3, width: 10, height: 20, mime: 'image/jpeg', data: 'YWJj' }
const blank = {
  schema: 1,
  people: [owner],
  deletedProfiles: [],
  settings: {},
  measurements: [],
  medicines: [],
  regimens: [],
  labs: [],
  photos: [],
  tombstones: [],
  cgmSamples: [],
  cgmSessions: [],
}
const base = {
  ...blank,
  measurements: [reading],
  medicines: [box],
  regimens: [course],
  labs: [lab],
  photos: [photo],
}

const json = (value) => JSON.parse(JSON.stringify(value))
function join(old, a, b) {
  const snapshot = structuredClone([old, a, b])
  const result = api.mergeAccount(old, a, b)
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual([old, a, b], snapshot)
  const inverse = api.mergeAccount(old, b, a)
  assert.deepEqual(json(result), json(inverse))
  const next = api.mergeAccount(result.data, json(result.data), result.data)
  assert.deepEqual(json(next), json(result))
  return result.data
}
function pick(old, a, b, choice = 'remote') {
  const result = api.mergeAccount(old, a, b)
  assert.equal(result.conflicts.length, 1, JSON.stringify(result.conflicts))
  const resolved = api.mergeAccount(old, a, b, { [result.conflicts[0].key]: choice })
  assert.deepEqual(resolved.conflicts, [])
  return resolved.data
}
function mark(data, stamp, now) {
  const { box, regimen } = api.markTakenAt(
    data.medicines[0],
    data.regimens[0],
    api.dosings(data.medicines, data.regimens),
    stamp,
    now
  )
  return { ...data, medicines: [box], regimens: [regimen] }
}

test('повтор одного приёма на двух устройствах, отмена и повторная отметка', () => {
  const a = mark(base, morning, morning + 1),
    b = mark(base, morning, morning + 3000)
  const data = join(base, a, b)
  assert.equal(data.medicines[0].left, 9)
  assert.deepEqual(data.regimens[0].taken, [morning])
  const undo = { ...data, regimens: [api.undoTaken(data.regimens[0], morning, morning + 4000)] }
  const renamed = { ...data, medicines: [{ ...data.medicines[0], name: 'Новое' }] }
  const both = join(data, undo, renamed)
  assert.deepEqual(both.regimens[0].untaken, [morning])
  assert.equal(both.medicines[0].name, 'Новое')
  assert.equal(mark(both, morning, morning + 5000).medicines[0].left, 9)
})
test('два независимых досрочных приёма, партии и одновременная правка заметки', () => {
  const tomorrow = day + 24 * hour
  const stock = {
    ...box,
    expires: tomorrow,
    stockLots: [
      { quantity: 1, expires: tomorrow },
      { quantity: 9, expires: null },
    ],
  }
  const source = { ...base, medicines: [stock] }
  const a = mark(source, morning, day + hour),
    b = mark(source, evening, day + hour)
  b.medicines[0] = { ...b.medicines[0], note: 'Правка' }
  const data = join(source, a, b)
  assert.equal(data.medicines[0].left, 8)
  assert.equal(data.medicines[0].expires, null)
  assert.equal(data.medicines[0].note, 'Правка')
  assert.deepEqual(data.regimens[0].taken, [morning, evening])
  assert.equal(Object.keys(data.medicines[0].manualDeductions).length, 2)
})
test('вечерняя проекция уже включает утреннюю дозу', () => {
  const data = join(base, mark(base, morning, morning + 1), mark(base, evening, evening + 1))
  assert.equal(data.medicines[0].left, 8)
  assert.deepEqual(data.regimens[0].taken, [morning, evening])
})
test('остановка сохраняет независимую отметку и архив', () => {
  const a = mark(base, morning, morning + 100)
  const b = {
    ...base,
    regimens: [
      { ...course, stoppedAt: morning + 200, history: { '2026-09': { planned: 9, taken: 7 } }, foldedUntil: day },
    ],
  }
  const result = join(base, a, b).regimens[0]
  assert.equal(result.stoppedAt, morning + 200)
  assert.deepEqual(result.taken, [morning])
  assert.equal(result.history['2026-09'].taken, 7)
})
test('две пересчитанные упаковки требуют решения, другая правка сохраняется', () => {
  const a = { ...base, medicines: [{ ...api.setLeft(box, 6, morning), note: 'Пометка' }] }
  const b = { ...base, medicines: [api.setLeft(box, 4, evening)] }
  assert.equal(pick(base, a, b, 'local').medicines[0].left, 6)
  const result = pick(base, a, b)
  assert.equal(result.medicines[0].left, 4)
  assert.equal(result.medicines[0].note, 'Пометка')
})
test('конкурирующие изменения схемы не создают две новые активные записи', () => {
  function split(now, value, id) {
    const next = { ...course, planFrom: day + 24 * hour, perTime: value, scheduleUpdatedAt: now }
    const { previous, continuation } = api.splitSchedule(course, next, now)
    return { ...base, regimens: [previous, { ...continuation, id }] }
  }
  const a = split(morning, 2, 'next-a'),
    b = split(evening, 3, 'next-b')
  const result = pick(base, a, b)
  assert.equal(result.regimens.length, 2)
  assert.equal(result.regimens.find((x) => x.stoppedAt === undefined).perTime, 3)
  assert.equal(result.tombstones[0].id, 'next-a')
})
test('измерения сохраняют независимые заметки без смешивания пар давления', () => {
  const a = { ...base, measurements: [{ ...reading, note: 'Пометка' }] }
  const b = { ...base, measurements: [{ ...reading, sys: 116 }] }
  const data = join(base, a, b)
  assert.equal(data.measurements[0].note, 'Пометка')
  assert.equal(data.measurements[0].sys, 116)
  const changed = { ...a, measurements: [{ ...reading, dia: 80 }] }
  assert.equal(pick(base, changed, b).measurements[0].dia, reading.dia)
})
test('локальная очистка не удаляет облако, явные удаления не воскресают', () => {
  assert.deepEqual(join(base, { ...base, measurements: [] }, base).measurements, [reading])
  const removed = {
    ...blank,
    tombstones: [reading, box, course, lab].map((item, i) => ({
      id: item.id,
      kind: ['measurement', 'medicine', 'regimen', 'lab'][i],
      at: evening,
    })),
  }
  const result = join(base, removed, base)
  for (const key of ['measurements', 'medicines', 'regimens', 'labs', 'photos']) assert.equal(result[key].length, 0)
  assert.equal(result.tombstones.length, 4)
})
test('удаление результата и снимка сохраняется при независимом добавлении', () => {
  const result = { id: 'new', day: evening, values: [42] },
    image = { ...photo, id: 'new-image' }
  const a = { ...base, labs: [{ ...lab, results: [] }], photos: [] }
  const b = { ...base, labs: [{ ...lab, results: [...lab.results, result] }], photos: [photo, image] }
  const data = join(base, a, b)
  assert.deepEqual(data.labs[0].results, [result])
  assert.deepEqual(data.photos, [image])
})
test('смена единицы и параллельная сдача на старом устройстве сохраняют подписи каждого числа', () => {
  const oldLab = { ...lab, unit: 'ед. А' }
  const original = { ...base, labs: [oldLab] }
  const a = { ...base, labs: [{ ...lab, unit: 'ед. Б', results: [
    { ...lab.results[0], unit: 'ед. А' }, { id: 'new', day: evening, values: [9], unit: 'ед. Б' },
  ] }] }
  const b = { ...base, labs: [{ ...oldLab, results: [...lab.results, { id: 'parallel', day: day - 1, values: [4] }] }] }
  const data = join(original, a, b)
  assert.equal(data.labs[0].unit, 'ед. Б')
  assert.deepEqual(data.labs[0].results.map(row => row.unit), ['ед. Б', 'ед. А', 'ед. А'])
})
test('клиент без единиц строк не стирает подпись известной сдачи', () => {
  const marked = { ...base, labs: [{ ...lab, unit: 'новая', results: [
    { ...lab.results[0], unit: 'исходная' },
  ] }] }
  const stale = { ...base, labs: [{ ...lab, unit: 'новая', updatedAt: day + 100 }] }
  const data = join(marked, marked, stale)
  assert.equal(data.labs[0].results[0].unit, 'исходная')
})
test('два тёзки и разные цели не склеиваются при первом соединении', () => {
  const a = { ...blank, settings: { targetSys: 125, targetDia: 80 } }
  const b = { ...blank, people: [other], settings: { targetSys: 130, targetDia: 85 } }
  const result = pick(null, a, b)
  assert.deepEqual(
    result.people.map((p) => p.targets.sys),
    [125, 130]
  )
  assert.equal(result.settings.targetSys, 130)
})
test('перенос запоздавших записей при слиянии профилей, блокировка при удалении владельца', () => {
  const source = { ...blank, people: [owner, other] }
  const a = { ...blank, people: [other], settings: { mergedPeople: { [person]: other.id } } }
  const b = { ...base, people: source.people }
  const data = join(source, a, b)
  assert.equal(data.people.length, 1)
  assert.equal(data.measurements[0].person, other.id)
  assert.equal(data.labs[0].owner, other.id)
  assert.equal(data.regimens[0].person, other.id)
  assert.throws(
    () => api.mergeAccount(source, { ...a, settings: {}, deletedProfiles: [person] }, b),
    /удалённого человека/
  )
})
test('отмена таймера, прочтение и независимые настройки', () => {
  const timer = { id: 't', person, startedAt: day, dueAt: morning }
  const entry = { id: 'n', person, title: 'Тест', body: 'Текст', at: morning, kind: 'glucose' }
  const source = { ...blank, settings: { glucoseTimers: [timer], notificationHistory: [entry] } }
  const a = {
    ...source,
    settings: { ...source.settings, glucoseTimers: [{ ...timer, cancelledAt: evening }], pharmacies: ['x'] },
  }
  const b = {
    ...source,
    settings: { ...source.settings, notificationHistory: [{ ...entry, readAt: evening }], pharmacies: ['y'] },
  }
  const result = join(source, a, b).settings
  assert.deepEqual(result.pharmacies, ['x', 'y'])
  assert.equal(result.glucoseTimers[0].cancelledAt, evening)
  assert.equal(result.notificationHistory[0].readAt, evening)
})
const session = { sensor: 'TEST', person, unit: 'mmol/L', source: 'juggluco-tsv', format: 1 }
const sample = {
  ...session,
  minute: 1,
  value: 5,
  measuredAt: morning,
  importedAt: evening,
  offsetMinutes: 0,
  rate: null,
  trend: 'FLAT',
}
const archive = { ...blank, cgmSessions: [{ ...session, reference: '1111111111111111' }], cgmSamples: [sample] }
test('независимые импорты датчика не плодят дубли, удаление архива и конфликт значений', () => {
  const extra = { ...sample, minute: 2, measuredAt: morning + 60000 }
  const b = {
    ...archive,
    cgmSessions: [{ ...session, reference: '2222222222222222' }],
    cgmSamples: [sample, extra],
  }
  assert.equal(join(blank, archive, b).cgmSamples.length, 2)
  assert.equal(join(archive, blank, archive).cgmSamples.length, 0)
  assert.equal(pick(archive, blank, b).cgmSamples.length, 2)
  const changed = { ...archive, cgmSamples: [{ ...sample, value: 7 }] }
  assert.equal(pick(blank, archive, changed).cgmSamples[0].value, 7)
})
test('разных людей с одним номером датчика нельзя смешивать', () => {
  const b = {
    ...blank,
    people: [other],
    cgmSessions: [{ ...archive.cgmSessions[0], person: other.id }],
    cgmSamples: [{ ...sample, person: other.id }],
  }
  assert.throws(() => api.mergeAccount(blank, archive, b), /владельцы/)
})
test('одинаковое время остановки не скрывает разные продолжения курса', () => {
  const split = (id) => {
    const next = { ...course, planFrom: day + 24 * hour, scheduleUpdatedAt: morning }
    const { previous, continuation } = api.splitSchedule(course, next, morning)
    return { ...base, regimens: [previous, { ...continuation, id }] }
  }
  const a = split('a'),
    b = split('b')
  const result = pick(base, a, b)
  assert.equal(result.regimens.length, 2)
  assert.equal(result.tombstones[0].id, 'a')
})
test('устаревшая копия не возобновляет остановленный курс, ранняя остановка приоритетна', () => {
  const first = { ...base, regimens: [{ ...course, stoppedAt: morning }] }
  const last = { ...base, regimens: [{ ...course, stoppedAt: evening }] }
  assert.equal(join(first, base, first).regimens[0].stoppedAt, morning)
  assert.equal(join(base, last, first).regimens[0].stoppedAt, morning)
})
test('отмена побеждает повтор при одинаковом времени изменения', () => {
  const a = mark(base, morning, morning)
  const b = { ...base, regimens: [api.undoTaken(course, morning, morning)] }
  const data = join(base, a, b)
  assert.deepEqual(data.regimens[0].untaken, [morning])
  assert.equal(data.medicines[0].left, 9)
})
test('снимок не попадает в текст решения и не маскирует правку того же размера', () => {
  const a = { ...base, photos: [{ ...photo, data: 'Rk9P' }] }
  const b = { ...base, photos: [] }
  const pending = api.mergeAccount(base, a, b)
  assert.equal(pending.conflicts.length, 1)
  assert(!JSON.stringify(pending.conflicts).includes('Rk9P'))
  assert.equal(pick(base, a, b).photos.length, 0)
  assert.equal(pick(base, a, b, 'local').photos[0].data, 'Rk9P')
})
test('неоднозначное объединение профилей не подменяет владельца', () => {
  const a = { ...blank, people: [owner], settings: { mergedPeople: { [other.id]: person } } }
  const b = { ...blank, people: [other], settings: { mergedPeople: { [person]: other.id } } }
  assert.throws(() => api.mergeAccount(null, a, b), /Встречные/)
})
test('запоздавшая копия прежней отметки не возвращает отменённый приём', () => {
  const taken = mark(base, morning, morning)
  const current = { ...taken, regimens: [api.undoTaken(taken.regimens[0], morning, morning + 1)] }
  assert.deepEqual(join(current, taken, current).regimens[0].untaken, [morning])
})
