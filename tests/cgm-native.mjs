// JDK 21 + Xerial SQLite JDBC from Android Studio, or set CGM_SQLITE_JDBC to the local driver.
// No Android runtime, connected device, repository database or installed app is touched.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = 'io.github.leonidan1988.omronbp.cgm'
const src = join(root, 'android/app/src/main/java', ...pkg.split('.'))
const manifest = readFileSync(join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8')
const receivers = [...manifest.matchAll(/<receiver\b[^>]*cgm\.[^>]*>/gi)].map(m => m[0])
assert.equal(receivers.length, 1)
assert.match(receivers[0], /android:name="\.cgm\.CgmWakeReceiver"/)
assert.match(receivers[0], /android:exported="false"\s*\/>/)
assert.doesNotMatch(manifest, /READ_BLOOD_GLUCOSE/)
const listeners = manifest.match(/<service\b[^>]*BIND_NOTIFICATION_LISTENER_SERVICE[^>]*>/g)
assert.equal(listeners?.length, 1)
assert.match(listeners[0], /android:name="\.LinxListener"/)
assert.match(listeners[0], /android:exported="false"/)
assert.match(readFileSync(join(src, 'AndroidCgmSql.java'), 'utf8'), /getNoBackupFilesDir\(\)/)
assert.match(readFileSync(join(src, 'CgmWakeReceiver.java'), 'utf8'), /binding -> false/)
console.log('PASS: internal timer only, inactive provider, separate no-backup store')

const lib = '/Applications/Android Studio.app/Contents/plugins/android/lib'
const jar = existsSync(lib) && readdirSync(lib).find(name => /^sqlite-jdbc-[\d.]+\.jar$/.test(name))
const driver = process.env.CGM_SQLITE_JDBC || (jar && join(lib, jar))
assert.ok(driver, 'Set CGM_SQLITE_JDBC to the classpath of a local Xerial SQLite JDBC driver')
const temp = mkdtempSync(join(tmpdir(), 'omron-cgm-jvm-'))
try {
  const sources = ['CgmMonitor', 'CgmNotice', 'CgmOutbox', 'CgmSql', 'CgmStore', 'CgmSync']
    .map(name => join(src, name + '.java'))
  const tests = ['HostSql', 'CgmSyncTest', 'CgmVolume'].map(name => join(root, 'tests/native', name + '.java'))
  execFileSync('javac', ['--release', '21', '-Xlint:all', '-Werror', '-d', temp, ...sources, ...tests], { stdio: 'inherit' })
  const run = (name, ...args) => execFileSync('java',
    ['-ea', '-Xmx256m', '-cp', temp + delimiter + driver, pkg + '.' + name, ...args], { stdio: 'inherit' })
  run('CgmSyncTest', temp)
  await checkArchive(join(temp, 'fixture.tsv'))
  run('CgmVolume', join(temp, 'volume.db'), ...process.argv.includes('--full') ? ['full'] : [])
} finally {
  rmSync(temp, { recursive: true, force: true })
}

// Two independent inputs: the file produced from native SQLite and a Juggluco export.
async function checkArchive(path) {
  const [meta, ...rows] = readFileSync(path, 'utf8').trimEnd().split('\n')
  const [person, source, session, generation, unit, from, to, total] = meta.split('\t')
  const range = { from: Number(from), to: Number(to) }
  const binding = { person, source, session, generation: Number(generation) }
  const readings = rows.map(row => {
    const [id, measured, received, value, unit, origin] = row.split('\t')
    return { id, measured: Number(measured), received: Number(received), value, unit, origin }
  })
  const code = buildSync({
    stdin: {
      contents: "export { compareCgmSource } from './src/cgm/compare-source'; export { parseJugglucoStream } from './src/cgm/juggluco'",
      resolveDir: root,
    }, bundle: true, format: 'esm', write: false,
  }).outputFiles[0].contents
  const { compareCgmSource, parseJugglucoStream } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  const [history] = parseJugglucoStream([
    'Sensorid\tnr\tUnixTime\tYYYY-mm-ddTHH:MM:SS\tTZ\tMin\tmmol/L\tRate\tChangeLabel',
    'TEST\t1\t1735689600\t2025-01-01T03:00:00\t3\t0\t12.3\t+0\tSTABLE',
    'TEST\t2\t1735689660\t2025-01-01T03:01:00\t3\t1\t12.4\t+0\tSTABLE',
    'TEST\t3\t1735689720\t2025-01-01T03:02:00\t3\t2\t12.3\t+0\tSTABLE',
  ].join('\n'), 1735689800000)
  const reference = '0123456789ab'
  const link = { ...range, binding, unit, reference, confirmed: true, sensor: 'TEST' }
  const archive = { ...range, person, reference, history, complete: true, total: 3 }
  const incoming = { ...range, binding, unit, complete: true, total: Number(total), readings }
  assert.deepEqual(compareCgmSource(link, archive, incoming),
    { matched: 1, different: 1, archiveOnly: 1, sourceOnly: 1 })
  assert.throws(() => compareCgmSource(link, archive, { ...incoming, readings: readings.slice(1) }))
  console.log('PASS: native SQLite snapshot vs Juggluco parser, original units, overlap and partial pages')
}
