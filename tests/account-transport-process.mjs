// CLI on a loopback-only process under the production V8 heap limit.
// No inherited verifier, real data or external requests.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile, fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { createRelay } from '../tools/online-relay/server.mjs'
import {
  createAccount,
  inviteDevice,
  joinAccount,
  writeAccount,
  readAccount,
  leaveAccount,
} from '../src/account/transport.ts'

const run = promisify(execFile)
const MiB = 1024 * 1024

if (process.argv[2] === 'child' && process.send) {
  const dir = process.argv[3]
  const server = createRelay({
    accountDb: join(dir, 'accounts.sqlite'),
    setupHash: readFileSync(join(dir, 'key', 'verifier'), 'utf8').trim(),
    origins: ['https://localhost', 'https://leonidan1988.github.io'],
  })
  server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }))
  process.once('message', () => {
    server.close(() => {
      process.send({ peak: process.resourceUsage().maxRSS })
      process.disconnect()
    })
    server.closeAllConnections()
  })
  process.once('disconnect', () => {
    if (server.listening) server.close()
  })
} else {
  const dir = mkdtempSync(join(tmpdir(), 'diary-relay-cli-'))
  let child
  try {
    await run(process.execPath, ['tools/online-relay/setup.mjs', join(dir, 'key')])
    const ownerFile = join(dir, 'key', 'owner.txt')
    child = fork(new URL(import.meta.url), ['child', dir], {
      execArgv: ['--max-old-space-size=32', '--max-semi-space-size=1'],
    })
    const [{ port }] = await once(child, 'message', { signal: AbortSignal.timeout(10_000) })
    const url = 'http://127.0.0.1:' + port
    const { stdout } = await run(process.execPath, ['tools/online-relay/verify-account.mjs', url, ownerFile], {
      timeout: 45_000,
    })
    const results = JSON.parse(stdout)
    assert(results.protected && results.deleted && results.revoked && results.conflict && results.bidirectional)
    console.log('CLI OK', results)

    const owner = await createAccount(url, readFileSync(ownerFile, 'utf8'))
    const peer = await joinAccount(url, await inviteDevice(owner))
    const bytes = process.argv.includes('--large') ? 24 * MiB : 3 * MiB
    for (let pass = 0; pass < 2; pass++) {
      const sender = pass ? peer : owner
      const receiver = pass ? owner : peer
      const data = randomBytes((3 * bytes) / 4).toString('base64')
      assert.equal(await writeAccount(sender, pass, data), pass + 1)
      assert.equal((await readAccount(receiver, pass, false)).data === data, true)
    }
    await leaveAccount(owner)
    const done = once(child, 'exit')
    child.send('stop')
    const [{ peak }] = await once(child, 'message', { signal: AbortSignal.timeout(10_000) })
    await done
    child = undefined
    console.log(
      'Peak process RSS under 32 MiB V8 old space limit, MiB',
      Math.ceil(peak / 1024),
      'snapshot MiB',
      bytes / MiB
    )
    const db = new DatabaseSync(join(dir, 'accounts.sqlite'), { readOnly: true })
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0)
      assert.equal(db.prepare('SELECT count(*) AS n FROM parts').get().n, 0)
    } finally {
      db.close()
    }
  } finally {
    child?.kill()
    rmSync(dir, { recursive: true, force: true })
  }
}
