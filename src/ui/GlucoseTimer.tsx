import { useEffect, useState } from 'react'
import { glucoseTimerStates } from '../logic/glucoseTimers'
import { startOfDay } from '../logic/days'
import type { GlucoseReading, GlucoseTimer } from '../types'

type Props = {
  person: string
  timers: GlucoseTimer[]
  readings: GlucoseReading[]
  onStart: () => Promise<void>
  onCancel: (id: string) => void
  onOpen?: (reading: GlucoseReading) => void
  onLink: (timerId: string, readingId?: string) => Promise<void>
}

const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })

export function GlucoseTimerControl({ person, timers, readings, onStart, onCancel, onOpen, onLink }: Props) {
  const [, tick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // После сохранения замера важно брать текущее время, даже если следующий
  // тик отсчёта ещё не наступил. Старые связи учитываем до отбора карточек.
  const now = Date.now()
  const states = glucoseTimerStates(timers, readings, person, now)
  const active = states.find(s => s.timer.dueAt > now)?.timer
  const recent = states.filter(s => s.timer.dueAt <= now && s.timer.dueAt > now - 3600000)
  const today = startOfDay(now)
  const seconds = active ? Math.ceil((active.dueAt - now) / 1000) : 0
  useEffect(() => {
    if (!active && !recent.length) return
    const id = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(id)
  }, [active, recent.length])

  async function link(id: string, readingId?: string) {
    setBusy(true)
    setFailure(null)
    try {
      await onLink(id, readingId)
    } catch {
      setFailure(id)
    } finally {
      setBusy(false)
    }
  }

  return <div className="card stack">
    <h2>Сахар после еды</h2>
    <button className="btn btn--primary" disabled={busy || !!active} onClick={async () => {
      setBusy(true)
      try { await onStart() } finally { setBusy(false) }
    }}>Напомнить померить сахар через 2 часа</button>
    <p className="muted">Отсчёт от нажатия. Обычно интервал отсчитывают от начала еды. Следуйте назначению врача.</p>
    {active && <>
      <strong>До замера {Math.floor(seconds / 3600)}:{String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</strong>
      <button className="btn" disabled={busy} onClick={() => onCancel(active.id)}>Отменить напоминание</button>
    </>}
    {recent.map(({ timer, reading, linked, candidate }) => {
      const time = clock.format(timer.dueAt)
      const yesterday = timer.dueAt < today
      const title = yesterday ? `Вчера, ${time}` : `Таймер на ${time}`
      return <div key={timer.id} className="stack" role="group" aria-label={title}>
        {(yesterday || recent.length > 1 || active || linked) && <strong>{title}</strong>}
        {reading ? <>
          <p role="status">Замер записан в {clock.format(reading.ts)} · {reading.mmol.toLocaleString('ru-RU')} ммоль/л</p>
          {onOpen && <button className="btn" disabled={busy} onClick={() => onOpen(reading)}>Открыть замер</button>}
          {linked && <button className="btn" disabled={busy} onClick={() => void link(timer.id)}>Убрать связь с таймером</button>}
        </> : <>
          {candidate ? <>
            <p>Замер в {clock.format(candidate.ts)} · {candidate.mmol.toLocaleString('ru-RU')} ммоль/л. При связывании время замера сохранится.</p>
            <button className="btn" disabled={busy} onClick={() => void link(timer.id, candidate.id)}>Связать с таймером на {time}</button>
          </> : <p role="status">{yesterday ? 'Вчерашний таймер завершён.' : 'Прошло 2 часа — пора измерить сахар и записать результат.'}</p>}
          <button className="btn" disabled={busy} onClick={() => onCancel(timer.id)}>Скрыть завершённый таймер</button>
        </>}
        {failure === timer.id && <p role="alert">Не удалось сохранить связь. Проверьте профиль и повторите.</p>}
      </div>
    })}
  </div>
}
