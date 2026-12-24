/** Two trusted devices share one encrypted head. The process never holds a
 * whole diary, and only the CAS transaction can make staged chunks readable. */
import { createRequire } from 'node:module'
import { timingSafeEqual } from 'node:crypto'

const KiB = 1024
const MiB = KiB * KiB
const PART_BYTES = 360 * KiB + 28 // AES-GCM IV and tag
const MAX_BYTES = 64 * MiB
const MAX_PARTS = MAX_BYTES / (128 * KiB)
const MAX_ACCOUNTS = 16
const MAX_ACCOUNT_BYTES = 144 * MiB // a full replacement may coexist with the current head
const MAX_TOTAL_BYTES = 384 * MiB
const actions = ['create', 'invite', 'join', 'revoke', 'leave', 'read', 'missing', 'put', 'get', 'commit']
export const accountActions = new Set(actions.map(action => '/v2/' + action))

function sealed(text, limit) {
  if (typeof text !== 'string' || text.length > Math.ceil(limit / 3) * 4 || !/^[\w-]+$/.test(text)) throw 400
  const blob = Buffer.from(text, 'base64url')
  if (blob.length < 28 || blob.length > limit || blob.toString('base64url') !== text) throw 400
  return blob
}

function matches(hash, credential) {
  return !!hash && timingSafeEqual(credential, Buffer.from(hash, 'base64url'))
}

export function createAccounts({ accountDb, maxWaiters, pollMs, inviteMs, verifier, token, digest, respond }) {
  // v1-only installations need no SQLite runtime. The in-memory backend is
  // reserved for local integration tests and is never enabled by the CLI.
  if (!accountDb || (accountDb !== ':memory:' && !verifier)) throw Error('A protected account database is required.')
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const db = new DatabaseSync(accountDb, { enableDoubleQuotedStringLiterals: false })
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA synchronous=FULL;
    PRAGMA journal_mode=DELETE;
    PRAGMA cache_size=-2048;
    PRAGMA max_page_count=131072;
    PRAGMA temp_store=MEMORY;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, peer TEXT,
      invite TEXT UNIQUE, envelope TEXT, expires INTEGER,
      revision INTEGER NOT NULL DEFAULT 0, manifest TEXT
    );
    CREATE TABLE IF NOT EXISTS parts (
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL, data BLOB NOT NULL,
      staged INTEGER, PRIMARY KEY(account, name)
    );
  `)
  const account = db.prepare('SELECT * FROM accounts WHERE id=?')
  const invitation = db.prepare('SELECT id,owner,envelope,expires FROM accounts WHERE invite=? AND peer IS NULL')
  const insertAccount = db.prepare('INSERT INTO accounts (id,owner) VALUES(?,?)')
  const count = db.prepare('SELECT COUNT(*) AS n FROM accounts')
  const setCode = db.prepare('UPDATE accounts SET invite=?,envelope=?,expires=? WHERE id=?')
  const setPeer = db.prepare('UPDATE accounts SET invite=NULL,envelope=NULL,expires=NULL,peer=? WHERE id=?')
  const remove = db.prepare('DELETE FROM accounts WHERE id=?')
  const available = db.prepare('SELECT name, length(data) AS bytes FROM parts WHERE account=?')
  const diskUsage = db.prepare('SELECT SUM(length(data)) AS n FROM parts')
  const insertPart = db.prepare('INSERT INTO parts(account,name,data,staged) VALUES(?,?,?,?)')
  const touchPart = db.prepare('UPDATE parts SET staged=? WHERE account=? AND name=? AND staged IS NOT NULL')
  const getPart = db.prepare('SELECT data FROM parts WHERE account=? AND name=? AND staged IS NULL')
  const newHead = db.prepare('UPDATE accounts SET manifest=?,revision=revision+1 WHERE id=? AND revision=?')
  const prune = db.prepare('DELETE FROM parts WHERE account=? AND name NOT IN (SELECT value FROM json_each(?))')
  const promote = db.prepare('UPDATE parts SET staged=NULL WHERE account=? AND staged IS NOT NULL')
  const expireInvitation = db.prepare('UPDATE accounts SET invite=NULL,envelope=NULL,expires=NULL WHERE expires<=?')
  const expireParts = db.prepare('DELETE FROM parts WHERE staged<=?')
  const discardStaging = db.prepare('DELETE FROM parts WHERE account=? AND staged IS NOT NULL')
  function sweep() {
    expireInvitation.run(Date.now())
    expireParts.run(Date.now() - 3_600_000)
  }
  sweep()
  const gc = setInterval(() => { try { sweep() } catch { /* Retry without logging request or database contents. */ } }, 60_000).unref()
  const pending = new Map()

  function send(res, row, role, after) {
    if (!row || (role === 'peer' && !row.peer)) return respond(res, 410)
    const head = { revision: row.revision, peer: !!row.peer }
    if (after < row.revision) Object.assign(head, JSON.parse(row.manifest))
    respond(res, 200, head)
  }

  function wake(id) {
    const group = pending.get(id)
    if (!group) return
    pending.delete(id)
    const row = account.get(id)
    for (const w of group) {
      clearTimeout(w.timer)
      send(w.res, row, w.role, w.after)
    }
  }

  function wait(id, res, role, after) {
    const group = pending.get(id) ?? new Set()
    if (group.size >= maxWaiters) throw 429
    pending.set(id, group)
    const clear = () => {
      clearTimeout(w.timer)
      group.delete(w)
      if (!group.size && pending.get(id) === group) pending.delete(id)
    }
    const timer = setTimeout(() => {
      clear()
      try { send(res, account.get(id), role, after) } catch { respond(res, 503) }
    }, pollMs).unref()
    const w = { res, timer, role, after }
    group.add(w)
    res.once('close', clear)
    res.once('finish', clear)
  }

  // No await between checking a credential or revision and the SQLite write.
  // As in v1, only one relay process may serve the same state directory.
  function handle(action, body, credential, res) {
    const { id } = body
    if (action === 'create') {
      if (verifier && (typeof body.setup !== 'string' || !/^[a-f0-9]{32}$/.test(body.setup) ||
          !timingSafeEqual(digest(body.setup), verifier))) throw 403
      if (account.get(id)) throw 409
      if (count.get().n >= MAX_ACCOUNTS) throw 429
      insertAccount.run(id, credential.toString('base64url'))
      return respond(res, 201, { created: true })
    }
    if (action === 'join') {
      if (!matches(id, credential) || !token(body.device)) throw 410
      const code = invitation.get(id)
      if (!code || code.expires <= Date.now() || code.owner === body.device) throw 410
      setPeer.run(body.device, code.id)
      wake(code.id)
      return respond(res, 200, { envelope: code.envelope, id: code.id })
    }
    const row = account.get(id)
    if (!row) throw 410
    const owner = matches(row.owner, credential)
    if (!owner && !matches(row.peer, credential)) throw 410
    if (action === 'revoke' || action === 'invite') {
      if (!owner) throw 403
      if (action === 'invite') {
        if (!token(body.invite) || sealed(body.envelope, 114).length !== 114) throw 400
        if (row.peer || invitation.get(body.invite)) throw 409
        setCode.run(body.invite, body.envelope, Date.now() + inviteMs, id)
        return respond(res, 200, { ttl: inviteMs })
      }
    }
    if (action === 'revoke' || action === 'leave') {
      if (action === 'leave' && body.owner !== owner) throw 403
      if (action === 'leave' && owner) remove.run(id)
      else {
        setPeer.run(null, id)
        // A departing device must not be able to keep the staging quota full.
        // An in-flight owner commit can retry from the unchanged revision.
        discardStaging.run(id)
      }
      wake(id)
      return respond(res, 200, { revoked: true })
    }
    const { revision, name, names } = body
    if (!Number.isSafeInteger(revision) || revision < 0) throw 400
    if (action === 'read') {
      if (revision > row.revision) throw 409
      const role = owner ? 'owner' : 'peer'
      if (revision === row.revision && body.wait === true) return wait(id, res, role, revision)
      return send(res, row, role, revision)
    }
    if (revision !== row.revision) throw 409
    if (action === 'get') {
      if (!token(name)) throw 400
      const part = getPart.get(id, name)
      if (!part) throw 409
      const { buffer, byteOffset, byteLength } = part.data
      return respond(res, 200, { data: Buffer.from(buffer, byteOffset, byteLength).toString('base64url') })
    }
    const sizes = new Map(available.all(id).map(v => [v.name, v.bytes]))
    if (action === 'put') {
      if (!token(name)) throw 400
      const bytes = sealed(body.data, PART_BYTES)
      if (sizes.has(name)) {
        touchPart.run(Date.now(), id, name)
      } else {
        const used = [...sizes.values()].reduce((a,b) => a+b, 0)
        if (sizes.size >= MAX_PARTS * 3 || used + bytes.length > MAX_ACCOUNT_BYTES ||
            (diskUsage.get().n ?? 0) + bytes.length > MAX_TOTAL_BYTES) throw 413
        insertPart.run(id, name, bytes, Date.now())
      }
      return respond(res, 200, { stored: true })
    }
    if (!Array.isArray(names) || !names.length || names.length > MAX_PARTS || !names.every(token)) throw 400
    if (action === 'missing') return respond(res, 200, { missing: names.filter(n => !sizes.has(n)) })
    if (action !== 'commit' || sealed(body.proof, 28).length !== 28) throw 400
    if (names.some(n => !sizes.has(n))) throw 409
    if (names.reduce((n, k) => n + sizes.get(k) - 28, 0) > MAX_BYTES) throw 413
    db.exec('BEGIN IMMEDIATE')
    try {
      if (!newHead.run(JSON.stringify({ names, proof: body.proof }), id, revision).changes) throw 409
      prune.run(id, JSON.stringify(names))
      promote.run(id)
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
    wake(id)
    return respond(res, 200, { revision: revision + 1 })
  }
  return {
    handle(action, body, credential, res) {
      try { return handle(action, body, credential, res) }
      catch (error) {
        if (typeof error === 'number') throw error
        throw error?.errcode === 13 ? 413 : 503
      }
    },
    close() {
      clearInterval(gc)
      for (const group of pending.values()) for (const w of group) clearTimeout(w.timer)
      pending.clear()
      db.close()
    },
  }
}
