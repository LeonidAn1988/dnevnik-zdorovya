// Host-only JVM, a synthetic SQLite database and a fake HttpsURLConnection.
// No socket, connected device, app database, or installed app is used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = 'io.github.leonidan1988.omronbp'
const src = join(root, 'android/app/src/main/java', ...pkg.split('.'))
const manifest = readFileSync(join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8')
const declaration = manifest.match(/<service\b[^>]*\.OnlineService[^>]*>/)?.[0]
assert.match(declaration, /android:exported="false"/)
assert.match(declaration, /android:stopWithTask="true"/)
assert.match(declaration, /android:foregroundServiceType="dataSync"/)
assert.match(manifest, /android.permission.FOREGROUND_SERVICE_DATA_SYNC/)
assert.match(readFileSync(join(root, 'capacitor.config.ts'), 'utf8'), /loggingBehavior: 'none'/)
assert.match(readFileSync(join(src, 'MainActivity.java'), 'utf8'), /registerPlugin\(OnlineBackground.class\)/)
const service = readFileSync(join(src, 'OnlineService.java'), 'utf8')
assert.match(service, /START_NOT_STICKY/)
assert.match(service, /onTimeout\(/)
assert.match(service, /FLAG_IMMUTABLE/)
assert.doesNotMatch(service, /\.putExtra|Log\.|SharedPreferences|START_STICKY\b/)
const lib = '/Applications/Android Studio.app/Contents/plugins'
const android = join(lib, 'android/lib')
const driver =
  process.env.CGM_SQLITE_JDBC ||
  (existsSync(android) && readdirSync(android).find((name) => /^sqlite-jdbc-[\d.]+\.jar$/.test(name)))
const json = process.env.ONLINE_JSON_JAR || join(lib, 'grazie/lib/org.json-json.jar')
assert.ok(driver, 'Set CGM_SQLITE_JDBC to the local Xerial SQLite JDBC JAR')
assert.ok(existsSync(json), 'Set ONLINE_JSON_JAR to the local org.json JAR')
const temp = mkdtempSync(join(tmpdir(), 'omron-online-jvm-'))
try {
  const sources = [
    'OnlineTransfer',
    'OnlineProjection',
    'OnlineRelay',
    'cgm/OnlineCgm',
    'cgm/CgmMonitor',
    'cgm/CgmNotice',
    'cgm/CgmOutbox',
    'cgm/CgmSql',
    'cgm/CgmStore',
    'cgm/CgmSync',
  ].map((name) => join(src, name + '.java'))
  const tests = ['native/HostSql', 'online-native/OnlineNativeTest', 'online-native/OnlineCgmTest'].map(
    (name) => join(root, 'tests', name + '.java')
  )
  execFileSync(
    'javac',
    ['--release', '21', '-Xlint:all', '-Werror', '-cp', json, '-d', temp, ...sources, ...tests],
    { stdio: 'inherit' }
  )
  const cp = [temp, json, process.env.CGM_SQLITE_JDBC || join(android, driver)].join(delimiter)
  const data = execFileSync(
    'java',
    ['-ea', '-cp', cp, pkg + '.OnlineNativeTest', join(temp, 'synthetic.db')],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
  )
  console.log(
    'PASS: Android handoff, lease expiry, owner, consent, revocation, conflicts, outages and native CGM fences'
  )
  await verifyWebCrypto(JSON.parse(data))
} finally {
  rmSync(temp, { recursive: true, force: true })
}

async function verifyWebCrypto(envelopes) {
  const code = buildSync({
    stdin: {
      contents:
        "export { readSnapshot } from './src/online/transport'; export { decodeSnapshot } from './src/online/snapshot'",
      resolveDir: root,
    },
    bundle: true,
    format: 'esm',
    write: false,
  }).outputFiles[0].contents
  const { readSnapshot, decodeSnapshot } = await import(
    'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  )
  const now = 1_800_000_000_000
  const key = (c) => Buffer.from(c.repeat(32)).toString('base64url')
  const original = globalThis.fetch
  try {
    for (const [mode, envelope] of Object.entries(envelopes)) {
      globalThis.fetch = async () => Response.json(envelope)
      const reader = {
        v: 1,
        role: 'reader',
        endpoint: 'https://relay.invalid/family',
        revision: 2,
        id: key('i'),
        key: key('k'),
        token: key('r'),
      }
      const result = await readSnapshot(reader, 2)
      const projection = {
        version: 1,
        sentAt: now,
        heartbeatAt: now + 15_000,
        background: true,
        pressure: [{ ts: now, sys: 112, dia: 72, bpm: null }],
        archive: [],
        glucose: [{ ts: now, mmol: 6.4 }],
        ...(mode === 'live' && {
          nativePoint: {
            ts: now + 900,
            receivedAt: now + 1000,
            value: 109,
            unit: 'mg/dL',
          },
        }),
      }
      assert.equal(result.revision, 3)
      assert.deepEqual(JSON.parse(result.text), projection)
      assert.deepEqual(decodeSnapshot(result.text), projection)
      await assert.rejects(readSnapshot({ ...reader, id: key('x') }, 2))
    }
  } finally {
    globalThis.fetch = original
  }
  console.log(
    'PASS: native AES-GCM → desktop Web Crypto, original time, optional live point, privacy and expiry'
  )
}
