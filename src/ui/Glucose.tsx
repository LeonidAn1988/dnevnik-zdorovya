import { OrbitEntry } from '../orbit/OrbitEntry'
import { canExtendGlucose, orbitStatus } from '../logic/orbitEntry'
import { useEntryNumbers } from './useEntryNumbers'
import { wheelSubmitError } from './WheelField'
import type { Measurement } from '../types'
import { ReadingReceipt } from './ReadingReceipt'
import { Fragment, useEffect, useId, useRef, useContext, useState } from 'react'
import { useDraftState } from './useDraftState'
import { десятичное } from '../logic/plural'
import { GLUCOSE_CONTEXT_LABELS, type GlucoseContext, type GlucoseReading, GLUCOSE_CONTEXT_ORDER, GLUCOSE_CONTEXT_SHORT } from '../types'
import { classifyGlucose, glucoseAlertFor, glucoseCeiling, type GlucoseTargets } from '../logic/classify'
import { ADVICE_NOTE, GLUCOSE_SCALE_NOTE } from '../logic/disclaimer'
import type { GlucoseSummary } from '../logic/stats'
import { describeWhen, measurementTime, toLocalInput } from '../logic/when'
import { Banner, Reveal } from './bits'
import { ValueField } from './ValueField'
import { GlucoseEditor, OrbitEditContext, useEditableRows } from './EditRow'
import { PencilIcon } from './icons'

const DATE_TIME = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

// ── ввод ───────────────────────────────────────────────────────────────────

export function GlucoseEntry({
  user,
  targets,
  onAdd,
  owner,
  readings,
  onCorrect,
  draftKey = 'local',
  orbit = false,
  initialContext,
}: {
  /** Кнопка на приборе. `null` — её нет, и запись пойдёт с нулём. */
  user: number | null
  targets: GlucoseTargets
  onAdd: (reading: GlucoseReading) => Promise<void>
  owner?: string
  readings?: GlucoseReading[]
  onCorrect?: (reading: Measurement, expected: Measurement) => Promise<void>
  draftKey?: string
  orbit?: boolean
  initialContext?: GlucoseContext
}) {
  const whenLabelId = useId()
  const { input: draft, setInput, field, reset } = useEntryNumbers('gl', draftKey)
  const input = orbit && draft.mmol.includes('.') ? { ...draft, mmol: draft.mmol.replace('.', ',') } : draft
  const value = input.mmol
  const setValue = field('mmol')
  // The clock cannot tell whether someone has eaten. Only an explicit choice
  // (or a meal timer) supplies the context used by the averages and targets.
  const [choice, setContext] = useDraftState<GlucoseContext | null>(`glucose:${draftKey}:context`, null)
  // Opening a timer is a suggestion for this visit only. Only a deliberate
  // choice belongs in the persistent, per-person draft.
  const [hint, setHint] = useState(!value.trim() ? initialContext : undefined)
  const context = choice ?? hint ?? null
  const [when, setWhen] = useDraftState(`glucose:${draftKey}:when`, () => toLocalInput(new Date()))
  const [editingWhen, setEditingWhen] = useDraftState(`glucose:${draftKey}:editingWhen`, false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useDraftState(`glucose:${draftKey}:busy`, false)
  const [submitted, setSaved] = useState<GlucoseReading | null>(null)
  const current = submitted && readings ? readings.find(item => item.id === submitted.id) : submitted
  const saved = current ?? submitted
  const valueRef = useRef<{ focus(): void }>(null)
  const contextRef = useRef<HTMLFieldSetElement>(null)
  useEffect(() => { setHint(!value.trim() ? initialContext : undefined) }, [initialContext])
  const enterValue = (next: React.SetStateAction<string>) => {
    if (submitted) setSaved(null)
    if (!value.trim() && !editingWhen) setWhen(toLocalInput(new Date()))
    setValue(next)
  }

  // Запятая как десятичный разделитель — так набирают на русской раскладке.
  const mmol = Number(value.replace(',', '.'))
  const complete = orbitStatus(input).valid
  // «12» может быть началом «123». Пауза между нажатиями не подтверждает 1,2.
  const showPreview = complete && (!orbit || !canExtendGlucose(input))
  const preview = showPreview && context ? classifyGlucose(mmol, context, targets) : null
  const warning = showPreview ? glucoseAlertFor(mmol, targets) : null
  const savedWarning = saved ? glucoseAlertFor(saved.mmol, targets) : null

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Второе нажатие, пока первое ещё пишется, заводило два одинаковых замера.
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
    if (!complete) {
      valueRef.current?.focus()
      return setError('Введите значение от 0,6 до 50 ммоль/л с точностью до десятых')
    }
    const ts = measurementTime(when)
    if (ts === null) return setError('Проверьте дату и время замера')
    if (!context) {
      contextRef.current?.querySelector('button')?.focus()
      return setError('Выберите момент замера: натощак, до еды, через 2 часа после еды, перед сном или ночью.')
    }

    const reading: GlucoseReading = {
      kind: 'glucose',
      id: `m-${crypto.randomUUID()}`,
      ts,
      mmol,
      context,
      user: user ?? 0,
      source: 'manual',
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
    setSaved(reading)
    reset()
    setWhen(toLocalInput(new Date()))
    setHint(undefined)
    setContext(null)
    setEditingWhen(false)
  }

  const savedCeiling = saved && glucoseCeiling(saved.context, targets)
  const ceiling = context ? glucoseCeiling(context, targets) : null

  return <>
    {saved && <ReadingReceipt key={saved.id} missing={!current} owner={owner} reading={saved} onCorrect={onCorrect}
      tone={classifyGlucose(saved.mmol, saved.context, targets).level === 'normal' ? 'good' : 'info'}>
      <b>Записано: {десятичное(saved.mmol)} ммоль/л</b>
      <div>{GLUCOSE_CONTEXT_LABELS[saved.context]}
        {!savedWarning && savedCeiling != null && <> — {classifyGlucose(saved.mmol, saved.context, targets).label.toLowerCase()} при вашей цели ниже{' '}
          {десятичное(savedCeiling)}</>}
      </div>
      {!savedWarning && <div className="muted">{GLUCOSE_SCALE_NOTE}</div>}
      {savedWarning && <div role="status">
        <strong>{savedWarning.text}</strong>
        <div className="muted">{ADVICE_NOTE}</div>
      </div>}
    </ReadingReceipt>}
    <form className={orbit ? 'orbit-entry' : 'card'} data-measure-entry="glucose" onSubmit={submit}>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        {orbit ? <OrbitEntry input={input} when={when} fixedTime={editingWhen} error={error} busy={busy}
          onChange={(next, restoring) => {
            if (submitted) setSaved(null)
            if (!value.trim() && !editingWhen && !restoring && next.mmol) {
              setWhen(toLocalInput(Date.now()))
            }
            setError(null)
            setInput(next)
          }}
          onTime={(time, fixed) => { setWhen(time); setEditingWhen(fixed); setError(null) }}
          context={context} onContext={item => { setContext(item); setSaved(null); setError(null) }}
        /> : <>
          <div className="card__head">
            <h2 tabIndex={-1}>Записать сахар</h2>
            {preview && (
              <span className="badge badge--solid" style={{ ['--dot' as string]: preview.color }}>
                <span className="badge__dot" />
                {preview.label}
              </span>
            )}
          </div>

          <div className="grid grid--pair grid--pair-wide">
            <ValueField
              label="Сахар"
              unit="ммоль/л"
              value={value}
              onChange={enterValue}
              placeholder="5,4"
              min={0.6}
              max={50}
              start={5.5}
              step={0.1}
              decimals={1}
              axis="x"
              ariaSuffix="ммоль на литр"
              inputRef={valueRef}
              required
            />
            <div className="field">
              <span id={whenLabelId}>Когда</span>
              {editingWhen ? (
                <input type="datetime-local" aria-labelledby={whenLabelId} value={when} autoFocus onChange={(e) => setWhen(e.target.value)} />
              ) : (
                <button type="button" className="btn" onClick={() => { if (!value.trim()) setWhen(toLocalInput(new Date())); setEditingWhen(true) }}>
                  {!value.trim() ? 'Сейчас' : describeWhen(when)}
                </button>
              )}
            </div>
          </div>

          <fieldset ref={contextRef} className="chips" style={{ marginTop: 'var(--space-4)' }}>
            <legend>Момент замера — от него зависит норма</legend>
            {GLUCOSE_CONTEXT_ORDER.map((item) => (
              <button
                key={item}
                type="button"
                className="chip"
                aria-pressed={context === item}
                onClick={() => { setContext(item); setSaved(null); setError(null) }}
              >
                {GLUCOSE_CONTEXT_SHORT[item]}
              </button>
            ))}
          </fieldset>

          <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
            {context && ceiling !== null
              ? warning ? GLUCOSE_CONTEXT_LABELS[context] : `${GLUCOSE_CONTEXT_LABELS[context]}: ваша цель — ниже ${десятичное(ceiling)} ммоль/л`
              : 'Выберите момент замера. Время на часах не определяет, когда вы ели.'}
          </div>

          <Reveal open={error !== null}>
            <div style={{ paddingTop: 'var(--space-3)' }} role="alert">
              {error && <Banner tone="critical">{error}</Banner>}
            </div>
          </Reveal>

          <div className="row form-actions" style={{ marginTop: 'var(--space-4)' }}>
            <button className="btn btn--primary" type="submit" disabled={busy}>
              {busy ? 'Сохранение…' : 'Добавить'}
            </button>
          </div>
        </>}
        {orbit && preview && <div className="oe-assessment">
          <span className="badge badge--solid" style={{ ['--dot' as string]: preview.color }}>
            <span className="badge__dot" />{preview.label}
          </span>
          {!warning && ceiling !== null && <span>Ваша цель — ниже {десятичное(ceiling)} ммоль/л</span>}
        </div>}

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

// ── список ─────────────────────────────────────────────────────────────────

const SOURCE_LABELS: Record<GlucoseReading['source'], string> = {
  device: 'с глюкометра',
  manual: 'вручную',
  import: 'из файла',
}

export function GlucoseList({
  readings,
  targets,
  onDelete,
  onUpdate,
}: {
  readings: GlucoseReading[]
  targets: GlucoseTargets
  onDelete?: (original: GlucoseReading) => Promise<void>
  onUpdate?: (reading: GlucoseReading, expected: GlucoseReading) => Promise<void>
}) {
  const orbitEdit = useContext(OrbitEditContext)
  const { rows, editingId, setDraft, close, missing } = useEditableRows(readings)

  if (rows.length === 0) {
    return <div className="chart__empty">За выбранный период замеров сахара нет</div>
  }
  const editable = Boolean(onUpdate)
  const columns = 5 + (onDelete || editable ? 1 : 0)

  return (
    <div className="table-scroll">
      <table className="readings-table">
        <thead>
          <tr>
            <th>Дата и время</th>
            <th>Сахар</th>
            <th>Оценка</th>
            <th>Момент замера</th>
            <th>Примечание</th>
            {(onDelete || editable) && <th className="no-print" aria-label="Действия" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((reading) => {
            const category = classifyGlucose(reading.mmol, reading.context, targets)
            const editing = editingId === reading.id
            return (
              <Fragment key={reading.id}>
              <tr data-editing={editing || undefined} style={editing && missing ? { display: 'none' } : undefined}>
                <td data-col="when">{DATE_TIME.format(reading.ts)}</td>
                <td data-col="val" className="num">
                  {десятичное(reading.mmol)}
                </td>
                <td data-col="cat">
                  <span className="badge" style={{ ['--dot' as string]: category.color }}>
                    <span className="badge__dot" />
                    {category.label}
                  </span>
                </td>
                <td data-col="bpm">{GLUCOSE_CONTEXT_SHORT[reading.context]}</td>
                <td data-col="note" className="wrap">
                  {reading.note ? `${reading.note} · ` : ''}
                  <span className="muted">{SOURCE_LABELS[reading.source]}</span>
                </td>
                {(onDelete || editable) && (
                  <td data-col="del" className="no-print">
                    <div className="row" style={{ gap: 'var(--space-1)', flexWrap: 'nowrap' }}>
                      {editable && (
                        <button
                          className="row-edit"
                          title="Изменить замер"
                          aria-label={`Изменить замер от ${DATE_TIME.format(reading.ts)}`}
                          aria-haspopup={orbitEdit ? 'dialog' : undefined}
                          aria-expanded={orbitEdit ? undefined : editing}
                          onClick={() => orbitEdit ? orbitEdit(reading, !!onDelete) : setDraft(editing ? null : reading)}
                        >
                          <PencilIcon />
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>

              {editing && onUpdate && (
                <tr data-editor="true" className="no-print">
                  <td colSpan={columns}>
                    <GlucoseEditor missing={missing}
                      reading={reading}
                      onDelete={onDelete ? async original => {
                        await onDelete(original)
                        close(original.id)
                      } : undefined}
                      onCancel={() => close(reading.id)}
                      onSave={async (next, original) => {
                        await onUpdate(next, original)
                        close(reading.id)
                      }}
                    />
                  </td>
                </tr>
              )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      {/* Одна подпись на весь список, а не под каждой строкой: подпись обязана
          стоять там, где показана категория, но повторять её двадцать раз —
          это уже не честность, а шум. */}
      <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
        {GLUCOSE_SCALE_NOTE}
      </div>
    </div>
  )
}

// ── сводка ─────────────────────────────────────────────────────────────────

export function GlucoseTiles({ summary, targets }: { summary: GlucoseSummary; targets: GlucoseTargets }) {
  const fasting = summary.byContext.fasting
  const afterMeal = summary.byContext['after-meal']

  return (
    <>
      <div className="lead">
        <div className="card">
          <div className="tile__label">Общая средняя сахара</div>
          <div className="lead__value">
            {десятичное(summary.avg)}
            <span className="tile__unit">ммоль/л</span>
          </div>
          <div className="tile__note">
            от {десятичное(summary.min)} до {десятичное(summary.max)} · замеров {summary.count}
          </div>
        </div>

        <div className="card">
          <div className="tile__label">Замеры в цели</div>
          <div className="lead__value" style={{ fontSize: 'var(--fs-5)' }}>
            {summary.withinTarget === null ? '—' : Math.round(summary.withinTarget * 100) + '%'}
          </div>
          <div className="tile__note">
            {summary.byContext.unknown && <>Без момента замера исключено из расчёта доли — {summary.byContext.unknown.count}. </>}
            Цель — ниже {десятичное(targets.fastingMax)} натощак и {десятичное(targets.postMealMax)} после
            еды
          </div>
        </div>
      </div>

      <div className="stats-strip">
        <div>
          <div className="tile__label">Средняя натощак</div>
          <div className="tile__value">{fasting ? десятичное(fasting.avg) : '—'}</div>
          <div className="tile__note">{fasting ? `замеров ${fasting.count}` : 'нет замеров натощак'}</div>
        </div>
        <div>
          <div className="tile__label">Средняя через 2 часа после еды</div>
          <div className="tile__value">{afterMeal ? десятичное(afterMeal.avg) : '—'}</div>
          <div className="tile__note">{afterMeal ? `замеров ${afterMeal.count}` : 'нет замеров через 2 часа после еды'}</div>
        </div>
        <div>
          <div className="tile__label">Разброс</div>
          <div className="tile__value">±{десятичное(summary.sd)}</div>
          <div className="tile__note">чем меньше, тем ровнее</div>
        </div>
        {/* Число низких сахаров — самая важная цифра диабетического дневника,
            поэтому показывается всегда, даже когда она ноль. */}
        <div>
          <div className="tile__label">Низкий сахар</div>
          <div className="tile__value">{summary.lowCount}</div>
          <div className="tile__note">раз ниже {десятичное(targets.low)} ммоль/л</div>
        </div>
      </div>
      <details className="card no-print">
        <summary>Подробные показатели сахара</summary>
        <p>Дней с замерами: {summary.days}. Медиана: {десятичное(summary.median)} ммоль/л. {summary.withinTarget !== null && <>Выше личной цели: {summary.highCount} замеров.</>}</p>
        <p className="muted">Медиана — середина упорядоченного ряда замеров. Доля замеров в цели не показывает время в диапазоне. Редкие замеры не заменяют непрерывный мониторинг и анализ HbA1c.</p>
        <div className="table-scroll"><table><thead><tr><th>Момент замера</th><th>Замеров</th><th>Средняя, ммоль/л</th><th>Мин. — макс., ммоль/л</th></tr></thead><tbody>
          {[...GLUCOSE_CONTEXT_ORDER, 'unknown' as const].map(context => { const stats = summary.byContext[context]; return stats ? <tr key={context}><th scope="row">{GLUCOSE_CONTEXT_LABELS[context]}</th><td>{stats.count}</td><td>{десятичное(stats.avg)}</td><td>{десятичное(stats.min)} — {десятичное(stats.max)}</td></tr> : null })}
        </tbody></table></div>
      </details>
    </>
  )
}
