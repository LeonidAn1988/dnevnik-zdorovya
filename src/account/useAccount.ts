import { useCallback, useEffect, useRef, useState } from 'react'
import { AccountController, type Action, type Status } from './controller'

export function useAccount(ready: boolean, apply: () => Promise<void>) {
  const [status, setStatus] = useState<Status>({ connected: false })
  const controller = useRef<AccountController | null>(null)
  useEffect(() => {
    if (!ready) return
    const session = new AccountController(setStatus, apply)
    controller.current = session
    return session.start()
  }, [ready, apply])
  const send = useCallback((action: Action) => controller.current?.dispatch(action), [])
  return { status, send }
}
