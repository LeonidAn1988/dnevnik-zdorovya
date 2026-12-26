import { createContext, useState } from 'react'
import { GLUCOSE_CONTEXT_LABELS, type BpReading, type GlucoseContext, type GlucoseReading, type Measurement, GLUCOSE_CONTEXT_ORDER, GLUCOSE_CONTEXT_SHORT } from '../types'
import { NumberField } from './NumberField'
import { Banner } from './bits'
import { measurementTime, toLocalInput } from '../logic/when'
import { inRange, validGlucose } from '../logic/orbitEntry'

export const OrbitEditContext = createContext<((reading: Measurement, deletable?: boolean) => void) | null>(null)

/**
 * Правка записи прямо в списке.
 *
 * Не модальное окно: в продуктовом интерфейсе модалка — ленивый первый ответ,
 * и на телефоне она отбирает весь экран ради двух чисел. Строка раскрывается на
 * месте, окружение остаётся видимым, отмена возвращает всё как было.
 */

/** Если при обновлении истории исходная строка исчезла, оставляем только
 * редактор с тем же React-ключом. Черновик не попадает в сводку или печать.
 * Списки привязаны к профилю через key в App. */
export function useEditableRows<T extends Measurement>(readings: T[]) {
  const [draft, setDraft] = useState<T | null>(null)
  const rows = [...readings].sort((a, b) => b.ts - a.ts)
  const missing = !!draft && !rows.some(row => row.id === draft.id)
  if (missing) rows.unshift(draft)
  const close = (id: string) => setDraft(current => current?.id === id ? null : current)
  return { rows, editingId: draft?.id, setDraft, close, missing }
}

// И правку, и удаление сверяем со снимком на момент открытия формы.
// После обновления списка reading с тем же id уже может быть другим.
export function useEditorState<T extends Measurement>(reading: T, onDelete?: (original: T) => Promise<void>) {
  const [original] = useState(reading)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [initialTime] = useState(() => toLocalInput(reading.ts))
  const [when, setWhen] = useState(initialTime)
  const [note, setNote] = useState(reading.note ?? '')

  function editedTime(): number | null {
    // Поле показывает минуты, а прибор передаёт секунды и миллисекунды.
    // При повторном часе осенью даже та же минута может дать другой ts.
    if (when === initialTime) return original.ts
    const ts = measurementTime(when)
    if (ts === null) {
      setError('Проверьте дату и время. Укажите существующее время не позже текущего.')
      return null
    }
    return ts
  }

  async function remove() {
    if (!onDelete || busy) return
    setBusy(true)
    try {
      await onDelete(original)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось удалить запись. Проверьте историю.')
    } finally {
      setBusy(false)
    }
  }
  const savedNote = note === (original.note ?? '') ? original.note : note.trim() || undefined
  return {
    original, error, setError, busy, setBusy, remove: onDelete ? remove : undefined,
    when, setWhen, editedTime, note, setNote, savedNote,
  }
}

function Actions({
  onCancel,
  onDelete,
  missing,
  busy,
}: {
  onCancel: () => void
  onDelete?: () => void
  busy: boolean
  missing: boolean
}) {
  return (
    <div className="row editrow__actions">
      <button type="submit" className="btn btn--primary" disabled={busy || missing}>
        Сохранить
      </button>
      <button type="button" className="btn" onClick={onCancel} disabled={busy}>
        Отмена
      </button>
      {/* Удаление живёт здесь, а не в строке списка.
          В списке корзина стояла в четырёх точках от карандаша и срабатывала
          сразу, без вопроса, а кнопка «Вернуть» показывалась вверху страницы —
          через несколько экранов от того места, где строка исчезла. Здесь
          человек уже остановился, чтобы что-то поправить. */}
      {!missing && onDelete && (
        <button type="button" className="btn btn--sm btn--danger" onClick={onDelete} disabled={busy}>
          Удалить запись
        </button>
      )}
    </div>
  )
}

export function BpEditor({
  reading,
  missing = false,
  onSave,
  onCancel,
  onDelete,
}: {
  reading: BpReading
  missing?: boolean
  onSave: (next: BpReading, expected: BpReading) => Promise<void>
  onCancel: () => void
  /** Убрать запись. Живёт здесь, а не в строке списка: см. `Actions`. */
  onDelete?: (original: BpReading) => Promise<void>
}) {
  const [sys, setSys] = useState(String(reading.sys))
  const [dia, setDia] = useState(String(reading.dia))
  const [bpm, setBpm] = useState(reading.bpm === null ? '' : String(reading.bpm))
  const [arm, setArm] = useState<'' | 'left' | 'right'>(reading.arm ?? '')
  const { original, busy, setBusy, error, setError, remove, when, setWhen, editedTime, note, setNote, savedNote } =
    useEditorState(reading, onDelete)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || missing) return
    const sysChanged = sys !== String(original.sys)
    const diaChanged = dia !== String(original.dia)
    const pulseChanged = bpm !== String(original.bpm ?? '')
    if (sysChanged && !inRange('sys', sys)) return setError('Верхнее давление — целое число от 40 до 300')
    if (diaChanged && !inRange('dia', dia)) return setError('Нижнее давление — целое число от 20 до 250')
    if ((sysChanged || diaChanged) && Number(dia) >= Number(sys)) return setError('Нижнее должно быть меньше верхнего')
    if (pulseChanged && bpm && !inRange('bpm', bpm)) {
      return setError('Укажите пульс от 20 до 250 или оставьте поле пустым')
    }
    const ts = editedTime()
    if (ts === null) return
    setBusy(true)
    try {
      await onSave({
        ...original,
        ts,
        sys: sysChanged ? Number(sys) : original.sys,
        dia: diaChanged ? Number(dia) : original.dia,
        bpm: !pulseChanged ? original.bpm : bpm ? Number(bpm) : null,
        arm: arm || undefined,
        note: savedNote,
      }, original)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось сохранить правку. Введённые данные остались в форме.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="editrow" data-busy={busy || undefined} onSubmit={submit}>
      <div className="editrow__grid">
        <NumberField label="Верхнее" value={sys} onChange={v => { setSys(v); setError(null) }} min={40} max={300} start={120} size="compact" autoFocus />
        <NumberField label="Нижнее" value={dia} onChange={v => { setDia(v); setError(null) }} min={20} max={250} start={80} size="compact" />
        <NumberField label="Пульс" value={bpm} onChange={v => { setBpm(v); setError(null) }} min={20} max={250} start={70} size="compact" />
        <label className="field">
          <span>Дата и время</span>
          <input type="datetime-local" value={when} onChange={(e) => { setWhen(e.target.value); setError(null) }} />
        </label>
        <label className="field">
          <span>Рука</span>
          <select value={arm} onChange={(e) => setArm(e.target.value as typeof arm)}>
            <option value="">не указана</option>
            <option value="left">левая</option>
            <option value="right">правая</option>
          </select>
        </label>
        <label className="field">
          <span>Примечание</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="необязательно" />
        </label>
      </div>

      {error && (
        <div style={{ marginTop: 'var(--space-3)' }} role="alert">
          <Banner tone="critical">{error}</Banner>
        </div>
      )}

      {missing && !error && <div role="alert">Записи больше нет в этом списке. Можно скопировать данные и закрыть черновик.</div>}
      <Actions onCancel={onCancel} onDelete={remove} busy={busy} missing={missing} />
    </form>
  )
}

export function GlucoseEditor({
  reading,
  missing = false,
  onSave,
  onCancel,
  onDelete,
}: {
  reading: GlucoseReading
  missing?: boolean
  onSave: (next: GlucoseReading, expected: GlucoseReading) => Promise<void>
  onCancel: () => void
  onDelete?: (original: GlucoseReading) => Promise<void>
}) {
  const [value, setValue] = useState(String(reading.mmol).replace('.', ','))
  const [context, setContext] = useState<GlucoseContext>(reading.context)
  const { original, busy, setBusy, error, setError, remove, when, setWhen, editedTime, note, setNote, savedNote } =
    useEditorState(reading, onDelete)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || missing) return
    const changed = value !== String(original.mmol).replace('.', ',')
    if (changed && !validGlucose(value)) return setError('Введите сахар от 0,6 до 50,0 ммоль/л с точностью до десятых')
    const ts = editedTime()
    if (ts === null) return

    setBusy(true)
    try {
      await onSave({
        ...original,
        ts,
        mmol: changed ? Number(value.replace(',', '.')) : original.mmol,
        context,
        note: savedNote,
      }, original)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось сохранить правку. Введённые данные остались в форме.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="editrow" data-busy={busy || undefined} onSubmit={submit}>
      <div className="editrow__grid">
        <NumberField
          label="Сахар"
          unit="ммоль/л"
          value={value}
          onChange={setValue}
          min={0.6}
          max={50}
          start={5.5}
          step={0.1}
          decimals={1}
          size="compact"
          autoFocus
        />
        <label className="field">
          <span>Дата и время</span>
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </label>
        <label className="field">
          <span>Примечание</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="необязательно" />
        </label>
      </div>

      <fieldset className="chips" style={{ marginTop: 'var(--space-3)' }}>
        <legend>Момент замера — от него зависит норма</legend>
        {GLUCOSE_CONTEXT_ORDER.map((item) => (
          <button key={item} type="button" className="chip" aria-pressed={context === item} onClick={() => setContext(item)}>
            {GLUCOSE_CONTEXT_SHORT[item]}
          </button>
        ))}
      </fieldset>
      <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
        {GLUCOSE_CONTEXT_LABELS[context]}
      </div>

      {error && (
        <div style={{ marginTop: 'var(--space-3)' }} role="alert">
          <Banner tone="critical">{error}</Banner>
        </div>
      )}

      {missing && !error && <div role="alert">Записи больше нет в этом списке. Можно скопировать данные и закрыть черновик.</div>}
      <Actions onCancel={onCancel} onDelete={remove} busy={busy} missing={missing} />
    </form>
  )
}
