import { useEffect, useRef, useState } from 'react'
import type { GlucoseReading, MeasurementImportStats } from '../types'
import { glucoseMeterIds } from '../ble/glucose'
import { downloadGlucoseRecords, isCancellation, pickGlucoseMeter, type GlucoseRecord } from '../ble/session'
import type { LogLevel } from '../ble/protocol'
import { Banner, Reveal } from './bits'

/**
 * Выгрузка с глюкометра по стандартному профилю Bluetooth.
 *
 * Отдельная карточка, а не вкладка внутри выгрузки тонометра: это другой прибор,
 * другой протокол и другой сценарий — сахар и давление меряют в разное время.
 */
export function GlucoseSync({
  onImport,
  log,
  person,
  deviceUser,
}: {
  onImport: (readings: GlucoseReading[], stats: MeasurementImportStats) => Promise<number>
  log: (level: LogLevel, message: string) => void
  /**
   * Кому записывать. У глюкометра нет двух кнопок, как у тонометра, поэтому
   * замеры принадлежат тому, чей дневник открыт. Раньше здесь стояла жёсткая
   * единица, и человек со второй кнопкой прибора или вовсе без прибора своих
   * замеров не видел никогда.
   */
  person: string | null
  deviceUser: number | null
}) {
  const [busy, setBusy] = useState(false)
  const [count, setCount] = useState(0)
  const [outcome, setOutcome] = useState<{
    total: number; added: number; skipped: number; repeated: number; ambiguousDeletions: number
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A → Б → A и уход с экрана во время загрузки отменяют старую попытку.
  const generation = useRef(0)
  useEffect(() => {
    setOutcome(null)
    setError(null)
    return () => { generation.current++ }
  }, [person])

  function toReading(record: GlucoseRecord, deviceId: string, id: string): GlucoseReading | null {
    // Запись без значения прибору не запрещена, но в дневнике ей не место.
    if (record.mmol === null) return null
    const ts = record.date.getTime()
    return {
      kind: 'glucose',
      id,
      ts,
      mmol: record.mmol,
      context: record.context ?? 'unknown',
      user: deviceUser ?? 1,
      ...(person ? { person } : {}),
      device: deviceId,
      source: 'device',
    }
  }

  async function download() {
    const started = generation.current
    setBusy(true)
    setError(null)
    setOutcome(null)
    setCount(0)
    try {
      if (!person) throw new Error('Выберите профиль и повторите выгрузку с глюкометра.')
      const meter = await pickGlucoseMeter()
      const { records } = await downloadGlucoseRecords(meter, log, setCount)
      const recordId = await glucoseMeterIds(meter.id)
      if (started !== generation.current) throw new Error('Профиль изменился. Выберите нужный дневник и повторите выгрузку.')
      const readings = records.map((record) => toReading(record, meter.id, recordId(record))).filter((r): r is GlucoseReading => r !== null)
      const stats = { ambiguousDeletions: 0 }
      const added = await onImport(readings, stats)
      if (started === generation.current) setOutcome({
        total: records.length, added, skipped: records.length - readings.length,
        repeated: readings.length - added - stats.ambiguousDeletions, ...stats,
      })
    } catch (caught) {
      if (!isCancellation(caught)) {
        const message = caught instanceof Error ? caught.message : String(caught)
        setError(message)
        log('error', message)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <div className="card__head">
        <h2>Выгрузка с глюкометра</h2>
      </div>

      <div className="row">
        <button className="btn btn--primary" onClick={download} disabled={busy} data-loading={busy}>
          {busy ? 'Идёт выгрузка…' : 'Попробовать подключить глюкометр'}
        </button>
      </div>

      {busy && (
        <div style={{ marginTop: 'var(--space-4)' }}>
          <div className="progress progress--indeterminate">
            <div className="progress__bar" />
          </div>
          <div className="muted" style={{ marginTop: 'var(--space-2)' }} role="status" aria-live="polite">
            {count > 0 ? `Получено замеров: ${count}` : 'Связь с прибором…'}
          </div>
        </div>
      )}

      <Reveal open={outcome !== null}>
        <div style={{ paddingTop: 'var(--space-4)' }} role="status">
          {outcome && (
            <Banner tone={outcome.ambiguousDeletions ? 'warning' : outcome.added > 0 ? 'good' : 'info'}>
              <b>
                {outcome.added > 0
                  ? `Добавлено новых замеров: ${outcome.added}`
                  : 'Новые замеры не добавлены'}
              </b>
              <div style={{ marginTop: 4 }}>
                Прочитано из памяти прибора: {outcome.total}.
                {outcome.repeated > 0 && <> Совпадений с сохранёнными или удалёнными замерами: {outcome.repeated}.</>}
                {outcome.skipped > 0 && <> Пропущено записей без значения: {outcome.skipped}.</>}
              </div>
              {outcome.ambiguousDeletions > 0 && <div>
                Пропущено из-за совпадения времени с давним удалением: {outcome.ambiguousDeletions}.
                Прибор и владелец удалённого замера неизвестны. Сверьте историю с глюкометром.
              </div>}
            </Banner>
          )}
        </div>
      </Reveal>

      <Reveal open={error !== null}>
        <div style={{ paddingTop: 'var(--space-4)' }} role="alert">
          {error && (
            <Banner tone="critical">
              <b>Не получилось</b>
              <div style={{ marginTop: 4 }}>{error}</div>
            </Banner>
          )}
        </div>
      </Reveal>

      <ol className="steps" style={{ marginTop: 'var(--space-5)' }}>
        <li>Включите на глюкометре передачу данных — обычно это отдельная кнопка или пункт меню.</li>
        <li>
          Нажмите <b>«Попробовать подключить глюкометр»</b> и выберите прибор в списке.
        </li>
      </ol>

      {/* Только до первой удачной выгрузки: дальше человек уже сверил сам. */}
      {outcome === null && (
        <Banner tone="warning">
          <b>Первую выгрузку сверьте с экраном глюкометра.</b>
          <div style={{ marginTop: 4 }}>Эта часть ещё не проверялась на живом приборе.</div>
        </Banner>
      )}
    </div>
  )
}
