import type { LinxLiveState } from '../account/useLinxLive'

type Props = { live: LinxLiveState }

function Time({ at, now }: { at: number; now: number }) {
  const date = new Date(at)
  const sameDay = date.toDateString() === new Date(now).toDateString()
  return (
    <time dateTime={date.toISOString()}>
      {!sameDay && date.toLocaleDateString('ru-RU') + ' '}
      {date.toLocaleTimeString('ru-RU')}
    </time>
  )
}

function age(at: number, now: number) {
  const seconds = Math.floor((now - at) / 1000)
  if (seconds < 0) return 'проверьте часы устройств'
  if (seconds < 60) return 'менее минуты назад'
  return Math.floor(seconds / 60) + ' мин назад'
}

const alertText = {
  low: 'LinX сообщает о низком сахаре',
  high: 'LinX сообщает о высоком сахаре',
  signal: 'LinX сообщает о потере сигнала',
  none: 'LinX',
}

export function LinxBanner({ live }: Props) {
  const { events, now, name, checkedAt, interrupted } = live
  if (!live.enabled || live.other || !live.available || (!events.length && !checkedAt && !interrupted))
    return null
  return (
    <aside className="linx-banner no-print" aria-label="С телефона">
      {interrupted && (
        <div className="linx-info" role="status">
          <strong>Нет связи с сервером.</strong> Последние сообщения могут быть неполными. Проверяем
          подключение.
        </div>
      )}
      {events.map((event) => {
        const { value, unit, measuredAt, postedAt, alert } = event
        const hasValue = alert === 'none' && value !== undefined && unit !== undefined
        if (!hasValue && alert === 'none') return null
        const label =
          events.length === 1
            ? 'Скрыть сообщение LinX'
            : hasValue
            ? 'Скрыть показание LinX'
            : 'Скрыть предупреждение • ' + alertText[alert]
        return (
          <div key={event.nonce} className="linx-row" data-linx={alert}>
            <div className="linx-message">
              <div className="linx-banner-heading" role="status" aria-atomic="true">
                <span>
                  <strong>{name}</strong> ·{' '}
                  <span className={alert !== 'none' ? 'linx-warning' : undefined}>{alertText[alert]}</span>
                </span>
                {hasValue && (
                  <strong className="linx-banner-value">
                    {value.toLocaleString('ru-RU', { maximumFractionDigits: 6 })}{' '}
                    {unit === 'mg/dL' ? 'мг/дл' : 'ммоль/л'}
                  </strong>
                )}
              </div>
              <div className="linx-time">
                {hasValue && (
                  <span>
                    {measuredAt ? (
                      <>
                        Замер в <Time at={measuredAt} now={now} />
                      </>
                    ) : (
                      'Время замера неизвестно'
                    )}
                  </span>
                )}
                <span>
                  Уведомление в <Time at={postedAt} now={now} /> · {age(postedAt, now)}
                </span>
              </div>
            </div>
            <button type="button" className="btn" aria-label={label} onClick={() => live.dismiss(event)}>
              Скрыть
            </button>
          </div>
        )
      })}
      {!!checkedAt && (
        <div className="linx-info" role="status">
          Проверка связи · Сообщение с телефона получено в <Time at={checkedAt} now={now} />. Данные LinX не
          передавались.
        </div>
      )}
    </aside>
  )
}

function BrowserNotices({ live }: Props) {
  if (live.notices === 'unsupported') return <p>Этот браузер не поддерживает системные уведомления.</p>
  if (live.notices === 'denied') return <p>Чтобы получать уведомления, разрешите их в настройках сайта.</p>
  return (
    <>
      <p>
        {live.notices === 'on' ? 'Уведомления браузера включены.' : 'Уведомления браузера выключены.'} Браузер
        сообщает только о сигналах LinX, без имени и показаний.
      </p>
      <button type="button" className="btn" disabled={live.busy} onClick={live.toggleNotices}>
        {live.notices === 'on' ? 'Выключить уведомления браузера' : 'Включить уведомления браузера'}
      </button>
    </>
  )
}

function setupHint(live: LinxLiveState) {
  if (live.other)
    return 'Обмен LinX включён для другого человека. Чтобы сменить профиль, сначала отключите обмен LinX.'
  if (!live.available) return 'Подключите второе устройство и выберите один профиль.'
  if (!live.android) return
  if (!live.background) return 'Сначала включите фоновую синхронизацию дневника на этом телефоне.'
  if (!live.installed) return 'Не удалось найти совместимую версию LinX. Нужен Android 10 или новее.'
  if (!live.granted)
    return 'В настройках Android выберите «Дневник здоровья» и разрешите доступ к уведомлениям. Вернитесь сюда и включите передачу.'
  if (live.listenerReady === false)
    return 'Android ещё не подключил дневник к уведомлениям. Проверьте доступ в Android и нажмите «Проверить подключение LinX».'
}

export function LinxSettings({ live }: Props) {
  const { android, enabled, other, busy, granted, name, status, lastAt, error } = live
  const active = enabled || other
  const hint = setupHint(live)
  const canRequest = live.available && live.background && live.installed && !other
  return (
    <details className="linx-settings">
      <summary>
        <span>
          <strong>Уведомления LinX</strong>
          <span className="linx-state">
            {other ? 'Включены для другого профиля' : error ? 'Проверьте подключение' : status}
          </span>
        </span>
      </summary>
      <div className="stack">
        {!other && live.available && (
          <p>
            Профиль · <strong>{name}</strong>
          </p>
        )}
        {!other && live.available && !!lastAt && (
          <p>
            Последнее событие · <Time at={lastAt} now={live.now} />
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {android && live.available && !other && (
          <div className="linx-check">
            <button
              type="button"
              className="btn"
              onClick={live.checkDelivery}
              disabled={busy || live.testing}
            >
              {live.testing ? 'Ждём ответ компьютера…' : 'Проверить доставку на компьютер'}
            </button>
            <p role="status">
              {live.testing
                ? 'Ожидание до 20 секунд.'
                : live.testResult ||
                  'Включите приём LinX на компьютере для этого профиля. Проверка не требует датчика и доступа к уведомлениям.'}
            </p>
          </div>
        )}
        {hint && <p>{hint}</p>}
        {active && (
          <button type="button" className="btn" disabled={busy} onClick={live.stop}>
            {other
              ? 'Отключить LinX для другого профиля'
              : android
              ? 'Остановить передачу LinX'
              : 'Остановить приём LinX'}
          </button>
        )}
        {!other && live.available && (
          <>
            <p>
              {android
                ? 'Убедитесь, что LinX установлен из надёжного источника и показывает уведомления только этого человека. На компьютер попадут распознанные показания и сигналы.'
                : 'Включите передачу LinX на телефоне. Выбор профиля для приёма сохранится после перезапуска браузера. Оставьте страницу открытой. В фоне возможны задержки.'}
            </p>
            <p>
              Каждое сообщение видно до 3 минут. Число и предупреждения приходят отдельно и не попадают в
              архив. Оставьте сигналы LinX включёнными на телефоне.
            </p>
          </>
        )}
        {android && (granted || canRequest) && (
          <>
            <p>
              Android даёт доступ ко всем уведомлениям. Дневник обрабатывает только уведомления LinX
              (com.microtech.aidexx.mgdl). Системное разрешение отзывается отдельно.
            </p>
            <button type="button" className="btn" disabled={busy} onClick={live.permission}>
              Настроить доступ в Android
            </button>
          </>
        )}
        {!active && !hint && (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={live.start}>
            {android ? 'Включить передачу LinX' : 'Включить приём LinX'}
          </button>
        )}
        {!android && enabled && !other && live.available && <BrowserNotices live={live} />}
        <button type="button" className="btn" disabled={busy} onClick={live.refresh}>
          Проверить подключение LinX
        </button>
      </div>
    </details>
  )
}
