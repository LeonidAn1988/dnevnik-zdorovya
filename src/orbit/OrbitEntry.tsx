import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { canExtendGlucose, canOmitPulse, orbitCorrectionKey, orbitAmbiguous, orbitFocus, orbitKey, orbitStatus, orbitTarget, type OrbitField, type OrbitInput } from '../logic/orbitEntry'
import { describeWhen, measurementTime, toLocalInput } from '../logic/when'
import { GLUCOSE_CONTEXT_ORDER, GLUCOSE_CONTEXT_SHORT, type GlucoseContext } from '../types'
import { registerBackLayer } from '../ui/backLayers'
import { useDraftState } from '../ui/useDraftState'
import { PencilIcon } from '../ui/icons'
import { Mark } from './Mark'
import { coast } from './Coast'

const pressure: OrbitField[] = ['sys', 'dia', 'bpm']
const sugar: OrbitField[] = ['mmol']
const label = { sys: 'Верхнее', dia: 'Нижнее', bpm: 'Пульс', mmol: 'Сахар' }
const unit = { sys: 'мм рт. ст.', dia: 'мм рт. ст.', bpm: 'уд/мин', mmol: 'ммоль/л' }

type Props = {
  input: OrbitInput
  edit?: { initial: OrbitInput; status: ReturnType<typeof orbitStatus>; ts: number; deleting: boolean }
  onChange: (input: OrbitInput, restoring?: boolean) => void
  when: string
  fixedTime: boolean
  onTime: (value: string, fixed: boolean) => void
  busy: boolean
  error: string | null
  details?: ReactNode
  hasDetails?: boolean
  context?: GlucoseContext | null
  onContext?: (context: GlucoseContext) => void
}

function ToolIcon({ hand = false }: { hand?: boolean }) {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={hand
      ? 'M7.5 13V5a1.6 1.6 0 0 1 3.2 0v6-8a1.6 1.6 0 0 1 3.2 0v8-6.2a1.6 1.6 0 0 1 3.2 0V12 8a1.6 1.6 0 0 1 3.2 0v6c0 5-2.8 8-7.7 8-3.1 0-5.3-1.6-7.2-4.9l-3.1-5.2c-.9-1.6 1.1-3.4 2.7-1.8z'
      : 'M2 12 8 4h12q2 0 2 2v12q0 2-2 2H8ZM11 9l6 6m0-6-6 6'} />
  </svg>
}

export function OrbitEntry({ input, edit, onChange, when, fixedTime, onTime, busy, error, details, hasDetails, context, onContext }: Props) {
  const bp = input.kind === 'bp'
  const fields = bp ? pressure : sugar
  const empty = !fields.some(key => input[key])
  const [hand, setHand] = useDraftState<'right' | 'left'>('orbit:keypad-side', 'right')
  const [backup, setBackup] = useState<OrbitInput | null>(null)
  const [sheet, setSheet] = useState<'details' | 'edit' | null>(null)
  const modal = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const values = useRef<HTMLDivElement>(null)
  const title = useId()
  const status = edit?.status ?? orbitStatus(input)
  const target = input === edit?.initial ? null : orbitTarget(input)
  const ambiguous = orbitAmbiguous(input)
  const badTime = (!edit || when !== toLocalInput(edit.ts)) && measurementTime(when) === null
  const canSave = !busy && !edit?.deleting && status.valid && (bp || !!context) && !badTime
  // Целое число из старой формы уже в ммоль/л. Явные десятые нужны
  // только на экране, чтобы отличить его от цифр с автозапятой.
  const displayed = !bp && !input.glucoseKeys && /^\d{1,2}$/.test(input.mmol)
    ? { ...input, mmol: input.mmol + ',0' } : input
  const message = error || (badTime ? 'Проверьте время замера' : backup ? 'Цифры очищены'
    : !bp && status.valid && !context
      ? canExtendGlucose(input) ? 'Ещё 0 для ' + input.glucoseKeys + ',0 · Выберите момент' : 'Выберите момент замера'
      : status.message)
  const progress = fields.filter(key => input[key]).length / fields.length
  const time = empty && !fixedTime ? 'Сейчас' : describeWhen(when).replace(/^сегодня, /, '')

  useLayoutEffect(() => {
    // В WebKit после исчезновения подтверждения предыдущего замера
    // прокрутка иногда остаётся на месте, а число уходит под шапку.
    if (edit || bp || sheet || !input.mmol || !values.current) return
    const header = document.querySelector('.orb-bar')?.getBoundingClientRect().bottom ?? 0
    const top = values.current.getBoundingClientRect().top
    if (top < header) window.scrollBy({ top: top - header - 8, behavior: 'instant' })
  }, [bp, input.mmol, sheet, edit])

  useLayoutEffect(() => {
    const el = modal.current
    if (!sheet || !el) return
    el.showModal()
    const off = registerBackLayer(() => el.close())
    return () => { off(); el.close() }
  }, [sheet])

  function focus(key: OrbitField) {
    if (busy) return
    setBackup(null)
    const next = orbitFocus(input, key)
    onChange(edit && bp && next !== input ? { ...next, single: true } : next)
  }
  function press(key: string) {
    if (busy) return
    const next = edit ? orbitCorrectionKey(input, edit.initial, key) : orbitKey(input, key)
    if (next === input) return
    // При смене кнопок фокус не должен уйти в body посреди набора с клавиатуры.
    if (input.fork || next.fork || key === 'noPulse' || key === 'next' || key === 'clear' || key === 'back' || backup) {
      heading.current?.focus({ preventScroll: true })
    }
    setBackup(!edit && key === 'clear' && !empty ? input : null)
    onChange(next)
  }
  function keyboard(event: KeyboardEvent) {
    if (sheet || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return
    const key = event.key === 'Backspace' ? 'back' : bp && event.key === '/' ? 'next' : event.key
    if (!/^(?:[0-9.,]|back|next)$/.test(key) && (bp || !/^[+\-−/eEеЕ]$/.test(key))) return
    event.preventDefault()
    if (!event.repeat || key === 'back') press(key)
  }

  return <div className="oe-grid" inert={edit?.deleting} data-side={hand} onKeyDown={keyboard}>
    <div className="oe-sky">
      <div className="oe-top">
        <h2 ref={heading} tabIndex={-1}>{edit ? 'Исправить запись' : bp ? 'Записать измерение' : 'Записать сахар'}</h2>
        <button type="button" className="oe-details" aria-haspopup="dialog" aria-label={`${time}. ${bp ? 'Дата, время, рука и примечание' : edit ? 'Дата, время и примечание' : 'Дата и время'}`}
          onClick={() => setSheet('details')}>
          <Mark name="clock" size={18}/>{time}<Mark name={hasDetails ? 'page' : 'controls'} size={18}/>
        </button>
      </div>
      <div ref={values} className="oe-values" role="group" aria-label="Показания. Нажмите для исправления">
        {fields.map(k => <button key={k} type="button" data-field={k} aria-pressed={target === k}
          className={input.replace && input.focus === k ? 'selected' : k === 'bpm' && !input.bpm && input.focus !== k ? 'optional' : ''}
          aria-label={`${label[k]}, ${displayed[k] ? displayed[k] + ' ' + unit[k] : k === 'bpm' ? 'необязательно' : 'не указано'}. Исправить`}
          onClick={() => focus(k)}>
          <span>{label[k]}</span><strong key={displayed[k]}>{displayed[k] || '—'}</strong><small>{unit[k]}</small>
        </button>)}
      </div>
      <div className="coast" style={{ '--progress': progress } as CSSProperties} aria-hidden="true">{coast}</div>
    </div>
    <div className="oe-deck">
      {!bp && <div className="oe-meals" role="group" aria-label="Момент замера">
        {GLUCOSE_CONTEXT_ORDER.map(k => <button type="button" key={k} data-meal={k} aria-pressed={context === k}
          onClick={() => onContext?.(k)}>{GLUCOSE_CONTEXT_SHORT[k]}</button>)}
      </div>}
      <div className={'oe-status' + (error || badTime || status.error ? ' warn' : '')} role={error ? 'alert' : 'status'}>
        <span>{message}</span>
        {backup && <button type="button" onClick={() => {
          heading.current?.focus({ preventScroll: true })
          onChange(backup, true)
          setBackup(null)
        }}>Вернуть</button>}
      </div>
      {edit && <div className="oe-actions">
        <button type="button" disabled={input === edit.initial} onClick={() => {
          heading.current?.focus({ preventScroll: true })
          onChange(edit.initial, true)
        }}>Вернуть</button>
        {bp && <button type="button" disabled={!canOmitPulse(input, edit.initial)}
          onClick={() => press('noPulse')}>Без пульса</button>}
      </div>}
      {input.fork && <div className="oe-resolve">
        <button type="button" data-key="third" onClick={() => press('third')}>Нижнее {input.dia}{input.fork}</button>
        <button type="button" data-key="first" onClick={() => press('first')}>Пульс {input.fork}…</button>
      </div>}
      <div className="oe-keyboard">
        <div className="oe-keys" role="group" aria-label="Цифры">
          {[...'123456789'].map(n => <button type="button" key={n} data-key={n} disabled={!!input.fork} onClick={() => press(n)}>{n}</button>)}
          {!bp ? <button type="button" className="special" data-key="," aria-label="Запятая" onClick={() => press(',')}>,</button>
            : ambiguous ? <button type="button" className="special" data-key="next" onClick={() => press('next')}><Mark name="right"/><span>Пульс</span></button>
            : <button type="button" className="special" data-key="edit" aria-haspopup="dialog" disabled={empty || !!input.fork}
              onClick={() => setSheet('edit')}><PencilIcon/><span>Правка</span></button>}
          <button type="button" data-key="0" disabled={!!input.fork} onClick={() => press('0')}>0</button>
          <button type="button" className="special" data-key="back" aria-label="Удалить последнюю цифру"
            disabled={empty && !input.reject} onClick={() => press('back')}><ToolIcon/></button>
        </div>
        <aside>
          <button type="button" data-key="clear" aria-label="Очистить цифры" disabled={empty && !input.reject} onClick={() => press('clear')}><Mark name="retry"/></button>
          <div className="oe-hands" role="group" aria-label="Сдвинуть клавиши">
            {(['left', 'right'] as const).map(side => <button type="button" key={side} data-hand={side} aria-pressed={hand === side}
              aria-label={side === 'left' ? 'Под левую руку' : 'Под правую руку'} onClick={() => setHand(side)}>
              <ToolIcon hand/>{side === 'left' ? 'Левой' : 'Правой'}
            </button>)}
          </div>
        </aside>
      </div>
      <button className="oe-save" type="submit" disabled={!canSave}>
        <Mark name="check"/>{busy && !edit?.deleting ? 'Сохранение…' : edit
          ? 'Сохранить' + (!status.valid ? '' : bp ? ' ' + input.sys + '/' + input.dia + (input.bpm ? ' · ' + input.bpm : '') : ' ' + displayed.mmol)
          : !bp && status.valid ? 'Записать ' + displayed.mmol : 'Записать'}
      </button>
    </div>
    {sheet && <dialog className="orb-dialog oe-dialog" ref={modal} aria-labelledby={title}
      onClose={event => { if (!event.currentTarget.open) setSheet(null) }}
      onKeyDown={e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault() }}>
      <div className="orb-dtop">
        <h2 id={title}>{sheet === 'edit' ? 'Что исправить?' : 'Детали замера'}</h2>
        <button type="button" className="orb-plain" aria-label="Закрыть" onClick={() => modal.current?.close()}><Mark name="close"/></button>
      </div>
      {sheet === 'edit' ? <div className="orb-menu">{fields.map(k =>
        <button type="button" key={k} data-edit={k} onClick={() => { modal.current?.close(); focus(k) }}>
          {label[k]} <strong>{input[k] || '—'}</strong>
        </button>)}</div> : <div className="stack">
        <label className="field"><span>Дата и время</span>
          <input type="datetime-local" value={when} onChange={event => onTime(event.target.value, true)}/>
        </label>
        <button type="button" className="btn" onClick={() => onTime(toLocalInput(Date.now()), false)}>Сейчас</button>
        {details}
        {badTime && <span role="alert">Укажите дату и время не позже текущего момента.</span>}
        <button type="button" className="btn btn--primary" disabled={badTime} onClick={() => modal.current?.close()}>Готово</button>
      </div>}
    </dialog>}
  </div>
}
