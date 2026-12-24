import { useState } from 'react'
import type { useAccount } from '../account/useAccount'
import type { Review } from '../account/sync'
import type { Resolution } from '../account/types'

type Account = ReturnType<typeof useAccount>

function Contents({ title, data }: { title: string; data: Review['here'] }) {
  return (
    <div className="account-contents">
      <strong>{title}</strong>
      <div>{data.people.join(' · ')}</div>
      <div className="muted">
        Измерения {data.readings} · препараты {data.boxes} · курсы {data.courses}
        {' · '}анализы {data.labs} · снимки {data.photos} · точки датчика {data.samples}
      </div>
    </div>
  )
}

function Preview({ review, account }: { review: Review; account: Account }) {
  const [picked, setPicked] = useState<{ review: Review; choices: Record<string, Resolution> }>()
  const choices = picked?.review === review ? picked.choices : {}
  const complete = review.conflicts.every((item) => choices[item.key])
  return (
    <div className="stack account-review">
      <h3>{review.joining ? 'Проверьте перед объединением' : 'Выберите, что сохранить'}</h3>
      <Contents title="На этом устройстве" data={review.here} />
      <Contents title="В аккаунте" data={review.there} />
      {review.joining && (
        <p>
          {review.blank
            ? 'Вместо пустого профиля «Я» появятся люди и записи из аккаунта.'
            : review.accountBlank
            ? 'В аккаунте пустой профиль «Я». Его заменят люди и записи с этого устройства.'
            : 'Записи объединятся на обоих устройствах. Профили с разными номерами останутся отдельными, даже если имена совпадают.'}
        </p>
      )}
      {!!review.conflicts.length && (
        <p>Оба устройства меняли одни и те же данные. Выберите вариант для каждого расхождения.</p>
      )}
      {review.conflicts.map(({ key, label, local, remote }, index) => (
        <fieldset key={key} disabled={account.status.busy}>
          <legend>{label}</legend>
          {(['local', 'remote'] as const).map((side) => (
            <label key={side}>
              <input
                type="radio"
                name={'account-choice-' + index}
                checked={choices[key] === side}
                onChange={() => setPicked({ review, choices: { ...choices, [key]: side } })}
              />
              <span>
                {side === 'local' ? 'Здесь' : 'В аккаунте'}
                <br />
                <strong>{side === 'local' ? local : remote}</strong>
              </span>
            </label>
          ))}
        </fieldset>
      ))}
      <button
        className="btn btn--primary"
        disabled={!complete || account.status.busy}
        onClick={() => account.send({ kind: 'resolve', decision: { review, choices } })}
      >
        {review.joining ? 'Синхронизировать оба устройства' : 'Сохранить на обоих устройствах'}
      </button>
    </div>
  )
}

function Connect({ account }: { account: Account }) {
  const [kind, choose] = useState<'create' | 'join'>()
  const [endpoint, setEndpoint] = useState('')
  const [secret, setSecret] = useState('')
  const owner = kind === 'create'
  return (
    <>
      <p>
        Один дневник на телефоне и компьютере. Изменения и удаления со всех профилей появятся на обоих
        устройствах.
      </p>
      <div className="online-mode">
        {(['create', 'join'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            className="btn"
            aria-pressed={kind === mode}
            disabled={account.status.busy}
            onClick={() => {
              choose(mode)
              setSecret('')
            }}
          >
            {mode === 'create' ? 'Создать аккаунт' : 'Подключить устройство'}
          </button>
        ))}
      </div>
      {kind && (
        <form
          className="stack"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault()
            account.send({ kind, endpoint: endpoint.trim(), secret })
            setSecret('')
          }}
        >
          <p>
            {owner
              ? 'Укажите свой сервер. Дневник зашифруется на этом устройстве и сохранится на сервере до удаления аккаунта.'
              : 'На первом устройстве создайте код подключения. До подтверждения можно сравнить содержимое двух дневников.'}
          </p>
          <label>
            Адрес сервера аккаунта
            <input
              required
              type="url"
              autoCapitalize="none"
              spellCheck={false}
              value={endpoint}
              placeholder="https://…"
              onChange={(event) => {
                setEndpoint(event.target.value)
                setSecret('')
              }}
            />
          </label>
          <label>
            {owner ? 'Ключ для создания аккаунта' : 'Код подключения'}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              maxLength={128}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </label>
          <p className="muted">
            {owner
              ? 'Проверьте адрес перед вводом ключа. Используйте только свой сервер.'
              : 'Код действует пять минут и открывает доступ ко всем профилям. Подключайте только своё устройство.'}
          </p>
          <button type="submit" className="btn btn--primary" disabled={account.status.busy}>
            {owner ? 'Создать и отправить дневник' : 'Сравнить дневники'}
          </button>
        </form>
      )}
    </>
  )
}

function Background({ account }: { account: Account }) {
  const mode = account.background
  if (!mode) return null
  const outcome = {
    done: 'Дневник сверен в фоне',
    retry: 'Фоновая сверка не завершилась. Android повторит попытку',
    review: 'При фоновой сверке нашлись расхождения',
    invalid: 'Не удалось проверить данные. Нажмите «Сверить сейчас»',
    reminders: 'Данные получены. Проверьте напоминания на телефоне',
    disconnected: 'Фоновый обмен остановлен',
  }
  return (
    <div className="stack account-background">
      <h3>Фоновая синхронизация</h3>
      <p role="status">
        {mode.enabled === undefined
          ? mode.error
            ? 'Режим неизвестен'
            : 'Проверяем режим Android'
          : mode.enabled
          ? 'Включена на этом телефоне'
          : 'Выключена на этом телефоне'}
      </p>
      {mode.enabled && mode.lastRun && mode.result && (
        <p>
          {outcome[mode.result]} · {new Date(mode.lastRun).toLocaleString('ru-RU')}
        </p>
      )}
      <p className="muted">
        {mode.enabled
          ? 'После закрытия дневника телефон сверяет все профили'
          : 'Если включить обмен, телефон будет сверять все профили и при закрытом дневнике'}{' '}
        при первой возможности, затем примерно раз в 15 минут. Android может задержать обмен. После
        принудительной остановки откройте дневник снова.
      </p>
      {mode.error && <p role="alert">{mode.error}</p>}
      {mode.error && mode.enabled === undefined && (
        <button type="button" className="btn" disabled={mode.busy} onClick={mode.stop}>
          Отключить обмен в фоне
        </button>
      )}
      <button
        type="button"
        className="btn"
        disabled={
          mode.busy ||
          (!mode.enabled && (account.status.busy || account.status.closing || account.status.revoking))
        }
        onClick={mode.toggle}
      >
        {mode.enabled === undefined
          ? 'Проверить режим'
          : mode.enabled
          ? 'Отключить обмен в фоне'
          : 'Включить обмен в фоне'}
      </button>
    </div>
  )
}

function Linked({ account, linx }: { account: Account; linx?: React.ReactNode }) {
  const { status, send } = account
  const [confirmation, confirm] = useState<'revoke' | 'leave'>()
  const [shown, show] = useState(true)
  const { code, review, owner, busy } = status
  const leaving = owner ? 'Удалить аккаунт с сервера' : 'Отключить это устройство'
  const revoking = status.peer ? 'Отключить второе устройство' : 'Отозвать код'
  const blocked = status.closing || status.revoking
  return (
    <>
      <div role="status">
        <strong>
          {status.closing
            ? 'Ждём отключения от сервера'
            : status.revoking
            ? 'Закрываем доступ'
            : review
            ? 'Нужно подтверждение'
            : status.error
            ? 'Обмен приостановлен'
            : status.syncing
            ? 'Сверяем дневники…'
            : !status.revision
            ? 'Подключение…'
            : status.peer
            ? 'Два устройства подключены'
            : 'Аккаунт создан'}
        </strong>
        {status.checked && <div>Последняя сверка {new Date(status.checked).toLocaleString('ru-RU')}</div>}
        <div className="muted">{status.endpoint}</div>
      </div>
      {blocked && (
        <p>
          Пока сервер не подтвердил отключение, доступ может сохраняться. Откройте дневник при подключении к
          сети.
        </p>
      )}
      {review && !blocked && <Preview account={account} review={review} />}
      {status.peer && !review && !blocked && (
        <p className="muted">
          Время сверки показывает связь с сервером. Второе устройство может быть без сети.
        </p>
      )}
      <Background account={account} />
      {linx}
      {owner && !!status.revision && !status.peer && !review && !blocked && (
        <div className="stack">
          {code && (
            <>
              <p>
                На втором устройстве нажмите «Подключить устройство». Введите тот же адрес сервера и этот
                одноразовый код в течение пяти минут.
              </p>
              {shown && <strong className="account-code">{code}</strong>}
              <button type="button" className="btn" onClick={() => show(!shown)}>
                {shown ? 'Скрыть код подключения' : 'Показать код подключения'}
              </button>
            </>
          )}
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy}
            onClick={() => {
              show(true)
              send({ kind: 'invite' })
            }}
          >
            {code ? 'Заменить код подключения' : 'Создать код подключения'}
          </button>
        </div>
      )}
      <div className="online-mode">
        <button className="btn" disabled={busy} onClick={() => send({ kind: 'refresh' })}>
          Сверить сейчас
        </button>
        {owner && !blocked && (
          <button className="btn" disabled={busy} onClick={() => confirm('revoke')}>
            {revoking}
          </button>
        )}
        {!blocked && (
          <button className="btn" disabled={busy} onClick={() => confirm('leave')}>
            {leaving}
          </button>
        )}
      </div>
      {confirmation && !blocked && (
        <div className="stack account-confirm">
          <strong>
            {confirmation === 'revoke'
              ? 'Закрыть доступ второму устройству и отменить все коды?'
              : owner
              ? 'Удалить зашифрованный дневник с сервера и отключить оба устройства?'
              : 'Остановить обмен на этом устройстве?'}
          </strong>
          <p>
            Уже полученные записи останутся на устройствах. Изменения без связи могут остаться только там, где
            их внесли.
          </p>
          <div className="online-mode">
            <button className="btn" onClick={() => confirm(undefined)}>
              Отмена
            </button>
            <button
              className="btn btn--danger"
              disabled={busy}
              onClick={() => {
                send({ kind: confirmation })
                confirm(undefined)
              }}
            >
              {confirmation === 'revoke'
                ? 'Да, закрыть доступ'
                : owner
                ? 'Да, удалить аккаунт'
                : 'Да, отключить'}
            </button>
          </div>
        </div>
      )}
    </>
  )
}

export function AccountPanel({
  account,
  linx,
  familyConnected,
  autoBackup,
}: {
  account: Account
  linx?: React.ReactNode
  familyConnected: boolean
  autoBackup: boolean
}) {
  const { status } = account
  return (
    <section className="card stack account-panel no-print" aria-label="Синхронизация дневника">
      <h2>Синхронизация дневника</h2>
      {status.error && (
        <p role="alert">
          {status.error}{' '}
          {status.connected && status.offline && 'При восстановлении связи повторим обмен автоматически.'}
        </p>
      )}
      {status.notice && <p role="status">{status.notice}</p>}
      {(familyConnected || autoBackup) && (
        <p>
          {status.connected
            ? 'Прежний автоматический обмен приостановлен.'
            : 'При подключении поставим на паузу прежний автоматический обмен.'}{' '}
          {[familyConnected && 'Семейный обмен', autoBackup && 'Автокопии'].filter(Boolean).join(' и ')} можно
          возобновить вручную после отключения аккаунта.
        </p>
      )}
      {status.connected ? <Linked account={account} linx={linx} /> : <Connect account={account} />}
      <details className="online-info">
        <summary>Какие данные синхронизируются</summary>
        <p>
          Все профили, измерения, аптечка и остатки, курсы и отметки, анализы со снимками, импортированная
          история датчика, цели, расписания и журнал уведомлений.
        </p>
        <p>
          Оформление, выбранный профиль, разрешения на уведомления и подключение к приборам настраиваются
          отдельно. Браузер сверяет данные, пока дневник открыт. В приложении Android можно отдельно включить
          обмен в фоне.
        </p>
        <p>
          Подключайте только свои устройства. Храните отдельную резервную копию. При потере обоих устройств
          ключ расшифровки восстановить нельзя.
        </p>
      </details>
    </section>
  )
}
