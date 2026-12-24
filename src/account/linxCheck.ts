import { liveAccount } from '../platform/web/account'
import { activePair, sendEvent, watchRecent } from './transport'

// A one-shot round trip between two paired apps. This never exercises the
// notification listener, creates a measurement or triggers an OS alarm.
export const CHECK_MS = 20_000
type Check = { kind: 'linx-check' | 'linx-receipt'; person: string; at: number; nonce: string }

export function deliveryCheck(value: unknown, nonce: string): Check | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as Check
  if (
    (item.kind === 'linx-check' || item.kind === 'linx-receipt') &&
    item.nonce === nonce &&
    /^[\w-]{22}$/.test(nonce) &&
    typeof item.person === 'string' &&
    item.person.length > 0 &&
    item.person.length <= 128 &&
    Number.isSafeInteger(item.at) &&
    Object.keys(value).length === 4
  )
    return item
}

export async function testDelivery(device: string, person: string, signal: AbortSignal) {
  const started = performance.now()
  const link = await liveAccount(device, person)
  if (!link || signal.aborted) throw Error()
  const pair = await activePair(link, signal)
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
  const check: Check = { kind: 'linx-check', nonce, person, at: Date.now() }
  if (!(await liveAccount(device, person)) || signal.aborted) throw Error()
  await sendEvent(link, pair, nonce, check, signal)
  let after = ''
  while (!signal.aborted && performance.now() - started < CHECK_MS) {
    const rows = await watchRecent(link, pair, after, signal)
    for (const row of rows) {
      after = row.nonce
      const answer = deliveryCheck(row.event, row.nonce)
      if (
        answer?.kind !== 'linx-receipt' ||
        answer.nonce !== nonce ||
        answer.person !== person ||
        answer.at !== check.at
      )
        continue
      if (!(await liveAccount(device, person)) || signal.aborted) throw Error()
      const elapsed = Math.round(performance.now() - started)
      if (elapsed < CHECK_MS && Date.now() - check.at < CHECK_MS) return elapsed
      throw Error()
    }
  }
  throw Error()
}
