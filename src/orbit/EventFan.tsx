import { useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties, type KeyboardEvent } from 'react'
import { Mark } from './Mark'
import { choices, flight, taskLabel, type FanLayout, type Slot } from './fan'

const icons = { glucose: 'drop', pill: 'pill', bp: 'pulse' } as const
export type FanOrigin = { ids: number[]; layout: FanLayout; trigger: HTMLButtonElement }
export type Choice = { time: string; id: string }
type Result = Choice | 'list' | null
export type QuickDoses = (items: Choice[], blocked: boolean) => ReactNode
type Props = FanOrigin & { events: Slot[]; quick: QuickDoses; onFinish: (result: Result) => void }

export function EventFan({ events, ids, layout, trigger, onFinish, quick }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [phase, setPhase] = useState<'opening' | 'ready' | 'closing'>('opening')
  const result = useRef<Result>(null)
  const { origin, x, y, radius, hub, diameter, positions } = layout
  const items = choices(events, ids)
  const total = ids.reduce((n, i) => n + events[i].count, 0)
  const bottom = Math.max(origin.y + 24, ...positions.map((p) => p.y + diameter / 2))
  const top = Math.min(origin.y - 24, ...positions.map((p) => p.y - diameter / 2))
  const below = window.innerHeight - bottom
  const space = Math.max(top, below) - 28
  const style = {
    '--cx': x + 'px',
    '--cy': y + 'px',
    '--r': radius + 'px',
    '--hub': hub + 'px',
    '--size': diameter + 'px',
  } as CSSProperties

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    const dismiss = () => onFinish(result.current)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss)
      el.close()
      if (trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [trigger])
  useLayoutEffect(() => {
    if (phase === 'ready') return
    const animations = Array.from(dialog.current!.querySelectorAll('[data-fan-item]')).flatMap((el) =>
      el.getAnimations()
    )
    let active = true
    // An empty animation list (reduced motion) is ready immediately.
    Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (!active) return
      if (phase === 'closing') onFinish(result.current)
      else setPhase('ready')
    })
    return () => {
      active = false
    }
  }, [phase])
  function finish(next: Result) {
    if (phase === 'closing' || (phase !== 'ready' && next !== null)) return
    result.current = next
    if (phase === 'opening') {
      onFinish(null)
      return
    }
    setPhase('closing')
  }
  function keys(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const quick = (e.target as Element).closest('[data-quick-dose]')
    const buttons = Array.from(
      dialog.current!.querySelectorAll<HTMLButtonElement>(quick ? '[data-quick-dose]' : '[data-fan-item]')
    )
    const n = buttons.length,
      i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = (
      {
        ArrowRight: (i + 1) % n,
        ArrowDown: (i + 1) % n,
        ArrowLeft: i < 0 ? n - 1 : (i + n - 1) % n,
        ArrowUp: i < 0 ? n - 1 : (i + n - 1) % n,
        Home: 0,
        End: n - 1,
      } as Record<string, number>
    )[e.key]
    if (next === undefined) return
    e.preventDefault()
    buttons[next].focus({ preventScroll: !quick })
  }
  return (
    <dialog
      ref={dialog}
      className="fan-layer"
      aria-label="Выберите дело"
      style={style}
      data-phase={phase}
      data-ready={phase === 'ready'}
      onKeyDown={keys}
      onClose={(e) => {
        if (!e.currentTarget.open) onFinish(null)
      }}
      onCancel={(e) => {
        e.preventDefault()
        finish(null)
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) finish(null)
      }}
    >
      <div className="fan-track" aria-hidden="true" />
      <button
        data-fan-close=""
        aria-label="Свернуть дела"
        onClick={() => finish(null)}
        style={{ left: origin.x, top: origin.y }}
      >
        <Mark name="close" size={25} />
      </button>
      {items.map((item, i) => {
        const p = positions[i]
        const label = taskLabel(item)
        return (
          <button
            key={item.id}
            data-fan-item={item.id}
            data-time={item.time}
            data-kind={item.kind}
            data-done={item.done}
            data-title={item.title}
            title={label}
            aria-label={item.time + ' · ' + label + (item.done ? ' · Готово' : '')}
            style={{ left: p.x, top: p.y, ...flight(origin, p, i, items.length) } as CSSProperties}
            onClick={() => finish({ time: item.time, id: item.id })}
          >
            {item.doseLabel ? <strong>{item.doseLabel}</strong> : <Mark name={icons[item.kind]} size={23} />}
            <b>{item.title}</b>
            <time>{item.time}</time>
            {item.done && (
              <i aria-hidden="true">
                <Mark name="check" size={18} />
              </i>
            )}
          </button>
        )
      })}
      <button data-fan-list="" aria-label={'Открыть список дел, всего ' + total} onClick={() => finish('list')}>
        <Mark name="list" size={21} />
        {total > 4 ? 'Все ' + total : 'Список'}
      </button>
      {space >= 104 && (
        <div
          className="fan-doses"
          style={{
            maxHeight: space,
            ...(below >= top ? { top: bottom + 14 } : { bottom: window.innerHeight - top + 14 }),
          }}
        >
          {quick(items, phase !== 'ready')}
        </div>
      )}
    </dialog>
  )
}
