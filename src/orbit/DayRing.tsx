import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { useOpeningMinute, type Opening } from './opening'
import { Landscape, skyAt } from './Landscape'
import { Mark } from './Mark'
import {
  angleAt,
  delta,
  wrap,
  minute,
  displayTime,
  midnightBearing,
  markerDiameter,
  markerRadius,
  pack,
  point,
  nearest,
} from './day-ring'
import type { useDialSound } from './clicks'
import { registerBackLayer } from '../ui/backLayers'
import { startOfDay } from '../logic/days'

import { neighbours, pointerKind, fanLayout, choices, slotLabel, type Input, type Slot } from './fan'
import { EventFan, type FanOrigin, type Choice, type QuickDoses } from './EventFan'

export type OrbitSensor = {
  person: string
  measuredAt: number
  mmol: number
  status: 'live' | 'stale' | 'archive'
  onOpen: () => void
}

const sampleTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
const sampleDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })
const sampleTitle = { live: 'Сенсор', stale: 'Нет обновлений', archive: 'Архив' }

function SensorFace({ sensor, now, progress }: { sensor: OrbitSensor; now: number; progress: string }) {
  const { measuredAt, mmol, status, onOpen } = sensor
  const stamp =
    startOfDay(measuredAt) === startOfDay(now) ? sampleTime.format(measuredAt) : sampleDate.format(measuredAt)
  const value = mmol.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return (
    <button
      type="button"
      className="day-center orbit-sample"
      data-source={status}
      onClick={onOpen}
      aria-label={
        sampleTitle[status] +
        '. ' +
        value +
        ' ммоль/л. ' +
        sampleDate.format(measuredAt) +
        ' в ' +
        sampleTime.format(measuredAt) +
        '. ' +
        progress +
        '. Открыть данные датчика'
      }
    >
      <span>{sampleTitle[status]}</span>
      <strong>{value}</strong>
      <span>ммоль/л</span>
      <time dateTime={new Date(measuredAt).toISOString()}>{stamp}</time>
    </button>
  )
}

const icons = { glucose: 'drop', pill: 'pill', bp: 'pulse' } as const
export function daySky(hour: number) {
  return skyAt(hour, true)
}
const motionQuery = '(prefers-reduced-motion: reduce)'
const reduced = () => matchMedia(motionQuery).matches
function subscribeMotion(listener: () => void) {
  const query = matchMedia(motionQuery)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}
type Finger = {
  id: number
  x: number
  y: number
  previous: number
  offset: number
  moved: boolean
  original: number
}
export function useDayMotion(events: Slot[], initial: number, sound: ReturnType<typeof useDialSound>) {
  const angles = events.map((e) => minute(e.time) / 4)
  const [index, setIndex] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [angle, turn] = useState(angles[initial] ?? 0)
  const cursor = useRef(angle),
    focus = useRef(initial),
    frame = useRef(0)
  // The painted position may still be between stops when the second arrow
  // is pressed. Keep the requested stop until the current motion settles.
  const destination = useRef<{ index: number; angle: number } | null>(null)
  const neighbour = (step: 1 | -1) =>
    ((destination.current?.index ?? focus.current) + step + events.length) % events.length
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const paint = (a: number) => {
    cursor.current = a
    turn(a)
    const next = nearest(angles, a)
    if (focus.current !== next) {
      sound.tick(Math.sign(delta(angles[next], angles[focus.current])))
      focus.current = next
      setIndex(next)
    }
  }
  const grab = () => {
    cancelAnimationFrame(frame.current)
    destination.current = null
    sound.unlock()
    setBusy(true)
    return cursor.current
  }
  const select = (i: number, instant = false, direction?: 1 | -1) => {
    if (!events[i]) return
    const pending = destination.current
    const start = grab(),
      end = angles[i]
    let distance = delta(end, start)
    if (direction) {
      // Accumulate relative steps on the unwrapped dial. A reversal can
      // return directly to the origin instead of taking a whole new lap.
      const base = pending?.angle ?? start
      distance = base - start + direction * wrap(direction * (end - base))
      if (Math.abs(distance) > 360) distance %= 360
    }
    const finish = () => {
      destination.current = null
      paint(end)
      setBusy(false)
    }
    if (instant || Math.abs(distance) < 0.05 || reduced() || document.hidden) {
      finish()
      return
    }
    destination.current = { index: i, angle: start + distance }
    const at = performance.now(),
      duration = Math.min(660, 190 + Math.abs(distance) * 2.6)
    function step(t: number) {
      const p = Math.min(1, Math.max(0, (t - at) / duration))
      if (p === 1 || document.hidden || reduced()) {
        finish()
        return
      }
      paint(start + distance * p * p * (3 - 2 * p))
      frame.current = requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
  }
  return { sound, index, neighbour, angle, busy, select, grab, paint, angles }
}

const phases = [
  [420, 'Рассвет'],
  [750, 'День'],
  [1050, 'Закат'],
  [1320, 'Ночь'],
] as const
export function usePreview() {
  const [view, setView] = useState<number | null>(null)
  const [playing, play] = useState(false)
  const manual = useSyncExternalStore(subscribeMotion, reduced)
  const origin = useRef<'center' | 'watch' | null>(null)
  const open = view !== null
  const start = () => {
    origin.current = document.activeElement?.matches('.day-center') ? 'center' : 'watch'
    setView(330)
    play(!reduced())
  }
  function stop() {
    play(false)
    setView(null)
  }
  function cancel() {
    origin.current = null
    stop()
  }
  function seek(t: number) {
    play(false)
    setView(t)
  }
  function toggle() {
    if (reduced()) seek((phases.find(([minute]) => minute > (view ?? 0)) ?? phases[0])[0])
    else play((v) => !v)
  }
  useLayoutEffect(() => {
    if (open) {
      document.querySelector<HTMLButtonElement>('.day-preview [data-play]')?.focus({ preventScroll: true })
    } else if (origin.current) {
      const target = origin.current === 'center' ? document.querySelector<HTMLButtonElement>('.day-center') : null
      origin.current = null
      if (!document.querySelector('dialog[open]')) {
        const trigger = target ?? document.querySelector<HTMLButtonElement>('.orbit-home [data-watch]')
        trigger?.focus({ preventScroll: true })
      }
    }
  }, [open])
  useLayoutEffect(() => {
    if (manual) play(false)
  }, [manual])
  useLayoutEffect(() => {
    if (!playing) return
    const at = performance.now(),
      from = view ?? 330
    let frame = 0,
      last = -100
    // A hidden tab can stop receiving animation frames before the next
    // callback. Pause only the landscape, leaving the sensor clock alone.
    function pause() {
      cancelAnimationFrame(frame)
      play(false)
    }
    function onVisibility() {
      if (document.hidden) pause()
    }
    function next(now: number) {
      if (document.hidden || reduced()) {
        pause()
        return
      }
      if (now - last > 32) {
        const dt = Math.max(0, now - at)
        setView((from + Math.min(24000, dt) * 0.06) % 1440)
        if (dt >= 24000) {
          play(false)
          return
        }
        last = now
      }
      frame = requestAnimationFrame(next)
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', pause)
    if (document.hidden) pause()
    else frame = requestAnimationFrame(next)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', pause)
    }
  }, [playing])
  useEffect(() => {
    if (!open) return
    const unregister = registerBackLayer(stop)
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || e.defaultPrevented || document.querySelector('dialog[open]')) return
      e.preventDefault()
      stop()
    }
    window.addEventListener('keydown', escape)
    return () => {
      unregister()
      window.removeEventListener('keydown', escape)
    }
  }, [open])
  return { view, playing, manual, start, stop, cancel, seek, toggle }
}
type Preview = ReturnType<typeof usePreview>
export function PreviewControls({ preview, now }: { preview: Preview; now: string }) {
  const { view, playing, manual, seek, stop, toggle } = preview
  const selectedTime = displayTime(view ?? 0)
  return (
    <section className="day-preview" aria-label="Просмотр суток">
      <div>
        <button onClick={toggle} data-play aria-label={manual ? 'Дальше · следующий период дня' : undefined}>
          {manual ? 'Дальше' : playing ? 'Пауза' : 'Продолжить'}
        </button>
        <button onClick={stop} data-live>
          К текущему времени · {now}
        </button>
      </div>
      <div className="day-preview-seek">
        <input
          aria-label="Время на пейзаже"
          type="range"
          min="0"
          max="1439"
          value={Math.floor(view ?? 0)}
          aria-valuetext={selectedTime}
          onChange={(e) => seek(+e.target.value)}
        />
        <time data-preview-value="" aria-hidden="true">
          {selectedTime}
        </time>
      </div>
      <div>
        {phases.map(([value, label]) => (
          <button key={label} data-preview-time={value} onClick={() => seek(value)}>
            {label}
          </button>
        ))}
      </div>
      <p>{manual && '«Дальше» переключает время суток без анимации. '}Время записей останется прежним.</p>
    </section>
  )
}

// Разметка циферблата постоянна, не пересоздаём её для каждого кадра.
const ticks = Array.from({ length: 96 }, (_, k) => {
  const a = k * 3.75,
    p = point(a, 130),
    q = point(a, k % 4 === 0 ? 145 : 137)
  return (
    <line
      key={k}
      x1={p.x}
      x2={q.x}
      y1={p.y}
      y2={q.y}
      stroke="#fff"
      strokeWidth={k % 4 ? 1 : 1.75}
      strokeOpacity={k % 4 ? 0.42 : 0.9}
    />
  )
})

type Props = ReturnType<typeof useDayMotion> & {
  opening?: Opening | null
  sensor: OrbitSensor | null
  timestamp: number
  saving: boolean
  events: Slot[]
  total: number
  done: number
  empty: string
  now: string
  dayDone: boolean
  preview: Preview
  open: (ids: number[]) => void
  pick: (choice: Choice) => void
  quick: QuickDoses
  restore: (i: number, instant?: boolean) => void
}
export function DayRing({
  opening = null,
  timestamp,
  saving,
  sound,
  events,
  index,
  angle,
  busy,
  select,
  grab,
  paint,
  angles,
  now,
  dayDone,
  done,
  total,
  empty,
  preview,
  open,
  pick,
  restore,
  quick,
  sensor,
}: Props) {
  const dial = useRef<HTMLDivElement>(null)
  const finger = useRef<Finger | null>(null)
  const [fan, spread] = useState<FanOrigin | null>(null)
  const [size, resize] = useState(264)
  useLayoutEffect(() => {
    const ring = dial.current!
    const update = () => resize(ring.getBoundingClientRect().width)
    const ro = new ResizeObserver(update)
    update()
    ro.observe(ring)
    return () => ro.disconnect()
  }, [])
  // Layout, hit targets and accessibility use a single geometry snapshot.
  // Never combine coordinates from the previous layout with a new width.
  const nodes = pack(angles, Math.max(200, size))
  const positions = nodes.map((node) => point(node.angle, markerRadius))
  const [input, setInput] = useState<Input>(() => (matchMedia('(pointer:coarse)').matches ? 'touch' : 'keyboard'))
  const lastPointer = useRef<Input>(input)
  const adjacent = neighbours(positions, size, input)
  const linksFor = (position: number, kind: Input) => {
    const matches = kind === input ? adjacent : neighbours(positions, size, kind)
    return nodes[position].ids.concat(matches[position].flatMap((j) => nodes[j].ids))
  }
  const viewing = preview.view !== null
  const intro = useOpeningMinute(opening, viewing || preview.manual || saving || !!fan || busy)
  const minutes = preview.view ?? intro ?? minute(now)
  const sky = daySky(minutes / 60)
  const marker = point(minutes / 4, 115)
  const pin = point(angle, 126)
  const progress = dayDone ? 'День завершён' : total ? 'Готово ' + done + ' из ' + total : empty
  const style = {
    ...sky.style,
    '--marker-diameter': markerDiameter + 'px',
    '--scene-night': sky.night,
    '--glow': sky.glow,
  } as CSSProperties
  const direction = (e: PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - b.left - b.width / 2,
      y = e.clientY - b.top - b.height / 2
    return { a: angleAt(x, y), r: Math.hypot(x, y) / b.width }
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || viewing || saving) return
    lastPointer.current = pointerKind(e.pointerType)
    setInput(lastPointer.current)
    finger.current = null
    const { a, r } = direction(e)
    const pressed = (e.target as Element).closest<HTMLElement>('[data-orbit-event]')
    if ((e.target as Element).closest('.day-center')) return
    if (events.length < 2 || r < 0.29 || r > 0.51) return
    const original = index
    grab()
    const offset = pressed ? delta(angles[+pressed.dataset.orbitEvent!], a) : 0
    finger.current = { id: e.pointerId, x: e.clientX, y: e.clientY, previous: a, original, offset, moved: false }
    ;(pressed ?? (e.target as Element)).setPointerCapture(e.pointerId)
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const g = finger.current
    if (!g || g.id !== e.pointerId) return
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6) return
    const { a, r } = direction(e)
    if (r < 0.18) return
    g.moved = true
    g.previous = a
    paint(a + g.offset)
  }
  function finish(e: PointerEvent<HTMLDivElement>, cancel = false) {
    const g = finger.current
    if (!g || g.id !== e.pointerId) return
    g.id = -1
    if (cancel) {
      restore(g.original)
      return
    }
    if (!g.moved && (e.target as Element).closest('[data-orbit-event]')) {
      restore(g.original, true)
      return
    }
    select(nearest(angles, g.previous + g.offset))
  }
  function keys(e: React.KeyboardEvent, i: number) {
    setInput('keyboard')
    const n = events.length
    const target = (
      {
        ArrowRight: (i + 1) % n,
        ArrowDown: (i + 1) % n,
        ArrowLeft: (i + n - 1) % n,
        ArrowUp: (i + n - 1) % n,
        Home: 0,
        End: n - 1,
      } as Record<string, number>
    )[e.key]
    if (target === undefined) return
    e.preventDefault()
    select(target)
    dial.current
      ?.querySelector<HTMLButtonElement>('[data-indices~="' + target + '"]')
      ?.focus({ preventScroll: true })
  }
  return (
    <div className="scene day-scene" data-day-intro={intro === null ? undefined : Math.floor(intro)} data-slots={events.length} data-viewing={viewing}>
      <div className="sky" data-phase={sky.phase} style={style}>
        <Landscape sky={sky} panorama />
        <div
          ref={dial}
          className="day-dial"
          data-monitor={!!sensor && !viewing}
          role="group"
          aria-label="План на 24 часа. Полдень вверху, полночь внизу"
          data-position={index}
          aria-busy={busy || saving}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={(e) => finish(e)}
          onPointerCancel={(e) => finish(e, true)}
          onLostPointerCapture={(e) => finish(e, true)}
        >
          <div className="day-grip" />
          <svg className="day-face" viewBox="0 0 360 360" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="day-ink" x1="0" y1="0" x2=".24" y2="1">
                <stop stopColor="var(--high)" />
                <stop offset=".52" stopColor="#111834" />
                <stop offset="1" stopColor={sky.hills} />
              </linearGradient>
              <linearGradient id="day-elapsed" x2=".18" y2="1">
                <stop stopColor="#ffdcab" />
                <stop offset="1" stopColor="#ff946f" />
              </linearGradient>
              <radialGradient id="day-beacon">
                <stop stopColor="#fff4cc" />
                <stop offset=".44" stopColor={sky.glow} stopOpacity=".84" />
                <stop offset="1" stopColor={sky.glow} stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle
              cx="180"
              cy="180"
              r="151"
              fill="#192241"
              fillOpacity=".53"
              stroke="#fff9ee"
              strokeOpacity=".24"
            />
            <circle cx="180" cy="180" r="139" stroke="#131d39" strokeOpacity=".64" strokeWidth="21" />
            <circle cx="180" cy="180" r="119" fill="url(#day-ink)" className="day-disc" />
            <circle cx="180" cy="180" r="110" stroke={sky.ice} strokeOpacity=".25" />
            <circle cx="180" cy="180" r="115" stroke="#839cc1" strokeOpacity=".6" strokeWidth="3" />
            <circle
              cx="180"
              cy="180"
              r="115"
              pathLength="1440"
              className="day-elapsed"
              stroke="url(#day-elapsed)"
              strokeWidth="4"
              transform={'rotate(' + midnightBearing + ' 180 180)'}
              strokeDasharray={minutes + ' 1440'}
              strokeLinecap="round"
            />
            {ticks}
            {nodes.map((node, position) =>
              node.ids.map((i) => {
                const anchor = point(angles[i], 126),
                  p = positions[position]
                return (
                  <g key={i} data-pin={events[i].time} data-angle={angles[i]}>
                    <path
                      d={'M' + anchor.x + ' ' + anchor.y + 'L' + p.x + ' ' + p.y}
                      stroke="#111931"
                      strokeWidth="4"
                    />
                    <path
                      d={'M' + anchor.x + ' ' + anchor.y + 'L' + p.x + ' ' + p.y}
                      stroke="#fff1d2"
                      strokeWidth="1.7"
                    />
                    <circle cx={anchor.x} cy={anchor.y} r="3.3" fill="#fff1d2" />
                  </g>
                )
              })
            )}
            {events.length > 0 && (
              <circle
                data-selection=""
                cx={pin.x}
                cy={pin.y}
                r="5"
                fill="#ffb693"
                stroke="#4d2335"
                strokeWidth="1.5"
              />
            )}
            <g data-clock-minute={Math.floor(minutes)} transform={'translate(' + marker.x + ' ' + marker.y + ')'}>
              {intro !== null && <circle r="31" fill="url(#day-beacon)" />}
              <circle r="20" fill="url(#day-beacon)" />
              <circle r="7" fill="#fff6c1" stroke="#713e44" strokeWidth="1.2" />
              <circle r="6.8" cx="3.2" cy="-2" fill="#28345f" opacity={sky.night} />
            </g>
            {[0, 6, 12, 18].map((h) => {
              const p = point(h * 15, sensor && !viewing ? 102 : 94)
              return (
                <text
                  key={h}
                  x={p.x}
                  y={p.y + 5.5}
                  fill="#dfebff"
                  stroke="var(--paper)"
                  strokeWidth="2"
                  paintOrder="stroke"
                  textAnchor="middle"
                  fontSize="16"
                  fontWeight="540"
                >
                  {String(h).padStart(2, '0')}
                </text>
              )
            })}
          </svg>
          {sensor && !viewing ? (
            <SensorFace now={timestamp} sensor={sensor} progress={progress} />
          ) : (
            <button
              className="day-center"
              aria-label={(viewing ? 'Вернуть текущее время' : 'Показать ход дня') + ', сейчас ' + now}
              onClick={() => (viewing ? preview.stop() : preview.start())}
              data-preview={viewing}
            >
              <span>{viewing ? 'Просмотр' : intro !== null ? 'Ход дня' : 'Сейчас'}</span>
              <strong>{displayTime(minutes)}</strong>
              <span className="orbit-dial-index">{intro !== null ? 'Сейчас ' + now : progress}</span>
            </button>
          )}
          {nodes.map((node, position) => {
            const chosen = node.ids.includes(index)
            const ids = node.ids
            const i = chosen ? index : ids[0]
            const slot = events[i],
              p = positions[position]
            const list = ids.length > 1
            const expandable = list || slot.count > 1 || adjacent[position].length > 0
            const tasks = ids.flatMap((id) => events[id].items)
            const n = tasks.filter((t) => t.done).length
            const label = ids.map((id) => slotLabel(events[id])).join('. ')
            return (
              <button
                key={ids.join('-')}
                className="day-node"
                disabled={viewing || saving}
                aria-pressed={chosen}
                data-orbit-event={i}
                data-indices={ids.join(' ')}
                data-multi={list}
                data-finished={n === tasks.length}
                aria-haspopup={expandable ? 'dialog' : undefined}
                aria-expanded={expandable ? fan?.trigger.dataset.indices === ids.join(' ') : undefined}
                aria-label={
                  label + '. Готово ' + n + ' из ' + tasks.length + (expandable ? '. Развернуть дела' : '')
                }
                style={
                  {
                    left: p.x / 3.6 + '%',
                    top: p.y / 3.6 + '%',
                    '--partial': (360 * n) / tasks.length + 'deg',
                  } as CSSProperties
                }
                onPointerEnter={(e) => setInput(pointerKind(e.pointerType))}
                onKeyDown={(e) => keys(e, i)}
                onClick={(e) => {
                  if (e.detail && finger.current?.moved) return
                  // A keyboard click has detail zero. For real gestures prefer
                  // pointerdown, since some browsers dispatch a mouse-like click
                  // at the end of a pen or touch gesture.
                  const kind = e.detail === 0 ? 'keyboard' : lastPointer.current
                  const links = linksFor(position, kind)
                  if (links.length === 1 && slot.count === 1) {
                    select(i)
                    return
                  }
                  // Короткое название на маркере не различит совпавшие дозы.
                  // Откроем полные назначения до того, как станет доступна отметка.
                  if (links.some((id) => events[id].items.some((task) => task.similar))) {
                    open(links)
                    return
                  }
                  const trigger = e.currentTarget
                  const layout = fanLayout(
                    dial.current!.getBoundingClientRect(),
                    trigger.getBoundingClientRect(),
                    window.innerWidth,
                    window.innerHeight,
                    choices(events, links).length
                  )
                  if (!layout) {
                    open(links)
                    return
                  }
                  sound.unlock()
                  sound.tick(1)
                  spread({ ids: links, layout, trigger })
                }}
              >
                <span>
                  {list ? (
                    <>
                      <Mark name="clock" size={18} />
                      <b>{ids.length}</b>
                    </>
                  ) : slot.count > 1 ? (
                    <b>{slot.count}</b>
                  ) : (
                    <Mark name={icons[slot.kind]} size={23} />
                  )}
                </span>
                {n === tasks.length && <i aria-hidden="true">✓</i>}
              </button>
            )
          })}
        </div>
        {fan && !viewing && (
          <EventFan
            {...fan}
            events={events}
            quick={quick}
            onFinish={(result) => {
              spread(null)
              if (result === 'list') open(fan.ids)
              else if (result) pick(result)
            }}
          />
        )}
        {!viewing && (
          <button className="day-watch" data-watch disabled={saving} onClick={preview.start}>
            <svg width="11" height="13" viewBox="0 0 12 14" fill="currentColor" aria-hidden="true">
              <path d="M1 1L11 7 1 13Z" />
            </svg>
            Ход дня
          </button>
        )}
      </div>
    </div>
  )
}
