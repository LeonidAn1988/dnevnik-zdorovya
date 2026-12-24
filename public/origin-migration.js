'use strict';
(() => {
  // Deliberately separate from routine unencrypted diary export. No network
  // requests, all data and credentials stay encrypted by a user password.
  const database = 'omron-bp';
  const format = 'omron-origin-transfer/v1';
  const iterations = 600000;
  const utf8 = new TextEncoder();
  const decodeUtf8 = new TextDecoder('utf-8', { fatal: true });
  const keys = [
    'theme', 'textScale', 'density', 'interfaceStyle',
    'omron.yandex-token', 'omron.backup-password', 'omron.update-checked', 'diary.online.v1.generation'
  ];
  const storeVersions = {
    readings: 1, meta: 1, medicines: 3, tombstones: 4, regimens: 5,
    labs: 6, labPhotos: 7, cgmSessions: 8, cgmSamples: 8
  };
  const storePaths = {
    readings: 'id', meta: null, medicines: 'id', regimens: 'id', labs: 'id', tombstones: 'id',
    labPhotos: 'id', cgmSessions: 'sensor', cgmSamples: ['sensor', 'minute']
  };
  const labels = {
    readings: 'Измерения', medicines: 'Препараты', regimens: 'Курсы', labs: 'Анализы', labPhotos: 'Фото анализов',
    tombstones: 'Записи об удалении', cgmSessions: 'Датчики CGM', cgmSamples: 'Точки CGM', meta: 'Записи настроек'
  };
  const currentIndexes = {
    readings: [['kind','kind',false,false],['ts','ts',false,false],['user','user',false,false]],
    labPhotos: [['labId','labId',false,false]],
    cgmSessions: [['person','person',false,false],['reference','reference',true,false]],
    cgmSamples: [['person','person',false,false],['personSensorMeasuredAt',['person','sensor','measuredAt'],false,false]]
  };
  const $ = id => document.getElementById(id);
  const canonical = value => JSON.stringify(value);
  const fail = message => { throw new Error(message); };
  const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
  const same = (left, right) => canonical(left) === canonical(right);

  function base64(bytes) {
    let body = '';
    for (let i = 0; i < bytes.length; i += 8192) body += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(body);
  }
  function fromBase64(text) {
    if (typeof text !== 'string') fail('Повреждён файл переноса.');
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // Tagged serialization preserves undefined properties, dates, binary data and
  // the exact IDB keys, instead of treating Blob as an empty JSON object.
  async function pack(value, depth = 0) {
    if (depth > 80) fail('В дневнике слишком глубокая структура данных. Копия не создана.');
    if (value === undefined) return ['u'];
    if (value === null) return ['z'];
    if (typeof value === 'string') return ['s', value];
    if (typeof value === 'boolean') return ['b', value];
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return ['special', String(value)];
      return Object.is(value, -0) ? ['special', '-0'] : ['n', value];
    }
    if (typeof value === 'bigint') return ['big', String(value)];
    if (value instanceof Date) return ['date', value.toISOString()];
    if (value instanceof File) return ['file', value.name, value.type, value.lastModified, base64(new Uint8Array(await value.arrayBuffer()))];
    if (value instanceof Blob) return ['blob', value.type, base64(new Uint8Array(await value.arrayBuffer()))];
    if (value instanceof ArrayBuffer) return ['bytes', base64(new Uint8Array(value))];
    if (Array.isArray(value)) {
      const entries = [];
      for (const item of value) entries.push(await pack(item, depth + 1));
      return ['a', entries];
    }
    if (plain(value)) {
      const entries = [];
      for (const [key, item] of Object.entries(value)) entries.push([key, await pack(item, depth + 1)]);
      return ['o', entries];
    }
    fail('В дневнике обнаружен неподдерживаемый тип данных. Копия не создана.');
  }

  function unpack(value, depth = 0) {
    if (!Array.isArray(value) || depth > 80) fail('Повреждён файл переноса.');
    const [tag, part, last] = value;
    switch (tag) {
      case 'u': if (value.length === 1) return undefined; break;
      case 'z': if (value.length === 1) return null; break;
      case 's': if (value.length === 2 && typeof part === 'string') return part; break;
      case 'b': if (value.length === 2 && typeof part === 'boolean') return part; break;
      case 'n': if (value.length === 2 && Number.isFinite(part)) return part; break;
      case 'special': if (value.length === 2 && ['NaN','Infinity','-Infinity','-0'].includes(part)) return Number(part); break;
      case 'big': if (value.length === 2 && typeof part === 'string' && /^-?\d+$/.test(part)) return BigInt(part); break;
      case 'date': if (value.length === 2 && typeof part === 'string' && Number.isFinite(Date.parse(part))) return new Date(part); break;
      case 'file': if (value.length === 5 && typeof part === 'string' && typeof last === 'string' && Number.isFinite(value[3])) return new File([fromBase64(value[4])], part, { type: last, lastModified: value[3] }); break;
      case 'blob': if (value.length === 3 && typeof part === 'string') return new Blob([fromBase64(last)], { type: part }); break;
      case 'bytes': if (value.length === 2) return fromBase64(part).buffer; break;
      case 'a': if (value.length === 2 && Array.isArray(part)) return part.map(item => unpack(item, depth + 1)); break;
      case 'o': {
        if (value.length !== 2 || !Array.isArray(part)) break;
        const seen = new Set();
        const entries = part.map(entry => {
          if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || seen.has(entry[0])) fail('Повреждён файл переноса.');
          seen.add(entry[0]);
          return [entry[0], unpack(entry[1], depth + 1)];
        });
        return Object.fromEntries(entries);
      }
    }
    fail('Повреждён файл переноса.');
  }

  function existingDatabase() {
    return new Promise((resolve, reject) => {
      let missing = false, abandoned = false;
      const request = indexedDB.open(database);
      request.onupgradeneeded = () => { missing = true; request.transaction.abort(); };
      request.onsuccess = () => abandoned ? request.result.close() : resolve(request.result);
      request.onerror = () => missing ? resolve(null) : reject(request.error);
      request.onblocked = () => { abandoned = true; reject(new Error('Закройте остальные окна дневника и повторите.')); };
    });
  }

  const descriptor = store => ({
    name: store.name, keyPath: store.keyPath, autoIncrement: store.autoIncrement,
    indexes: Array.from(store.indexNames, name => {
      const index = store.index(name);
      return [name, index.keyPath, index.unique, index.multiEntry];
    })
  });

  async function readDatabase(db) {
    try {
      const captured = await new Promise((resolve, reject) => {
        const names = Array.from(db.objectStoreNames);
        if (!names.length) return reject(new Error('В этом браузере нет базы дневника.'));
        const tx = db.transaction(names, 'readonly');
        const stores = names.map(name => {
          const store = tx.objectStore(name);
          return { ...descriptor(store), keysRequest: store.getAllKeys(), rowsRequest: store.getAll() };
        });
        tx.oncomplete = () => resolve(stores.map(({ keysRequest, rowsRequest, ...schema }) => ({ ...schema, keys: keysRequest.result, values: rowsRequest.result })));
        tx.onabort = () => reject(tx.error ?? new Error('Не удалось прочитать базу дневника.'));
        tx.onerror = () => reject(tx.error);
      });
      const stores = [];
      for (const { keys, values, ...schema } of captured) {
        if (keys.length !== values.length) fail('Не удалось проверить полноту копии.');
        const rows = [];
        for (let i = 0; i < values.length; i++) rows.push([await pack(keys[i]), await pack(values[i])]);
        stores.push({ ...schema, rows });
      }
      return { version: db.version, stores };
    } finally { db.close(); }
  }

  function localValues() {
    return Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)]));
  }

  async function derive(password, salt) {
    if (typeof password !== 'string' || password.length < 12) fail('Укажите пароль длиной не менее 12 знаков.');
    const secret = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt']);
  }
  async function encrypt(payload, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await derive(password, salt);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(format) }, key, utf8.encode(canonical(payload))));
    return { format, salt: base64(salt), iv: base64(iv), ciphertext: base64(encrypted) };
  }
  async function decrypt(archive, password) {
    if (!plain(archive) || archive.format !== format) fail('Выбран не файл полного переноса Дневника здоровья.');
    const salt = fromBase64(archive.salt), iv = fromBase64(archive.iv), ciphertext = fromBase64(archive.ciphertext);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) fail('Повреждён файл переноса.');
    const key = await derive(password, salt);
    let decrypted;
    try { decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(format) }, key, ciphertext); }
    catch { fail('Пароль неверен или файл повреждён. Данные не изменены.'); }
    return JSON.parse(decodeUtf8.decode(decrypted));
  }

  function validate(payload) {
    if (!plain(payload) || typeof payload.source !== 'string' || typeof payload.created !== 'string' ||
      !plain(payload.database) || !plain(payload.local) || !Number.isInteger(payload.database.version) ||
      payload.database.version < 1 || payload.database.version > 9 || !Array.isArray(payload.database.stores)) {
      fail('Версия копии не поддерживается. Данные не изменены.');
    }
    const version = payload.database.version;
    const localNames = Object.keys(payload.local).sort();
    if (!same(localNames, [...keys].sort()) || Object.values(payload.local).some(value => value !== null && typeof value !== 'string')) fail('Не удалось проверить локальные настройки.');
    const expected = Object.entries(storeVersions).filter(([, introduced]) => introduced <= version).map(([name]) => name).sort();
    const names = payload.database.stores.map(store => store?.name);
    if (!same([...names].sort(), expected)) fail('Состав базы в копии не соответствует версии дневника.');
    return payload.database.stores.map(store => {
      if (!plain(store) || !same(store.keyPath, storePaths[store.name]) || store.autoIncrement !== false ||
        !Array.isArray(store.indexes) || !Array.isArray(store.rows)) fail('Не удалось проверить структуру дневника.');
      // On old versions the app itself creates any later indexes when it opens.
      const expectedIndexes = currentIndexes[store.name] ?? [];
      if (version === 9 && !same(store.indexes, expectedIndexes)) fail('Индекс базы не соответствует текущей версии.');
      if (!store.indexes.every(index => expectedIndexes.some(known => same(index, known)))) fail('Неизвестный индекс базы.');
      if (new Set(store.indexes.map(index => index[0])).size !== store.indexes.length) fail('Повторяющийся индекс базы.');
      const seen = new Set();
      const rows = store.rows.map(row => {
        if (!Array.isArray(row) || row.length !== 2) fail('Повреждён список записей базы.');
        const signature = canonical(row[0]);
        if (seen.has(signature)) fail('В копии есть повторяющиеся ключи.');
        seen.add(signature);
        const key = unpack(row[0]), value = unpack(row[1]);
        // Compare primary keys, including composite CGM keys, independently of
        // the value's serialization. Invalid keys are rejected by IDB.cmp.
        indexedDB.cmp(key, key);
        if (store.keyPath !== null) {
          const found = Array.isArray(store.keyPath) ? store.keyPath.map(part => value?.[part]) : value?.[store.keyPath];
          if (indexedDB.cmp(found, key) !== 0) fail('Ключ записи не соответствует данным.');
        }
        return { key, value };
      });
      return { ...store, rows };
    });
  }

  function writeRows(tx, stores) {
    for (const { name, keyPath, rows } of stores) {
      const store = tx.objectStore(name);
      for (const { key, value } of rows) {
        if (keyPath === null) store.add(value, key);
        else store.add(value);
      }
    }
  }

  function createDatabase(incoming, stores) {
    return new Promise((resolve, reject) => {
      let failure, created = false, abandoned = false;
      const request = indexedDB.open(database, incoming.version);
      request.onupgradeneeded = event => {
        const tx = request.transaction;
        if (abandoned || event.oldVersion !== 0) {
          failure = new Error('Дневник на новом адресе изменился. Откройте перенос снова.');
          tx.abort();
          return;
        }
        try {
          for (const { name, keyPath, autoIncrement, indexes } of stores) {
            const store = request.result.createObjectStore(name, { keyPath, autoIncrement });
            for (const [index, path, unique, multiEntry] of indexes) store.createIndex(index, path, { unique, multiEntry });
          }
          writeRows(tx, stores);
          created = true;
        } catch (error) { failure = error; tx.abort(); }
      };
      request.onblocked = () => { abandoned = true; reject(new Error('Закройте остальные окна дневника.')); };
      request.onerror = () => reject(failure ?? request.error);
      request.onsuccess = () => {
        request.result.close();
        if (created) resolve();
        else reject(new Error('На новом адресе уже появилась база. Повторите проверку.'));
      };
    });
  }

  // The installed iOS app creates an install ID and a default "Я" profile
  // before the onboarding screen. Only this exact generated placeholder may
  // be replaced. The values match DEFAULT_SETTINGS and firstPerson() in the
  // 0.62 web app. Changed or newer defaults are intentionally refused until
  // the fresh-bootstrap test confirms them.
  function freshDefaults(install) {
    const person = 'p' + install;
    return {
      pairingKey: 'deadbeaf12341234deadbeaf12341234',
      userNames: { 1: 'Пользователь 1', 2: 'Пользователь 2' },
      activeUser: 1, people: [{ id: person, name: 'Я', deviceUser: 1 }], activePerson: person,
      targetSys: 135, targetDia: 85, glucoseFastingMax: 7, glucosePostMealMax: 10, glucoseLow: 3.9,
      trackGlucose: false, theme: 'auto', textScale: 'normal', density: 'normal', interfaceStyle: 'rhythm',
      sections: { overview: true, bp: true, glucose: true, intake: true, cabinet: true }, startTab: 'overview',
      supplyWarningDays: 7, expiryWarningDays: 7, remindersOn: false, reminderSound: 'kolokolchik',
      measureRemindOn: false, remindersRepeat: true,
      intakeTimes: { morning: '08:00', day: '13:00', evening: '19:00', night: '22:00' },
      onboarded: false, nudgesUntil: { backup: 0, cabinet: 0 }, backupEncrypt: false,
      backupLastAt: null, backupLastCount: 0
    };
  }
  function sameTree(a, b) {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' ||
      Array.isArray(a) !== Array.isArray(b) || (!Array.isArray(a) && (!plain(a) || !plain(b)))) return false;
    const fields = Object.keys(a);
    return fields.length === Object.keys(b).length && fields.every(key => Object.hasOwn(b, key) && sameTree(a[key], b[key]));
  }
  function freshPlaceholder(current, local) {
    if (!current || current.version !== 9 || current.stores.some(store => store.name !== 'meta' && store.rows.length)) return false;
    const meta = current.stores.find(store => store.name === 'meta');
    if (!meta || meta.rows.length !== 2) return false;
    const records = Object.fromEntries(meta.rows.map(([key, value]) => [unpack(key), unpack(value)]));
    const install = records.install;
    return same(Object.keys(records).sort(), ['install','settings']) && typeof install === 'string' && /^i[a-z0-9]+$/.test(install) &&
      sameTree(records.settings, freshDefaults(install)) && keys.every(name => local[name] === null ||
        (name === 'interfaceStyle' && local[name] === 'rhythm'));
  }

  function fillUnusedDatabase(db, incoming, stores, expected, expectedLocal) {
    return new Promise((resolve, reject) => {
      if (db.version !== incoming.version || !same(Array.from(db.objectStoreNames), stores.map(store => store.name))) {
        db.close(); return reject(new Error('Новая база изменилась во время проверки. Повторите перенос.'));
      }
      const tx = db.transaction(stores.map(store => store.name), 'readwrite');
      let failure;
      const abort = message => { failure = message; tx.abort(); };
      const requests = [];
      for (const { rows, ...schema } of stores) {
        if (!same(descriptor(tx.objectStore(schema.name)), schema)) {
          tx.onabort = () => { db.close(); reject(new Error('Схема новой базы изменилась. Восстановление остановлено.')); };
          tx.abort(); return;
        }
        const store = tx.objectStore(schema.name);
        const baseline = expected.stores.find(item => item.name === schema.name).rows;
        // Recheck every key and value in this same exclusive transaction.
        // A newly created medical record or changed setting aborts everything.
        requests.push({ request: store.getAllKeys(), expected: baseline.map(([key]) => unpack(key)) });
        requests.push({ request: store.getAll(), expected: baseline.map(([,value]) => unpack(value)) });
      }
      let pending = requests.length;
      for (const { request, expected: rows } of requests) request.onsuccess = () => {
        if (!sameTree(request.result, rows)) return abort(new Error('На новом адресе появились записи или изменились настройки. Операция остановлена.'));
        if (--pending === 0) {
          try {
            if (!same(localValues(), expectedLocal)) return abort(new Error('Настройки изменились во время проверки. Операция остановлена.'));
            // Exactly the two generated placeholder rows are removed; all
            // medical stores have just been proved empty within this tx.
            if (expected.stores.find(store => store.name === 'meta').rows.length === 2) {
              tx.objectStore('meta').delete('install');
              tx.objectStore('meta').delete('settings');
            }
            writeRows(tx, stores);
          } catch (error) { abort(error); }
        }
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(failure ?? tx.error ?? new Error('Восстановление не завершено.')); };
    });
  }

  const schemaOf = db => ({ version: db.version, stores: db.stores.map(({ rows, ...schema }) => schema) });

  const resumeKey = 'diary.origin-transfer.resume.v1';
  async function digestDatabase(db) {
    return base64(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(canonical(db)))));
  }
  function resumeAllowed(marker) {
    try { return sessionStorage.getItem(resumeKey) === marker; }
    catch { return false; }
  }
  function rememberResume(marker) {
    try { sessionStorage.setItem(resumeKey, marker); }
    catch { /* The full medical database is never discarded for this marker. */ }
  }
  function forgetResume() {
    try { sessionStorage.removeItem(resumeKey); } catch { /* Optional retry marker. */ }
  }

  async function restore(payload) {
    const stores = validate(payload);
    const before = localValues();
    const db = await existingDatabase();
    const current = db ? await readDatabase(db) : null;
    const placeholder = freshPlaceholder(current, before);
    const exact = current && same(current, payload.database);
    const marker = await digestDatabase(payload.database);
    // The marker enables a retry only after this helper itself accepted a
    // generated placeholder and the medical DB now exactly matches the archive.
    const canReplaceStyle = placeholder || (exact && resumeAllowed(marker));
    for (const name of keys) {
      const present = before[name], incoming = payload.local[name];
      if (present !== null && present !== incoming && !(canReplaceStyle && name === 'interfaceStyle' && present === 'rhythm')) {
        fail('На новом адресе уже есть отличающиеся настройки. Сначала сохраните отдельную копию этого дневника.');
      }
    }
    if (!current) await createDatabase(payload.database, stores);
    else if (!exact) {
      if (!same(schemaOf(current), schemaOf(payload.database)) || (!placeholder && current.stores.some(store => store.rows.length))) {
        fail('На новом адресе уже есть другая база. Восстановление остановлено; исходные данные сохранены.');
      }
      if (placeholder) rememberResume(marker);
      const reopened = await existingDatabase();
      if (!reopened) fail('Новая база изменилась во время проверки. Повторите перенос.');
      try { await fillUnusedDatabase(reopened, payload.database, stores, current, before); }
      catch (error) { if (placeholder) forgetResume(); throw error; }
    }
    const restored = await existingDatabase();
    if (!restored || !same(await readDatabase(restored), payload.database)) fail('Записи не удалось сверить полностью. Сохраните исходный файл и повторите перенос.');
    const written = [];
    try {
      for (const name of keys) {
        const incoming = payload.local[name];
        const present = localStorage.getItem(name);
        if (present === incoming) continue;
        if (present !== null && !(canReplaceStyle && name === 'interfaceStyle' && present === 'rhythm')) fail('Настройки изменились во время восстановления.');
        if (incoming === null) localStorage.removeItem(name);
        else localStorage.setItem(name, incoming);
        written.push({ name, previous: present });
      }
      if (!same(localValues(), payload.local)) fail('Не удалось проверить локальные настройки.');
    } catch (error) {
      for (const { name, previous } of written) {
        if (localStorage.getItem(name) !== payload.local[name]) continue;
        if (previous === null) localStorage.removeItem(name);
        else localStorage.setItem(name, previous);
      }
      fail('Записи базы восстановлены, настройки ещё нет. Сохраните исходный файл, закройте другие окна и повторите импорт для этой же базы.');
    }
    forgetResume();
    return payload.database;
  }

  function summary(db) {
    return db.stores.map(store => `${labels[store.name] ?? store.name} — ${store.rows.length}`).join('\n');
  }
  function report(name, message, error = false) {
    const field = $(name + '-result');
    field.hidden = false;
    field.classList.toggle('error', error);
    field.textContent = message;
  }
  function message(error) { return error instanceof Error ? error.message : 'Операцию не удалось завершить. Сохраните исходную копию.'; }
  async function protect(name, operation) {
    const buttons = ['export-button','import-button'].map($);
    for (const button of buttons) button.disabled = true;
    report(name, 'Выполняется проверка…');
    try { await operation(); }
    catch (error) { report(name, message(error), true); }
    finally { for (const button of buttons) button.disabled = false; }
  }

  $('address').textContent = location.origin;
  $('destination').hidden = location.origin === 'https://health.leo-workbench.msk.ru';
  $('export-form').addEventListener('submit', event => {
    event.preventDefault();
    void protect('export', async () => {
      const password = $('export-password').value;
      if (password !== $('export-repeat').value) fail('Введённые пароли не совпадают.');
      const db = await existingDatabase();
      if (!db) fail('В этом браузере и по этому адресу ещё нет базы дневника.');
      const snapshot = await readDatabase(db);
      const payload = { source: location.origin, created: new Date().toISOString(), database: snapshot, local: localValues() };
      validate(payload);
      const archive = await encrypt(payload, password);
      // Verify authenticated encryption while no unencrypted data leaves memory.
      if (!same(await decrypt(archive, password), payload)) fail('Не удалось сверить зашифрованную копию.');
      const url = URL.createObjectURL(new Blob([canonical(archive)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'дневник-полный-перенос-' + new Date().toISOString().slice(0,10) + '.json';
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      $('export-password').value = ''; $('export-repeat').value = '';
      report('export', 'Файл сформирован и проверен. Проверьте, что он сохранён в Загрузках.\n\n' + summary(snapshot));
    });
  });
  $('import-form').addEventListener('submit', event => {
    event.preventDefault();
    void protect('import', async () => {
      const file = $('import-file').files?.[0];
      if (!file) fail('Выберите зашифрованный файл переноса.');
      if (!$('replace-device').checked) fail('Закройте остальные вкладки и подтвердите замену адреса.');
      const payload = await decrypt(JSON.parse(await file.text()), $('import-password').value);
      const db = await restore(payload);
      $('import-password').value = '';
      report('import', 'Восстановление завершено. Все записи и настройки сверены с копией.\n\n' + summary(db) + '\n\nОткройте дневник ниже и сверьте профили.');
    });
  });
})();
