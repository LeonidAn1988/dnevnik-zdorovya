import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { orbitOriginal, orbitCorrectionStatus } from '../logic/orbitEntry'
import { type GlucoseContext, type Measurement } from '../types'
import { TrashIcon } from '../ui/icons'
import { useEditorState } from '../ui/EditRow'
import { OrbitEntry } from './OrbitEntry'

type Props = {
  reading: Measurement
  owner: string
  onSave: (next: Measurement, original: Measurement) => Promise<void>
  onDelete?: (original: Measurement) => Promise<void>
  onClose: () => void
}

export function OrbitEditor({ reading, owner, onSave, onDelete, onClose }: Props) {
  const title = useId()
  const modal = useRef<HTMLDialogElement>(null)
  const leave = useRef<HTMLButtonElement>(null)
  const { original, when, setWhen, editedTime, note, setNote, savedNote, busy, setBusy, error, setError, remove } =
    useEditorState(reading, onDelete && (async row => {
      await onDelete(row)
      onClose()
    }))
  const [initial] = useState(() => orbitOriginal(original))
  const [input, setInput] = useState(initial)
  const [arm, setArm] = useState<'' | 'left' | 'right'>(original.kind === 'bp' ? original.arm ?? '' : '')
  const [context, setContext] = useState<GlucoseContext | null>(original.kind === 'glucose' ? original.context : null)
  const [deleting, setDeleting] = useState(false)
  const status = orbitCorrectionStatus(input, initial)

  useLayoutEffect(() => {
    const el = modal.current!
    el.showModal()
    return () => el.close()
  }, [])

  useLayoutEffect(() => {
    if (busy) return
    const target = deleting ? leave.current : modal.current?.querySelector('h2')
    target?.focus({ preventScroll: true })
  }, [deleting, busy])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || deleting || !status.valid || event.currentTarget.querySelector('dialog[open]')) return
    const ts = editedTime()
    if (ts === null || (original.kind === 'glucose' && !context)) return
    setBusy(true)
    setError(null)
    try {
      const next: Measurement = original.kind === 'bp' ? {
        ...original, ts, arm: arm || undefined, note: savedNote,
        sys: Number(input.sys), dia: Number(input.dia), bpm: input.bpm ? Number(input.bpm) : null,
      } : {
        ...original, ts, note: savedNote, context: context ?? original.context,
        mmol: input.mmol === initial.mmol ? original.mmol : Number(input.mmol.replace(',', '.')),
      }
      await onSave(next, original)
      onClose()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось сохранить правку. Проверьте историю.')
    } finally {
      setBusy(false)
    }
  }

  return <dialog ref={modal} className="oe-editor no-print" data-busy={busy} aria-labelledby={title}
    onCancel={event => {
      if (busy || deleting) event.preventDefault()
      if (!busy) setDeleting(false)
    }}
    onClose={event => { if (!event.currentTarget.open) onClose() }}>
    <form className="orbit-entry" data-busy={busy || undefined} data-correction={original.kind} onSubmit={submit}>
      <fieldset disabled={busy}>
        <div className="oe-owner">
          <button type="button" className="btn btn--sm" onClick={onClose}>Отмена</button>
          <strong id={title}>{owner} · {original.kind === 'bp' ? 'Давление' : 'Сахар'}</strong>
          {remove && <button type="button" className="btn btn--sm oe-delete" aria-label="Удалить запись" title="Удалить запись" aria-expanded={deleting}
            onClick={() => { setError(null); setDeleting(!deleting) }}><TrashIcon/></button>}
        </div>
        {deleting && <div className="oe-confirm">
          <strong>Удалить эту запись из дневника?</strong>
          <button type="button" ref={leave} className="btn" onClick={() => setDeleting(false)}>Оставить</button>
          <button type="button" className="btn btn--danger" onClick={async () => { await remove?.(); setDeleting(false) }}>Да, удалить</button>
        </div>}
        <OrbitEntry input={input} edit={{ initial, status, deleting, ts: original.ts }}
          onChange={next => { setInput(next); setError(null) }}
          when={when} fixedTime onTime={setWhen} error={error} busy={busy}
          context={context} onContext={setContext} hasDetails={!!(arm || note)}
          details={<>
            {original.kind === 'bp' && <label className="field">
              <span>Рука</span>
              <select value={arm} onChange={e => setArm(e.target.value as typeof arm)}>
                <option value="">не указана</option>
                <option value="left">левая</option>
                <option value="right">правая</option>
              </select>
            </label>}
            <label className="field">
              <span>Примечание</span>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="необязательно" />
            </label>
          </>} />
      </fieldset>
    </form>
  </dialog>
}
