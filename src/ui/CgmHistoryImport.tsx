import { useRef, useState, type ChangeEvent } from 'react'
import type { CgmSeriesInfo } from '../cgm/archive'
import { MAX_CGM_FILE_BYTES, parseJugglucoStream, type CgmImportPreview, type CgmParsedHistory } from '../cgm/juggluco'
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
      {repeatedRows > 0 && <div>Повторы в файле ({count(repeatedRows)}) учтены один раз.</div>}
    </div>
    {preview && <div role={preview.conflicts ? 'alert' : 'status'}>
      {preview.conflicts > 0 ? <>
        <strong>Расхождений с архивом — {count(preview.conflicts)}.</strong>
        {' '}Новых показаний — {count(preview.added)}, совпадений — {count(preview.identical)}.
        {' '}Ничего не добавлено. Сверьте датчик и время замеров в TSV.
      </> : preview.added === 0
        ? <strong>Все показания уже в архиве.</strong>
        : <><strong>Добавится {readings(preview.added)}.</strong> Уже в архиве {count(preview.identical)}.</>}
    </div>}
  </>
}

export function CgmHistoryImport({ person, profileName, series, onArchiveChange }: {
  person: Person
  profileName: string
  series: readonly CgmSeriesInfo[] | null | undefined
  onArchiveChange: () => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [histories, setHistories] = useState<CgmParsedHistory[]>([])
  const [history, setHistory] = useState<CgmParsedHistory | null>(null)
  const [preview, setPreview] = useState<CgmImportPreview | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState<readonly CgmSeriesInfo[] | null>(null)
  const hasFile = histories.length > 0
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
    setBusy(true)
    try {
      if (file.size > MAX_CGM_FILE_BYTES) {
        throw new Error('Файл больше 8 МБ. Выгрузите меньший период из Juggluco.')
      }
      const bytes = await file.arrayBuffer()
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
      await platform().storage.clearCgmHistory(person.id, confirmClear)
      window.dispatchEvent(new Event('diary-cgm-changed'))
      setStatus('Локальная история Juggluco удалена.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось удалить историю.')
    } finally {
      setConfirmClear(null)
      setBusy(false)
      onArchiveChange()
    }
  }

  return (
    <details className="overview-charts no-print" onToggle={event => {
      if (!event.currentTarget.open) setConfirmClear(null)
    }}>
      <summary>Импорт CGM из Juggluco</summary>
      <section className="card stack cgm-import" aria-label="Импорт истории CGM" aria-busy={busy}>
        <div>Профиль <strong>{profileName}</strong>
          {series && <div className="muted">Сохранено показаний: {count(total(series))}</div>}
        </div>
        {confirmClear ? <>
          <div role="alert">
            <strong>Удалить {readings(total(confirmClear))} из профиля «{profileName}»?</strong>
            <div>Будут удалены все ряды Juggluco ({count(confirmClear.length)}). Для восстановления понадобятся исходные файлы TSV.</div>
          </div>
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirmClear(null)}>Отмена</button>
            <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void clearHistory()}>Удалить историю</button>
          </div>
        </> : <>
          {!hasFile && <div className="muted">В Juggluco выберите Export → Stream и выключите Calibrated. Сохраните исходный TSV для переноса истории. Эта история остаётся только на устройстве.</div>}
          <input ref={fileInput} type="file" accept=".tsv,.txt,text/tab-separated-values,text/plain" hidden disabled={busy} onChange={readFile} />
          {status && <div role="status">{status}</div>}
          {hasFile && (histories.length > 1 || !history) && <label className="cgm-report__field">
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
          {canSave && history && <div>Сверьте номер датчика в строке {history.firstLine} файла TSV.</div>}
          <div className="row">
            {canSave && <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void saveHistory()}>Сохранить историю</button>}
            {history && !canSave && !busy && <button type="button" className="btn" onClick={() => void review(history)}>Сверить заново</button>}
            <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>{hasFile ? 'Выбрать другой TSV' : 'Выбрать TSV'}</button>
            {hasFile && <button type="button" className="btn" disabled={busy} onClick={() => { resetChoice(); setHistories([]) }}>Закрыть файл</button>}
          </div>
          {!hasFile && series && series.length > 0 && <button type="button" className="btn" disabled={busy} onClick={() => {
            resetChoice()
            setConfirmClear(series)
          }}>Очистить импорт</button>}
        </>}
        {busy && <div role="status">Обрабатываю историю…</div>}
      </section>
    </details>
  )
}
