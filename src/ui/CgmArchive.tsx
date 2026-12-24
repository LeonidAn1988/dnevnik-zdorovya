import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { CgmSeriesInfo } from '../cgm/archive'
import { cgmCsv, cgmDayInput, cgmTrace, cgmWindow } from '../cgm/report'
import { MAPPED_CGM_SOURCE, type CgmHistory } from '../cgm/juggluco'
import { platform } from '../platform/ports'
import type { Person } from '../types'
import { CgmHistoryImport } from './CgmHistoryImport'

const COUNT = new Intl.NumberFormat('ru-RU')
const MG = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
const MMOL = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const CSV_MIME = 'text/csv;charset=utf-8'
const PERIODS = [1, 7, 14] as const
type Period = typeof PERIODS[number]
type CalendarWindow = ReturnType<typeof cgmWindow>

const unitTitle = (unit: CgmHistory['unit']) => unit === 'mg/dL' ? 'мг/дл' : 'ммоль/л'
const readingFormat = (unit: CgmHistory['unit']) => unit === 'mg/dL' ? MG : MMOL

function reportClock(timeZone: string) {
  return {
    timeZone,
    date: new Intl.DateTimeFormat('ru-RU', { timeZone, dateStyle: 'medium' }),
    time: new Intl.DateTimeFormat('ru-RU', { timeZone, hour: '2-digit', minute: '2-digit' }),
    timestamp: new Intl.DateTimeFormat('ru-RU', {
      timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'shortOffset',
    }),
  }
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
type ReportClock = ReturnType<typeof reportClock>

function Trace({ history, window, trace, clock }: {
  history: CgmHistory
  window: CalendarWindow
  trace: ReturnType<typeof cgmTrace>
  clock: ReportClock
}) {
  const isOneDay = window.calendarDays === 1
  const timeFormatter = isOneDay ? clock.time : clock.date
  const number = readingFormat(history.unit)
  const unit = unitTitle(history.unit)
  const step = history.unit === 'mg/dL' ? 10 : 1
  const min = Math.max(0, Math.floor((trace.low - step / 2) / step) * step)
  const max = Math.ceil((trace.high + step / 2) / step) * step
  const middle = Math.round(((max + min) / 2) / (step / 2)) * (step / 2)
  // Use one vector path so a multi-day query remains light even on a phone.
  const width = 720
  const height = 180
  const x = (ts: number) => 4 + (width - 8) * (ts - window.from) / (window.to - window.from)
  const y = (value: number) => 4 + (height - 8) * (max - value) / (max - min)
  const path = trace.points.map(sample => `M${x(sample.measuredAt).toFixed(2)} ${y(sample.value).toFixed(2)}h0.04`).join('')
  const reduced = trace.points.length < history.samples.length
  return (
    <figure className="cgm-trace">
      <figcaption className="stack">
        <strong>Сохранённые показания · {unit}</strong>
        <span className="muted">{reduced ? 'На каждом участке показаны крайние значения. Полный ряд доступен в CSV.' : 'Точки показывают сохранённые отсчёты. Близкие точки могут сливаться на этом масштабе.'}</span>
      </figcaption>
      <div className="cgm-trace__plot" aria-hidden="true">
        <div className="cgm-trace__axis">
          {[max, middle, min].map(value => <span key={value}>{number.format(value)}</span>)}
        </div>
        <div className="cgm-trace__ticks">
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" focusable="false">
            {[max, middle, min].map(value => <line key={value} x1={0} x2={width} y1={y(value)} y2={y(value)} vectorEffect="non-scaling-stroke" />)}
            <path d={path} vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="cgm-trace__time">
            <span>{timeFormatter.format(window.from)}</span>
            <span>{timeFormatter.format((window.from + window.to) / 2)}</span>
            <span>{timeFormatter.format(window.to - 1)}</span>
          </div>
        </div>
      </div>
    </figure>
  )
}

function ReportBody({ history, window, profileName, reference, trace, clock }: {
  history: CgmHistory
  window: CalendarWindow
  profileName: string
  reference: string
  trace: ReturnType<typeof cgmTrace>
  clock: ReportClock
}) {
  const number = readingFormat(history.unit)
  const unit = unitTitle(history.unit)
  return (
    <>
      <dl className="cgm-report__facts">
        <div><dt>Профиль</dt><dd>{profileName}</dd></div>
        <div><dt>Период</dt><dd>{clock.date.format(window.from)} — {clock.date.format(window.to - 1)} · {clock.timeZone}</dd></div>
        <div><dt>Источник</dt><dd>{history.source === MAPPED_CGM_SOURCE ? 'Таблица пользователя' : 'Juggluco TSV'} · ряд {reference}</dd></div>
        <div><dt>Отсчёты</dt><dd>{COUNT.format(history.samples.length)}</dd></div>
        {trace.first && trace.last && trace.first.measuredAt !== trace.last.measuredAt && <div>
          <dt>Время наблюдений</dt><dd>{clock.timestamp.format(trace.first.measuredAt)} — {clock.timestamp.format(trace.last.measuredAt)}</dd>
        </div>}
        <div><dt>Минимум / максимум</dt><dd>{number.format(trace.low)} / {number.format(trace.high)} {unit}</dd></div>
        {trace.last && <div><dt>Последний в периоде</dt><dd>{trace.lastAmbiguous
          ? 'На одной отметке времени сохранены разные значения.'
          : `${number.format(trace.last.value)} ${unit} · ${clock.timestamp.format(trace.last.measuredAt)}`}</dd></div>}
      </dl>
      <Trace history={history} window={window} trace={trace} clock={clock} />
      <p className="muted">Интервал этого ряда требует проверки. Покрытие, время в диапазонах и GMI пока недоступны.</p>
    </>
  )
}

function PointTable({ history, clock }: { history: CgmHistory; clock: ReportClock }) {
  const pageSize = 30
  const [offset, setOffset] = useState(0)
  const total = history.samples.length
  const first = Math.max(0, total - offset - pageSize)
  const points = history.samples.slice(first, total - offset).reverse()
  const number = readingFormat(history.unit)
  return (
    <details className="cgm-report__points no-print">
      <summary>Отсчёты списком</summary>
      <table className="cgm-report__table">
        <caption>{COUNT.format(offset + 1)}–{COUNT.format(offset + points.length)} из {COUNT.format(total)}</caption>
        <thead><tr><th scope="col">Время замера</th><th scope="col">Глюкоза, {unitTitle(history.unit)}</th></tr></thead>
        <tbody>{points.map(sample => <tr key={sample.minute}>
          <td><time dateTime={new Date(sample.measuredAt).toISOString()}>{clock.timestamp.format(sample.measuredAt)}</time></td>
          <td>{number.format(sample.value)}</td>
        </tr>)}</tbody>
      </table>
      {total > pageSize && <div className="row">
        <button type="button" className="btn" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>Более новые</button>
        <button type="button" className="btn" disabled={offset + pageSize >= total} onClick={() => setOffset(offset + pageSize)}>Более ранние</button>
      </div>}
    </details>
  )
}

function PrintCopy({ onFinish, ...props }: ComponentProps<typeof ReportBody> & { onFinish: () => void }) {
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.add('cgm-print-preview')
    return () => { root.classList.remove('cgm-print-preview') }
  }, [])
  useEffect(() => {
    window.addEventListener('afterprint', onFinish)
    return () => window.removeEventListener('afterprint', onFinish)
  }, [onFinish])
  return createPortal(<article className="cgm-print-copy stack">
    <h1>Архив глюкозы с датчика</h1>
    <ReportBody {...props} />
  </article>, document.body)
}

function SeriesReport({ person, profileName, series, revision }: {
  person: string
  profileName: string
  series: CgmSeriesInfo
  revision: number
}) {
  const minDay = cgmDayInput(series.firstAt)
  const maxDay = cgmDayInput(series.lastAt)
  const periodId = useId()
  const timeZone = localZone()
  const clock = useMemo(() => reportClock(timeZone), [timeZone])
  const [pickedDay, setPickedDay] = useState(maxDay)
  const [days, setDays] = useState<Period>(1)
  const lastDay = pickedDay < minDay || pickedDay > maxDay ? maxDay : pickedDay
  const window = useMemo(() => cgmWindow(lastDay, days), [lastDay, days, timeZone])
  const [retry, setRetry] = useState(0)
  const request = `${window.from}:${window.to}:${timeZone}:${revision}:${retry}`
  const activeRequest = useRef<{ request: string } | null>(null)
  const [result, setResult] = useState<{ request: string; history: CgmHistory | null; failed: boolean } | null>(null)
  const [action, setAction] = useState<{ request: string; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [printing, setPrinting] = useState<string | null>(null)
  const current = result?.request === request ? result : null
  const history = current?.history
  const trace = useMemo(() => history?.samples.length ? cgmTrace(history.samples, window) : null, [history, window])

  useLayoutEffect(() => {
    activeRequest.current = { request }
    return () => { activeRequest.current = null }
  }, [request])

  useEffect(() => {
    let active = true
    void platform().storage.readCgmSeries(person, series.sensor, window, series.reference).then(
      history => { if (active) setResult({ request, history, failed: false }) },
      () => { if (active) setResult({ request, history: null, failed: true }) },
    )
    return () => { active = false }
  }, [person, series.sensor, series.reference, window, request])

  async function readFresh() {
    const atStart = activeRequest.current
    const history = await platform().storage.readCgmSeries(person, series.sensor, window, series.reference)
    if (!atStart || activeRequest.current !== atStart) return null
    if (history?.samples.length) return history
    setResult({ request, history, failed: false })
    setPreview(null)
    setPrinting(null)
    return null
  }

  function closePreview() {
    setPreview(null)
    setPrinting(null)
  }

  async function saveCsv() {
    setSaving(true)
    setAction(null)
    try {
      const history = await readFresh()
      if (!history) return
      const { reference } = series
      const filename = `cgm_${reference}_${cgmDayInput(window.from)}_${lastDay}.csv`
      const saved = await platform().files.save(filename, cgmCsv(history, { profileName, reference, period: window, timeZone }), CSV_MIME)
      setAction({ request, text: saved ? 'CSV сохранён.' : 'CSV не сохранён. Можно повторить выгрузку.' })
    } catch { setAction({ request, text: 'Не удалось сохранить CSV. Повторите выгрузку.' }) }
    finally { setSaving(false) }
  }

  async function printReport() {
    setSaving(true)
    setAction(null)
    try {
      const fresh = await readFresh()
      if (!fresh) return
      // The print port snapshots the current WebView. Commit the verified
      // source and isolate its printable document before invoking the port.
      flushSync(() => {
        setResult({ request, history: fresh, failed: false })
        setPrinting(request)
      })
      if (await platform().files.print('Архив глюкозы с датчика')) return
    } catch { /* The same recovery applies to an unsupported or failed print port. */ }
    finally { setSaving(false) }
    setPrinting(null)
    setAction({ request, text: 'Печать не запустилась. Попробуйте снова или сохраните CSV.' })
  }

  return (
    <div className="stack" aria-busy={!current}>
      <div className="cgm-report__filters no-print">
        <div className="cgm-report__field">
          <label htmlFor={periodId}>Период</label>
          <select id={periodId} className="input" value={days} onChange={event => {
            closePreview()
            setDays(Number(event.currentTarget.value) as Period)
          }}>
            {PERIODS.map(period => <option key={period} value={period}>{period === 1 ? '1 день' : `${period} дней`}</option>)}
          </select>
        </div>
        <label>Последний день периода
          <input className="input" type="date" min={minDay} max={maxDay} value={lastDay}
            onChange={event => {
              if (!event.currentTarget.validity.valid || !event.currentTarget.value) return
              closePreview()
              setPickedDay(event.currentTarget.value)
            }} />
        </label>
      </div>
      {!current && <p role="status">Читаю отсчёты…</p>}
      {current?.failed && <div className="stack"><p role="alert">Не удалось прочитать отсчёты этого датчика.</p>
        <button className="btn" type="button" onClick={() => setRetry(value => value + 1)}>Повторить чтение</button></div>}
      {current && !current.failed && !history && <p role="status">Этот ряд больше недоступен. Откройте архив снова.</p>}
      {history && !trace && <p role="status">В выбранном периоде показаний нет.</p>}
      {history && trace && <>
        <ReportBody history={history} window={window} profileName={profileName} reference={series.reference} trace={trace} clock={clock} />
        <PointTable key={request} history={history} clock={clock} />
        <div className="row no-print">
          <button type="button" className="btn" onClick={() => void saveCsv()} disabled={saving}>Сохранить CSV</button>
          {preview === request ? <>
            <button type="button" className="btn btn--primary" onClick={() => void printReport()} disabled={saving}>Печать или PDF</button>
            <button type="button" className="btn" onClick={closePreview} disabled={saving}>Закрыть предпросмотр</button>
          </> : <button type="button" className="btn" onClick={() => setPreview(request)}>Подготовить к печати</button>}
        </div>
        {action?.request === request && <p role="status">{action.text}</p>}
        {printing === request && <PrintCopy history={history} window={window} profileName={profileName}
          reference={series.reference} trace={trace} clock={clock} onFinish={() => setPrinting(null)} />}
      </>}
    </div>
  )
}

export function CgmArchive({ person, profileName, showArchive = false }: { person: Person; profileName: string; showArchive?: boolean }) {
  const seriesId = useId()
  const timeZone = localZone()
  const date = useMemo(() => reportClock(timeZone).date, [timeZone])
  const [revision, setRevision] = useState(0)
  const [list, setList] = useState<{ revision: number; series: CgmSeriesInfo[] | null } | null>(null)
  const [open, setOpen] = useState(showArchive)
  useEffect(() => {
    if (!showArchive) return
    const frame = requestAnimationFrame(() => document.getElementById(seriesId + '-archive')?.scrollIntoView({ block: 'center' }))
    return () => cancelAnimationFrame(frame)
  }, [seriesId, showArchive])
  const [selected, setSelected] = useState<string | null>(null)
  const current = list?.revision === revision ? list : null
  const series = current?.series
  const active = series?.find(item => item.sensor === selected) ?? series?.[0]
  const reload = () => setRevision(value => value + 1)
  useEffect(() => {
    window.addEventListener('diary-cgm-changed', reload)
    return () => window.removeEventListener('diary-cgm-changed', reload)
  }, [])

  useEffect(() => {
    let active = true
    void platform().storage.listCgmSeries(person.id).then(
      series => { if (active) setList({ revision, series }) },
      () => { if (active) setList({ revision, series: null }) },
    )
    return () => { active = false }
  }, [person.id, revision])

  return (
    <>
      {(open || active) && <details className="overview-charts no-print" open={open}
        onToggle={event => {
          const next = event.currentTarget.open
          setOpen(next)
          if (next && !open) reload()
        }}>
        <summary id={seriesId + '-archive'}>Архив датчика · график и выгрузка</summary>
        {open && <section className="card stack" aria-label="Архив датчика">
          {!current && <p role="status">Читаю список датчиков…</p>}
          {current && !series && <p role="alert">Не удалось прочитать список датчиков. Повторите открытие архива.</p>}
          {series && !active && <p role="status">Сохранённых показаний пока нет.</p>}
          {active && series && series.length > 1 && <div className="cgm-report__field">
            <label htmlFor={seriesId}>Датчик</label>
            <select id={seriesId} className="input" value={series.indexOf(active)} onChange={event => setSelected(series[Number(event.currentTarget.value)].sensor)}>
              {series.map((item, index) => <option key={item.sensor} value={index}>
                {item.source === MAPPED_CGM_SOURCE ? 'Таблица' : 'Ряд'} {item.reference} · датчик …{item.sensor.slice(-4)} · {date.format(item.firstAt)} — {date.format(item.lastAt)}
              </option>)}
            </select>
          </div>}
          {active && <SeriesReport key={active.sensor} person={person.id} profileName={profileName} series={active} revision={revision} />}
        </section>}
      </details>}
      {current && !series && !open && <p role="alert">Не удалось открыть архив датчика. <button className="btn" type="button" onClick={reload}>Повторить</button></p>}
      <CgmHistoryImport person={person} profileName={profileName} series={series} onArchiveChange={reload} />
      <CgmHistoryImport mapped person={person} profileName={profileName} series={series} onArchiveChange={reload} />
    </>
  )
}
