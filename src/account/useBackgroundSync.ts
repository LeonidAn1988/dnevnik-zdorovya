import { Capacitor, registerPlugin } from '@capacitor/core'
import { useEffect, useRef, useState } from 'react'
import { onDiaryWrite } from '../platform/web/diaryWrites'

type Result = 'done' | 'review' | 'retry' | 'invalid' | 'disconnected' | 'reminders'
type Schedule = { enabled: boolean; lastRun?: number; result?: Result }
type Method = 'start' | 'stop' | 'status' | 'request'
type Scheduler = Record<Method, (args: { device: string }) => Promise<Schedule>>
type View = Partial<Schedule> & { device: string; busy?: boolean; error?: string }

const plugin = registerPlugin<Scheduler>('AccountSyncJobs')
const supported = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AccountSyncJobs')

// The native side keeps consent across restarts. Reading its status, mounting
// React, or saving an edit must never turn it on. Only an explicit tap can.
export function useBackgroundSync(device?: string) {
  const [view, setView] = useState<View>()
  const session = useRef<{ device: string; run: (method: Method) => void } | undefined>(undefined)
  const previous = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!supported) return
    const old = previous.current
    previous.current = device
    if (old && old !== device) void plugin.stop({ device: old }).catch(() => undefined)
    if (!device) return
    let disposed = false
    let toggling = false
    let enabled = false
    let sequence = 0
    const run = async (method: Method) => {
      if (disposed || toggling || (method === 'request' && !enabled)) return
      const id = ++sequence
      toggling = method === 'start' || method === 'stop'
      if (toggling) setView((v) => ({ ...v, device, busy: true, error: undefined }))
      try {
        const status = await plugin[method]({ device })
        if (disposed || id !== sequence) return
        enabled = status.enabled
        const failed = toggling && enabled !== (method === 'start')
        setView({
          device,
          ...status,
          error: failed ? 'Android не изменил режим обмена. Повторите попытку.' : undefined,
        })
      } catch {
        if (disposed || id !== sequence) return
        setView({ device, error: 'Не удалось проверить режим обмена. Проверьте его ещё раз.' })
      } finally {
        if (id === sequence) toggling = false
      }
    }
    session.current = { device, run }
    void run('status')
    // Activity.onStop also enqueues a one-off job if the WebView was frozen
    // before receiving the transaction's completion event.
    const unsubscribe = onDiaryWrite(() => void run('request'))
    const visible = () => {
      if (!document.hidden) void run('status')
    }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('focus', visible)
    return () => {
      disposed = true
      session.current = undefined
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('focus', visible)
      unsubscribe()
    }
  }, [device])

  if (!supported || !device) return
  const current = view?.device === device ? view : undefined
  return {
    enabled: current?.enabled,
    lastRun: current?.lastRun,
    result: current?.result,
    busy: !current || current.busy,
    error: current?.error,
    stop() {
      if (session.current?.device === device) session.current.run('stop')
    },
    toggle() {
      if (session.current?.device !== device || !current) return
      session.current.run(current.enabled === undefined ? 'status' : current.enabled ? 'stop' : 'start')
    },
  }
}
