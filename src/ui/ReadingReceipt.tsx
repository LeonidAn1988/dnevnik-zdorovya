import { useLayoutEffect, useRef, useContext, useState, type ReactNode } from 'react'
import { isBp, type Measurement } from '../types'
import { BpEditor, GlucoseEditor, OrbitEditContext } from './EditRow'
import { Banner } from './bits'
import { registerBackLayer } from './backLayers'

const date = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
})

/** Kept outside the entry form. The editor updates the original record by
 * id, even if its timestamp is outside the currently selected history. */
export function ReadingReceipt({
  owner, reading, onCorrect, tone, children, missing = false,
}: {
  owner?: string
  missing?: boolean
  reading: Measurement
  onCorrect?: (next: Measurement, expected: Measurement) => Promise<void>
  tone: 'good' | 'info'
  children: ReactNode
}) {
  const orbitEdit = useContext(OrbitEditContext)
  const [editing, setEditing] = useState(false)
  const region = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (editing) return registerBackLayer(() => setEditing(false))
    const el = region.current
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }, [editing])

  const cancel = () => setEditing(false)
  async function save(next: Measurement, original: Measurement) {
    if (!onCorrect || next.id !== reading.id || next.kind !== reading.kind || next.person !== reading.person) {
      throw new Error('Запись изменилась. Откройте её заново в истории.')
    }
    await onCorrect(next, original)
    setEditing(false)
  }
  if (missing && !editing) return null
  return <div ref={region} className="reading-receipt no-print" tabIndex={-1}>
    {!missing && <Banner tone={tone}>
      <div role="status">
        <div>{owner && <strong>{owner} · </strong>}{date.format(reading.ts)}</div>
        {children}
      </div>
      {onCorrect && !editing && <button className="btn" type="button" aria-haspopup={orbitEdit ? 'dialog' : undefined}
        onClick={() => orbitEdit ? orbitEdit(reading) : setEditing(true)}>Исправить запись</button>}
    </Banner>}
    {editing && (isBp(reading)
      ? <BpEditor reading={reading} missing={missing} onCancel={cancel} onSave={save} />
      : <GlucoseEditor reading={reading} missing={missing} onCancel={cancel} onSave={save} />)}
  </div>
}
