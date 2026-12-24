import { liveAccount } from '../platform/web/account'
import { linxEvent, type LinxEvent } from './linx'
import { AccountError, sendEvent, watchRecent } from './transport'
import { CHECK_MS, deliveryCheck } from './linxCheck'
import { hidden, recentMarks, remember } from './linxInbox'

export const LIVE_PREF = 'diary.linX.receive.v1'
export interface Receiver {
  device: string
  person: string
  pair: string
  since: number
  notices: boolean
}

export function preference(): Receiver | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(LIVE_PREF) ?? 'null')
    if (
      data &&
      typeof data.device === 'string' &&
      typeof data.person === 'string' &&
      typeof data.pair === 'string' &&
      /^[\w-]{43}$/.test(data.pair) &&
      Number.isSafeInteger(data.since) &&
      typeof data.notices === 'boolean'
    )
      return data
  } catch {
    // No browser storage permission means no receiving permission.
  }
}

export function matches(pref: Receiver) {
  const current = preference()
  return (
    current?.device === pref.device &&
    current.person === pref.person &&
    current.pair === pref.pair &&
    current.since === pref.since
  )
}

// A desktop alert contains neither an identity nor a medical value. Claim
// each event once across windows, including reloads. No system alarm for
// numbers alone or for backlogged, expired or future posts.
export async function desktopAlert(
  pref: Receiver,
  event: LinxEvent,
  signal: AbortSignal,
  burst: LinxEvent[] = [event]
) {
  if (event.alert === 'none' || typeof Notification === 'undefined' || Notification.permission !== 'granted')
    return
  const allowed = () => {
    const age = Date.now() - event.postedAt
    return (
      age >= 0 &&
      age < 60_000 &&
      !signal.aborted &&
      matches(pref) &&
      preference()?.notices &&
      Notification.permission === 'granted'
    )
  }
  const life = (close: () => void) => {
    if (!allowed()) {
      close()
      return
    }
    signal.addEventListener('abort', close, { once: true })
    setTimeout(() => {
      signal.removeEventListener('abort', close)
      close()
    }, 60_000 - (Date.now() - event.postedAt))
  }
  const show = async () => {
    if (!allowed()) return
    const key = LIVE_PREF + '.last'
    const last = JSON.parse(localStorage.getItem(key) ?? 'null')
    // Preserve claims written by a previously open 0.63 tab.
    const group = last?.pair === pref.pair && last.at === event.postedAt ? last.nonces ?? [] : []
    if (
      recentMarks(key, pref.pair, Date.now()).some((mark) => mark.nonce === event.nonce) ||
      hidden(pref.pair, event.nonce)
    )
      return
    if ((!last?.marks && last?.pair === pref.pair && last.at > event.postedAt) || group.includes(event.nonce))
      return
    const title = 'Дневник здоровья'
    const options = { body: 'Новое предупреждение с телефона. Проверьте LinX.', tag: 'diary-linx' }
    try {
      const notice = new Notification(title, options)
      const close = () => notice.close()
      notice.onclick = () => {
        window.focus()
        close()
      }
      life(close)
    } catch {
      const service = await navigator.serviceWorker?.getRegistration()
      if (!service) throw new Error('system notices unavailable')
      if (!allowed()) return
      await service.showNotification(title, { ...options, data: { nonce: event.nonce } })
      life(() => {
        void service
          .getNotifications({ tag: options.tag })
          .then((list) => {
            for (const n of list) if (n.data?.nonce === event.nonce) n.close()
          })
          .catch(() => undefined)
      })
    }
    remember(key, pref.pair, ...burst)
  }
  if (navigator.locks) await navigator.locks.request('diary-linx-notice', show)
  else await show()
}

type Result = 'online' | 'offline' | 'ended' | 'invalid' | 'clock' | 'notice' | 'check'
export function receiveLinx(pref: Receiver, update: (result: Result, event?: LinxEvent) => void) {
  const session = new AbortController()
  let cursor = ''
  const latest = new Map<LinxEvent['alert'], number>()
  const seen = new Set<string>()
  let backoff = 0
  let timer: ReturnType<typeof setTimeout>
  let pending: AbortController | undefined
  const run = async () => {
    if (session.signal.aborted || pending || !matches(pref)) return
    const request = (pending = new AbortController())
    try {
      const link = await liveAccount(pref.device, pref.person)
      if (!link) throw new AccountError('revoked')
      if (request.signal.aborted) return
      const started = Date.now()
      const rows = await watchRecent(link, pref.pair, cursor, request.signal)
      if (request.signal.aborted || !matches(pref)) return
      backoff = 0
      if (rows.length) {
        const batch = new Map<LinxEvent['alert'], LinxEvent>()
        const checks = []
        let problem: 'invalid' | 'clock' | undefined
        for (const { nonce, event: raw } of rows) {
          if (seen.has(nonce)) continue
          const check = deliveryCheck(raw, nonce)
          if (check) {
            const age = Date.now() - check.at
            if (
              check.kind === 'linx-check' &&
              check.person === pref.person &&
              check.at >= pref.since &&
              age >= -5000 &&
              age < CHECK_MS
            )
              checks.push(check)
            continue
          }
          const event = linxEvent(raw, Date.now())
          if (!event || event.nonce !== nonce) {
            problem = !raw || event ? 'invalid' : 'clock'
            continue
          }
          if (event.person !== pref.person || event.postedAt < pref.since) continue
          const last = batch.get(event.alert)?.postedAt ?? latest.get(event.alert) ?? 0
          if (event.postedAt >= last) batch.set(event.alert, event)
        }
        // Revalidate before publishing this batch. Never move a cursor past a
        // suspended access check or advance it in an aborted poll.
        if (batch.size || checks.length) {
          if (!(await liveAccount(pref.device, pref.person))) throw new AccountError('revoked')
          if (request.signal.aborted || !matches(pref)) return
        }
        if (problem) update(problem)
        for (const check of checks) {
          if (Date.now() - check.at >= CHECK_MS) continue
          update('check')
          // Identical nonce in the opposite direction lets multiple tabs
          // acknowledge a single challenge without flooding the phone.
          void sendEvent(
            link,
            pref.pair,
            check.nonce,
            { ...check, kind: 'linx-receipt' },
            session.signal
          ).catch(() => {
            /* The phone reports an unconfirmed round trip. */
          })
        }
        const warnings: LinxEvent[] = []
        for (const event of batch.values()) {
          if (!linxEvent(event, Date.now())) continue
          latest.set(event.alert, event.postedAt)
          update('online', event)
          const age = Date.now() - event.postedAt
          if (event.alert !== 'none' && age >= 0 && age < 60_000 && !hidden(pref.pair, event.nonce))
            warnings.push(event)
        }
        // One generic OS notice per burst. All distinct signals remain in the UI.
        const newest = warnings.sort((a, b) => b.postedAt - a.postedAt)[0]
        if (newest)
          void desktopAlert(pref, newest, session.signal, warnings).catch(() => {
            if (!session.signal.aborted) update('notice')
          })
        for (const row of rows) {
          seen.add(row.nonce)
          if (seen.size > 256) seen.delete(seen.values().next().value!)
          cursor = row.nonce
        }
      } else {
        // Bound retries even if an intermediary returns an immediate empty response.
        if (Date.now() - started < 250) backoff = 500
        update('online')
      }
    } catch (error) {
      if (request.signal.aborted) return
      if (error instanceof AccountError && ['conflict', 'revoked'].includes(error.code)) {
        if (matches(pref)) {
          update('ended')
          localStorage.removeItem(LIVE_PREF)
        }
        session.abort()
        return
      }
      backoff = Math.min(15_000, backoff ? backoff * 2 : 800)
      update(error instanceof AccountError && error.code === 'invalid' ? 'invalid' : 'offline')
    } finally {
      if (pending === request) {
        pending = undefined
        if (!session.signal.aborted) {
          // A chain of timers in a background tab can be throttled to minutes.
          // A completed long poll already yielded to I/O. Re-arm it directly.
          if (backoff) timer = setTimeout(run, backoff)
          else void run()
        }
      }
    }
  }
  const restart = () => {
    clearTimeout(timer)
    pending?.abort()
    pending = undefined
    void run()
  }
  // An enabled receiver keeps one long poll while the tab is hidden.
  // Browsers can freeze tabs entirely. Resume immediately on wake.
  const wake = () => {
    if (!document.hidden) restart()
  }
  window.addEventListener('online', restart)
  window.addEventListener('pageshow', restart)
  document.addEventListener('visibilitychange', wake)
  void run()
  return () => {
    session.abort()
    clearTimeout(timer)
    pending?.abort()
    window.removeEventListener('online', restart)
    window.removeEventListener('pageshow', restart)
    document.removeEventListener('visibilitychange', wake)
  }
}
