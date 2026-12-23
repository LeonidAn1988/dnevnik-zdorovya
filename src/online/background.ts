import { Capacitor, registerPlugin } from '@capacitor/core'
import type { OnlineWriter } from './transport'

const messages = {
  notifications: 'Разрешите уведомления дневника и включите канал фоновой передачи в настройках Android.',
  network: 'Телефон потерял связь с сервером.',
  blocked: 'Android не разрешил фоновую передачу. Откройте дневник и попробуйте ещё раз.',
  revoked: 'Доступ к каналу закрыт.',
  conflict: 'Данные меняются. Обновляем связь.',
  expired: 'Время фоновой передачи закончилось.',
  invalid: 'Не удалось продолжить фоновую передачу.',
}
type State = {
  active: boolean
  id?: string
  revision?: number
  expiresAt?: number
  error?: keyof typeof messages
}
type Packet = { writer: OnlineWriter; owner: string; text: string; glucose: boolean; bp: boolean }
export type Activity = { active: boolean; busy?: boolean; until?: number; message?: string }
interface NativeService {
  start(data: Packet): Promise<State>
  update(data: Packet): Promise<State>
  status(): Promise<State>
  stop(): Promise<State>
}
const plugin = registerPlugin<NativeService>('OnlineBackground')
export const hasBackground =
  Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('OnlineBackground')

async function permission() {
  const { LocalNotifications } = await import('@capacitor/local-notifications')
  let result = await LocalNotifications.checkPermissions()
  if (result.display !== 'granted') result = await LocalNotifications.requestPermissions()
  return result.display === 'granted'
}

// A single in-memory lease, always bound to a paired writer. Invalidate
// pending permission requests synchronously, before crossing the bridge.
export class BackgroundSession {
  private epoch = 0
  private active = false
  private busy = false
  private writer?: OnlineWriter

  constructor(
    private readonly render: (activity: Activity) => void,
    private readonly native: NativeService = plugin,
    private readonly allowed = permission
  ) {}

  get running() {
    return this.active
  }

  private accept(state: State, writer: OnlineWriter) {
    if (state.id === writer.id && Number.isSafeInteger(state.revision) && state.revision! >= 0)
      writer.revision = Math.max(writer.revision, state.revision!)
    if (state.active && (state.id !== writer.id || !state.expiresAt || state.expiresAt <= Date.now())) {
      this.stop(messages.invalid)
      return
    }
    this.active = state.active
    this.busy = false
    this.render({
      active: state.active,
      until: state.expiresAt,
      message: state.error && messages[state.error],
    })
  }

  async start(packet: () => Packet | undefined) {
    if (this.busy || this.active) return
    const id = ++this.epoch
    this.busy = true
    this.render({ busy: true, active: false })
    try {
      const granted = await this.allowed()
      if (id !== this.epoch) return
      const data = packet()
      if (!granted || !data?.writer.paired || document.hidden) {
        this.busy = false
        this.render({ active: false, message: granted ? messages.blocked : messages.notifications })
        return
      }
      this.writer = data.writer
      const state = await this.native.start(data)
      if (id === this.epoch) this.accept(state, data.writer)
    } catch {
      if (id === this.epoch) this.stop(messages.blocked)
    }
  }

  async refresh(writer: OnlineWriter, packet?: Packet) {
    if (!this.active || this.writer !== writer || (packet && packet.writer !== writer)) return
    const id = this.epoch
    try {
      const state = await (packet ? this.native.update(packet) : this.native.status())
      if (id === this.epoch && this.active) this.accept(state, writer)
    } catch {
      if (id === this.epoch) this.stop(messages.invalid)
    }
  }

  stop(message?: string) {
    const id = ++this.epoch
    this.active = this.busy = false
    this.writer = undefined
    this.render({ active: false, message })
    void this.native.stop().catch(() => {
      if (id === this.epoch)
        this.render({ active: false, message: 'Проверьте уведомление Android и остановите передачу там.' })
    })
  }
}
