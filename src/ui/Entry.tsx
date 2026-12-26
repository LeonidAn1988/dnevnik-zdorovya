import { OrbitEntry } from '../orbit/OrbitEntry'
import { inRange, orbitStatus } from '../logic/orbitEntry'
import { useEntryNumbers } from './useEntryNumbers'
import { wheelSubmitError } from './WheelField'
import type { Measurement } from '../types'
import { ReadingReceipt } from './ReadingReceipt'
import { useId, useRef, useState } from 'react'
import type { BpReading } from '../types'
import { alertFor, classify } from '../logic/classify'
import { ADVICE_NOTE } from '../logic/disclaimer'
import { Banner, Field, Reveal } from './bits'
import { describeWhen, measurementTime, toLocalInput } from '../logic/when'
import { ValueField, useCoarsePointer } from './ValueField'
import { useDraftState } from './useDraftState'

export function Entry({
  user,
  onAdd,
  owner,
  readings,
  onCorrect,
  draftKey = 'local',
  orbit = false,
}: {
  /** Кнопка на приборе. `null` — её нет, и запись пойдёт с нулём. */
  user: number | null
  onAdd: (reading: BpReading) => Promise<void>
  owner?: string
  readings?: BpReading[]
  onCorrect?: (reading: Measurement, expected: Measurement) => Promise<void>
  draftKey?: string
  orbit?: boolean
}) {
  const whenLabelId = useId()
  const { input, setInput, field, reset } = useEntryNumbers('bp', draftKey)
  const { sys, dia, bpm } = input
  const setSys = field('sys'), setDia = field('dia'), setBpm = field('bpm')
  const [when, setWhen] = useDraftState(`bp:${draftKey}:when`, () => toLocalInput(new Date()))
  const [editingWhen, setEditingWhen] = useDraftState(`bp:${draftKey}:editingWhen`, false)
  const [arm, setArm] = useDraftState<'' | 'left' | 'right'>(`bp:${draftKey}:arm`, '')
  const [note, setNote] = useDraftState(`bp:${draftKey}:note`, '')
  const [error, setError] = useState<string | null>(null)
  /** Запись идёт: кнопка глохнет, второе нажатие не заводит дубль. */
  const [busy, setBusy] = useDraftState(`bp:${draftKey}:busy`, false)
  /** Что именно записали — для подтверждения, которое человек может сверить. */
  const [submitted, setSaved] = useState<BpReading | null>(null)
  const current = submitted && readings ? readings.find(item => item.id === submitted.id) : submitted
  const saved = current ?? submitted

  const coarse = useCoarsePointer()
  const sysRef = useRef<{ focus(): void }>(null)
  const diaRef = useRef<{ focus(): void }>(null)
  const empty = !sys.trim() && !dia.trim() && !bpm.trim()
  const enterValue = (set: React.Dispatch<React.SetStateAction<string>>, value: React.SetStateAction<string>) => {
    setError(null)
    if (submitted) setSaved(null)
    if (empty && !editingWhen) setWhen(toLocalInput(new Date()))
    set(value)
  }

  const sysValue = Number(sys)
  const diaValue = Number(dia)

  // Пока значения не выглядят завершёнными, ничего не оцениваем: иначе на середине
  // набора «120» человеку с гипертонией показывают «Пониженное давление».
  const complete = inRange('sys', sys) && inRange('dia', dia) && diaValue < sysValue &&
    !input.fork && !input.reject && !input.replace
  const preview = complete ? classify(sysValue, diaValue) : null
  const warning = complete ? alertFor(sysValue, diaValue) : null

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (event.currentTarget.querySelector('dialog[open]')) return
    if (orbit) {
      const status = orbitStatus(input)
      if (!status.valid) return setError(status.message)
    } else if (input.fork || input.reject || input.replace) {
      return setError('Исправьте незавершённое число или вернитесь к вводу в Орбите')
    }
    const pending = wheelSubmitError(event.currentTarget)
    if (pending) return setError(pending)
    setSaved(null)

    if (!inRange('sys', sys)) {
      sysRef.current?.focus()
      return setError(coarse ? 'Выберите верхнее давление — прокрутите колесо или коснитесь значения' : 'Верхнее давление должно быть от 40 до 300')
    }
    if (!inRange('dia', dia)) {
      diaRef.current?.focus()
      return setError(coarse ? 'Выберите нижнее давление — прокрутите колесо или коснитесь значения' : 'Нижнее давление должно быть от 20 до 250')
    }
    if (diaValue >= sysValue) {
      diaRef.current?.focus()
      return setError('Нижнее должно быть меньше верхнего — возможно, поля перепутаны местами')
    }
    const ts = measurementTime(when)
    if (ts === null) return setError('Проверьте дату и время замера')

    const pulse = Number(bpm)
    if (bpm.trim() && !inRange('bpm', bpm)) {
      return setError('Укажите пульс от 20 до 250 или оставьте поле пустым')
    }
    const reading = {
      kind: 'bp' as const,
      id: `m-${crypto.randomUUID()}`,
      ts,
      sys: sysValue,
      dia: diaValue,
      bpm: bpm.trim() ? pulse : null,
      ihb: false,
      mov: false,
      user: user ?? 0,
      source: 'manual' as const,
      arm: arm || undefined,
      note: note.trim() || undefined,
    }
    setBusy(true)
    try {
      await onAdd(reading)
    } catch {
      setError('Не удалось сохранить измерение. Введённые данные остались в форме. Попробуйте ещё раз.')
      return
    } finally {
      setBusy(false)
    }

    setError(null)
    // Что именно ушло в дневник. Форма после записи очищается и выглядит ровно
    // так же, как до нажатия, — человек, не уверенный, что попал по кнопке,
    // жмёт ещё раз и получает дубль измерения. Подтверждение должно быть
    // соразмерно действию и показывать записанное, а не мигать словом.
    setSaved(reading)
    reset()
    setNote('')
    setArm('')
    setWhen(toLocalInput(new Date()))
    setEditingWhen(false)
  }

  const extraFields = <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', marginTop: 'var(--space-3)' }}>
    <Field label="Рука">
      <select value={arm} onChange={(e) => setArm(e.target.value as typeof arm)}>
        <option value="">не указана</option>
        <option value="left">левая</option>
        <option value="right">правая</option>
      </select>
    </Field>
    <Field label="Примечание">
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="например: после лекарства" />
    </Field>
  </div>

  return <>
    {saved && <ReadingReceipt key={saved.id} missing={!current} owner={owner} reading={saved} onCorrect={onCorrect} tone="good">
      <b>Записано: {saved.sys}/{saved.dia} мм рт. ст.{saved.bpm !== null && <>, пульс {saved.bpm}</>}</b>
    </ReadingReceipt>}
    <form className={orbit ? 'orbit-entry' : 'card'} data-measure-entry="bp" onSubmit={submit} data-tour="bp-entry">
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        {orbit ? <OrbitEntry input={input} when={when} fixedTime={editingWhen} error={error} busy={busy}
          onChange={(next, restoring) => {
            if (submitted) setSaved(null)
            if (empty && !editingWhen && !restoring && (next.sys || next.dia || next.bpm)) {
              setWhen(toLocalInput(Date.now()))
            }
            setError(null)
            setInput(next)
          }}
          onTime={(time, fixed) => { setWhen(time); setEditingWhen(fixed); setError(null) }}
          hasDetails={!!(arm || note)} details={extraFields}
        /> : <>
          <div className="card__head">
            <h2 tabIndex={-1}>Записать измерение</h2>
            {preview && (
              <span className="badge badge--solid" style={{ ['--dot' as string]: preview.color }}>
                <span className="badge__dot" />
                {preview.label}
              </span>
            )}
          </div>

          {/* Пара давления читается вместе, поэтому стоит рядом. На крупном тексте
              пара расходится по строкам: три цифры в половине ширины не помещаются
              и обрезаются — «120» показывалось как «12». */}
          <div className="grid grid--pair">
            <ValueField label="Верхнее" value={sys} onChange={value => enterValue(setSys, value)} placeholder="120" min={40} max={300} start={120}
              ariaSuffix="мм рт. ст." inputRef={sysRef} required />
            <ValueField label="Нижнее" value={dia} onChange={value => enterValue(setDia, value)} placeholder="80" min={20} max={250} start={80}
              ariaSuffix="мм рт. ст." inputRef={diaRef} required />
          </div>

          <div style={{ marginTop: 'var(--space-3)' }}>
            <ValueField label="Пульс" value={bpm} onChange={value => enterValue(setBpm, value)} placeholder="70" min={20} max={250} start={70}
              ariaSuffix="ударов в минуту" axis="x" />
          </div>

          <div className="field" style={{ marginTop: 'var(--space-3)' }}>
            <span id={whenLabelId}>Когда</span>
            {editingWhen ? (
              <input type="datetime-local" aria-labelledby={whenLabelId} value={when} autoFocus onChange={(e) => { setWhen(e.target.value); setError(null) }} />
            ) : (
              <button type="button" className="btn" onClick={() => { if (empty) setWhen(toLocalInput(new Date())); setEditingWhen(true) }}>
                {empty ? 'Сейчас' : describeWhen(when)}
              </button>
            )}
          </div>

          <details style={{ marginTop: 'var(--space-3)' }}>
            <summary style={{ cursor: 'pointer', fontSize: 'var(--fs-1)', color: 'var(--text-secondary)' }}>
              Рука и примечание
            </summary>
            {extraFields}
          </details>

          {/* Ошибка ввода — над кнопкой: она мешает отправке, её нужно прочитать первой. */}
          <Reveal open={error !== null}>
            <div style={{ paddingTop: 'var(--space-3)' }} role="alert">
              {error && <Banner tone="critical">{error}</Banner>}
            </div>
          </Reveal>

          <div className="row form-actions" style={{ marginTop: 'var(--space-4)' }}>
            {/* Кнопка глохнет на время записи: без этого второе нажатие на
                медленном телефоне заводило второе измерение с теми же цифрами, а
                дубль в дневнике давления врач читает как две разные попытки. */}
            <button className="btn btn--primary" type="submit" disabled={busy}>
              {busy ? 'Сохранение…' : 'Добавить'}
            </button>
          </div>
        </>}
        {orbit && preview && <div className="oe-assessment">
          <span className="badge badge--solid" style={{ ['--dot' as string]: preview.color }}>
            <span className="badge__dot" />{preview.label}
          </span>
        </div>}

        {/* Медицинское предупреждение — под кнопкой: оно не должно сдвигать её вниз
            в тот момент, когда человек уже дописывает вторую цифру. */}
        <Reveal open={warning !== null}>
          <div style={{ paddingTop: 'var(--space-3)' }} role="status">
            {warning && (
              <Banner tone={warning.kind === 'crisis' ? 'critical' : warning.kind === 'severe' ? 'warning' : 'info'}>
                {warning.text}
                <div className="muted" style={{ marginTop: 4 }}>
                  {ADVICE_NOTE}
                </div>
              </Banner>
            )}
          </div>
        </Reveal>
      </fieldset>
    </form>
  </>
}
