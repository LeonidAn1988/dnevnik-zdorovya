import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve } from 'node:path'
import { chromium } from 'playwright'
import { go } from '../tools/visual.mjs'

const artifact = resolve(process.argv[2] ?? 'dist')
const evidencePath = resolve(process.argv[3] ?? 'pwa-handoff.json')
const fixtureDate = new Date('2026-11-28T19:00:00+03:00')
const changelog = await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8')
const releaseVersion = changelog.match(/^## (\d+\.\d+\.\d+) — /m)?.[1]
assert.ok(releaseVersion, 'Release version missing from CHANGELOG.md')
const files = new Map()
for (const name of (await readdir(artifact, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())) {
  const path = resolve(name.parentPath, name.name)
  files.set(path.slice(artifact.length + 1), await readFile(path))
}
assert.ok(files.has('index.html') && files.has('sw.js'))
const worker = files.get('sw.js').toString('utf8')
const buildId = worker.match(/^const BUILD_ID = '([a-f0-9]{20})'$/m)?.[1]
const precache = JSON.parse(worker.match(/^const PRECACHE = (.+)$/m)[1])
assert.ok(buildId)
assert.deepEqual(new Set(precache), new Set(['./', ...[...files.keys()].filter(name => name !== 'sw.js').map(name => './' + name)]))

const contentType = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.ttf': 'font/ttf',
}

async function serve(prefix) {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname
    const name = pathname.startsWith(prefix) ? pathname.slice(prefix.length) || 'index.html' : ''
    const bytes = files.get(name)
    if (!bytes) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Missing file')
      return
    }
    const type = contentType[extname(name)] ?? 'application/octet-stream'
    const cacheControl = name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' }).end(bytes)
  })
  await new Promise((ready, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', ready)
  })
  return { server, url: 'http://127.0.0.1:' + server.address().port + prefix }
}

async function verifyHttp(url) {
  for (const [name, bytes] of files) {
    const response = await fetch(new URL(name, url))
    assert.equal(response.status, 200, name)
    assert.equal(response.headers.get('content-type'), contentType[extname(name)] ?? 'application/octet-stream', name)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', name)
    assert.equal(response.headers.get('cache-control'), name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', name)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes, name)
  }
  assert.equal((await fetch(new URL('assets/__missing__.js', url))).status, 404)
}

async function openDiary(page, url) {
  await page.clock.install({ time: fixtureDate })
  const response = await page.goto(url, { waitUntil: 'load' })
  assert.equal(response.status(), 200)
  assert.equal(await page.evaluate(() => isSecureContext), true)
  await page.locator('.app').waitFor()
  const begin = page.getByRole('button', { name: 'Начать', exact: true })
  await begin.or(page.locator('nav.tabs')).first().waitFor()
  if (await begin.isVisible()) await begin.click()
  await page.locator('nav.tabs').waitFor()
}

async function storage(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('omron-bp')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    const names = ['readings', 'medicines', 'regimens', 'labs', 'tombstones', 'labPhotos', 'meta']
    const transaction = db.transaction(names)
    const lists = await Promise.all(names.map(name => new Promise((resolve, reject) => {
      const store = transaction.objectStore(name)
      const request = name === 'meta' ? store.get('settings') : store.getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })))
    db.close()
    const result = Object.fromEntries(names.map((name, index) => [name, lists[index]]))
    result.labPhotos = await Promise.all(result.labPhotos.map(async ({ blob, ...photo }) => ({
      ...photo, type: blob.type, content: [...new Uint8Array(await blob.arrayBuffer())],
    })))
    result.cloudToken = localStorage.getItem('omron.yandex-token')
    return result
  })
}

const testPairingKey = '0f'.repeat(16)
const syntheticKey = 'origin-qa-local-sentinel-never-real'
const people = [
  { id: 'transfer-fixture-a', name: 'Тестовый профиль А', deviceUser: 1 },
  { id: 'transfer-fixture-b', name: 'Тестовый профиль Б', deviceUser: 2 },
]

async function seedSource(page) {
  await page.evaluate(async ({ people, testPairingKey }) => {
    const toBytes = base64 => Uint8Array.from(atob(base64), char => char.charCodeAt(0))
    const blob = new Blob([toBytes('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=')], { type: 'image/png' })
    const time = Date.now() - 3_600_000
    const names = ['readings', 'medicines', 'regimens', 'labs', 'tombstones', 'labPhotos', 'meta']
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('omron-bp')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(names, 'readwrite')
      transaction.objectStore('readings').put({
        id: 'fixture-pressure', kind: 'bp', ts: time, person: people[0].id, user: 1, source: 'manual',
        sys: 124, dia: 81, bpm: 67, ihb: false, mov: false,
      })
      transaction.objectStore('readings').put({
        id: 'fixture-glucose', kind: 'glucose', ts: time, person: people[1].id, user: 2, source: 'manual',
        mmol: 5.5, context: 'fasting',
      })
      transaction.objectStore('medicines').put({ id: 'fixture-box', name: 'Тестовый препарат', left: 5, expires: null, dose: '' })
      transaction.objectStore('regimens').put({
        id: 'fixture-course', medicineId: 'fixture-box', person: people[1].id, since: time, times: ['09:00'], perTime: 1,
      })
      transaction.objectStore('labs').put({
        id: 'fixture-lab', name: 'Тестовый анализ', owner: people[1].id,
        results: [{ id: 'fixture-result', day: time, values: [3.5], updatedAt: time }], updatedAt: time,
      })
      transaction.objectStore('tombstones').put({ id: 'fixture-deleted', kind: 'measurement', at: time })
      transaction.objectStore('labPhotos').put({
        id: 'fixture-photo', labId: 'fixture-lab', resultId: 'fixture-result', day: time,
        width: 1, height: 1, bytes: blob.size, blob, updatedAt: time,
      })
      const meta = transaction.objectStore('meta')
      const get = meta.get('settings')
      get.onsuccess = () => meta.put({
        ...get.result, onboarded: true, people, activePerson: people[0].id, pairingKey: testPairingKey,
        trackGlucose: true, guideOffered: true,
      }, 'settings')
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
    })
    db.close()
  }, { people, testPairingKey })
  await page.reload({ waitUntil: 'load' })
  await page.locator('nav.tabs').waitFor()
}

async function verifyWorker(context, page, url) {
  await page.waitForFunction(async scope => {
    const registration = await navigator.serviceWorker.getRegistration()
    return Boolean(navigator.serviceWorker.controller && registration?.active?.state === 'activated' && registration.scope === scope)
  }, url)
  const result = await page.evaluate(async ({ url, precache }) => {
    const registration = await navigator.serviceWorker.ready
    const keys = await caches.keys()
    const key = keys.find(key => key.startsWith('omron-bp-v5:' + url + ':'))
    const cache = key ? await caches.open(key) : undefined
    const cached = cache ? (await cache.keys()).map(request => request.url) : []
    return {
      scope: registration.scope,
      script: navigator.serviceWorker.controller.scriptURL,
      cacheCount: cached.length,
      allCached: precache.every(name => cached.includes(new URL(name, url).href)),
      cacheNames: keys,
    }
  }, { url, precache })
  assert.equal(result.scope, url)
  assert.equal(result.script, new URL('sw.js', url).href)
  assert.deepEqual(result.cacheNames, ['omron-bp-v5:' + url + ':' + buildId])
  assert.equal(result.cacheCount, precache.length)
  assert.equal(result.allCached, true)
  const cdp = await context.newCDPSession(page)
  const { url: manifestUrl, errors, data, manifest } = await cdp.send('Page.getAppManifest')
  assert.equal(manifestUrl, new URL('manifest.webmanifest', url).href)
  assert.deepEqual(errors, [])
  if (data) {
    const parsed = JSON.parse(data)
    assert.equal(new URL(parsed.start_url, manifestUrl).href, url)
    assert.equal(new URL(parsed.scope, manifestUrl).href, url)
    assert.equal(parsed.display, 'standalone')
    assert.ok(parsed.icons.some(icon => icon.sizes === '192x192'))
    assert.ok(parsed.icons.some(icon => icon.sizes === '512x512'))
  } else {
    assert.equal(manifest.startUrl, url)
    assert.equal(manifest.scope, url)
  }
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
  assert.deepEqual(installabilityErrors, [])
  return cdp
}

const browserErrors = []
const blocked = []
const servers = []
let browser
let phase = 'start loopback servers and disposable Chromium'
try {
  const source = await serve('/dnevnik-zdorovya/')
  servers.push(source.server)
  const destination = await serve('/')
  servers.push(destination.server)
  const allowed = new Set([new URL(source.url).origin, new URL(destination.url).origin])
  browser = await chromium.launch({
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--no-proxy-server',
    ],
  })
  phase = 'HTTP'
  await Promise.all([verifyHttp(source.url), verifyHttp(destination.url)])
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 }, locale: 'ru-RU', acceptDownloads: true })
  context.on('request', request => {
    const url = new URL(request.url())
    if (!allowed.has(url.origin) && ['http:', 'https:'].includes(url.protocol)) blocked.push(url.hostname)
  })
  await context.route('**/*', route => allowed.has(new URL(route.request().url()).origin)
    ? route.continue() : route.abort('blockedbyclient'))
  const oldPage = await context.newPage()
  const newPage = await context.newPage()
  for (const page of [oldPage, newPage]) {
    page.on('pageerror', error => browserErrors.push(error.message))
    page.setDefaultTimeout(12_000)
  }
  phase = 'PWA and origin scopes'
  await Promise.all([openDiary(oldPage, source.url), openDiary(newPage, destination.url)])
  const [oldCdp, newCdp] = await Promise.all([verifyWorker(context, oldPage, source.url), verifyWorker(context, newPage, destination.url)])
  phase = 'prepare source and ensure target is empty'
  await seedSource(oldPage)
  const empty = await storage(newPage)
  for (const name of ['readings', 'medicines', 'regimens', 'labs', 'tombstones', 'labPhotos']) assert.deepEqual(empty[name], [], name)
  assert.equal(empty.cloudToken, null)
  assert.equal(await newPage.locator('.app').evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
  await go(oldPage, { tool: 'Настройки', open: 'Версия и обновления' })
  await oldPage.getByText(releaseVersion + ' от ', { exact: false }).waitFor()
  await oldPage.getByRole('button', { name: 'Назад', exact: true }).click()
  await oldPage.locator('.pill__open', { hasText: 'Копии и восстановление' }).click()
  await newPage.bringToFront()
  await go(newPage, { tool: 'Настройки', open: 'Копии и восстановление' })
  await oldPage.bringToFront()
  await oldPage.evaluate(key => localStorage.setItem('omron.yandex-token', key), syntheticKey)
  phase = 'UI download'
  const [download] = await Promise.all([
    oldPage.waitForEvent('download'),
    oldPage.getByRole('button', { name: 'Сохранить в файл', exact: true }).click(),
  ])
  const payload = await readFile(await download.path())
  const backup = JSON.parse(payload)
  assert.equal(backup.format, 'omron-bp/v7')
  assert.equal(backup.measurements.length, 2)
  assert.equal(backup.medicines.length, 1)
  assert.equal(backup.regimens.length, 1)
  assert.equal(backup.labs.length, 1)
  assert.equal(backup.labs[0].results.length, 1)
  assert.ok(backup.tombstones.some(tombstone => tombstone.id === 'fixture-deleted'))
  assert.equal('labPhotos' in backup, false)
  assert.equal('pairingKey' in backup.settings, false)
  assert.equal(payload.includes(syntheticKey), false)
  assert.equal(payload.includes(testPairingKey), false)
  assert.equal(payload.includes('fixture-photo'), false)
  const sourceAfterExport = await storage(oldPage)
  assert.equal(sourceAfterExport.labPhotos.length, 1)
  assert.equal(sourceAfterExport.labPhotos[0].type, 'image/png')
  assert.ok(sourceAfterExport.labPhotos[0].content.length > 0)
  assert.equal(sourceAfterExport.meta.pairingKey, testPairingKey)
  assert.equal(sourceAfterExport.cloudToken, syntheticKey)
  phase = 'UI upload and repeat'
  await newPage.bringToFront()
  const file = { name: download.suggestedFilename(), mimeType: 'application/json', buffer: payload }
  await newPage.locator('input[type=file]').setInputFiles(file)
  await newPage.getByText(/добавлено новых: 2\./).waitFor()
  const imported = await storage(newPage)
  assert.equal(imported.readings.length, 2)
  assert.equal(imported.readings.find(({ id }) => id === 'fixture-pressure')?.sys, 124)
  assert.equal(imported.readings.find(({ id }) => id === 'fixture-glucose')?.mmol, 5.5)
  assert.equal(imported.medicines[0]?.id, 'fixture-box')
  assert.equal(imported.regimens[0]?.id, 'fixture-course')
  assert.equal(imported.labs[0]?.results[0]?.values[0], 3.5)
  assert.ok(imported.tombstones.some(tombstone => tombstone.id === 'fixture-deleted'))
  assert.deepEqual(imported.meta.people.map(({ id, name, deviceUser }) => ({ id, name, deviceUser })), people)
  assert.deepEqual(imported.labPhotos, [])
  assert.notEqual(imported.meta.pairingKey, testPairingKey)
  assert.equal(imported.cloudToken, null)
  await newPage.locator('input[type=file]').setInputFiles(file)
  await newPage.getByText(/добавлено новых: 0\./).waitFor()
  const repeated = await storage(newPage)
  for (const name of ['readings', 'medicines', 'regimens', 'labs', 'tombstones', 'labPhotos']) assert.deepEqual(repeated[name], imported[name], name)
  const sourceAfterImport = await storage(oldPage)
  for (const name of ['readings', 'medicines', 'regimens', 'labs', 'tombstones', 'labPhotos']) assert.deepEqual(sourceAfterImport[name], sourceAfterExport[name], name)
  assert.equal(sourceAfterImport.cloudToken, syntheticKey)
  await oldPage.evaluate(() => localStorage.removeItem('omron.yandex-token'))
  phase = 'offline production reload on both origins'
  for (const cdp of [oldCdp, newCdp]) {
    await cdp.send('Network.clearBrowserCache')
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  }
  await context.setOffline(true)
  for (const [page, expectedPhotos] of [[oldPage, 1], [newPage, 0]]) {
    const response = await page.reload({ waitUntil: 'load' })
    assert.ok(response.fromServiceWorker())
    await page.locator('nav.tabs').waitFor()
    const result = await storage(page)
    assert.equal(result.readings.length, 2)
    assert.equal(result.labPhotos.length, expectedPhotos)
  }
  assert.deepEqual(blocked, [])
  assert.deepEqual(browserErrors, [])
  const evidence = {
    outcome: 'passed',
    testedDateMoscow: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date()),
    distribution: { version: releaseVersion, buildId, files: files.size, precachedEntries: precache.length,
      indexSha256: createHash('sha256').update(files.get('index.html')).digest('hex') },
    browser: { name: 'Chromium (Playwright, disposable headless)', version: browser.version(), mobileTouchViewport: '390 × 844' },
    endpoints: ['loopback with /dnevnik-zdorovya/ prefix', 'separate loopback at root'],
    http: { byteChecksForAllFiles: true, mimeAndCacheHeadersForAllFiles: true, missingAsset404: true },
    pwa: { manifestLoadedAtBothPaths: true, installabilityErrors: [], distinctServiceWorkerScopesAndCaches: true, offlineAfterHttpCacheClear: true },
    transfer: { initialDestinationEmpty: true, uiFileFormat: backup.format, imported: { measurements: imported.readings.length, people: imported.meta.people.length,
      medicines: imported.medicines.length, courses: imported.regimens.length, labs: imported.labs.length, labResults: imported.labs[0].results.length },
      retainedTombstone: true, noDuplicatesOnRepeat: true, sourceIntact: true, sourcePhotos: 1, destinationPhotos: 0,
      tokensAndCustomPairingKeyAbsentFromBackup: true },
    network: { externalRequestsObserved: 0, productionAndCloudAccountsUnused: true },
    manualPending: ['Install from a real browser menu and launch as a standalone window', 'Physical Omron RS7 Intelli IT Web Bluetooth test with a dedicated test device'],
  }
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + '\n')
  console.log('PASS ' + evidencePath)
} catch (error) {
  console.error('Failed phase: ' + phase)
  throw error
} finally {
  try {
    await browser?.close()
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  }
}
