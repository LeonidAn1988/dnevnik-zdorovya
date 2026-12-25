import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { startOfDay } from '../logic/days'

// Короткая проверка сообщения, переключение вкладки и системное разрешение
// не должны каждый раз возвращать часы к полуночи.
const absence = 15 * 60_000
export function newVisit(left: number, now: number) {
  return now - left >= absence || startOfDay(now) !== startOfDay(left)
}

export function openingMinute(to: number, elapsed: number) {
  // Чуть задержаться на первом кадре, затем мягко затормозить у «Сейчас».
  // Утром путь короче. Даже в конце дня он занимает меньше 4,5 секунд.
  const duration = 1400 + 1.85 * to
  const x = Math.max(0, (elapsed - 230) / duration)
  if (x >= 1 || to === 0) return null
  return to * (x - 0.5 * Math.sin(2 * Math.PI * x) / (2 * Math.PI))
}

export type Opening = {
  owner: string
  day: number
  to: number
  started: number
  finish: () => void
}

/** Живёт в App, выше смены профиля, пересборки расписания и навигации. */
export function useDayOpening(ready: boolean, owner: string | null) {
  const first = useRef(true)
  const left = useRef<number | null>(null)
  const [opening, setOpening] = useState<Opening | null>(null)
  const finish = useCallback(() => setOpening(null), [])
  const skipForReminder = useCallback(() => {
    first.current = false
    left.current = null
    finish()
  }, [finish])

  useLayoutEffect(() => {
    if (!ready) return
    function hide() {
      left.current ??= Date.now()
      finish()
    }
    function show() {
      if (document.hidden) return
      const now = Date.now()
      const start = first.current || (left.current !== null && newVisit(left.current, now))
      first.current = false
      left.current = null
      if (!start || !owner || document.querySelector('dialog[open]') ||
          matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const local = new Date(now)
      const to = local.getHours() * 60 + local.getMinutes()
      if (to) setOpening({ owner, day: startOfDay(now), to, started: performance.now(), finish })
    }
    function visibility() {
      if (document.hidden) hide()
      else show()
    }
    show()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
    }
  }, [ready, owner, finish])

  useLayoutEffect(() => {
    if (opening && opening.owner !== owner) finish()
  }, [opening, owner, finish])
  return { opening: opening?.owner === owner ? opening : null, skipForReminder }
}

/** Меняется только пейзаж и стрелка. Расписание и датчик живут в настоящем. */
export function useOpeningMinute(opening: Opening | null, blocked: boolean) {
  const [shown, show] = useState(0)
  useLayoutEffect(() => {
    if (!opening) return
    if (blocked || document.hidden) {
      opening.finish()
      return
    }
    let frame = 0
    const { day, started, to, finish } = opening
    function stop() {
      cancelAnimationFrame(frame)
      finish()
    }
    function tick(time: number) {
      const current = openingMinute(to, time - started)
      if (current === null || document.hidden || startOfDay(Date.now()) !== day ||
          document.querySelector('dialog[open]')) {
        stop()
        return
      }
      show(current)
      frame = requestAnimationFrame(tick)
    }
    tick(performance.now())
    // Действие выполняется тем же касанием, без перехвата и смены фокуса.
    const events = ['pointerdown', 'keydown', 'wheel', 'click'] as const
    for (const event of events) window.addEventListener(event, stop, { capture: true, passive: true })
    return () => {
      cancelAnimationFrame(frame)
      for (const event of events) window.removeEventListener(event, stop, true)
    }
  }, [opening, blocked])
  return opening && !blocked ? shown : null
}
