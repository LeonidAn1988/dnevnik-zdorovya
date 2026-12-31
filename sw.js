/**
 * Vite replaces these markers with every emitted chunk and public file,
 * including both offline catalogues, plus a digest of their contents.
 * This source is a template; vite.config.ts writes the final dist/sw.js.
 */
const BUILD_ID = '1aeca9425266b9858792'
const VERSION = '0.85.3'
const PRECACHE = ["./","./apple-touch-icon.png","./assets/index-BBfg_jjz.css","./assets/index-BbzftG8b.js","./assets/index-C7ni7s1H.js","./assets/index-i9U-iHVe.js","./assets/journal-sprig-B2Yt3N-E.webp","./assets/web-BrSm13uT.js","./assets/web-C3Ik0kcu.js","./assets/web-C3Sxob2z.js","./assets/web-CPUQQapj.js","./assets/web-CsOE5hzJ.js","./drugs.json","./fonts/Literata-OFL.txt","./fonts/Literata.ttf","./fonts/Roboto-OFL.txt","./fonts/Roboto.ttf","./fonts/RobotoCondensed-OFL.txt","./fonts/RobotoCondensed.ttf","./fonts/sources.json","./icon-192.png","./icon-512.png","./icon-maskable.svg","./icon.svg","./index.html","./manifest.webmanifest","./origin-migration.css","./origin-migration.html","./origin-migration.js","./supplements.json"]
const CACHE_PREFIX = 'omron-bp-v5:' + self.registration.scope + ':'
const CACHE = CACHE_PREFIX + BUILD_ID
const LEGACY_CACHE = 'omron-bp-v4'
const REVALIDATE = /\/(drugs|supplements)\.json$/

// Only an activated worker can confirm an update. A failed installation
// or an incomplete download must never prompt for a reload.
self.addEventListener('message', event => {
  if (event.data === 'diary-version' && event.ports[0]) {
    event.ports[0].postMessage({ version: VERSION, build: BUILD_ID })
  }
  if (event.data === 'diary-push-test' && event.ports[0]) {
    event.ports[0].postMessage({ supported: true })
  }
})

;"use strict";
(() => {
  // src/pwa/pushStore.ts
  function delivery(scope, change, record = "local") {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("diary.push.v1:" + scope, 1);
      open.onupgradeneeded = () => open.result.createObjectStore("state");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("state", "readwrite");
        db.close();
        const table = tx.objectStore("state");
        const get = table.get(record);
        let result;
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(tx.error ?? new Error("Push state unavailable"));
        get.onsuccess = () => {
          try {
            const [value, next] = change(get.result);
            result = value;
            if (next === null) table.delete(record);
            else if (next) table.put(next, record);
          } catch (error) {
            tx.abort();
            reject(error);
          }
        };
      };
    });
  }
  var PUSH_CHANGED = "diary.push.changed";
  function sameLinxConsent(a, b = a) {
    return !a.solo && !b.solo && !a.stopping && !b.stopping && a.binding === b.binding && !!a.device && a.device === b.device && !!a.pair && a.pair === b.pair && !!a.person && a.person === b.person && !!a.since && Number.isSafeInteger(a.since) && a.since > 0 && a.since === b.since;
  }
  function claim(state, nonce) {
    if (state.seen.includes(nonce)) return state;
    return { ...state, seen: [...state.seen.slice(-63), nonce] };
  }

  // src/pwa/monitorStore.ts
  var monitorTag = "diary-family";
  var monitorDelivery = (scope, change) => delivery(scope, change, "family-monitor");

  // src/pwa/relayEndpoint.ts
  var soloEndpoint = "https://sync.leo-workbench.msk.ru";

  // src/pwa/monitorWorker.ts
  async function stillDue({ binding, nonce, expiresAt }) {
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), Math.min(5e3, expiresAt - Date.now()));
    try {
      const response = await fetch(soloEndpoint + "/v2/family-check", {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        redirect: "error",
        headers: { Authorization: "Bearer " + binding, "Content-Type": "application/json" },
        body: JSON.stringify({ id: binding, nonce }),
        signal: controller.signal
      });
      return response.ok && (await response.json())?.ok === true;
    } catch {
      return false;
    } finally {
      clearTimeout(deadline);
    }
  }
  async function notifyMonitor(reg, wake) {
    const { binding, nonce, expiresAt } = wake;
    const permitted = (s) => !!s && s.phase === "active" && s.binding === binding && expiresAt > Date.now() && (s.expires === void 0 || s.expires > Date.now());
    const allowed = await monitorDelivery(reg.scope, (s) => [permitted(s) && !s.seen.includes(nonce)]);
    if (!allowed || !await stillDue(wake)) return;
    const claimed = await monitorDelivery(
      reg.scope,
      (s) => permitted(s) && !s.seen.includes(nonce) ? [true, { ...s, notice: { nonce, at: Date.now() }, seen: [...s.seen.slice(-63), nonce] }] : [false]
    );
    if (!claimed || expiresAt <= Date.now()) return;
    try {
      await reg.showNotification("\u0414\u043D\u0435\u0432\u043D\u0438\u043A \u0437\u0434\u043E\u0440\u043E\u0432\u044C\u044F", {
        body: "\u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0441\u0435\u043C\u0435\u0439\u043D\u044B\u0439 \u043C\u043E\u043D\u0438\u0442\u043E\u0440\u0438\u043D\u0433 \u0432 \u0434\u043D\u0435\u0432\u043D\u0438\u043A\u0435.",
        icon: new URL("icon-192.png", reg.scope).href,
        tag: monitorTag,
        data: { nonce },
        renotify: true
      });
    } catch (error) {
      await monitorDelivery(reg.scope, (s) => s?.binding === binding ? [null, {
        ...s,
        notice: s.notice?.nonce === nonce ? void 0 : s.notice,
        seen: s.seen.filter((item) => item !== nonce)
      }] : [null]);
      throw error;
    }
    if (!await monitorDelivery(reg.scope, (s) => [permitted(s) && s.notice?.nonce === nonce])) {
      for (const n of await reg.getNotifications({ tag: monitorTag })) if (n.data?.nonce === nonce) n.close();
    }
  }

  // src/pwa/worker.ts
  var worker = self;
  var { registration } = worker;
  async function diaryWindows() {
    const windows = await worker.clients.matchAll({ type: "window" });
    return windows.filter((c) => {
      const url = new URL(c.url);
      return [registration.scope, registration.scope + "index.html"].includes(url.origin + url.pathname);
    });
  }
  function valid(input, now) {
    if (!input || typeof input !== "object") return false;
    const p = input;
    if (p.v !== 1 || typeof p.binding !== "string" || !/^[\w-]{43}$/.test(p.binding) || typeof p.nonce !== "string" || !/^[\w-]{22}$/.test(p.nonce) || !Number.isSafeInteger(p.expiresAt) || p.expiresAt <= now)
      return false;
    return p.at === void 0 ? p.expiresAt <= now + 25e3 : Number.isSafeInteger(p.at) && p.at <= now + 5e3 && p.expiresAt === p.at + 6e4;
  }
  async function notify(input) {
    if (!valid(input, Date.now())) return;
    const { binding, nonce, at, expiresAt } = input;
    const plan = at !== void 0;
    const id = plan ? "at/" + at : nonce;
    const trial = (state) => !!state.solo && state.plan && state.trial?.nonce === nonce && state.trial.expiresAt >= Date.now() && (state.trial.at === void 0 || state.trial.expiresAt === expiresAt);
    const permitted = (state, owner2) => {
      if (!state || state.stopping || state.binding !== binding) return false;
      if (plan) return state.plan && state.times.includes(at);
      if (state.solo) return !owner2 && trial(state);
      const now = Date.now();
      return sameLinxConsent(state, owner2) && state.since !== void 0 && state.since <= now && (state.expires === void 0 || state.expires > now);
    };
    const accepted = await delivery(registration.scope, (state) => {
      if (!permitted(state) || expiresAt <= Date.now()) return [void 0];
      if (!plan && state.solo) {
        if (state.trial?.shownAt || state.seen.includes(id)) return [void 0];
        return [{ kind: "test" }, claim(state, id)];
      }
      const owner2 = plan ? void 0 : state;
      if (state.seen.includes(id)) return [{ kind: "already", owner: owner2 }];
      return [{ kind: "new", owner: owner2 }, owner2 && navigator.locks ? void 0 : claim(state, id)];
    });
    if (!accepted || expiresAt <= Date.now()) return;
    const { kind, owner } = accepted;
    const test = kind === "test";
    const tag = test ? "diary-test" : plan ? "diary-plan" : "diary-linx";
    try {
      await registration.showNotification("\u0414\u043D\u0435\u0432\u043D\u0438\u043A \u0437\u0434\u043E\u0440\u043E\u0432\u044C\u044F", {
        body: test ? "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0443\u0432\u0435\u0434\u043E\u043C\u043B\u0435\u043D\u0438\u0439. \u042D\u0442\u043E \u043F\u0440\u043E\u0431\u043D\u043E\u0435 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435." : plan ? "\u041E\u0442\u043A\u0440\u043E\u0439\u0442\u0435 \u0434\u043D\u0435\u0432\u043D\u0438\u043A \u0438 \u0441\u0432\u0435\u0440\u044C\u0442\u0435\u0441\u044C \u0441 \u043F\u043B\u0430\u043D\u043E\u043C \u043D\u0430 \u0441\u0435\u0433\u043E\u0434\u043D\u044F." : "\u041D\u043E\u0432\u043E\u0435 \u043F\u0440\u0435\u0434\u0443\u043F\u0440\u0435\u0436\u0434\u0435\u043D\u0438\u0435 \u0441 \u0442\u0435\u043B\u0435\u0444\u043E\u043D\u0430. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 LinX.",
        tag,
        icon: new URL("icon-192.png", registration.scope).href,
        data: { nonce },
        timestamp: Date.now(),
        renotify: kind !== "already",
        silent: kind === "already"
      });
    } catch (error) {
      if (kind !== "already" && !(owner && navigator.locks))
        await delivery(
          registration.scope,
          (state) => state?.binding === binding && (!owner || sameLinxConsent(state, owner)) ? [
            null,
            {
              ...state,
              seen: state.seen.filter((mark) => mark !== id),
              trial: test && state.trial?.nonce === nonce ? { ...state.trial, failure: "failed" } : state.trial
            }
          ] : [null]
        );
      throw error;
    }
    const shownAt = Date.now();
    if (!await delivery(registration.scope, (state) => {
      if (!permitted(state, owner) || test && !state.solo || Date.now() >= expiresAt) return [false];
      if (test && state.trial) return [true, { ...state, trial: { ...state.trial, shownAt } }];
      if (owner && kind === "new") return [true, { ...claim(state, id), linxShownAt: shownAt }];
      return [true];
    }) || Date.now() >= expiresAt) {
      for (const n of await registration.getNotifications({ tag })) if (n.data?.nonce === nonce) n.close();
    } else if (owner && kind === "new") {
      for (const tab of await diaryWindows()) tab.postMessage(PUSH_CHANGED);
    }
  }
  worker.addEventListener("message", (event) => {
    if (event.data === "diary-family-ready") event.ports[0]?.postMessage({ supported: true });
  });
  async function routePush(payload) {
    if (!valid(payload, Date.now())) return;
    if (payload.at === void 0 && await monitorDelivery(registration.scope, (s) => [s?.binding === payload.binding]))
      return notifyMonitor(registration, payload);
    return navigator.locks ? navigator.locks.request("diary-linx-notice", () => notify(payload)) : notify(payload);
  }
  worker.addEventListener("push", (event) => {
    let payload;
    try {
      payload = event.data?.json();
    } catch {
      return;
    }
    event.waitUntil(routePush(payload));
  });
  worker.addEventListener("notificationclick", (event) => {
    if (!["diary-plan", "diary-linx", "diary-test", monitorTag].includes(event.notification.tag)) return;
    const family = event.notification.tag === monitorTag;
    event.notification.close();
    event.waitUntil(
      (async () => {
        const [target] = await diaryWindows();
        if (target) {
          await target.focus();
          if (family) target.postMessage({ type: "family-monitor" });
        } else await worker.clients.openWindow(registration.scope + (family ? "#family-monitor" : ""));
      })()
    );
  });
})();


self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    try {
      // addAll commits the complete response set or fails installation. Do not
      // let a stale HTTP cache supply content for this new application version.
      await cache.addAll(PRECACHE.map(url => new Request(new URL(url, self.registration.scope), { cache: 'reload' })))
      await self.skipWaiting()
    } catch (error) {
      await caches.delete(CACHE)
      throw error
    }
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    const ours = keys.filter(key => key.startsWith(CACHE_PREFIX))
    // A still-open page can request an old lazy chunk after skipWaiting. Keep
    // the previous version as well; never remove another application's cache.
    // The old unscoped v4 cache is left alone: it can contain another base path.
    const previous = ours.filter(key => key !== CACHE).at(-1)
    await Promise.all(ours.filter(key => key !== CACHE && key !== previous).map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

async function previousResponse(request) {
  for (const key of await caches.keys()) {
    if (key !== CACHE && (key.startsWith(CACHE_PREFIX) || key === LEGACY_CACHE)) {
      const cached = await (await caches.open(key)).match(request)
      if (cached) return cached
    }
  }
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    // Keep online reloads fresh. Never overwrite an installed version's HTML
    // with a newer shell whose assets may not have finished downloading.
    event.respondWith(
      fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' })
        .then(response => {
          if (!response.ok) throw new Error('Navigation failed: ' + response.status)
          return response
        })
        .catch(() => caches.open(CACHE).then(cache => cache.match(new URL('./index.html', self.registration.scope)))),
    )
    return
  }

  const save = async response => {
    if (response.ok) {
      try {
        const cache = await caches.open(CACHE)
        await cache.put(request, response.clone())
      } catch { /* A full cache must not prevent a successful network response. */ }
    }
    return response
  }

  if (REVALIDATE.test(new URL(request.url).pathname)) {
    event.respondWith(caches.open(CACHE).then(async cache => {
      const cached = await cache.match(request)
      const fresh = fetch(request).then(save)
      if (!cached) return fresh
      event.waitUntil(fresh.catch(() => {}))
      return cached
    }))
    return
  }

  event.respondWith(caches.open(CACHE).then(async cache =>
    (await cache.match(request)) ?? (await previousResponse(request)) ?? fetch(request).then(save),
  ))
})
