import { useId, useLayoutEffect, useReducer, useRef, useState, type Dispatch } from 'react'
import { createCgmDemo, demoWindowStart, stepCgmDemo, type CgmDemo, type CgmDemoAction, type DemoKind } from '../cgm/demo'
import { десятичное, plural } from '../logic/plural'
import { ChevronIcon, ListIcon } from './icons'

type Tab = 'sync' | 'alerts' | 'journal'
type Controls = { state: CgmDemo; send: Dispatch<CgmDemoAction> }
const TABS = { sync: 'Связь', alerts: 'Сигналы', journal: 'Журнал' } as const
const MINUTE = 60_000
const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
const time = (at: number) => clock.format(at)
const text: Record<DemoKind, string> = {
  started: 'Начата тестовая сессия',
  waiting: 'Ожидание первого замера',
  warming: 'Начался прогрев',
  sample: 'Получен новый замер',
  lost: 'Поступление данных прервалось',
  opened: 'Больше пяти минут без новых данных',
  recovered: 'Данные снова поступают',
  missed: 'Перерыв обнаружен после восстановления',
  backfill: 'Пробелы в истории заполнены',
  revoked: 'Доступ к данным отозван',
  ended: 'Сессия завершена',
  'gap-on': 'Включено сообщение о перерыве',
  'gap-off': 'Отключено сообщение о перерыве',
  'recovery-on': 'Включено сообщение о восстановлении',
  'recovery-off': 'Отключено сообщение о восстановлении',
  'permission-allowed': 'Показ уведомлений разрешён',
  'permission-denied': 'Уведомления запрещены',
  'permission-muted': 'Канал уведомлений выключен',
  'preview-gap': 'Показано сообщение о перерыве',
  'preview-recovery': 'Показано сообщение о восстановлении',
  'preview-test': 'Показано пробное уведомление',
  'blocked-denied': 'Нет разрешения на уведомления',
  'blocked-muted': 'Показ заблокирован в настройках канала',
  dismissed: 'Уведомление закрыто',
  skipped: 'Сигнал выключен в настройках',
}
const syncEvents = new Set<DemoKind>(['started', 'waiting', 'warming', 'sample', 'lost', 'opened', 'recovered', 'missed', 'backfill', 'revoked', 'ended'])
const noticeText = { test: 'Пробное уведомление', gap: 'Новые данные не поступили', recovery: 'Данные снова поступают' }
const signalLabel = { gap: 'Сигнал о перерыве', recovery: 'Сигнал о восстановлении', test: 'Пробное уведомление' }
function eventText(row: CgmDemo['events'][number]) {
  return row.signal ? `${signalLabel[row.signal]} · ${text[row.kind]}` : text[row.kind]
}
const isStopped = (state: CgmDemo) => state.status === 'ended' || state.status === 'access-revoked'

function SignalIcon() {
  return <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" aria-hidden="true">
    <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
    <path d="M7.8 7.8a6 6 0 0 0 0 8.4m8.4-8.4a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14" />
  </svg>
}

function BellIcon() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 9a6 6 0 0 1 12 0c0 4 1 5 2 7H4c1-2 2-3 2-7ZM10 20a3 3 0 0 0 4 0M12 2v1" />
  </svg>
}

function Preview({ state, send }: Controls) {
  const last = state.events[0]?.kind
  const blocked = last === 'blocked-denied' || last === 'blocked-muted'
  if (state.notice === null && !blocked) return null
  return <div className="linx-notice" data-demo-notice={state.notice ?? undefined}>
    <BellIcon />
    <div><strong>{state.notice ? noticeText[state.notice] : eventText(state.events[0])}</strong>
      <p>{blocked ? 'В разделе «Сигналы» выберите условие «Разрешены».' : 'Пример внутри демо.'}</p>
    </div>
    {state.notice && <button className="btn btn--icon" type="button" aria-label="Закрыть уведомление"
      data-demo-action="dismiss" onClick={() => send({ type: 'dismiss' })}><CloseIcon /></button>}
  </div>
}

function CloseIcon() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
}

/** The demo contract uses one-minute samples. Never connect points across a missing interval. */
function traceWindow(state: CgmDemo) {
  const start = demoWindowStart(state) ?? state.now
  const holes: { from: number; to: number }[] = []
  let previous = start
  for (const [i, row] of state.readings.entries()) {
    // At the left edge the first minute is expected, even when its predecessor has expired.
    if (row.at > previous + (i === 0 ? 0 : MINUTE)) holes.push({ from: previous, to: row.at })
    previous = row.at
  }
  if (previous < state.now) holes.push({ from: previous, to: state.now })
  return { from: Math.min(start, state.now - 5 * MINUTE), holes }
}

function DemoTrace({ state, trace }: { state: CgmDemo; trace: ReturnType<typeof traceWindow> }) {
  const rows = state.readings
  if (!rows.length) return null
  const { from, holes } = trace
  const x = (at: number) => 6 + 488 * (at - from) / (state.now - from)
  const y = (value: number) => 8 + (7 - value) * 55
  const path = rows.map((row, i) => {
    const join = i > 0 && row.at - rows[i - 1].at === MINUTE
    return (join ? 'L' : 'M') + x(row.at) + ' ' + y(row.value)
  }).join(' ')
  return <div className="linx-trace">
    <figure aria-label="Тестовые показания, ммоль/л">
      <div className="linx-trace__scale" aria-hidden="true"><span>7</span><span>6</span><span>5</span></div>
      <svg viewBox="0 0 500 126" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {holes.map(hole => <rect key={hole.from} x={x(hole.from)} width={x(hole.to) - x(hole.from)} y="0" height="126" />)}
        {[7, 6, 5].map(level => <line key={level} x1={0} x2={500} y1={y(level)} y2={y(level)} />)}
        <path d={path} vectorEffect="non-scaling-stroke" />
        {rows.map(row => <g data-origin={row.origin} key={row.at}>
          <path className="linx-trace__dot" d={`M${x(row.at)} ${y(row.value)}h0.01`} vectorEffect="non-scaling-stroke" />
          {row.origin === 'backfill' && <path className="linx-trace__hole"
            d={`M${x(row.at)} ${y(row.value)}h0.01`} vectorEffect="non-scaling-stroke" />}
        </g>)}
      </svg>
      <div className="linx-trace__times" aria-hidden="true">
        <span>{time(from)}</span><span>{time(state.now)}</span>
      </div>
      <figcaption>{holes.length > 0 && 'Затенены пропуски в данных. '}
        {rows.some(row => row.origin === 'backfill') ? 'Пустые кружки — из истории.'
          : !holes.length && 'Все замеры на графике тестовые.'}</figcaption>
    </figure>
    <details className="linx-list">
      <summary>Показания за период · {rows.length}</summary>
      <table>
        <thead><tr><th scope="col">Время</th><th scope="col">ммоль/л</th></tr></thead>
        <tbody>{[...rows].reverse().map(row => <tr key={row.at}>
          <td>{time(row.at)}{row.origin === 'backfill' && <span className="linx-hint"> · из истории</span>}</td>
          <td>{десятичное(row.value)}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </div>
}

function Confirm({ type, send }: { type: 'reset' | 'clear'; send: Controls['send'] }) {
  const [confirm, setConfirm] = useState(false)
  const clear = type === 'clear'
  const prompt = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (confirm) cancel.current?.focus()
    else if (restoreFocus.current) trigger.current?.focus()
  }, [confirm])
  if (!confirm) return <button ref={trigger} className="btn" type="button" data-demo-action={type}
    onClick={() => { restoreFocus.current = true; setConfirm(true) }}>
    {clear ? 'Очистить журнал' : 'Сбросить демо'}
  </button>
  return <div className="linx-confirm" role="group" aria-labelledby={prompt}>
    <p id={prompt}>{clear ? 'Удалить все события демо? Показания и настройки останутся.'
      : 'Начать пример заново? Настройки и события демо будут сброшены.'}</p>
    <div className="linx-buttons">
      <button ref={cancel} type="button" className="btn" onClick={() => setConfirm(false)}>Отмена</button>
      <button type="button" className="btn btn--danger" data-demo-action={`confirm-${type}`}
        onClick={() => { setConfirm(false); send({ type }) }}>{clear ? 'Удалить события' : 'Сбросить'}</button>
    </div>
  </div>
}

function Sync({ state, send }: Controls) {
  const stopped = isStopped(state)
  const starting = state.status === 'waiting' || state.status === 'warming'
  const latest = state.readings.find(row => row.origin === 'live' && row.at === state.monitor.lastFreshAt)
  const elapsed = latest ? (state.now - latest.at) / MINUTE : 0
  const trace = traceWindow(state)
  const canFill = trace.holes.length > 0
  const filled = state.gap ? !canFill : state.events[0]?.kind === 'backfill'
  const status = stopped ? text[state.status === 'ended' ? 'ended' : 'revoked']
    : state.status === 'waiting' ? 'Ждём первый замер' : state.status === 'warming' ? 'Идёт прогрев'
    : state.status === 'stale' ? 'Данные задерживаются'
    : state.status === 'connection-lost' ? 'Связь потеряна' : 'Данные поступают'
  return <>
    <div className="linx-status" data-demo-status={state.status} role="status" aria-atomic="true">
      <div className="linx-status__heading">
        <h3>{status}</h3>
        <time aria-label={`Время в демо ${time(state.now)}`}>{time(state.now)}</time>
      </div>
      {state.status === 'live' && latest && <div className="linx-value">
        <strong>{десятичное(latest.value)}</strong><span>ммоль/л</span>
        <span>Тестовый замер</span>
      </div>}
      {(state.status === 'connection-lost' || state.status === 'stale') && latest &&
        <p>До перерыва, в {time(latest.at)} · {elapsed} мин назад</p>}
      {stopped && <p>Поступление данных остановлено. В новой сессии уведомления нужно включить заново.</p>}
      {starting && <p>До первого замера проверка перерывов не начнётся.</p>}
      {state.status === 'stale' && <p>Причина задержки неизвестна.</p>}
      {!stopped && filled && <p>История дополнена.{state.gap && ' Поток ещё не восстановлен.'}</p>}
      {state.events[0]?.kind === 'missed' && <p>Перерыв уже закончился. Он попал только в журнал.</p>}
    </div>
    {!stopped && <DemoTrace state={state} trace={trace} />}
    <div className="linx-buttons">
      {stopped ? <>
        <button className="btn btn--primary" data-demo-action="restart" type="button" onClick={() => send({ type: 'restart' })}>Начать с замера</button>
        <button className="btn" data-demo-action="wait" type="button" onClick={() => send({ type: 'wait' })}>Начать с ожидания</button>
      </> : starting ? <>
        {state.status === 'waiting' && <button className="btn" data-demo-action="warm" type="button" onClick={() => send({ type: 'warm' })}>Показать прогрев</button>}
        <button className="btn btn--primary" data-demo-action="next" type="button" onClick={() => send({ type: 'next' })}>Первый замер</button>
      </> : state.gap ? <>
        <button className="btn btn--primary" data-demo-action="restore" type="button" onClick={() => send({ type: 'restore' })}>Возобновить поток</button>
        <button className="btn" data-demo-action="backfill" type="button" disabled={!canFill}
          onClick={() => send({ type: 'backfill' })}>{canFill ? 'Догрузить историю' : 'История загружена'}</button>
      </> : <>
        <button className="btn btn--primary" data-demo-action="next" type="button" onClick={() => send({ type: 'next' })}>Следующий замер</button>
        <button className="btn" data-demo-action="lose" type="button" onClick={() => send({ type: 'lose' })}>Перерыв на 6 минут</button>
      </>}
    </div>
    <p className="linx-hint">{stopped ? 'Это изменение касается только демо.' : starting
      ? 'Время в примере условное. Длительность прогрева вашего датчика здесь не моделируется.' : state.gap
      ? 'Догрузка заполняет пропуски в истории. Для восстановления нужен новый замер.'
      : 'Время меняется по нажатию. Каждый новый замер добавляет минуту.'}</p>
    <details className="linx-list" data-scenarios="">
      <summary>Другие сценарии</summary>
      <div className="linx-options">
        {!stopped && <>
          {state.status === 'live' && canFill && <button className="btn" type="button" data-demo-action="backfill"
            onClick={() => send({ type: 'backfill' })}>Догрузить историю</button>}
          {state.status === 'live' && <>
            <button className="btn" type="button" data-demo-action="silent" onClick={() => send({ type: 'silent' })}>Задержка без известной причины</button>
            <button className="btn" type="button" data-demo-action="miss" onClick={() => send({ type: 'miss' })}>Показать прошедший перерыв</button>
          </>}
          <button className="btn" type="button" data-demo-action="revoke" onClick={() => send({ type: 'revoke' })}>Отозвать доступ в демо</button>
          <button className="btn" type="button" data-demo-action="end" onClick={() => send({ type: 'end' })}>Завершить сессию</button>
        </>}
        <Confirm type="reset" send={send} />
      </div>
    </details>
    <details className="linx-list">
      <summary>Как проверить LinX 1.7.1</summary>
      <p>В настройках Android посмотрите название и версию приложения. В LinX проверьте, есть ли выгрузка измерений с датой, временем и единицами.</p>
      <p>Совместимость этой версии пока не проверена. Отключать датчик, менять сопряжение или выключать штатные сигналы для проверки не нужно.</p>
    </details>
  </>
}

function Alerts({ state, send }: Controls) {
  const inactive = isStopped(state)
  return <>
    <div>
      <h3>Уведомления</h3>
      <p className="linx-hint">Примеры появляются только здесь. Сигналы LinX и напоминания о лекарствах не изменятся.</p>
    </div>
    {inactive && <p>Чтобы включить уведомления, начните новую сессию на вкладке «Связь».</p>}
    <div className="linx-switches">
      {(['gap', 'recovery'] as const).map(key => <label key={key} className="linx-switch">
        <span><strong>{key === 'gap' ? 'Нет новых данных' : 'Данные снова поступают'}</strong>
          <span>{key === 'gap' ? 'В демо — если новых данных нет больше 5 минут.' : 'При первом новом замере после перерыва.'}</span>
        </span>
        <input role="switch" type="checkbox" data-demo-pref={key} checked={state.preferences[key]} disabled={inactive}
          onChange={event => send({ type: 'preference', key, value: event.currentTarget.checked })} />
      </label>)}
    </div>
    <label className="linx-select">Условия показа в демо
      <select data-demo-permission="" value={state.permission}
        onChange={event => send({ type: 'permission', value: event.currentTarget.value as CgmDemo['permission'] })}>
        <option value="allowed">Разрешены</option>
        <option value="denied">Нет разрешения</option>
        <option value="muted">Канал выключен</option>
      </select>
    </label>
    <button className="btn btn--primary" data-demo-action="test" type="button"
      onClick={() => send({ type: 'test' })}>Проверить показ</button>
    <p className="linx-hint">Проверка работает и при выключенных сигналах. Чтобы увидеть оба сообщения, включите их и нажмите «Перерыв на 6 минут» на вкладке «Связь», затем возобновите поток.</p>
  </>
}

function Journal({ state, send }: Controls) {
  const [filter, setFilter] = useState('all')
  const rows = state.events.filter(event => filter === 'all' || syncEvents.has(event.kind) === (filter === 'sync'))
  return <>
    <div><h3>Журнал событий</h3><p className="linx-hint">До 100 последних событий, сначала новые. Время условное.</p></div>
    <label className="linx-select"><span className="sr-only">Показать события</span>
      <select data-demo-filter="" value={filter} onChange={event => setFilter(event.currentTarget.value)}>
        <option value="all">Все события</option>
        <option value="sync">Синхронизация</option>
        <option value="alerts">Уведомления</option>
      </select>
    </label>
    <p className="linx-hint" role="status">{rows.length
      ? `${rows.length} ${plural(rows.length, 'событие', 'события', 'событий')}`
      : state.events.length ? 'В этой группе пока нет событий.' : 'Журнал пуст. Новые события появятся при проверке связи и уведомлений.'}</p>
    {rows.length > 0 && <ol className="linx-timeline">
      {rows.map(row => <li key={row.id} data-demo-event={row.kind} data-demo-signal={row.signal}>
        <time>{time(row.at)}</time>
        <span className="linx-timeline__symbol">{syncEvents.has(row.kind) ? <SignalIcon /> : <BellIcon />}</span>
        <span>{eventText(row)}</span>
      </li>)}
    </ol>}
    {state.events.length > 0 && <Confirm type="clear" send={send} />}
  </>
}

function DemoPanels({ state, send, profileName, close }: Controls & { profileName: string; close?: () => void }) {
  const [tab, setTab] = useState<Tab>('sync')
  const body = useRef<HTMLDivElement>(null)
  const showResult = useRef(false)
  const panel = useId()
  const labels = { sync: 'Синхронизация', alerts: 'Уведомления', journal: 'Журнал событий' }
  // An action can remove the focused button or replace it with a different
  // command. Keep Enter from activating its replacement on the next press.
  useLayoutEffect(() => {
    if (!showResult.current) return
    showResult.current = false
    body.current?.focus({ preventScroll: true })
    body.current?.scrollTo({ top: 0 })
  }, [state])
  const act: Controls['send'] = action => {
    showResult.current = !['preference', 'permission', 'next'].includes(action.type)
    send(action)
  }
  const last = state.events[0]?.kind
  return <>
    <header className="linx-head">
      <div><h2>LinX 1.7.1</h2><strong>Тестовые данные</strong></div>
      {close && <button type="button" className="btn btn--icon" aria-label="Закрыть демо" data-demo-action="close"
        onClick={close}><CloseIcon /></button>}
    </header>
    <div className="linx-nav" role="group" aria-label="Разделы демо">
      {(Object.keys(TABS) as Tab[]).map(key => <button key={key} type="button" aria-controls={panel}
        data-demo-tab={key} aria-pressed={tab === key} onClick={() => {
          setTab(key)
          body.current?.scrollTo({ top: 0 })
        }}>
        {key === 'sync' ? <SignalIcon /> : key === 'alerts' ? <BellIcon /> : <ListIcon />}
        {TABS[key]}
      </button>)}
    </div>
    <div className="linx-body" ref={body} id={panel} role="region" aria-label={labels[tab]} tabIndex={0}>
      <div className="linx-context">LinX не подключён{close && <> · Демо для профиля «<bdi>{profileName}</bdi>»</>}</div>
      <div className="sr-only" role="status" aria-atomic="true">
        <span key={state.sequence}>{last && last !== 'sample' && eventText(state.events[0])}</span>
      </div>
      {tab !== 'journal' && <Preview state={state} send={act} />}
      {tab === 'sync' ? <Sync state={state} send={act} />
        : tab === 'alerts' ? <Alerts state={state} send={act} /> : <Journal state={state} send={act} />}
      <footer>{close
        ? 'Замеры не записываются в дневник. Демо сбрасывается при выходе из раздела «Сахар» или смене профиля.'
        : 'Все показания вымышлены. При перезагрузке демо начнётся заново.'}</footer>
    </div>
  </>
}

/** Standalone offline example uses the same controls without installing a platform. */
export function CgmDemoExample() {
  const [state, send] = useReducer(stepCgmDemo, 'example', createCgmDemo)
  return <section className="cgm-demo linx-example" aria-label="Демонстрация LinX">
    <DemoPanels state={state} send={send} profileName="Пример" />
  </section>
}

export function CgmDemoEntry({ person, profileName }: { person: string; profileName: string }) {
  const [state, send] = useReducer(stepCgmDemo, person, createCgmDemo)
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const sheet = dialog.current
    if (!sheet || !open) return
    sheet.showModal()
    return () => { if (sheet.open) sheet.close() }
  }, [open])
  return <>
    <button type="button" className="linx-entry no-print" ref={trigger} data-cgm-demo="open"
      onClick={() => setOpen(true)} aria-haspopup="dialog">
      <SignalIcon /><span><strong>LinX 1.7.1 · демо</strong>
        <small>Синхронизация<span className="sr-only">, уведомления и журнал на тестовых данных</span></small>
      </span><ChevronIcon />
    </button>
    {open && <dialog ref={dialog} className="sheet cgm-demo no-print" aria-label="LinX 1.7.1 · Тестовые данные"
      onClose={() => {
        if (dialog.current?.open) return
        setOpen(false)
        trigger.current?.focus({ preventScroll: true })
      }}>
      <DemoPanels state={state} send={send} profileName={profileName} close={() => dialog.current?.close()} />
    </dialog>}
  </>
}
