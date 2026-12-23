// Run on the owner's computer. Copy only the verifier to the relay.
import { randomBytes, createHash } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'

const directory = process.argv[2]
if (!directory) throw new Error('Specify a new private directory outside the project.')
const parent = realpathSync(dirname(directory))
for (let dir = parent; dir !== parse(dir).root; dir = dirname(dir))
  if (existsSync(join(dir, '.git'))) throw new Error('Choose a directory outside version control.')
process.umask(0o077)
mkdirSync(directory, { mode: 0o700 })
const key = randomBytes(16).toString('hex')
const verifier = createHash('sha256').update(key).digest('base64url')
const options = { mode: 0o600, flag: 'wx' }
writeFileSync(join(directory, 'owner.txt'), key.match(/.{4}/g).join('-') + '\n', options)
writeFileSync(join(directory, 'verifier'), verifier + '\n', options)
