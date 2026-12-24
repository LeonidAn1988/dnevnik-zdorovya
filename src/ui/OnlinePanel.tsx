import { useEffect, useState } from 'react'
import { linkStatus, type Snapshot } from '../online/snapshot'
import type { Online } from '../online/useOnline'

const when = (ts: number) =>
  new Date(ts).toLocaleString('ru-RU', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
const sugar = (v: number, unit = 'mmol/L') =>
  v.toLocaleString('ru-RU') + (unit === 'mg/dL' ? ' мг/дл' : ' ммоль/л')

function useClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const id = setInterval(refresh, 3000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return now
}

function describe(online: Online, now: number) {
  const { link, status } = online
  if (link?.closing) return 'Передача остановлена. Ждём отзыва доступа'
  if (status.message) return 'Обмен прерван. Повторяем подключение'
  if (link?.session.role === 'writer') {
    if (!link.session.paired) return 'Ожидаем компьютер'
    const last = link.session.lastReadAt
    if (!last || now - last > 45000) return 'Компьютер давно не запрашивал данные'
    return 'Компьютер подключён'
  }
  if (status.stale) return 'Нет новых данных. Прошлые показания скрыты'
  if (!status.received) return 'Ожидаем данные с телефона'
  if (status.received.background && linkStatus(status.received, now) === 'recent')
    return 'Телефон на связи в фоне'
  return { recent: 'Телефон на связи', stale: 'Давно нет обновлений', clock: 'Проверьте часы устройств' }[
    linkStatus(status.received, now)
  ]
}

function Rows({ data, compact = false }: { data: Snapshot; compact?: boolean }) {
  const groups = [
    {
      title: 'С датчика',
      items: data.nativePoint
        ? [{ ts: data.nativePoint.ts, text: sugar(data.nativePoint.value, data.nativePoint.unit) }]
        : [],
    },
    { title: 'Сахар', items: data.glucose.map((p) => ({ ts: p.ts, text: sugar(p.mmol) })) },
    {
      title: 'Давление',
      items: data.pressure.map((p) => ({
        ts: p.ts,
        text: (
          <>
            {p.sys}/{p.dia} мм рт. ст.{p.bpm && <span className="online-pulse"> · {p.bpm} уд/мин</span>}
          </>
        ),
      })),
    },
    { title: 'Архив датчика', items: data.archive.map((p) => ({ ts: p.ts, text: sugar(p.value, p.unit) })) },
  ].filter((g) => g.items.length)
  if (!groups.length && !data.archiveUnavailable) return <span>За сутки нет доступных показаний</span>
  return (
    <span className="online-values">
      {data.archiveUnavailable && <span>Архив датчика временно недоступен</span>}
      {groups.map(({ title, items }) => (
        <span className="online-reading" key={title}>
          <span>{title}</span>
          <strong>{items[0].text}</strong>
          <time dateTime={new Date(items[0].ts).toISOString()}>{when(items[0].ts)}</time>
          {!compact && items.length > 1 && (
            <details>
              <summary>
                {title} за сутки · {items.length}
              </summary>
              <ol>
                {items.map((p, i) => (
                  <li key={i}>
                    <time>{when(p.ts)}</time> <b>{p.text}</b>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </span>
      ))}
    </span>
  )
}

export function OnlineSummary({ online, open }: { online: Online; open: () => void }) {
  const now = useClock()
  const { link, status } = online
  return (
    <button type="button" className="online-summary no-print" onClick={open}>
      <strong>{describe(online, now)} ›</strong>
      {link?.session.role === 'reader' && status.received && (
        <>
          <span>С телефона · только просмотр · снимок от {when(status.received.sentAt)}</span>
          {status.received.background && !status.received.nativePoint && (
            <span>Свежих показаний датчика в фоне не получено</span>
          )}
          <Rows compact data={status.received} />
        </>
      )}
    </button>
  )
}

function Setup({ online, name }: { online: Online; name: string }) {
  const [reader, setReader] = useState(false)
  const [endpoint, setEndpoint] = useState('')
  const [code, setCode] = useState('')
  const [setupKey, setSetupKey] = useState('')
  const { status, bp, glucose } = online
  const allowed = reader ? !!code.trim() : bp || glucose
  return (
    <>
      <div className="online-mode">
        <button
          type="button"
          className="btn"
          aria-pressed={!reader}
          disabled={status.busy}
          onClick={() => {
            setReader(false)
            setCode('')
          }}
        >
          На телефоне
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={reader}
          disabled={status.busy}
          onClick={() => {
            setReader(true)
            setSetupKey('')
          }}
        >
          На компьютере
        </button>
      </div>
      <p>
        {reader ? (
          'Откройте этот же раздел на телефоне. Проверьте профиль и введите одноразовый код с его экрана. Показания будут видны отдельно, без записи в местный дневник.'
        ) : (
          <>
            Откройте на компьютере «Настройки → Связь с компьютером». После ввода кода там будут видны данные
            профиля <b>{name}</b> за последние сутки.
          </>
        )}
      </p>
      {!reader && (
        <p className="muted">
          {[bp && 'Давление и пульс', glucose && 'Сахар и последний архив Juggluco']
            .filter(Boolean)
            .join(' · ') || 'Включите дневник давления или сахара в настройках экрана.'}{' '}
          {allowed &&
            'До 100 замеров каждого вида и 1 440 точек архива. Без имени и заметок. Записи без владельца остаются на телефоне.'}
        </p>
      )}
      <form
        className="stack"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault()
          if (allowed && endpoint.trim())
            void online.start(endpoint, reader ? code : null, reader ? '' : setupKey)
        }}
      >
        <label>
          Адрес сервера обмена
          <input
            type="url"
            required
            inputMode="url"
            maxLength={512}
            placeholder="https://…"
            spellCheck={false}
            disabled={status.busy}
            value={endpoint}
            onChange={(event) => {
              setEndpoint(event.currentTarget.value)
              setSetupKey('')
              setCode('')
            }}
          />
        </label>
        <p className="muted">
          Укажите один и тот же адрес своего сервера на обоих устройствах. Данные шифруются на телефоне.
          Сервер хранит последний пакет до 75 секунд после остановки передачи.
        </p>
        {!reader && (
          <label>
            Ключ владельца сервера
            <input
              type="password"
              maxLength={64}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={setupKey}
              disabled={status.busy || !endpoint.trim()}
              onChange={(event) => setSetupKey(event.currentTarget.value)}
            />
            <span className="muted">
              Для защищённого сервера введите 32 знака из файла owner.txt, созданного при установке. Сначала
              проверьте адрес сервера.
            </span>
          </label>
        )}
        {reader && (
          <label>
            Код с телефона · 32 знака
            <input
              type="password"
              autoComplete="off"
              maxLength={128}
              required
              disabled={status.busy || !endpoint.trim()}
              value={code}
              onChange={(event) => setCode(event.currentTarget.value)}
            />
          </label>
        )}
        <button
          type="submit"
          className="btn btn--primary"
          disabled={!online.available || status.busy || !endpoint.trim() || !allowed}
        >
          {status.busy ? 'Подключение…' : reader ? 'Начать просмотр' : 'Разрешить передачу и получить код'}
        </button>
        {status.busy && (
          <button type="button" className="btn" onClick={online.disconnect}>
            Отменить
          </button>
        )}
      </form>
    </>
  )
}

export function OnlinePanel({ online, name }: { online: Online; name: string }) {
  const now = useClock()
  const { link, status, archive, background } = online
  const writer = link?.session.role === 'writer'
  const [hidden, setHidden] = useState(true)
  useEffect(() => {
    setHidden(true)
    setCopy('')
  }, [status.code])
  const [copy, setCopy] = useState('')
  const validCode = status.code && status.expiresAt && status.expiresAt > now
  return (
    <section className="card stack online-panel no-print" aria-label="Связь с компьютером">
      <h2>{!link ? 'Временный просмотр за сутки' : writer ? 'Доступ к показаниям' : 'Показания с телефона'}</h2>
      {status.message && <p role="status">{status.message}</p>}
      {!link ? (
        <Setup online={online} name={name} />
      ) : (
        <>
          <h3
            role="status"
            className="online-state"
            data-ready={
              !link.closing &&
              !status.message &&
              (writer
                ? link.session.role === 'writer' &&
                  link.session.paired &&
                  !!link.session.lastReadAt &&
                  now - link.session.lastReadAt <= 45000
                : !!status.received && linkStatus(status.received, now) === 'recent')
            }
          >
            {describe(online, now)}
          </h3>
          {!link.closing && (
            <>
              <p>
                {writer
                  ? 'Передаём показания профиля «' + name + '»'
                  : 'Только просмотр. Местный дневник и напоминания не меняются.'}
              </p>

              {validCode && (
                <>
                  <p>
                    Код для одного компьютера до {when(status.expiresAt!)}. Любой, кто введёт его первым,
                    получит доступ к показаниям.
                  </p>
                  {!hidden && <span className="online-code">{status.code}</span>}
                  <div className="online-mode">
                    <button type="button" className="btn" onClick={() => setHidden(!hidden)}>
                      {hidden ? 'Показать код' : 'Скрыть код'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(status.code!)
                          setCopy('Код скопирован')
                        } catch {
                          setCopy('Скопируйте код вручную')
                        }
                      }}
                    >
                      Скопировать
                    </button>
                  </div>
                  {copy && <span role="status">{copy}</span>}
                </>
              )}
              {writer && status.code && !validCode && (
                <p>Срок кода истёк. Закройте доступ и начните заново.</p>
              )}
              {writer && archive?.error && (
                <p>Архив не прочитан или два датчика дали записи в одно время. Точки архива не переданы.</p>
              )}
              {link.session.role === 'writer' && link.session.paired && background && (
                <div className="stack online-background">
                  <h3>Передача в фоне</h3>
                  <p>
                    {background.active && background.until
                      ? 'Можно свернуть дневник до ' +
                        when(background.until) +
                        '. Остановить передачу в фоне можно и из уведомления Android.'
                      : 'Если свернуть дневник, компьютер продолжит видеть последний снимок. Время замеров сохранится. Для этого нужны уведомления Android.'}
                  </p>
                  {background.message && <p role="status">{background.message}</p>}
                  <button
                    type="button"
                    className="btn"
                    disabled={background.busy}
                    onClick={background.active ? background.stop : background.start}
                  >
                    {background.active
                      ? 'Остановить передачу в фоне'
                      : background.busy
                      ? 'Включаем…'
                      : 'Включить на 30 минут'}
                  </button>
                </div>
              )}
              {status.received && (
                <>
                  <p>
                    Снимок дневника от {when(status.received.sentAt)}. У каждого замера указано своё время.
                  </p>
                  {status.received.heartbeatAt && (
                    <p>
                      Последняя связь с телефоном {when(status.received.heartbeatAt)}.
                      {!status.received.nativePoint && ' Свежих показаний датчика в фоне не получено.'}
                    </p>
                  )}
                  <Rows data={status.received} />
                </>
              )}
              <div className="online-server muted">
                {link.session.endpoint}
                {status.lastContact && <span>Связь с сервером {when(status.lastContact)}</span>}
              </div>
              {link.session.role === 'writer' && link.session.lastReadAt && (
                <p className="muted">Последний запрос компьютера {when(link.session.lastReadAt)}</p>
              )}
              <button type="button" className="btn btn--danger" onClick={online.disconnect}>
                {writer ? 'Закрыть доступ' : 'Завершить просмотр'}
              </button>
            </>
          )}
          {status.message && (
            <button type="button" className="btn" onClick={online.retry}>
              Повторить сейчас
            </button>
          )}
        </>
      )}
      <p className="muted">
        {!background?.active &&
          !status.received?.background &&
          'Держите дневник открытым на телефоне или включите фоновую передачу на Android. '}
        Смена профиля, отключение передаваемого раздела и перезагрузка страницы на телефоне закрывают доступ.
      </p>
      <details className="online-info">
        <summary>Как остановить обмен</summary>
        <p>
          Перед закрытием дневника нажмите «Закрыть доступ» на телефоне. Дождитесь подтверждения удаления
          пакета с сервера. Без сети отзыв повторится, пока страница открыта.
        </p>
        <p>
          Кнопка «Завершить просмотр» отключает только компьютер. Канал истекает через сутки без передачи.
        </p>
      </details>
      <p className="muted">
        Во временном просмотре виден только архив Juggluco. Таблицы с ручным выбором столбцов сюда не попадают.
        Оповещения датчика показывает его приложение.
      </p>
    </section>
  )
}
