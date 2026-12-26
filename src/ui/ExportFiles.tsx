import { useMemo, useState } from 'react'
import type { Measurement, Person } from '../types'
import { confirmedReadingOwner, distinctName } from '../logic/people'
import { download, formatDateTime, toCsv, toJson } from '../logic/io'
import { calendarEvents, doseTitle, renderCalendar } from '../logic/calendar'
import type { Dosing } from '../logic/regimen'
import { Field } from './bits'
import { FilterButton } from './Picker'

/** null — выбор ещё не сделан. Общая выгрузка возможна только явным действием. */
const ALL = Symbol('all')
const cleanLabel = (label: string) => label.normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu, '').trim().replace(/\s+/gu, ' ')
type Scope = string | typeof ALL | null

function ExportScope({ people, selected, onPick, label }: {
  people: Person[]
  selected: Scope
  onPick: (scope: Scope) => void
  label: string
}) {
  const options = people.map(p => ({ id: 'id:' + p.id, title: distinctName(people, p) }))
  if (selected === null) options.unshift({ id: 'none', title: 'Выберите человека' })
  if (people.length > 1) options.push({ id: 'all', title: 'Все' })
  return <div className="cabinet__filter">
    <span className="muted">{label}</span>
    <FilterButton label={label} options={options} selected={selected === ALL ? 'all' : selected === null ? 'none' : 'id:' + selected}
      onPick={key => onPick(key === 'all' ? ALL : key === 'none' ? null : key.slice(3))} />
  </div>
}

function useFileExport() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function save(name: string, text: string, mime: string) {
    setBusy(true)
    setMessage('')
    try {
      if (!await download(name, text, mime)) setMessage('Передача отменена.')
    } catch {
      setMessage('Не удалось передать файл. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
  }
  return { busy, save, feedback: message && <div role="status">{message}</div> }
}

/** Не назначаем чужой записи владельца по совпавшей кнопке. У старых записей
 * без person нужна единственная привязка. В полной копии остаются все записи. */
function exportRows(items: Measurement[], people: Person[], scope: Scope) {
  const rows: Measurement[] = []
  let unresolved = 0
  let first = Infinity, last = -Infinity, bp = 0
  for (const m of items) {
    const owner = confirmedReadingOwner(people, m)
    if (!owner) { unresolved++; continue }
    if (scope !== ALL && scope !== owner) continue
    rows.push(m.person ? m : { ...m, person: owner })
    if (m.kind === 'bp') bp++
    first = Math.min(first, m.ts)
    last = Math.max(last, m.ts)
  }
  return { rows, unresolved, first, last, bp }
}

const date = (ts: number) => new Date(ts).toLocaleDateString('ru-RU')

export function MeasurementExport({ people, active, items }: { people: Person[]; active: string; items: Measurement[] }) {
  const initial = people.some(p => p.id === active) ? active : null
  const [scope, setScope] = useState<Scope>(initial)
  const { busy, save, feedback } = useFileExport()
  const { rows, unresolved, first, last, bp } = useMemo(() => exportRows(items, people, scope), [items, people, scope])
  const names = new Map(people.map(p => [p.id, distinctName(people, p)]))
  const owners = new Set(rows.map(m => m.person))
  const stem = 'dnevnik-' + formatDateTime(Date.now()).slice(0, 10)
  return <details onToggle={e => { if (!e.currentTarget.open) setScope(initial) }}>
    <summary>Для таблиц и других программ</summary>
    <div className="stack" style={{ marginTop: 'var(--space-4)', overflowWrap: 'anywhere' }}>
      {people.length > 1 && <ExportScope people={people} selected={scope} onPick={setScope} label="Чьи измерения" />}
      <div role="status">
        {rows.length ? <>
          <strong>{[...owners].map(id => names.get(id!)).join(', ')}</strong>
          <div>{date(first)}{date(first) !== date(last) && ' — ' + date(last)} · Записей — {rows.length}</div>
          <div>Давление {bp} · Сахар {rows.length - bp}</div>
        </> : scope === null ? 'Выберите профиль для выгрузки.' : 'У выбранного человека нет разовых измерений.'}
      </div>
      <div className="muted">
        В файл войдут заметки к замерам. Архив датчика выгружается в разделе «Сахар».
        {scope === ALL && ' Вы выбрали все профили. В таблице будут имена.'}
        {unresolved > 0 && ` Без подтверждённого владельца осталось записей — ${unresolved}. Они доступны только в полной копии.`}
      </div>
      <div className="row row--stack">
        <button className="btn" disabled={busy || !rows.length}
          onClick={() => void save(stem + '.csv', toCsv(rows, scope === ALL ? names : undefined), 'text/csv')}>Таблица для Excel</button>
        <button className="btn" disabled={busy || !rows.length}
          onClick={() => void save(stem + '.json', toJson(rows), 'application/json')}>Файл с измерениями</button>
      </div>
      {feedback}
    </div>
  </details>
}

export function CalendarExport({ items, people, filter, now }: {
  items: Dosing[]
  people: Person[]
  filter: string | null
  now: number
}) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<Scope>(filter ?? (people.length === 1 ? people[0].id : null))
  const [aliases, setAliases] = useState(new Map<string, string>())
  const { busy, save, feedback } = useFileExport()
  const all = useMemo(() => calendarEvents(items, now), [items, now])
  if (!all.length) return null
  const owners = people.filter(p => (scope === ALL || scope === p.id) && all.some(e => e.medicine.person === p.id))
  const labels = new Map(owners.map(p => [p.id, aliases.get(p.id) ?? 'Профиль ' + (people.indexOf(p) + 1)]))
  const events = all.filter(e => labels.has(e.medicine.person)).sort((a, b) => a.start - b.start)
  const keys = [...labels.values()].map(s => cleanLabel(s).toLowerCase().replace(/ё/g, 'е'))
  const invalid = keys.includes('') || new Set(keys).size !== keys.length
  const first = events[0]
  function saveCalendar() {
    const signatures = people.length > 1 ? new Map([...labels].map(([id, name]) => [id, cleanLabel(name)])) : undefined
    const text = renderCalendar(events, now, { includeNotes: false, labels: signatures })
    return save('приём-лекарств.ics', text, 'text/calendar')
  }
  if (!open) return <button type="button" className="btn" onClick={() => setOpen(true)}>Напоминания в календарь</button>
  return <section className="stack card card--inset" aria-label="Напоминания в календарь" style={{ overflowWrap: 'anywhere' }}>
    <h3>Напоминания в календарь</h3>
    {!filter && people.length > 1 && <ExportScope people={people} selected={scope} onPick={setScope} label="Чей план" />}
    {first ? <>
      {people.length > 1 && <>
        <div className="muted">Подпись и препарат могут быть видны на заблокированном экране. Можно указать инициалы.</div>
        {owners.map(p => <Field key={p.id} label={distinctName(people, p) + ' · подпись в календаре'}>
          <input type="text" maxLength={32} value={labels.get(p.id)}
            onChange={e => setAliases(new Map(aliases).set(p.id, e.target.value))} />
        </Field>)}
      </>}
      {invalid ? <div role="alert">Укажите разные непустые подписи.</div> : <div role="status">
        <strong>Событий в файле — {events.length}</strong>
        <div>Первое · {new Date(first.start).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</div>
        {people.length > 1 && labels.get(first.medicine.person) + ' · '}{doseTitle(first.medicine, first.day)}
      </div>}
      <div className="muted">В файл войдут дозы. Примечания с упаковок останутся в аптечке. Для этапов и сложных циклов расписание ограничено примерно полугодом.</div>
      <button type="button" className="btn btn--primary" disabled={busy || invalid}
        onClick={() => void saveCalendar()}>
        {scope === ALL ? 'Скачать общий календарь' : 'Скачать календарь'}
      </button>
      {feedback}
    </> : scope !== null && <div role="status">У выбранного человека нет предстоящих приёмов по расписанию.</div>}
    <button type="button" className="btn" onClick={() => { setOpen(false); setScope(filter ?? (people.length === 1 ? people[0].id : null)) }}>Отмена</button>
  </section>
}
