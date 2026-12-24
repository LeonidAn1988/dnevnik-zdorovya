import { useCallback, useEffect, useRef, useState } from 'react'
import { autoPaused, resumeAuto } from '../platform/web/account'

/** Проверяем и при запуске, и непосредственно перед фоновой записью.
 * Уведомление из соседней вкладки может прийти позже транзакции аккаунта. */
export function useAutoPause(channel: 'family' | 'backup', accountActive: boolean) {
  const active = useRef(accountActive)
  active.current = accountActive
  const serial = useRef(0)
  const [paused, setPaused] = useState(false)
  const allowed = useCallback(async () => {
    const generation = ++serial.current
    const blocked = active.current || (await autoPaused(channel).catch(() => true)) || active.current
    if (generation === serial.current) setPaused(blocked)
    return !blocked
  }, [channel])
  useEffect(() => {
    void allowed()
  }, [allowed, accountActive])

  const resume = useCallback(async () => {
    if (active.current) return false
    await resumeAuto(channel)
    return allowed()
  }, [channel, allowed])
  return { paused: accountActive || paused, allowed, resume }
}
