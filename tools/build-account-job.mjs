// The job page must not be part of the public app, service worker or Pages.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function buildAccountJob() {
  const bundle = await build({
    entryPoints: ['src/account/jobEntry.ts'],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome89',
    minify: true,
    legalComments: 'none',
    write: false,
  })
  const script = bundle.outputFiles[0].text
  if (/<\/script/i.test(script)) throw Error('Unexpected script boundary')
  const hash = createHash('sha256').update(script).digest('base64')
  const csp =
    "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src https:; script-src 'sha256-" +
    hash +
    "'"
  return (
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '"><script>' +
    script +
    '</script>'
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const output = resolve(process.argv[2])
  const html = await buildAccountJob()
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, html)
}
