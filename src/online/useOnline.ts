import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Measurement } from '../types'
import { decodeSnapshot, project, type Snapshot } from './snapshot'
import { useArchive } from './useArchive'
import {
  createChannel,
  joinChannel,
  OnlineError,
  parseOnlineSession,
  publishSnapshot,
  readSnapshot,
  revokeChannel,
  type OnlineWriter,
  type OnlineReader,
} from './transport'

interface Options {
  owner: string | null
  revision: number
  records: Measurement[]
  orbit: boolean
  bp: boolean
  glucose: boolean
}

type Link = {
  owner: string
  generation: string
  session: OnlineWriter | OnlineReader
  bp: boolean
  glucose: boolean
  closing?: boolean
}
interface Status {
  message?: string
  lastContact?: number
  stale?: boolean
  received?: Snapshot
  code?: string
  expiresAt?: number
  busy?: boolean
}

const KEY = 'diary.online.v1'
const GENERATION = KEY + '.generation'
function generation() {
  try {
    return localStorage.getItem(GENERATION) || 'initial'
  } catch {
    return ''
  }
}

// An import/merge may reuse an ID. Other tabs and restored viewers must
// invalidate the old binding even when the visible name did not change.
export function invalidateOnlineIdentity() {
  try {
    localStorage.setItem(GENERATION, crypto.randomUUID())
  } catch {
    save()
  }
}
// The invitation and medical records never go into storage. Keep only the
// per-tab credentials needed to restore a viewer or finish a revocation.
// A reloaded or duplicated tab must never silently become another publisher.
function save(link?: Link) {
  try {
    if (link) sessionStorage.setItem(KEY, JSON.stringify(link))
    else sessionStorage.removeItem(KEY)
  } catch {
    /* The active session also works without storage. */
  }
}

function restore(): Link | undefined {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    const session = parseOnlineSession(raw?.session)
    if (!session || typeof raw.owner !== 'string' || !raw.owner) return
    if (session.role === 'reader' && (!generation() || raw.generation !== generation())) return
    const navigation = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type
    if (!raw.closing && navigation !== 'reload' && navigation !== 'back_forward') return
    return {
      owner: raw.owner,
      generation: raw.generation,
      session,
      bp: raw.bp === true,
      glucose: raw.glucose === true,
      closing: session.role === 'writer',
    }
  } catch {
    return
  }
}

const reason = (error: unknown) => (error instanceof OnlineError ? error.message : 'Не удалось установить связь.')

export function useOnline(options: Options) {
  const { owner, revision, records, orbit, bp, glucose } = options
  const [readCycle, setReadCycle] = useState(0)
  const [link, setLink] = useState<Link>()
  const [status, setStatus] = useState<Status>({})
  const loaded = useRef(false)
  const pending = useRef<AbortController | null>(null)
  const current = useRef(link)
  const wake = useRef<() => void>(() => {})
  const sending = link?.session.role === 'writer' && !link.closing
  const archive = useArchive(glucose && (orbit || (sending && link.glucose)) ? owner : null, revision)
  const source = useRef({ records, archive, bp, glucose })
  const archiveReady = !glucose || !link?.glucose || !!archive

  // A relay heartbeat without a new snapshot cannot refresh the lifetime
  // of data already on screen. Use an independent deadline for the viewer.
  const snapshot = status.received
  useEffect(() => {
    if (!snapshot) return
    const delay = Math.min(75000, Math.max(0, snapshot.sentAt + 75000 - Date.now()))
    const expiry = setTimeout(
      () => setStatus((old) => (old.received === snapshot ? { lastContact: old.lastContact, stale: true } : old)),
      delay
    )
    return () => clearTimeout(expiry)
  }, [snapshot])

  const change = useCallback((next: Link | undefined, info: Status) => {
    current.current = next
    save(next)
    setLink(next)
    setStatus(info)
  }, [])

  const disconnect = useCallback(() => {
    pending.current?.abort()
    pending.current = null
    const old = current.current
    if (old?.session.role === 'writer') {
      change({ ...old, closing: true }, {})
    } else change(undefined, {})
  }, [change])

  useLayoutEffect(() => {
    if (owner && !loaded.current) {
      loaded.current = true
      const previous = restore()
      if (previous?.closing || previous?.owner === owner) change(previous, {})
      else save()
    }
    const active = current.current
    if (active && !active.closing && active.owner !== owner) disconnect()
    return () => {
      if (pending.current) {
        pending.current.abort()
        pending.current = null
        setStatus({})
      }
    }
  }, [owner, change, disconnect])

  // Also invalidate a link on import/identity merge even if the new person
  // happens to have the same local ID. Never retarget an existing link.
  const lastRevision = useRef(revision)
  useLayoutEffect(() => {
    if (lastRevision.current !== revision) {
      lastRevision.current = revision
      disconnect()
    }
  }, [revision, disconnect])

  useEffect(() => {
    function otherTab(event: StorageEvent) {
      if (event.key === GENERATION || event.key === null) disconnect()
    }
    window.addEventListener('storage', otherTab)
    return () => window.removeEventListener('storage', otherTab)
  }, [disconnect])

  const start = async (endpoint: string, code: string | null) => {
    if (!owner || current.current || pending.current || (code === null && !bp && !glucose)) return
    const request = new AbortController()
    pending.current = request
    setStatus({ busy: true })
    try {
      if (code === null) {
        const created = await createChannel(endpoint, request.signal)
        if (request.signal.aborted) {
          void revokeChannel(created.writer).catch(() => {})
          return
        }
        change(
          { owner, generation: generation(), bp, glucose, session: created.writer },
          { code: created.code, expiresAt: created.expiresAt }
        )
      } else {
        const session = await joinChannel(endpoint, code, request.signal)
        if (!request.signal.aborted)
          change({ owner, generation: generation(), bp: false, glucose: false, session }, {})
      }
    } catch (error) {
      if (!request.signal.aborted) setStatus({ message: reason(error) })
    } finally {
      if (pending.current === request) pending.current = null
    }
  }

  useLayoutEffect(() => {
    source.current = { records, archive, bp, glucose }
    if (sending && archiveReady) wake.current()
  }, [records, archive, bp, glucose, archiveReady, sending])

  useEffect(() => {
    if (!link || (!link.closing && link.owner !== owner)) return
    const session = link.session
    const reader = session.role === 'reader'
    const binding = link
    const abort = new AbortController()
    const { signal } = abort
    let timer: ReturnType<typeof setTimeout> | undefined
    let working = false
    let dirty = false
    let failures = 0
    let after = 0
    const live = () => !signal.aborted && current.current === link

    function schedule(delay = 0) {
      if (!live()) return
      clearTimeout(timer)
      if (working) dirty = true
      else timer = setTimeout(tick, delay)
    }

    async function tick() {
      if (!live()) return
      if (!binding.closing && binding.generation !== generation()) {
        disconnect()
        return
      }
      if (reader && (document.hidden || !navigator.onLine)) return
      working = true
      dirty = false
      let delay = 0
      try {
        if (session.role === 'writer') {
          if (binding.closing) {
            await revokeChannel(session, signal)
            if (live()) change(undefined, { message: 'Доступ закрыт. Сервер больше не выдаёт данные.' })
            return
          }
          const data = source.current
          if (binding.glucose && data.glucose && !data.archive) return
          const projection = project(
            binding.owner,
            data.records,
            data.archive?.points ?? [],
            binding.bp && data.bp,
            binding.glucose && data.glucose,
            Date.now()
          )
          if (binding.glucose && data.glucose && data.archive?.error) projection.archiveUnavailable = true
          await publishSnapshot(session, JSON.stringify(projection), signal)
          if (!live()) return
          save(link)
          setStatus((old) => ({
            lastContact: Date.now(),
            ...(session.paired ? {} : { code: old.code, expiresAt: old.expiresAt }),
          }))
          delay = session.paired ? 15000 : 4000
        } else {
          const result = await readSnapshot(session, after, signal)
          if (!live()) return
          if (result) {
            const received = decodeSnapshot(result.text)
            if (!received) throw new OnlineError('invalid')
            after = result.revision
            save(link)
            setStatus({ received, lastContact: Date.now() })
          } else {
            setStatus((old) => ({ received: old.received, stale: old.stale, lastContact: Date.now() }))
            delay = 250
          }
        }
        failures = 0
      } catch (error) {
        if (!live()) return
        if (error instanceof OnlineError && error.code === 'revoked') {
          change(undefined, { message: reason(error) })
          return
        }
        if (error instanceof OnlineError && error.code === 'invalid' && !binding.closing) {
          disconnect()
          setStatus({ message: reason(error) })
          return
        }
        // A dropped ACK can cause a conflict. Only this in-memory tab can
        // publish. Take a new projection on the next pass, never replay a body.
        delay = Math.min(15000, 1000 * 2 ** Math.min(failures++, 4))
        if (reader) after = 0
        setStatus((old) => ({ ...(reader ? {} : old), message: reason(error) }))
      } finally {
        working = false
      }
      schedule(dirty ? 0 : delay)
    }

    const refresh = () => schedule()
    const suspend = () => {
      if (!reader || current.current !== binding) return
      abort.abort()
      clearTimeout(timer)
      setStatus(navigator.onLine ? {} : { message: 'Нет сети. Показания скрыты до восстановления связи.' })
    }
    const resume = () => {
      if (current.current !== binding) return
      if (reader) setReadCycle((n) => n + 1)
      else refresh()
    }
    const visible = () => {
      if (document.hidden) suspend()
      else resume()
    }
    wake.current = refresh
    window.addEventListener('online', resume)
    window.addEventListener('offline', suspend)
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', visible)
    schedule()
    return () => {
      wake.current = () => {}
      clearTimeout(timer)
      abort.abort()
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', suspend)
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [link, owner, change, disconnect, readCycle])

  const visible = link?.closing || link?.owner === owner
  return {
    link: visible ? link : undefined,
    status: link && !visible ? {} : status,
    archive,
    start,
    disconnect,
    retry: () => wake.current(),
    bp,
    glucose,
    available: !!owner,
  }
}

export type Online = ReturnType<typeof useOnline>
