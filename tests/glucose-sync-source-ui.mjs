import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const source = `
import { createRoot } from 'react-dom/client'
import { installPlatform } from './src/platform/ports'
import { webPlatform } from './src/platform/web'
import { GLUCOSE_MEASUREMENT, GLUCOSE_SERVICE, RECORD_ACCESS_CONTROL_POINT } from './src/ble/glucose'
import { Sync } from './src/ui/Sync'

const pressureMonitor = { id: 'pressure-monitor', name: 'Тестовый тонометр' }
const person = { id: 'person-1', name: 'Синтетический профиль', deviceUser: 2 }
const listeners = new Map()
const meter = {
  id: 'chosen-glucose-meter',
  name: 'Тестовый глюкометр',
  async connect(service) {
    if (service !== GLUCOSE_SERVICE) throw new Error('Ожидался сервис глюкометра')
    return {
      async getCharacteristic(uuid) {
        if (uuid !== GLUCOSE_MEASUREMENT && uuid !== RECORD_ACCESS_CONTROL_POINT) throw new Error('Нет характеристики')
        return {
          uuid,
          async startNotifications(callback) { listeners.set(uuid, callback) },
          async stopNotifications() { listeners.delete(uuid) },
          async writeValue() {
            listeners.get(GLUCOSE_MEASUREMENT)(Uint8Array.of(7, 1, 0, 234, 7, 8, 10, 7, 5, 0, 0, 0, 55, 192, 17))
            listeners.get(RECORD_ACCESS_CONTROL_POINT)(Uint8Array.of(6, 0, 1, 1))
          },
        }
      },
    }
  },
  disconnect() {},
}
installPlatform({ ...webPlatform, bluetooth: {
  ...webPlatform.bluetooth,
  isSupported: () => true,
  isEnabled: async () => true,
  knownDevices: async () => [pressureMonitor],
  pickDevice: async () => meter,
} })
createRoot(document.getElementById('root')).render(
  <Sync pairingKey="" people={[person]} person={person} showGlucose
    onPairingKey={() => {}} onGoManual={() => {}} onImport={async () => 0}
    onImportGlucose={async (rows, stats) => {
      if (window.glucoseImported) { stats.ambiguousDeletions = 1; return 0 }
      window.glucoseImported = rows
      return rows.length
    }} />
)
`

const { outputFiles } = await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, format: 'iife', jsx: 'automatic', logLevel: 'error',
})
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ hasTouch: true })
  await page.route('https://meter.test/', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }))
  await page.goto('https://meter.test/')
  await page.addScriptTag({ content: outputFiles[0].text })
  await page.getByText('Тестовый тонометр', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Попробовать подключить глюкометр', exact: true }).click()
  await page.getByText('Добавлено новых замеров: 1', { exact: true }).waitFor()

  const [reading] = await page.evaluate(() => window.glucoseImported)
  assert.equal(reading.device, 'chosen-glucose-meter')
  assert.equal(reading.person, 'person-1')
  assert.equal(reading.user, 2)
  assert.equal(reading.mmol, 5.5)
  assert.equal(reading.context, 'unknown')
  await page.getByRole('button', { name: 'Попробовать подключить глюкометр', exact: true }).click()
  await page.getByText(/Пропущено из-за совпадения времени с давним удалением: 1/).waitFor()
  assert.equal(await page.getByText(/Совпадений с сохранёнными/).count(), 0)
  console.log('ok — замер привязан к выбранному глюкометру при подключённом тонометре')
} finally {
  await browser.close()
}
