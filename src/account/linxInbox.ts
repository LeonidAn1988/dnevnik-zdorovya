import { LIVE_MS, linxEvent, type LinxEvent } from './linx'

// Latest notification of each type, never a glucose history. A value is
// independent of every alert, including alerts with the same post time.
export function currentMessages(items: LinxEvent[], now: number, incoming?: LinxEvent) {
  const valid = items.filter((item) => linxEvent(item, now))
  if (!incoming || !linxEvent(incoming, now)) return valid
  const previous = valid.find((item) => item.alert === incoming.alert)
  if (previous && (previous.postedAt > incoming.postedAt || previous.nonce === incoming.nonce)) return valid
  return [incoming, ...valid.filter((item) => item.alert !== incoming.alert)].sort(
    (a, b) => Number(a.alert === 'none') - Number(b.alert === 'none') || b.postedAt - a.postedAt
  )
}

// Keep no text, profile names, warning types or numbers. The receiver can
// replay up to 32 encrypted messages when the tab is restored.
export const HIDDEN_KEY = 'diary.linX.hidden.v1'
type Mark = { nonce: string; until: number }
export function recentMarks(key: string, pair: string, now: number): Mark[] {
  const raw = JSON.parse(localStorage.getItem(key) ?? 'null')
  if (raw?.pair !== pair || !Array.isArray(raw?.marks)) return []
  return raw.marks.filter(
    (mark: Mark) =>
      typeof mark?.nonce === 'string' &&
      Number.isSafeInteger(mark.until) &&
      mark.until > now &&
      mark.until <= now + LIVE_MS + 5_000
  )
}
export function remember(key: string, pair: string, ...items: LinxEvent[]) {
  const marks = recentMarks(key, pair, Date.now()).filter(
    (mark) => !items.some((i) => i.nonce === mark.nonce)
  )
  for (const event of items) marks.push({ nonce: event.nonce, until: event.postedAt + LIVE_MS })
  // at/nonces keep an older tab on this origin from ringing for the same burst.
  const at = Math.max(...marks.map((mark) => mark.until)) - LIVE_MS
  const nonces = marks.filter((mark) => mark.until === at + LIVE_MS).map((mark) => mark.nonce)
  localStorage.setItem(key, JSON.stringify({ pair, marks: marks.slice(-64), at, nonces }))
}
export function hidden(pair: string, nonce: string) {
  try {
    return recentMarks(HIDDEN_KEY, pair, Date.now()).some((mark) => mark.nonce === nonce)
  } catch {
    return false
  }
}
