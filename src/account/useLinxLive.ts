import { Capacitor, registerPlugin } from '@capacitor/core'
import { useEffect, useRef, useState } from 'react'
import { liveAccount } from '../platform/web/account'
import { activePair } from './transport'
import { linxEvent, type LinxEvent } from './linx'
import { LIVE_PREF, matches, preference, receiveLinx, type Receiver } from './linxReceiver'
import type { Status } from './controller'

const sourceText = {
  waiting: 'Ждём нового уведомления LinX',
  unsupported: 'Не удалось распознать формат уведомления LinX',
  queued: 'Ожидаем подтверждения сервера',
  sent: 'Сервер подтвердил получение',
  stale: 'Время отправки истекло. Ждём следующее уведомление',
}
type Source = {
  installed?: boolean
  granted?: boolean
  connected?: boolean
  enabled: boolean
  person?: string
  lastAt?: number
  result?: keyof typeof sourceText
}
interface Bridge {
  status(args: { device: string }): Promise<Source>
  start(args: { device: string; person: string; pair: string }): Promise<Source>
  stop(args: { device: string }): Promise<Source>
  permission(): Promise<void>
}
const android = Capacitor.getPlatform() === 'android'
const bridge =
  android && Capacitor.isPluginAvailable('LinxBridge') ? registerPlugin<Bridge>('LinxBridge') : null
type Notices = 'on' | 'off' | 'denied' | 'unsupported'
function noticeState(pref?: Receiver): Notices {
  if (typeof Notification === 'undefined') return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  return pref?.notices && Notification.permission === 'granted' ? 'on' : 'off'
}

export function useLinxLive(account: Status, background: boolean, person: string, name: string) {
  const device = account.backgroundDevice ?? ''
  const available = !!(
    device &&
    person &&
    account.connected &&
    account.peer &&
    !account.closing &&
    !account.revoking
  )
  const [native, setNative] = useState<Source & { device: string }>()
  const [pref, setPref] = useState<Receiver | undefined>(() => (android ? undefined : preference()))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(Date.now)
  const [event, setEvent] = useState<LinxEvent>()
  const [lastAt, setLast] = useState<number>()
  const [refreshKey, trigger] = useState(0)
  const version = useRef(0)
  const source = native?.device === device ? native : undefined
  const receiver = pref?.device === device ? pref : undefined
  const selected = android ? source?.enabled && source.person : receiver?.person
  const other = !!selected && selected !== person
  const enabled = !!selected && !other && (!android || background)
  const refresh = () => trigger((x) => x + 1)

  useEffect(() => {
    const epoch = ++version.current
    setError(undefined)
    setBusy(false)
    setLast(undefined)
    setEvent(undefined)
    setNotice('')
    let seq = 0
    const read = () => {
      if (!android) {
        setPref(preference())
        return
      }
      if (!device || !bridge || document.hidden) return
      const check = ++seq
      void bridge
        .status({ device })
        .then((status) => {
          if (epoch === version.current && check === seq) {
            setNative({ ...status, device })
            setError((old) => (old === 'Не удалось проверить доступ LinX.' ? undefined : old))
          }
        })
        .catch(() => {
          if (epoch === version.current && check === seq) setError('Не удалось проверить доступ LinX.')
        })
    }
    const storage = (e: StorageEvent) => {
      if (e.key === LIVE_PREF || !e.key) read()
    }
    window.addEventListener('storage', storage)
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)
    read()
    const poll = android && device && background ? setInterval(read, 10_000) : undefined
    return () => {
      ++version.current
      clearInterval(poll)
      window.removeEventListener('storage', storage)
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', read)
    }
  }, [device, person, background, refreshKey, available])

  useEffect(() => {
    if (!device || !(account.closing || account.revoking || account.peer === false)) return
    if (bridge) void bridge.stop({ device }).catch(() => setError('Проверьте отключение LinX.'))
    else if (!android && preference()?.device === device) {
      localStorage.removeItem(LIVE_PREF)
      setPref(undefined)
    }
  }, [device, account.closing, account.revoking, account.peer])

  const pair = receiver?.pair
  const since = receiver?.since
  useEffect(() => {
    setEvent(undefined)
    if (!available || !enabled || !receiver || android) return
    setNotice('Приём включён. Ждём сообщения')
    const off = receiveLinx(receiver, (state, item) => {
      if (state === 'offline') setNotice('Связь прервалась. Повторяем подключение')
      else if (state === 'invalid') setNotice('Не удалось проверить сообщение. Повторяем подключение')
      else if (state === 'online') setNotice('Приём включён')
      else if (state === 'clock') setNotice('Сообщение пропущено. Проверьте время на устройствах')
      else if (state === 'notice') setError('Системное уведомление не доставлено. Откройте LinX на телефоне.')
      else {
        setPref(undefined)
        setEvent(undefined)
        setError('Связь устройств изменилась. Включите приём заново.')
      }
      if (item) {
        setEvent(item)
        setLast(item.postedAt)
        setNow(Date.now())
      }
    })
    return off
  }, [device, person, available, enabled, pair, since, refreshKey])

  useEffect(() => {
    if (!event) return
    const tick = () => {
      const time = Date.now()
      setNow(time)
      if (!linxEvent(event, time)) setEvent(undefined)
    }
    const id = setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [event])

  const command = async (action: 'start' | 'stop' | 'permission' | 'notices') => {
    const key = version.current
    if (busy || !device) return
    if (action !== 'notices') setBusy(true)
    setError(undefined)
    try {
      if (action === 'permission' && bridge) await bridge.permission()
      if (action === 'stop') {
        if (bridge) {
          const status = await bridge.stop({ device })
          if (key === version.current) setNative({ ...status, device })
        } else if (!android && receiver && matches(receiver)) {
          localStorage.removeItem(LIVE_PREF)
          setPref(undefined)
          setLast(undefined)
          setNotice('')
        }
      }
      if (action === 'start' && available && !other) {
        const link = await liveAccount(device, person)
        if (!link) throw new Error()
        const pair = await activePair(link)
        if (key !== version.current) return
        if (!(await liveAccount(device, person))) throw new Error()
        if (key !== version.current) return
        if (bridge && background) {
          const status = await bridge.start({ device, person, pair })
          if (key === version.current) setNative({ ...status, device })
        } else if (!android) {
          if (preference()?.device === device) {
            setPref(preference())
            return
          }
          const choice = { device, person, pair, since: Date.now(), notices: false }
          localStorage.setItem(LIVE_PREF, JSON.stringify(choice))
          setPref(choice)
        } else throw new Error()
      }
      if (action === 'notices' && receiver && enabled) {
        const notices =
          noticeState(receiver) !== 'on' && (await Notification.requestPermission()) === 'granted'
        if (key !== version.current || !matches(receiver)) return
        const choice = { ...receiver, notices }
        localStorage.setItem(LIVE_PREF, JSON.stringify(choice))
        setPref(choice)
      }
    } catch {
      if (key === version.current)
        setError(
          action === 'stop'
            ? 'Не удалось отключить LinX. Повторите попытку.'
            : 'Проверьте связь устройств, доступ к уведомлениям и подключение к интернету.'
        )
    } finally {
      if (action !== 'notices' && key === version.current) setBusy(false)
    }
  }

  return {
    android,
    name,
    available,
    background,
    busy,
    enabled,
    other,
    listenerReady: source?.connected,
    installed: !!source?.installed,
    granted: !!source?.granted,
    notices: noticeState(receiver),
    now,
    error,
    status: !enabled
      ? 'Выключены'
      : !available
      ? 'Ждём подключения устройств'
      : android
      ? sourceText[source?.result ?? 'waiting']
      : notice || 'Приём включён',
    lastAt: enabled ? (android ? source?.lastAt : lastAt) : undefined,
    event:
      enabled && available && event?.person === person && linxEvent(event, Date.now()) ? event : undefined,
    start: () => void command('start'),
    stop: () => void command('stop'),
    permission: () => void command('permission'),
    toggleNotices: () => void command('notices'),
    dismiss: () => setEvent(undefined),
    refresh,
  }
}
export type LinxLiveState = ReturnType<typeof useLinxLive>
