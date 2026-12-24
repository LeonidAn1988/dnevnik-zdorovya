import { AccountOwnershipError, onDiaryWrite, storedAccount, updateAccount } from '../platform/web/account'
import { DataProblem, exchange, type Decision, type Pending, type Review } from './sync'
import {
  AccountError,
  createAccount,
  inviteDevice,
  joinAccount,
  leaveAccount,
  readAccount,
  revokePeer,
} from './transport'
import type { AccountState } from './types'

export type Action =
  | { kind: 'create' | 'join'; endpoint: string; secret: string }
  | { kind: 'invite' | 'leave' | 'revoke' | 'refresh' }
  | { kind: 'resolve'; decision: Decision }

export interface Status {
  connected: boolean
  backgroundDevice?: string
  owner?: boolean
  endpoint?: string
  busy?: boolean
  syncing?: boolean
  peer?: boolean
  revision?: number
  checked?: number
  review?: Review
  notice?: string
  error?: string
  offline?: boolean
  closing?: boolean
  revoking?: boolean
  code?: string
}

const switched = () => new DataProblem('Подключение изменилось в другой вкладке. Проверьте его ещё раз.')

// One writer per window. IndexedDB and the server compare versions independently
// since another window (or the other device) may still be writing concurrently.
export class AccountController {
  private view: Status = { connected: false }
  private closed = false
  private running = false
  private dirty = false
  private transfer?: AbortController
  private waiting?: AbortController
  private readonly lifetime = new AbortController()
  private pending?: Pending
  private action?: Action
  private timer?: ReturnType<typeof setTimeout>
  private expiry?: ReturnType<typeof setTimeout>
  private retries = 0
  private channel?: BroadcastChannel
  private device?: string
  private reload = false

  constructor(private emit: (state: Status) => void, private apply: () => Promise<void>) {}

  private show(patch: Partial<Status>) {
    if (this.closed) return
    this.view = { ...this.view, ...patch }
    this.emit(this.view)
  }

  private describe(state: AccountState | null) {
    if (this.device !== state?.link.device) {
      this.view = { connected: false }
      this.pending = undefined
      this.device = state?.link.device
      clearTimeout(this.expiry)
    }
    if (state)
      this.show({
        connected: true,
        owner: state.link.owner,
        endpoint: state.link.endpoint,
        revision: state.revision,
        checked: Math.max(this.view.checked ?? 0, state.syncedAt ?? 0) || undefined,
        backgroundDevice: state.revision && !state.pendingJoin ? state.link.device : undefined,
        closing: !!state.closing,
        revoking: !!state.pendingRevocation,
      })
    else this.show({ connected: false })
  }

  start() {
    const wake = () => {
      if (this.device || this.reload) this.schedule(0)
    }
    const resume = () => {
      if (this.device && typeof BroadcastChannel === 'undefined') this.reload = true
      wake()
    }
    const visible = () => {
      if (document.hidden) {
        this.waiting?.abort()
        if (!this.view.busy) this.transfer?.abort()
      } else resume()
    }
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel('diary-account-v2')
      this.channel.onmessage = ({ data }) => {
        if (data === 'apply' || data === 'edit') this.reload = true
        this.schedule(100)
      }
    }
    const unsubscribe = onDiaryWrite(() => {
      if (!this.device) return
      this.channel?.postMessage('edit')
      this.schedule(120)
    })
    window.addEventListener('online', wake)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', visible)
    this.schedule(0)
    return () => {
      this.closed = true
      this.lifetime.abort()
      this.transfer?.abort()
      this.waiting?.abort()
      clearTimeout(this.timer)
      clearTimeout(this.expiry)
      this.channel?.close()
      unsubscribe()
      window.removeEventListener('online', wake)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', visible)
    }
  }

  dispatch(action: Action) {
    if (this.closed || this.action || this.view.busy) return
    this.action = action
    if (action.kind === 'leave' || action.kind === 'revoke') this.transfer?.abort()
    this.show({ busy: true, error: undefined, notice: undefined })
    this.schedule(0)
  }

  private schedule(ms: number) {
    if (this.closed) return
    clearTimeout(this.timer)
    this.dirty = true
    this.waiting?.abort()
    if (!this.running) this.timer = setTimeout(() => void this.run(), ms)
  }

  private async replace(old: AccountState | null, next: AccountState | null) {
    if (!(await updateAccount(old, next))) throw switched()
    if (!this.closed) this.channel?.postMessage('state')
    this.describe(next)
  }

  private async command(state: AccountState | null, action: Action) {
    if (action.kind === 'refresh') return state
    if (action.kind === 'create' || action.kind === 'join') {
      if (state) throw switched()
      const connect = action.kind === 'create' ? createAccount : joinAccount
      const link = await connect(action.endpoint, action.secret, this.lifetime.signal)
      const next = { link, revision: 0, base: null, pendingJoin: !link.owner }
      try {
        await this.replace(null, next)
      } catch (error) {
        await leaveAccount(link).catch(() => undefined)
        throw error
      }
      return next
    }
    if (!state || this.device !== state.link.device || state.closing || state.pendingRevocation)
      throw switched()
    if (action.kind === 'invite') {
      if (!state.revision || !state.link.owner) throw switched()
      const expiry = Date.now() + 300_000
      const code = await inviteDevice(state.link, this.lifetime.signal)
      clearTimeout(this.expiry)
      this.expiry = setTimeout(() => this.show({ code: undefined }), Math.max(0, expiry - Date.now()))
      this.show({ code })
    } else if (action.kind === 'leave' || action.kind === 'revoke') {
      if (action.kind === 'revoke' && !state.link.owner) throw switched()
      const next =
        action.kind === 'leave' ? { ...state, closing: true } : { ...state, pendingRevocation: true }
      await this.replace(state, next)
      this.pending = undefined
      this.show({ code: undefined, review: undefined })
      return next
    }
    return state
  }

  private async refreshApp() {
    this.reload = true
    await this.apply()
    this.reload = false
  }

  private async run() {
    if (this.running || this.closed) return
    this.running = true
    this.dirty = false
    const action = this.action
    this.action = undefined
    const signal = this.lifetime.signal
    let retry: number | undefined
    let state: AccountState | null = null
    try {
      state = await storedAccount()
      if (signal.aborted) return
      // A suspended WebView can miss every broadcast, including the final
      // one before process death. Refresh from IDB even when the network is down.
      if (
        this.device &&
        (this.device !== state?.link.device ||
          this.view.revision !== state.revision ||
          (state.syncedAt ?? 0) > (this.view.checked ?? 0))
      )
        this.reload = true
      if (action) state = await this.command(state, action)
      this.describe(state)
      // Timers, online events and storage writes can still fire in a hidden
      // Activity. Only the opted-in native job may initiate automatic sync there.
      if (document.hidden && !action) return
      if (this.reload) await this.refreshApp()
      if (!state || signal.aborted) return
      if (state.closing) {
        await leaveAccount(state.link, signal)
        await this.replace(state, null)
        this.show({ notice: 'Обмен отключён. Данные на устройстве сохранены.' })
        return
      }
      if (state.pendingRevocation) {
        await revokePeer(state.link, signal)
        const next = { ...state, pendingRevocation: false }
        await this.replace(state, next)
        state = next
        this.show({ peer: false, code: undefined, notice: 'Доступ второго устройства закрыт.' })
      }
      let hint: Awaited<ReturnType<typeof readAccount>> | undefined
      let decision = action?.kind === 'resolve' ? action.decision : undefined
      for (;;) {
        if (document.hidden && !this.view.busy) return
        this.show({ syncing: true })
        const attempt = (this.transfer = new AbortController())
        const result = await exchange(state, attempt.signal, hint, this.pending, decision)
        if (signal.aborted) return
        if (result.kind === 'retry') {
          retry = 150
          return
        }
        this.retries = 0
        if (result.kind === 'review') {
          this.pending = result.pending
          this.show({
            review: result.pending.review,
            offline: false,
            error: undefined,
            syncing: false,
            busy: !!this.action,
            notice: decision ? 'Дневник изменился. Проверьте обновлённые данные ещё раз.' : undefined,
          })
        } else {
          this.pending = undefined
          state = result.state
          if (result.changed) {
            this.channel?.postMessage('apply')
            await this.refreshApp()
          }
          this.show({
            syncing: false,
            busy: !!this.action,
            peer: result.peer,
            revision: state.revision,
            checked: state.syncedAt,
            backgroundDevice: state.link.device,
            offline: false,
            error: undefined,
            review: undefined,
            code: result.peer ? undefined : this.view.code,
          })
        }
        decision = undefined
        const seen = result.kind === 'review' ? result.pending.revision : state.revision
        const cache = result.kind === 'done' ? result.text : undefined
        if (this.dirty || document.hidden || signal.aborted) return

        // Unchanged long polls never rescan photos or the sensor archive.
        do {
          const wait = (this.waiting = new AbortController())
          try {
            hint = await readAccount(state.link, seen, true, wait.signal, cache)
          } catch (error) {
            if (wait.signal.aborted) return
            throw error
          } finally {
            this.waiting = undefined
          }
          if (this.dirty || signal.aborted) return
          if (hint.peer !== this.view.peer)
            this.show({ peer: hint.peer, code: hint.peer ? undefined : this.view.code })
        } while (hint.revision === seen && !document.hidden)
        if (hint.revision === seen) return
      }
    } catch (error) {
      if (signal.aborted || this.transfer?.signal.aborted) return
      const code = error instanceof AccountError ? error.code : undefined
      if (code === 'revoked' && state) {
        if (await updateAccount(state, null).catch(() => false)) {
          this.channel?.postMessage('state')
          this.describe(null)
          this.show({ notice: 'Второе устройство закрыло доступ. Дневник остался здесь.' })
        } else retry = 1500
      } else if (code === 'conflict' && state && action?.kind !== 'invite' && this.retries++ < 4) {
        retry = 100 + Math.random() * 400
      } else {
        const message =
          error instanceof AccountError ||
          error instanceof DataProblem ||
          error instanceof AccountOwnershipError
            ? error.message
            : 'Не удалось сохранить или проверить дневник. Проверьте свободное место и повторите обмен.'
        this.show({ error: message, offline: code === 'network' })
        if (state || !action) retry = Math.min(60_000, 1500 * 2 ** Math.min(this.retries++, 6))
      }
    } finally {
      this.transfer = undefined
      this.running = false
      if (this.view.syncing || (this.view.busy && !this.action))
        this.show({ syncing: false, busy: !!this.action })
      if (this.dirty) this.schedule(this.action ? 0 : 120)
      else if (retry !== undefined && !document.hidden) this.schedule(retry)
    }
  }
}
