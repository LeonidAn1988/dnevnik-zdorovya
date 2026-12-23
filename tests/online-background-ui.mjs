// Real useOnline + OnlinePanel in two isolated Chromium contexts. The Android
// bridge and OS visibility events are synthetic. Pairing, publication, storage,
// Web Crypto, reading and revocation run through the production code on loopback.
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
import { createRelay } from "../tools/online-relay/server.mjs";

const bridge = `
  import { publishSnapshot } from './src/online/transport'
  const phone = location.pathname === '/phone'
  export const Capacitor = {
    getPlatform: () => phone ? 'android' : 'web',
    isPluginAvailable: name => phone && name === 'OnlineBackground',
  }
  let packet, expiresAt, last = { active: false }
  const audit = window.audit = { starts: 0, stops: 0, checks: 0, permission: 0, allow: false, updates: 0, errors: [] }
  export const LocalNotifications = {
    checkPermissions: async () => ({ display: 'prompt' }),
    requestPermissions: async () => {
      audit.permission++
      return { display: audit.allow ? 'granted' : 'denied' }
    },
  }
  function state() {
    if (packet) return { active: true, id: packet.writer.id, revision: packet.writer.revision, expiresAt }
    return last
  }
  function copy(data) {
    // Bridge calls are serialized copies, never shared writer references.
    const copy = structuredClone(data)
    const snapshot = JSON.parse(copy.text)
    if (!copy.writer.paired || copy.writer.role !== 'writer' || !copy.bp || !copy.glucose ||
        copy.text.includes('PRIVATE') || copy.text.includes('other-profile') ||
        snapshot.pressure.some(p => p.sys === 199) || snapshot.background)
      audit.errors.push('unexpected projection')
    if (packet && (packet.owner !== copy.owner || packet.writer.id !== copy.writer.id))
      audit.errors.push('retargeted lease')
    if (packet) copy.writer.revision = Math.max(packet.writer.revision, copy.writer.revision)
    packet = copy
  }
  const service = {
    async start(data) {
      if (packet || document.hidden || !audit.allow) throw Error('unexpected service start')
      audit.starts++
      copy(data)
      expiresAt = Date.now() + 1800000
      return state()
    },
    async update(data) {
      audit.updates++
      if (packet) copy(data)
      return state()
    },
    async status() { audit.checks++; return state() },
    async stop() {
      if (packet) {
        audit.stops++
        last = { ...state(), active: false }
        packet = undefined
      }
      return state()
    },
  }
  export function registerPlugin(name) {
    if (name !== 'OnlineBackground') throw Error('unexpected plugin')
    return service
  }
  window.native = {
    inspect() {
      return packet && { owner: packet.owner, revision: packet.writer.revision, ...JSON.parse(packet.text) }
    },
    async pulse() {
      if (!packet || !document.hidden) throw Error('missing background lease')
      const projection = { ...JSON.parse(packet.text), background: true, heartbeatAt: Date.now() }
      return publishSnapshot(packet.writer, JSON.stringify(projection))
    },
    async stopFromNotification() { await service.stop() },
  }
`;

const entry = `
  import { useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { useOnline } from './src/online/useOnline'
  import { OnlinePanel } from './src/ui/OnlinePanel'
  import { installPlatform } from './src/platform/ports'
  import { webStorage } from './src/platform/web/storage'
  installPlatform({ kind: 'web', storage: webStorage })
  let hidden = false
  Object.defineProperty(document, 'hidden', { get: () => hidden })
  Object.defineProperty(document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' })
  window.visibility = value => {
    hidden = value
    document.dispatchEvent(new Event('visibilitychange'))
  }
  function Harness() {
    const [owner, choose] = useState('selected')
    const [records, change] = useState(() => {
      const fixture = { ts: Date.now() - 60000, person: 'selected', note: 'PRIVATE' }
      return [
        { ...fixture, kind: 'bp', sys: 134, dia: 78, bpm: 66 },
        { ...fixture, kind: 'glucose', mmol: 6.7 },
        { ...fixture, person: 'other-profile', kind: 'bp', sys: 199, dia: 99, bpm: null },
      ]
    })
    const online = useOnline({ owner, records, revision: 1, orbit: false, bp: true, glucose: true })
    window.inspect = () => ({
      revision: online.link?.session.revision,
      paired: online.link?.session.paired,
      background: !!online.background?.active,
      received: online.status.received,
    })
    window.removePressure = () => change(previous => previous.filter(r => r.kind !== 'bp' || r.person !== 'selected'))
    window.changeOwner = choose
    return <OnlinePanel online={online} name={owner} />
  }
  createRoot(document.querySelector('#root')).render(<Harness />)
`;

const { outputFiles } = await build({
  stdin: { contents: entry, loader: "tsx", resolveDir: process.cwd() },
  define: { "process.env.NODE_ENV": '"production"' },
  format: "iife",
  jsx: "automatic",
  write: false,
  bundle: true,
  plugins: [
    {
      name: "synthetic-capacitor",
      setup(b) {
        b.onResolve(
          { filter: /^@capacitor\/(core|local-notifications)$/ },
          () => ({ path: "bridge", namespace: "test" })
        );
        b.onLoad({ filter: /.*/, namespace: "test" }, () => ({
          contents: bridge,
          resolveDir: process.cwd(),
        }));
      },
    },
  ],
});

const site = createServer((req, res) => {
  if (req.url === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    res.end(outputFiles[0].contents);
  } else {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/app.js"></script>'
    );
  }
});
async function loopback(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

const origin = await loopback(site);
const key = randomBytes(16).toString("hex");
const relay = createRelay({
  setupHash: createHash("sha256").update(key).digest("base64url"),
  origins: [origin],
  pollMs: 2000,
});
let browser;
let delayUpload = false;
const receivedAck = Promise.withResolvers();
const allowAck = Promise.withResolvers();
const errors = [];
const requests = [];
const button = (page, name) => page.getByRole("button", { name, exact: true });
const start = (page) => button(page, "Включить на 30 минут");
const stop = (page) => button(page, "Остановить передачу в фоне");
const published = () =>
  requests.filter((path) => path === "/v1/publish").length;

try {
  const endpoint = await loopback(relay);
  browser = await chromium.launch();
  async function open(phone) {
    const page = await browser.newPage({
      locale: "ru-RU",
      hasTouch: phone,
      viewport: phone
        ? { width: 360, height: 800 }
        : { width: 1280, height: 900 },
    });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (err) => errors.push(err.message));
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (![origin, endpoint].includes(url.origin)) return route.abort();
      if (phone && url.origin === endpoint && request.method() === "POST") {
        requests.push(url.pathname);
        if (delayUpload && url.pathname === "/v1/publish") {
          delayUpload = false;
          // The real server already has this revision. Withhold its ACK until
          // the user has edited the diary and switched out of the WebView.
          const response = await route.fetch({
            maxRedirects: 0,
            timeout: 5000,
          });
          receivedAck.resolve((await response.json()).revision);
          await allowAck.promise;
          return route.fulfill({ response });
        }
      }
      return route.continue();
    });
    await page.goto(origin + (phone ? "/phone" : "/desktop"));
    await page.locator(".online-panel").waitFor();
    return page;
  }
  const phone = await open(true);
  const desktop = await open(false);
  const submit = (page) =>
    page.locator(".online-panel button[type=submit]").click();

  async function pair() {
    await phone.getByLabel("Адрес сервера обмена").fill(endpoint);
    await phone.getByLabel("Ключ владельца сервера").fill(key);
    await submit(phone);
    await button(phone, "Показать код").click();
    assert.equal(await start(phone).count(), 0);
    const code = await phone.locator(".online-code").innerText();
    await button(desktop, "На компьютере").click();
    await desktop.getByLabel("Адрес сервера обмена").fill(endpoint);
    await desktop.getByLabel("Код с телефона").fill(code);
    await submit(desktop);
    await desktop.getByText("6,7 ммоль/л", { exact: true }).waitFor();
    await phone.evaluate(() => window.dispatchEvent(new Event("online")));
    await start(phone).waitFor();
    assert.equal(await start(desktop).count(), 0);
    assert.equal(
      await phone.evaluate(() => window.inspect().background),
      false
    );
  }

  async function closed() {
    await phone
      .getByText(/Доступ закрыт. Сервер больше не выдаёт данные/)
      .waitFor();
    await desktop.getByText(/Доступ к каналу закрыт/).waitFor();
    assert.equal(await phone.evaluate(() => !!window.native.inspect()), false);
    assert.equal(
      await desktop.evaluate(() => !!window.inspect().received),
      false
    );
    assert.equal(await desktop.locator(".online-reading").count(), 0);
  }

  await pair();
  assert.equal(await phone.evaluate(() => window.audit.permission), 0);
  await start(phone).click();
  await phone.getByText(/Разрешите уведомления дневника/).waitFor();
  assert.equal(await phone.evaluate(() => window.audit.starts), 0);
  await phone.evaluate(() => {
    window.audit.allow = true;
  });
  await start(phone).click();
  await stop(phone).waitFor();
  const original = await phone.evaluate(() => window.native.inspect());
  assert.equal(original.owner, "selected");
  assert.deepEqual(
    original.pressure.map((p) => p.sys),
    [134]
  );
  assert.equal(original.glucose[0].mmol, 6.7);
  await stop(phone).click();
  await start(phone).waitFor();
  assert.equal(await phone.evaluate(() => !!window.native.inspect()), false);
  assert.equal(await phone.evaluate(() => window.inspect().paired), true);
  assert.ok(!requests.includes("/v1/revoke"));
  console.log(
    "PASS: protected pairing, explicit permission, denied permission and stop without revoking the channel"
  );

  await start(phone).click();
  await stop(phone).waitFor();
  delayUpload = true;
  const upload = phone.waitForRequest(
    (r) => r.method() === "POST" && r.url() === endpoint + "/v1/publish"
  );
  await phone.evaluate(() => window.dispatchEvent(new Event("online")));
  await upload;
  const acceptedRevision = await receivedAck.promise;
  assert.ok(Number.isSafeInteger(acceptedRevision));
  const before = published();
  await phone.evaluate(() => {
    window.visibility(true);
    window.removePressure();
  });
  await phone.waitForFunction(
    () => window.native.inspect()?.pressure.length === 0
  );
  allowAck.resolve();
  await phone.waitForFunction(
    (n) => window.native.inspect()?.revision === n,
    acceptedRevision
  );
  await phone.evaluate(() => window.dispatchEvent(new Event("online")));
  await phone.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
  assert.equal(
    published(),
    before,
    "a hidden WebView must not race the native publisher"
  );
  const latest = await phone.evaluate(() => window.native.inspect());
  assert.equal(
    latest.pressure.length,
    0,
    "a late ACK must not restore a deleted measurement"
  );
  const revision = await phone.evaluate(() => window.native.pulse());
  assert.equal(revision, acceptedRevision + 1);
  await desktop.waitForFunction(
    () => window.inspect().received?.background === true
  );
  await desktop.getByText("Телефон на связи в фоне", { exact: true }).waitFor();
  const shown = await desktop.evaluate(() => window.inspect().received);
  assert.equal(shown.sentAt, latest.sentAt);
  assert.equal(shown.glucose[0].ts, original.glucose[0].ts);
  assert.equal(shown.pressure.length, 0);
  assert.equal(published(), before + 1);
  await phone.evaluate(() => window.visibility(false));
  await desktop.waitForFunction(
    (n) =>
      window.inspect().revision > n && !window.inspect().received?.background,
    revision
  );
  assert.ok(await phone.evaluate(() => window.audit.checks > 0));
  assert.equal(await desktop.locator(".online-reading").count(), 1);
  console.log(
    "PASS: hidden handoff, deletion before ACK, encrypted background delivery, original times and resume"
  );

  await phone.evaluate(() => window.changeOwner("other-profile"));
  await closed();
  assert.equal(await phone.evaluate(() => window.audit.stops), 2);
  await phone.evaluate(() => window.changeOwner("selected"));
  await pair();
  await start(phone).click();
  await stop(phone).waitFor();
  await phone.evaluate(async () => {
    window.visibility(true);
    await window.native.stopFromNotification();
    window.visibility(false);
  });
  await start(phone).waitFor();
  assert.equal(await phone.evaluate(() => window.audit.starts), 3);
  await start(phone).click();
  await stop(phone).waitFor();
  await button(phone, "Закрыть доступ").click();
  await closed();
  const audit = await phone.evaluate(() => window.audit);
  assert.equal(audit.stops, 4);
  assert.deepEqual(audit.errors, []);
  assert.equal(requests.filter((path) => path === "/v1/revoke").length, 2);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: profile change, notification stop, explicit revocation and no cross-profile data"
  );
} finally {
  allowAck.resolve();
  await browser?.close();
  for (const server of [site, relay]) {
    server.close();
    server.closeAllConnections();
  }
}
