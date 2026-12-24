import { liveAccount } from '../platform/web/account'
import { AccountError, sendEvent, validAccountLink } from './transport'

export const LIVE_MS = 180_000
export interface LinxEvent {
  person: string
  postedAt: number
  receivedAt: number
  measuredAt?: number
  value?: number
  unit?: 'mmol/L' | 'mg/dL'
  alert: 'low' | 'high' | 'signal' | 'none'
  nonce: string
}

// This is an echo of a notification, never an authenticated sensor sample.
// Never derive a glucose warning from a number or a time from the post time.
export function linxEvent(input: unknown, now: number): LinxEvent | null {
  if (!input || typeof input !== 'object') return null
  const { person, postedAt, receivedAt, measuredAt, value, unit, alert, nonce } = input as LinxEvent
  if (
    typeof person !== 'string' ||
    !person ||
    person.length > 128 ||
    typeof nonce !== 'string' ||
    !/^[\w-]{22}$/.test(nonce) ||
    !Number.isSafeInteger(postedAt) ||
    !Number.isSafeInteger(receivedAt) ||
    postedAt > receivedAt ||
    receivedAt > now + 5_000 ||
    now - postedAt >= LIVE_MS ||
    (measuredAt !== undefined &&
      (!Number.isSafeInteger(measuredAt) || measuredAt > postedAt || now - measuredAt >= LIVE_MS))
  )
    return null
  if (alert === 'none') {
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value <= 0 ||
      !(unit === 'mmol/L' ? value < 1000 : unit === 'mg/dL' && value < 10000 && Number.isInteger(value))
    )
      return null
  } else if (
    (alert !== 'low' && alert !== 'high' && alert !== 'signal') ||
    unit !== undefined ||
    value !== undefined
  )
    return null
  return { person, postedAt, receivedAt, measuredAt, value, unit, alert, nonce }
}

export async function sendLinx(device: string, pair: string, raw: unknown, signal: AbortSignal) {
  try {
    const event = linxEvent(raw, Date.now())
    if (!event) return 'expired'
    const link = await liveAccount(device, event.person)
    if (!link || !validAccountLink(link) || !link.endpoint.startsWith('https://')) return 'disabled'
    if (signal.aborted) return 'retry'
    if (!linxEvent(event, Date.now())) return 'expired'
    await sendEvent(link, pair, event.nonce, event, signal)
    return 'sent'
  } catch (error) {
    if (error instanceof AccountError && ['revoked', 'conflict'].includes(error.code)) return 'disabled'
    return 'retry'
  }
}
