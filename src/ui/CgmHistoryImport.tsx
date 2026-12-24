import { useRef, useState, type ChangeEvent } from 'react'
import type { CgmSeriesInfo } from '../cgm/archive'
import { CGM_HISTORY_SOURCE, MAPPED_CGM_SOURCE, MAX_CGM_FILE_BYTES, parseJugglucoStream, type CgmImportPreview, type CgmParsedHistory } from '../cgm/juggluco'
import { readLinxTable, type LinxTable } from '../cgm/linx-export'
import { CgmLinxFields } from './CgmLinxFields'
import { plural } from '../logic/plural'
import { platform } from '../platform/ports'
import type { Person } from '../types'

const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' })
const count = new Intl.NumberFormat('ru-RU').format
const readings = (n: number) => `${count(n)} ${plural(n, 'показание', 'показания', 'показаний')}`
const total = (list: readonly CgmSeriesInfo[]) => list.reduce((sum, item) => sum + item.count, 0)

function ImportReview({ history, preview }: { history: CgmParsedHistory; preview: CgmImportPreview | null }) {
  const { samples, repeatedRows, firstLine } = history
  const from = samples[0].measuredAt
  const to = samples.at(-1)!.measuredAt
  return <>
    <div>
      <strong>Датчик …{history.sensor.slice(-4)} · строка {firstLine}</strong>
      <div>{readings(samples.length)} в {history.unit === 'mg/dL' ? 'мг/дл' : 'ммоль/л'}</div>
      <div className="muted">{date.format(from)}{to !== from && ` — ${date.format(to)}`} UTC</div>
      {history.source === MAPPED_CGM_SOURCE && <div>
        Первый замер в ряду — {samples[0].value.toLocaleString('ru-RU')} {history.unit === 'mg/dL' ? 'мг/дл' : 'ммоль/л'}.
      </div>}
      {repeatedRows > 0 && <div>Повторы в файле ({count(repeatedRows)}) учтены один раз.</div>}
    </div>
    {preview && <div role={preview.conflicts ? 'alert' : 'status'}>
      {preview.conflicts > 0 ? <>
        <strong>Расхождений с архивом — {count(preview.conflicts)}.</strong>
        {' '}Новых показаний — {count(preview.added)}, совпадений — {count(preview.identical)}.
        {' '}Ничего не добавлено. Сверьте датчик и время замеров в файле.
      </> : preview.added === 0
        ? <strong>Все показания уже в архиве.</strong>
        : <><strong>Добавится {readings(preview.added)}.</strong> Уже в архиве {count(preview.identical)}.</>}
    </div>}
  </>
}

interface ImportProps {
  person: Person
  profileName: string
  series: readonly CgmSeriesInfo[] | null | undefined
  onArchiveChange: () => void
  mapped?: boolean
}

export function CgmHistoryImport(props: ImportProps) {
  const [open, setOpen] = useState(false)
  return <details className="overview-charts no-print" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{props.mapped ? 'Проверить файл LinX' : 'Импорт CGM из Juggluco'}</summary>
    {open && <ImportForm {...props} />}
  </details>
}

function ImportForm({ person, profileName, series, onArchiveChange, mapped }: ImportProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [table, setTable] = useState<LinxTable | null>(null)
  const [histories, setHistories] = useState<CgmParsedHistory[]>([])
  const [history, setHistory] = useState<CgmParsedHistory | null>(null)
  const [preview, setPreview] = useState<CgmImportPreview | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState<readonly CgmSeriesInfo[] | null>(null)
  const hasFile = histories.length > 0 || !!table
  const source = mapped ? MAPPED_CGM_SOURCE : CGM_HISTORY_SOURCE
  const localRows = series?.filter(item => item.source === source)
  const toClear = confirmClear?.filter(item => item.source === source)
  const canSave = preview && preview.added > 0 && preview.conflicts === 0

  function resetChoice() {
    setHistory(null)
    setPreview(null)
    setStatus('')
    setError('')
  }

  async function review(item: CgmParsedHistory) {
    resetChoice()
    setHistory(item)
    setBusy(true)
    try {
      setPreview(await platform().storage.previewCgmHistory(person.id, item))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось сверить файл с архивом.')
    } finally { setBusy(false) }
  }

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || busy) return
    resetChoice()
    setHistories([])
    setTable(null)
    setBusy(true)
    try {
      if (file.size > MAX_CGM_FILE_BYTES) {
        throw new Error('Файл больше 8 МБ. Выгрузите меньший период.')
      }
      const bytes = await file.arrayBuffer()
      if (mapped) {
        setTable(readLinxTable(bytes))
        return
      }
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
      catch { throw new Error('Не удалось прочитать текст. Выберите исходный TSV из Juggluco в UTF-8.') }
      const items = parseJugglucoStream(text)
      setHistories(items)
      if (items.length === 1) await review(items[0])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось прочитать файл.')
    } finally { setBusy(false) }
  }

  async function saveHistory() {
    if (!history || !preview || !canSave || busy) return
    setBusy(true)
    try {
      const result = await platform().storage.importCgmHistory(person.id, history, preview)
      window.dispatchEvent(new Event('diary-cgm-changed'))
      resetChoice()
      setTable(null)
      setStatus(`Добавлено ${count(result.added)}. Уже было ${count(result.identical)}.`)
      // Never arm the next sensor in the file automatically, even if only one remains.
      setHistories(current => current.filter(item => item !== history))
    } catch (caught) {
      setPreview(null)
      setError(caught instanceof Error && caught.name === 'QuotaExceededError'
        ? 'Не хватило места. Ничего не добавлено. Освободите место и сверьте файл заново.'
        : caught instanceof Error ? caught.message : 'Не удалось сохранить историю.')
    } finally {
      setBusy(false)
      onArchiveChange()
    }
  }

  async function clearHistory() {
    if (!confirmClear || busy) return
    setBusy(true)
    try {
      await platform().storage.clearCgmHistory(person.id, confirmClear, source)
      window.dispatchEvent(new Event('diary-cgm-changed'))
      setStatus(mapped ? 'Импортированные таблицы удалены.' : 'Локальная история Juggluco удалена.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось удалить историю.')
    } finally {
      setConfirmClear(null)
      setBusy(false)
      onArchiveChange()
    }
  }

  const chooseLabel = mapped
    ? hasFile ? 'Выбрать другой файл' : 'Выбрать файл'
    : hasFile ? 'Выбрать другой TSV' : 'Выбрать TSV'
  return (
    <section className="card stack cgm-import" aria-label={mapped ? 'Проверка файла LinX' : 'Импорт истории CGM'} aria-busy={busy}>
      <div>Профиль <strong>{profileName}</strong>
        {localRows && <div className="muted">Сохранено показаний: {count(total(localRows))}</div>}
      </div>
      {toClear ? <>
        <div role="alert">
          <strong>Удалить {readings(total(toClear))} из профиля «{profileName}»?</strong>
          <div>Будут удалены только {mapped ? 'импортированные таблицы' : 'ряды Juggluco'} ({count(toClear.length)}). Если включена синхронизация, эти точки удалятся и на втором устройстве. Для восстановления понадобятся исходные файлы.</div>
        </div>
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => setConfirmClear(null)}>Отмена</button>
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void clearHistory()}>Удалить историю</button>
        </div>
      </> : <>
        {mapped ? <>
          {!hasFile && <div>Если LinX 1.7.1 позволяет выгрузить CSV или TSV, нужны номер датчика, дата и время со смещением UTC, глюкоза и единицы.</div>}
          <div className="muted">Формат LinX пока не подтверждён. В аккаунт попадут только импортированные точки. Сам файл останется здесь. Проверка и импорт не подключают датчик и не включают оповещения.</div>
        </> : !hasFile && <div className="muted">В Juggluco выберите Export → Stream и выключите Calibrated. Сохраните исходный TSV для переноса истории. При включённой связи с компьютером последние точки архива Juggluco доступны на нём.</div>}
        <input ref={fileInput} type="file" accept={mapped ? '.csv,.tsv,.txt,.pdf,.xlsx,text/csv,text/tab-separated-values,text/plain,application/pdf' : '.tsv,.txt,text/tab-separated-values,text/plain'} hidden disabled={busy} onChange={readFile} />
        {status && <div role="status">{status}</div>}
        {table && !history && <CgmLinxFields table={table} onReview={fields => {
          try { void review(table.inspect(fields)) }
          catch (caught) { setError(caught instanceof Error ? caught.message : 'Не удалось проверить строки.') }
        }} />}
        {histories.length > 0 && (histories.length > 1 || !history) && <label className="cgm-report__field">
          Выберите датчик из файла
          <select className="input" value={history?.firstLine ?? ''} disabled={busy} onChange={event => {
            const item = histories.find(item => item.firstLine === Number(event.currentTarget.value))
            if (item) void review(item)
            else resetChoice()
          }}>
            <option value="">Выбрать датчик</option>
            {histories.map(item => <option key={item.firstLine} value={item.firstLine}>
              …{item.sensor.slice(-4)} · стр. {item.firstLine}
            </option>)}
          </select>
        </label>}
        {history && <ImportReview history={history} preview={preview} />}
        {error && <div role="alert"><strong>{error}</strong></div>}
        {canSave && history && <div>Сверьте номер датчика в строке {history.firstLine} файла{mapped ? ' и первый замер' : ' TSV'}.</div>}
        <div className="row">
          {canSave && <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void saveHistory()}>Сохранить историю</button>}
          {history && !canSave && !busy && <button type="button" className="btn" onClick={() => void review(history)}>Сверить заново</button>}
          {table && history && <button type="button" className="btn" disabled={busy} onClick={resetChoice}>Проверить столбцы</button>}
          <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>{chooseLabel}</button>
          {hasFile && <button type="button" className="btn" disabled={busy} onClick={() => { resetChoice(); setHistories([]); setTable(null) }}>Закрыть файл</button>}
        </div>
        {!hasFile && series && !!localRows?.length && <button type="button" className="btn" disabled={busy} onClick={() => {
          resetChoice()
          setConfirmClear(series)
        }}>Очистить импорт</button>}
      </>}
      {busy && <div role="status">Обрабатываю историю…</div>}
    </section>
  )
}
