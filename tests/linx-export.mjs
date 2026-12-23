/** Synthetic candidate tables, not a fixture for any manufacturer's format. */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

const api = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { readLinxTable } from './src/cgm/linx-export'
    export { parseJugglucoStream } from './src/cgm/juggluco'
    export { cgmCsv } from './src/cgm/report'
    export { parseCsv } from './src/logic/io'
    export { useIndexedDbFactory, webStorage } from './src/platform/web/storage'
  ` },
  bundle: true, write: false, format: 'esm', logLevel: 'error',
})
const { readLinxTable, parseJugglucoStream, cgmCsv, parseCsv, useIndexedDbFactory, webStorage: db } =
  await import('data:text/javascript;base64,' + Buffer.from(api.outputFiles[0].text).toString('base64'))

const now = Date.UTC(2026, 0, 1)
const header = 'Номер датчика;Дата и время;Глюкоза (ммоль/л);Примечание'
const first = 'FAKE-SENSOR-1;01.12.2025 13:00:00+03:00;6,1;"private;""notes"""'
const second = 'FAKE-SENSOR-1;2025-12-01T10:01:00Z;5.9;private'
const text = [header, second, first, first, ''].join('\r\n')
const bytes = str => new TextEncoder().encode(str).buffer
const read = str => readLinxTable(bytes(str))
function inspect(str) {
  const table = read(str)
  return table.inspect(table.suggested, now)
}

const result = inspect('\uFEFF' + text)
assert.equal(result.source, 'mapped-cgm')
assert.equal(result.unit, 'mmol/L')
assert.equal(result.firstLine, 3)
assert.equal(result.repeatedRows, 1)
assert.equal(JSON.stringify(read(text)).includes('private'), false)
assert.throws(() => parseCsv(text), /Таблица датчика/)
assert.equal(parseCsv('datetime,sys,dia,bpm,Sensor ID\n2025-12-01 10:00:00,120,75,60,FAKE-BP').measurements.length, 1)
assert.equal(JSON.stringify(result).includes('private'), false)
assert.deepEqual(result.samples.map(p => [p.measuredAt, p.offsetMinutes, p.value, p.minute, p.rate, p.trend]), [
  [Date.UTC(2025,11,1,10), 180, 6.1, Date.UTC(2025,11,1,10) / 60000, null, 'NOT_DETERMINED'],
  [Date.UTC(2025,11,1,10,1), 0, 5.9, Date.UTC(2025,11,1,10,1) / 60000, null, 'NOT_DETERMINED'],
])

const mg = 'Sensor ID,Timestamp,Glucose,Unit\nFAKE-1,2025-11-02T01:15:00-04:00,108,mg/dL\nFAKE-1,2025-11-02T01:15:00-05:00,107,mg/dL'
assert.equal(inspect(mg).samples[1].measuredAt - inspect(mg).samples[0].measuredAt, 3600000)
assert.equal(inspect(mg.replaceAll(',', '\t')).unit, 'mg/dL')
assert.equal(inspect(mg.replace('Glucose', 'Glucose Value')).unit, 'mg/dL')
const choices = read('Sensor ID,DateTime,Glucose (mg/dL),Glucose [mmol/L]\nFAKE-1,2025-12-01T13:00Z,108,6.0')
assert.equal(choices.suggested.glucose, -1)
assert.throws(() => choices.inspect(choices.suggested, now), /столбцы/)
assert.throws(() => choices.inspect({ ...choices.suggested, glucose: 1 }, now), /столбцы/)
assert.equal(choices.inspect({ ...choices.suggested, glucose: 2 }, now).unit, 'mg/dL')
assert.equal(choices.inspect({ ...choices.suggested, glucose: 3 }, now).unit, 'mmol/L')
assert.throws(() => readLinxTable(Uint8Array.from([0xff]).buffer), /UTF-8/)
assert.throws(() => readLinxTable(new ArrayBuffer(8 * 1024 * 1024 + 1)), /8 МБ/)
const bad = [
  ['Sensor ID,Timestamp,Type,Value,Unit\nFAKE-1,2024-01-02T00:00Z,Cholesterol,4.7,mmol/L', /глюкозой/],
  ['Sensor ID,Timestamp,Glucosemg/dL,Unit\nFAKE-1,2024-01-02T00:00Z,108,mmol/L', /глюкозой/],
  ['Sensor ID,Timestamp,Glucose (mmol/L),Quality\nFAKE-1,2024-01-02T00:00Z,4.7,INVALID', /не распознан/],
  [text.replace('Примечание', 'PRIVATE-NAME'), /Столбец № 4 не распознан/],
  [text.replace('6,1', '108'), /значение/],
  ['%PDF-1.6', /PDF/], ['PK\x03\x04', /Excel/], ['\0', /UTF-8/],
  ['Sensorid\tnr\tUnixTime\t', /Juggluco/], ['measured_at_utc,source_offset_minutes,', /отчёт/],
  [header, /нет показаний/], [text.replace('Номер датчика', 'id'), /номера датчика/],
  [text.replace('Дата и время', 'name'), /временем/], [text.replace('Глюкоза', 'Тренд'), /глюкозой/],
  [text.replace(' (ммоль/л)', ''), /единицы/], [mg.replace('107,mg/dL', '107,mmol/L'), /Единицы/],
  [mg.replace('Glucose', 'Glucose (mmol/L)'), /Единицы/],
  [text.replace('6,1', 'HI'), /Строка 3/], [mg.replace('108', '0'), /значение/],
  [text.replace('6,1', '6,123'), /значение/], [text.replace('6,1', '=9'), /значение/],
  [text.replace('6,1', '6,2'), /одной минуте/], [text.replace('13:00:00', '13:00:01'), /одной минуте/],
  [text.replace('+03:00', ''), /смещения/], [text.replace('+03:00', '-00:00'), /смещения/],
  [text.replace('+03:00', '+14:01'), /смещение/], [text.replace('+03:00', '+03:60'), /смещение/],
  [text.replace('01.12.2025', '29.02.2025'), /дату/], [text.replace('2025-12-01', '2027-12-01'), /будущем/],
  [text.replace('13:00:00', '24:00:00'), /дату/], [text.replace('FAKE-SENSOR-1', 'FAKE-SENSOR-2'), /несколько датчиков/],
  [text.replace('FAKE-SENSOR-1', 'x'), /номер датчика/], [text.replace('5.9;private', '5.9'), /Число столбцов/],
  [text.replace('private;', '"private;'), /кавычки/],
]
for (const [invalid, error] of bad) assert.throws(() => inspect(invalid), error)
console.log('PASS LinX file checks, UTC, DST, explicit unit selection, ' + bad.length + ' rejected tables')

globalThis.IDBKeyRange = IDBKeyRange
const factory = new IDBFactory()
useIndexedDbFactory(factory)
const settings = { people: [{ id: 'a', name: 'Анна' }, { id: 'b', name: 'Борис' }], activePerson: 'a' }
await db.saveSettings(settings)
const load = item => db.previewCgmHistory('a', item)
const save = async item => db.importCgmHistory('a', item, await load(item))
assert.equal((await load(result)).added, 2)
assert.equal(await db.countCgmSamples('a'), 0)
assert.deepEqual(await save(result), { added: 2, identical: 0 })
assert.deepEqual(await save(result), { added: 0, identical: 2 })
assert.equal((await load(inspect(text.replace('5.9', '6.5')))).conflicts, 1)
await assert.rejects(save(inspect(text.replace('5.9', '6.5'))), /расходится/)
await assert.rejects(db.previewCgmHistory('b', result), /другом профиле/)
await assert.rejects(load({ ...result, samples: [{ ...result.samples[0], minute: 60 }] }), /время/)
const [legacy] = parseJugglucoStream([
  'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmmol/L\tRate\tChangeLabel',
  'FAKE-SENSOR-1\t1\t1764583200\t2025-12-01T13:00:00\t3\t61\t6.1\t+0\tSTABLE',
].join('\n'), now)
await assert.rejects(load(legacy), /другого источника/)
await save({ ...legacy, sensor: 'FAKE-LEGACY' })
await new Promise((resolve, reject) => {
  const req = factory.open('omron-bp')
  req.onerror = () => reject(req.error)
  req.onsuccess = () => {
    const tx = req.result.transaction('cgmSessions', 'readwrite')
    tx.oncomplete = () => { req.result.close(); resolve() }
    tx.onabort = () => reject(tx.error)
    const table = tx.objectStore('cgmSessions')
    const get = table.get('FAKE-LEGACY')
    get.onsuccess = () => {
      const row = get.result
      delete row.source
      delete row.format
      table.put(row)
    }
  }
})
await assert.rejects(load({ ...result, sensor: 'FAKE-LEGACY' }), /другого источника/)
assert.equal((await load({ ...legacy, sensor: 'FAKE-LEGACY' })).identical, 1)
const period = { from: 0, to: now }
const series = await db.listCgmSeries('a')
assert.equal(series.length, 2)
const mapped = series.find(row => row.source === 'mapped-cgm')
const history = await db.readCgmSeries('a', result.sensor, period, mapped.reference)
assert.equal(history.source, result.source)
assert.deepEqual(history.samples, result.samples)
assert.equal(await db.readCgmSeries('b', result.sensor, period, mapped.reference), null)
assert.equal((await db.readCgmSeries('a', 'FAKE-LEGACY', period)).source, 'juggluco-tsv')
const report = cgmCsv(history, { profileName: 'Анна', reference: mapped.reference, period, timeZone: 'UTC' })
assert.match(report, /,180,,6.1,mmol\/L,mapped-cgm,1,/)
assert.equal(report.includes(result.sensor), false)
assert.throws(() => parseCsv(report), /отчёт из архива/)
assert.deepEqual(await db.allMeasurements(), [])
await assert.rejects(db.deletePerson('a', settings), /локальная история/)
const emptyBackup = { settings: null, measurements: [], medicines: [], regimens: [], labs: [], tombstones: [], skipped: 0 }
const restored = await db.restoreBackup(emptyBackup, settings)
assert.equal(JSON.stringify(restored).includes(result.sensor), false)
assert.deepEqual(await db.listCgmSeries('a'), series)
await assert.rejects(db.clearCgmHistory('a', series.map(row => ({ ...row, source: 'mapped-cgm' })), 'mapped-cgm'), /Архив изменился/)
assert.equal(await db.countCgmSamples('a'), 3)
await db.clearCgmHistory('a', series, 'juggluco-tsv')
assert.deepEqual(await db.listCgmSeries('a'), [mapped])
await assert.rejects(db.clearCgmHistory('a', series, 'mapped-cgm'), /Архив изменился/)
await db.clearCgmHistory('a', [mapped], 'mapped-cgm')
assert.equal(await db.countCgmSamples('a'), 0)
console.log('PASS CGM archive isolation, legacy claims, conflicts, export, profile protection, clearing')
