import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { MealTimer, Measurement } from '../types'
import { addDays, startOfDay } from '../logic/days'
import { doseChangeOn, partWindowOpen } from '../logic/medicines'
import { plural } from '../logic/plural'
import { quantity } from './course-description'
import { today, value, clock, type Dose, type Work, type Group, type OrbitSchedule } from './model'
import { taskLabel } from './fan'
import { useDraftState } from '../ui/useDraftState'
import type { Opening } from './opening'
import { DayRing, PreviewControls, useDayMotion, usePreview, type OrbitSensor } from './DayRing'
import { DayHistory, DayLog, keepUnit, readingEntry } from './DayHistory'
import { Mark, type Symbol as Glyph } from './Mark'
import { useDialSound } from './clicks'

function desktopMode() {
  return window.matchMedia('(min-width: 940px)').matches
}
function subscribeDesktop(notify: () => void) {
  const query = window.matchMedia('(min-width: 940px)')
  query.addEventListener('change', notify)
  return () => query.removeEventListener('change', notify)
}

type Route = 'bp' | 'glucose' | 'intake' | 'cabinet' | 'report' | 'labs' | 'notifications' | 'settings'
type Shortcut = 'bp' | 'glucose' | 'scheduled'
export interface OrbitHomeProps extends OrbitSchedule {
  opening?: Opening | null
  name: string
  sensor?: OrbitSensor | null
  sensorSummary?: ReactNode
  onMeasure: (shortcut: Shortcut, timer: boolean) => void
  onMark: (id: string, planned: number, undo: boolean) => Promise<void>
  onMealTimer: (id: string, kind: MealTimer['kind'], planned: number) => Promise<void>
  onLinkGlucose: (timerId: string, readingId?: string) => Promise<void>
  onCancelMeal: (id: string) => void
  onOpen: (route: Route) => void
  onOpenIntakeDay?: (day: number) => void
  onEditMeasurement?: (reading: Measurement) => void
  onAddCourse: () => void
}

type Panel = 'times' | 'plan' | 'summary' | 'add' | 'group' | 'early'
const date = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' })
const marks = { bp: 'pulse', glucose: 'drop', pill: 'pill' } as const

function Popup({
  title,
  close,
  busy,
  children,
}: {
  title: string
  close: () => void
  busy: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    const modal = ref.current!
    // An entry opens a named row. Enter must never go straight to undo.
    const target = modal.querySelector<HTMLElement>('[data-journal-target=true]')
    modal.scrollTop = 0
    modal.querySelector('.sheet__body')?.scrollTo(0, 0)
    const entry = target ?? modal.querySelector('h2')
    entry?.focus({ preventScroll: true })
  }, [title])
  return (
    <dialog
      ref={ref}
      className="sheet oh-sheet"
      data-busy={busy}
      aria-labelledby="oh-heading"
      onClose={(ev) => {
        if (!ev.currentTarget.open) close()
      }}
      onCancel={(ev) => {
        if (busy) ev.preventDefault()
      }}
      onClick={(ev) => {
        if (!busy && ev.target === ev.currentTarget) close()
      }}
    >
      <div className="sheet__body">
        <div className="oh-top">
          <h2 tabIndex={-1} id="oh-heading">
            {title}
          </h2>
          <button type="button" aria-label="Закрыть" disabled={busy} onClick={close}>
            <Mark name="close" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

export function OrbitHome(props: OrbitHomeProps) {
  const sound = useDialSound()
  const data = today(props)
  const key = JSON.stringify([
    props.person,
    data.day,
    data.groups.map((g) => [
      g.time,
      g.items.map((t) => (t.kind === 'pill' ? [t.id, t.course.boxId, t.title, t.doseLabel, t.detail] : t.id)),
    ]),
  ])
  return <DayView key={key} {...props} data={data} sound={sound} />
}

function DayView(
  p: OrbitHomeProps & {
    data: ReturnType<typeof today>
    sound: ReturnType<typeof useDialSound>
  }
) {
  const { name, now, sections, onOpen, data } = p
  const { groups, records, timers, automatic, done, total } = data
  const desktop = useSyncExternalStore(subscribeDesktop, desktopMode)
  const sensor =
    sections.glucose &&
    p.sensor?.person === p.person &&
    p.sensor.measuredAt > 0 &&
    p.sensor.measuredAt <= now &&
    Number.isFinite(p.sensor.mmol) &&
    p.sensor.mmol > 0
      ? p.sensor
      : null
  const sound = p.sound
  const next = groups.find((g) => !g.done)
  const [returnTo, remember] = useDraftState<{ time: string; id?: string } | null>(
    'orbit:measure:' + p.person + ':' + data.day,
    null
  )
  const first = groups.find((g) => g.time === returnTo?.time) ?? next ?? groups.at(-1)
  const initial = Math.max(0, groups.indexOf(first!))
  const motion = useDayMotion(groups, initial, sound)
  const preview = usePreview()
  const [times, setTimes] = useState<number[]>([])
  const current: Group | undefined = groups[motion.index]
  const pastSlot = current && groups.some((g) => g.time > current.time && g.time <= clock.format(now))
  const behind = pastSlot && !current.done && !current.items.some((t) => t.done)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [journalId, setJournalId] = useState<string | null>(null)
  const groupAction = useRef<HTMLButtonElement>(null)
  const restoreGroup = useRef(false)
  useLayoutEffect(() => {
    if (panel !== null || !restoreGroup.current) return
    restoreGroup.current = false
    const action = groupAction.current
    if (!action || document.querySelector('dialog[open]')) return
    action.focus({ preventScroll: true })
    const rect = action.getBoundingClientRect()
    const top = document.querySelector('.orb-bar')?.getBoundingClientRect().bottom ?? 0
    const bottom = desktop
      ? innerHeight
      : document.querySelector('.orb-nav')?.getBoundingClientRect().top ?? innerHeight
    const dy = rect.top < top + 5 ? rect.top - top - 5 : Math.max(0, rect.bottom - bottom + 5)
    if (dy) window.scrollBy({ top: Math.round(dy), behavior: 'instant' })
  }, [panel, desktop])
  function show(next: Panel | null, fromEntry: string | null = null) {
    restoreGroup.current = next === null && panel === 'group' && journalId !== null
    setJournalId(next === 'group' ? fromEntry : null)
    setPanel(next)
  }
  // DayView resets on owner, day or appointment identity changes. Keep
  // the chosen item first only in this modal, including after an undo.
  const sourceTask = current?.items.find((t) => t.kind === 'pill' && t.id === journalId)
  const groupItems = sourceTask ? [sourceTask, ...current!.items.filter((t) => t !== sourceTask)] : current?.items
  const [confirmId, confirm] = useState('')
  const [history, browse] = useState(false)
  const [initialDay, setInitialDay] = useState(data.day)
  const [undoNotice, setUndoNotice] = useState<{ id: string; text: string } | null>(null)
  const [pendingDose, setPendingDose] = useState<string | null>(null)
  const saving = pendingDose !== null
  function savingLabel(task: Work) {
    return pendingDose === task.id ? 'Сохраняю…' : null
  }
  const [error, setError] = useState<{ id: string; message: string } | null>(null)
  const lock = useRef(false)
  const [resting, setResting] = useState<ReadonlySet<string>>(new Set())
  function protectedAction(task: Work) {
    return resting.has(task.id)
  }
  const releases = useRef(new Set<number>())
  useEffect(() => {
    const timers = releases.current
    return () => {
      for (const t of timers) window.clearTimeout(t)
    }
  }, [])
  // A second touch must not immediately undo a successful mark. Leave
  // every other dose available and keep the newly marked row in place.
  function protect(id: string) {
    setResting((ids) => new Set(ids).add(id))
    const timer = window.setTimeout(() => {
      releases.current.delete(timer)
      setResting((ids) => {
        const next = new Set(ids)
        next.delete(id)
        return next
      })
    }, 500)
    releases.current.add(timer)
  }
  const active = useRef<HTMLButtonElement>(null)
  const [pickedId, setPickedId] = useState<string | null>(returnTo?.id ?? null)
  const picked = current?.items.find((t) => t.id === pickedId)
  const scheduled = picked ?? current?.items[0]
  const group = current && current.count > 1 && !picked
  const finished = picked?.done ?? current?.done
  const early = current?.items.find(
    (task): task is Dose => task.id === confirmId && task.kind === 'pill' && !task.done
  )
  const allDone = total > 0 && done === total
  // Opening a finished day should first offer its history. A fresh mark keeps
  // its undo in the same place, even if it just finished the last item.
  const [recap, setRecap] = useState(allDone)
  const summary = recap && allDone
  const canAdd = sections.intake && sections.cabinet
  const manual = sections.bp || sections.glucose
  const frozen = saving || motion.busy

  useEffect(() => {
    if (returnTo) remember(null)
  }, [remember, returnTo])
  useLayoutEffect(() => {
    if (motion.busy || history || !active.current) return
    const list = active.current.closest('ol')!
    const top = active.current.offsetTop
    const end = top + active.current.offsetHeight
    if (top < list.scrollTop) list.scrollTop = top
    else if (end > list.scrollTop + list.clientHeight) list.scrollTop = end - list.clientHeight
  }, [current?.time, motion.busy, history, panel, desktop])

  function choose(index: number, immediate = false, direction?: 1 | -1) {
    if (lock.current) return
    preview.cancel()
    setPickedId(null)
    setRecap(false)
    motion.select(index, immediate, direction)
  }
  function step(direction: 1 | -1) {
    choose(motion.neighbour(direction), false, direction)
  }
  function navigate(g: Group, immediate = false) {
    if (lock.current) return
    choose(groups.indexOf(g), immediate)
    browse(false)
    show(null)
  }
  function pick({ time, id }: { time: string; id: string }) {
    const slot = groups.find((g) => g.time === time && g.items.some((t) => t.id === id))
    if (!slot || lock.current) return
    navigate(slot, true)
    setPickedId(id)
  }
  function openSlots(ids: number[]) {
    if (lock.current) return
    if (ids.length > 1) {
      setTimes(ids)
      show('times')
      return
    }
    const slot = groups[ids[0]]
    if (slot !== current || !picked) navigate(slot, true)
    if (slot.count > 1) show('group')
  }
  async function linkTimer(taskId: string, readingId?: string) {
    if (lock.current) return
    lock.current = true
    setPendingDose(taskId)
    setError(null)
    try {
      await p.onLinkGlucose(taskId.slice('timer-'.length), readingId)
    } catch {
      setError({ id: taskId, message: 'Не удалось сохранить связь. Проверьте профиль и повторите.' })
    } finally {
      lock.current = false
      setPendingDose(null)
    }
  }

  function linkControl(task: Work) {
    if (task.kind !== 'glucose') return null
    const candidate = task.candidate
    return task.linked ? (
      <button className="oh-link" data-unlink disabled={saving} onClick={() => void linkTimer(task.id)}>
        Убрать связь с таймером
      </button>
    ) : candidate ? (
      <div className="day-link">
        <p>
          В дневнике есть замер в {clock.format(candidate.ts)} · {value(candidate)}. Можно связать его с таймером.
          Время замера сохранится.
        </p>
        <button className="oh-link" data-link disabled={saving} onClick={() => void linkTimer(task.id, candidate.id)}>
          Связать с таймером на {task.time}
        </button>
      </div>
    ) : null
  }
  function measure(shortcut: Shortcut, timer = false, taskId?: string) {
    remember(current ? { time: current.time, id: taskId ?? (panel === 'group' ? undefined : picked?.id) } : null)
    p.onMeasure(shortcut, timer)
  }
  function action(task: Work) {
    if (task.kind !== 'pill') return task.done ? 'Открыть дневник' : 'Записать замер'
    if (task.done) return 'Отменить отметку'
    if (!partWindowOpen(now, task.time, now)) return 'Отметить заранее'
    return task.course.autoDeduct && task.course.meal === 'before' ? 'Принял · запустить таймер' : 'Принял'
  }
  async function write(task: Dose, timer?: MealTimer['kind']) {
    if (lock.current || saving || (!timer && protectedAction(task))) return
    // The Today's screen can briefly survive a midnight tick. Keep the
    // explicit historical edit path in the calendar available separately.
    if (startOfDay(Date.now()) !== data.day) {
      setError({ id: task.id, message: 'Наступил новый день. Проверьте дату приёма в календаре.' })
      window.dispatchEvent(new Event('focus'))
      return
    }
    lock.current = true
    setUndoNotice(null)
    setPendingDose(task.id)
    try {
      if (timer) await p.onMealTimer(task.course.regimenId, timer, task.planned)
      else {
        await p.onMark(task.course.regimenId, task.takenAt ?? task.planned, task.done)
        protect(task.id)
        if (task.done && !task.course.autoDeduct && task.course.left != null) {
          setUndoNotice({
            id: task.id,
            text: taskLabel(task) + ' · ' + task.time + '. Отметка снята. Количество в аптечке не изменилось.',
          })
        }
      }
      setError((previous) => (previous?.id === task.id ? null : previous))
      if (panel === 'early') show(group ? 'group' : null)
    } catch {
      const prefix = taskLabel(task) + ' · ' + task.time + '. '
      setError({ id: task.id, message: prefix + 'Проверьте, сохранилось ли изменение.' })
    } finally {
      lock.current = false
      setPendingDose(null)
    }
  }
  function act(task: Work) {
    if (frozen || protectedAction(task)) return
    if (task.kind !== 'pill') {
      if (task.done) onOpen(task.kind)
      // The form starts at the current clock time. A future timer must not
      // silently classify an unrelated reading entered now.
      else
        measure(
          task.kind === 'bp' ? 'scheduled' : 'glucose',
          task.kind === 'glucose' && task.time === clock.format(now),
          task.id
        )
    } else if (!task.done && !partWindowOpen(now, task.time, now)) {
      if (panel === 'group') setPickedId(null)
      confirm(task.id)
      show('early')
    } else void write(task)
  }
  function timerButton(task: Work) {
    if (task.kind !== 'pill' || !task.course.mealMinutes) return null
    const kind =
      task.course.meal === 'before' && task.done
        ? 'eat'
        : task.course.meal === 'after' && !task.done
        ? 'dose'
        : null
    if (!kind) return null
    const active = timers.find(
      (t) =>
        t.regimenId === task.course.regimenId && t.kind === kind && t.plannedAt === task.planned && t.dueAt > now
    )
    if (active)
      return (
        <p className="oh-timer">
          {active.kind === 'eat' ? 'Таймер еды' : 'Таймер приёма'} · {clock.format(active.dueAt)}
        </p>
      )
    return (
      <button className="oh-link" aria-disabled={frozen} onClick={() => !frozen && void write(task, kind)}>
        <Mark name="clock" size={19} />
        {kind === 'eat' ? 'Напомнить об еде' : 'Закончил есть'} · {task.course.mealMinutes} мин
      </button>
    )
  }
  function attributes(task?: Work) {
    if (!task) return {}
    if (task.kind !== 'pill') return { 'data-entry-shortcut': task.kind === 'bp' ? 'scheduled' : 'glucose' }
    return {
      'data-regimen': task.course.regimenId,
      'data-planned': task.planned,
      'data-dose-action': task.done ? 'undo' : partWindowOpen(now, task.time, now) ? 'mark' : 'early',
    }
  }
  function description(g: Group) {
    return g.count === 1 ? g.items[0].detail : g.items.map(taskLabel).join(' · ')
  }

  const choices: { title: string; icon: Glyph; go: () => void; shortcut?: Shortcut }[] = []
  if (sections.bp)
    choices.push({ title: 'Записать давление', icon: 'pulse', shortcut: 'bp', go: () => measure('bp') })
  if (sections.glucose)
    choices.push({ title: 'Записать сахар', icon: 'drop', shortcut: 'glucose', go: () => measure('glucose') })
  if (sections.intake) choices.push({ title: 'Приёмы за день', icon: 'pill', go: () => onOpen('intake') })
  if (canAdd) choices.push({ title: 'Добавить курс', icon: 'add', go: p.onAddCourse })
  choices.push({ title: 'Анализы', icon: 'tube', go: () => onOpen('labs') })

  const empty = automatic.length ? 'Автосписание' : records.length ? 'Без расписания' : 'Свободный день'
  const idle =
    automatic.length && sections.cabinet
      ? { title: 'Запас по курсу', label: 'Открыть аптечку', go: () => onOpen('cabinet') }
      : manual
      ? { title: 'Запись без плана', label: 'Добавить запись', go: () => show('add') }
      : canAdd
      ? { title: 'Приём лекарств', label: 'Добавить курс', go: p.onAddCourse }
      : sections.cabinet
      ? { title: 'Домашняя аптечка', label: 'Открыть аптечку', go: () => onOpen('cabinet') }
      : sections.intake
      ? { title: 'Приёмы сегодня', label: 'Открыть календарь', go: () => onOpen('intake') }
      : { title: 'Мой дневник', label: 'Выбрать разделы', go: () => onOpen('settings') }
  const idleHint = automatic.length
    ? 'Расход запаса не подтверждает приём.'
    : records.length
    ? 'Последняя запись в ' + clock.format(records[0].ts)
    : 'На сегодня нет запланированных дел.'
  const heading = picked ? taskLabel(picked) : current?.title ?? idle.title
  const groupStatus =
    current && current.count > 1
      ? 'Отмечено ' + current.items.filter((t) => t.done).length + ' из ' + current.count
      : ''
  const title = summary ? 'Итоги дня' : scheduled ? (group ? 'Открыть дела' : action(scheduled)) : idle.label
  const primaryLabel =
    !summary && !group && scheduled?.kind === 'pill'
      ? [
          savingLabel(scheduled) ?? title,
          scheduled.title,
          scheduled.doseLabel ??
            [scheduled.course.dose, quantity(scheduled.course, data.day)].filter(Boolean).join(' · '),
          scheduled.time,
          name,
        ].join(' · ')
      : undefined
  const mainIcon: Glyph =
    summary || group
      ? 'list'
      : !scheduled
      ? idle.label === 'Открыть аптечку'
        ? 'case'
        : 'add'
      : scheduled.kind === 'pill'
      ? scheduled.done
        ? 'undo'
        : 'check'
      : marks[scheduled.kind]
  // Keep the failed action in place. Inserting a notice above the list can
  // put the adjacent prescription under the pointer between two taps.
  const notice = (scope: string) =>
    error && (
      <p role="alert" id={'oh-error-' + scope}>
        {error.message}
      </p>
    )
  function quickRows(items: { time: string; id: string }[], blocked: boolean, fan = false) {
    // Resolve only the requested slots from this owner and day, in their
    // stable display order. No automatic deductions or early confirmations.
    const doses = items
      .map(({ time, id }) => groups.find((g) => g.time === time)?.items.find((t) => t.id === id))
      .filter(
        (t): t is Dose =>
          t?.kind === 'pill' &&
          !t.similar &&
          !t.course.autoDeduct &&
          !t.course.mealMinutes &&
          !doseChangeOn(t.course, data.day) &&
          (t.done || (t.planned <= now && partWindowOpen(now, t.time, now)))
      )
    if (!doses.length) return null
    return (
      <section className="oh-doses" aria-label={'Приём препаратов · ' + name}>
        {fan && <h3>{name} · Приём препаратов</h3>}
        {doses.map((task) => {
          const off = blocked || frozen || protectedAction(task)
          const failed = !panel && error?.id === task.id
          const scope = fan ? 'fan' : 'quick'
          const savingText = savingLabel(task)
          return (
            <div
              key={task.id}
              className="oh-dose"
              data-long={taskLabel(task).length > 24 || undefined}
              data-done={task.done}
            >
              <div>
                <strong data-reserve={keepUnit(taskLabel(task))}>
                  <span>
                    {task.done && <Mark name="check" size={16} />}
                    {keepUnit(taskLabel(task))}
                  </span>
                </strong>
                {(fan || task.detail) && (
                  <small>{[fan && task.time, keepUnit(task.detail)].filter(Boolean).join(' · ')}</small>
                )}
              </div>
              <button
                type="button"
                data-quick-dose=""
                data-title={task.title}
                data-time={task.time}
                {...attributes(task)}
                aria-disabled={off}
                aria-describedby={failed ? 'oh-error-' + scope : undefined}
                aria-label={
                  (savingText ?? (task.done ? 'Отменить отметку' : 'Принял')) +
                  ' · ' +
                  taskLabel(task) +
                  ' · ' +
                  task.time +
                  ' · ' +
                  name
                }
                onClick={() => {
                  if (!off) act(task)
                }}
              >
                {savingText ?? (
                  <>
                    <Mark name={task.done ? 'undo' : 'check'} size={19} />
                    {task.done ? 'Отменить' : 'Принял'}
                  </>
                )}
              </button>
              {failed && notice(scope)}
            </div>
          )
        })}
        {fan && undoStatus(doses)}
        <span className="oh-dose-live" role="status">
          {doses
            .map(
              (t) =>
                taskLabel(t) + (pendingDose === t.id ? ' · сохраняю' : t.done ? ' · отмечено' : ' · без отметки')
            )
            .join('. ')}
        </span>
      </section>
    )
  }
  function undoStatus(items: Work[]) {
    const changed = undoNotice && items.some((t) => t.id === undoNotice.id && !t.done)
    return (
      changed && (
        <p className="oh-undo-notice" role="status">
          {undoNotice.text}
        </p>
      )
    )
  }
  const quick = group && !summary ? quickRows(current.items, false) : null
  const doses = quick ? current.items.filter((t) => t.kind === 'pill' && !t.course.autoDeduct) : []
  const left = doses.filter((t) => !t.done).length
  const measurements = quick ? current.items.filter((t) => t.kind !== 'pill') : []
  const remaining = measurements.length
    ? measurements.map((t) => (t.done ? '✓ ' : '') + t.title).join(' · ')
    : doses.length < 2
    ? null
    : left === 0
    ? 'Приёмы отмечены'
    : plural(left, 'Остался', 'Осталось', 'Осталось') +
      ' ' +
      left +
      ' ' +
      plural(left, 'приём', 'приёма', 'приёмов')
  // On a short screen the day list must stay within reach beside the action.
  // Reserve the same two columns for mark and undo, including a final dose.
  const dayBeside =
    !desktop &&
    current?.count === 1 &&
    !summary &&
    scheduled?.kind === 'pill' &&
    !scheduled.course.autoDeduct &&
    !scheduled.course.mealMinutes &&
    scheduled.planned <= now
  const pauseAction = !summary && !group && !!scheduled && protectedAction(scheduled)
  const count = (
    <span className="oh-count">
      {done} из {total}
    </span>
  )
  const list = (
    <ol className="oh-list" aria-label="План на день">
      {groups.map((g) => (
        <li key={g.time}>
          <button
            ref={g === current ? active : null}
            onClick={() => navigate(g)}
            aria-current={g === current || undefined}
          >
            <time>{g.time}</time>
            <i data-kind={g.kind}>{g.count > 1 ? g.count : <Mark name={marks[g.kind]} size={20} />}</i>
            <span>
              <b>{g.title}</b>
              <small>{keepUnit(description(g))}</small>
            </span>
            {g.done ? (
              <i className="oh-checked" aria-label="Готово">
                <Mark name="check" size={17} />
              </i>
            ) : (
              <Mark name="right" size={17} />
            )}
          </button>
        </li>
      ))}
    </ol>
  )
  const completed = groups.flatMap((g) => g.items.filter((t): t is Dose => t.kind === 'pill' && t.done))
  const entries = [
    ...records.map(readingEntry),
    ...completed.map((t) => ({
      id: t.id,
      time: t.time,
      ts: t.planned,
      title: taskLabel(t),
      kind: 'pill' as const,
    })),
  ].sort((a, b) => b.ts - a.ts)
  function review(row: { time: string; id: string }) {
    const slot = groups.find((g) => g.time === row.time && g.items.some((t) => t.id === row.id && t.done))
    if (!slot) return onOpen('intake')
    navigate(slot, slot.count > 1)
    if (slot.count > 1) show('group', row.id)
  }
  function openDay(day = data.day) {
    if (lock.current) return
    preview.cancel()
    setInitialDay(day)
    browse(day === data.day && groups.length === 0 && entries.length > 0)
    show('plan')
  }
  const dayButton = (
    <button type="button" className="oh-open-day" data-open-day aria-label="Весь день"
      aria-haspopup="dialog" disabled={saving} onClick={() => openDay()}>
      <Mark name="calendar" size={20} />
      <span>Весь день</span>
      <time>{desktop ? date.format(now) : shortDate.format(now)}</time>
      <Mark name="right" size={18} />
    </button>
  )
  const log = <DayLog entries={entries} onDose={review} onOpen={onOpen} onEdit={p.onEditMeasurement} />
  const agenda = (
    <>
      <div className="oh-tabs">
        <button aria-pressed={!history} onClick={() => browse(false)}>
          Расписание
        </button>
        <button aria-pressed={history} onClick={() => browse(true)}>
          Записи · {entries.length}
        </button>
        {desktop && (
          <button aria-label="Добавить запись" onClick={() => show('add')}>
            <Mark name="add" />
          </button>
        )}
      </div>
      {history ? (
        entries.length ? (
          log
        ) : (
          <p className="oh-empty">Сегодня записей пока нет.</p>
        )
      ) : groups.length ? (
        list
      ) : (
        <p className="oh-empty">{idleHint}</p>
      )}
      {!!automatic.length && (
        <p className="oh-empty">Автосписание запаса · {automatic.join(', ')}. Приём не подтверждён.</p>
      )}
    </>
  )

  // Keep the focused button available to Tab while saving. The handlers
  // enforce aria-disabled. Holding Enter must never activate the new action.
  return (
    <div
      className="orbit-home"
      data-journey="orbit"
      data-desktop={desktop}
      onKeyDownCapture={(e) => {
        if (
          e.repeat &&
          e.key === 'Enter' &&
          (e.target as Element).closest('[data-dose-action],[data-orbit-event],.fan-layer button,[data-play]')
        )
          e.preventDefault()
      }}
    >
      <section className="oh-stage" aria-label="Выбор дела">
        <div className="oh-picture" data-tour="orbit">
          <DayRing
            {...motion}
            timestamp={now}
            opening={p.opening}
            sensor={sensor}
            saving={saving}
            select={choose}
            restore={motion.select}
            pick={pick}
            quick={(items, blocked) => quickRows(items, blocked, true)}
            events={groups}
            open={openSlots}
            preview={preview}
            dayDone={allDone}
            done={done}
            total={total}
            empty={empty}
            now={clock.format(now)}
          />
          {!desktop && dayButton}
        </div>
        {preview.view !== null ? (
          <PreviewControls preview={preview} now={clock.format(now)} />
        ) : (
          <div className="oh-focus" data-quick={!!quick} data-inline-day={dayBeside || undefined}>
            <div className="oh-selection">
              {groups.length > 1 && (
                <button aria-label="Предыдущее дело" onClick={() => step(-1)}>
                  <Mark name="right" size={25} />
                </button>
              )}
              <div aria-live="polite" aria-busy={motion.busy} aria-atomic="true">
                <b
                  data-done={finished}
                  data-past={pastSlot || undefined}
                  data-reserve={pastSlot ? name + ' · Без отметки · ' + current.time : undefined}
                >
                  <span>
                    {name} ·{' '}
                    {current ? (
                      <>
                        {finished ? (
                          <span className="journey-done-label">Готово · </span>
                        ) : behind ? (
                          'Без отметки · '
                        ) : (
                          <span className="journey-plan-label">План на </span>
                        )}
                        {current.time}
                      </>
                    ) : (
                      'Сегодня'
                    )}
                  </span>
                </b>
                {quick && current ? (
                  <h1>
                    <button
                      ref={groupAction}
                      className="oh-all"
                      data-action
                      data-tour="orbit-action"
                      data-done={finished}
                      {...attributes(current.items.find((t) => t.kind === 'bp'))}
                      aria-disabled={frozen}
                      aria-labelledby="oh-all-label"
                      aria-describedby={remaining ? 'oh-remaining' : undefined}
                      onClick={() => {
                        if (!frozen) show('group')
                      }}
                    >
                      <span>
                        <span id="oh-all-label">
                          Все дела · {current.items.filter((t) => t.done).length} из {current.count}
                        </span>
                        {remaining && <small id="oh-remaining">{remaining}</small>}
                      </span>
                      <Mark name="right" size={18} />
                    </button>
                  </h1>
                ) : (
                  <>
                    <h1>{group ? groupStatus : keepUnit(heading)}</h1>
                    <p>{current ? keepUnit(picked?.detail ?? description(current)) : idleHint}</p>
                  </>
                )}
              </div>
              {groups.length > 1 && (
                <button aria-label="Следующее дело" onClick={() => step(1)}>
                  <Mark name="right" size={25} />
                </button>
              )}
            </div>
            {quick ?? (
              <button
                ref={group && !summary ? groupAction : undefined}
                className="oh-primary"
                data-action
                data-tour="orbit-action"
                data-done={finished}
                aria-label={primaryLabel}
                {...attributes(
                  summary ? undefined : group ? current.items.find((item) => item.kind === 'bp') : scheduled
                )}
                aria-disabled={frozen || pauseAction}
                onClick={() => {
                  if (!frozen) {
                    if (summary) show('summary')
                    else if (group) show('group')
                    else if (scheduled) act(scheduled)
                    else idle.go()
                  }
                }}
              >
                <Mark name={mainIcon} size={24} />
                {dayBeside && scheduled.done && !savingLabel(scheduled) ? (
                  <span>
                    Отменить<span className="oh-action-tail"> отметку</span>
                  </span>
                ) : scheduled && !group ? (
                  savingLabel(scheduled) ?? title
                ) : (
                  title
                )}
              </button>
            )}
            {!quick && !panel && error?.id === scheduled?.id && notice('single')}
            {!panel && current && undoStatus(picked ? [picked] : current.items)}
            {!group && scheduled && timerButton(scheduled)}
            {!group && scheduled && linkControl(scheduled)}
            {picked && current && current.count > 1 && (
              <button className="oh-link" onClick={() => openSlots([motion.index])}>
                <Mark name="list" size={20} />
                Все дела на {current.time}
              </button>
            )}
            {!desktop && (
              <div className="oh-mobile">
                <button type="button" data-open-yesterday disabled={saving} aria-haspopup="dialog"
                  onClick={() => openDay(addDays(new Date(data.day), -1).getTime())}>
                  <Mark name="history" size={20} />
                  Вчера
                </button>
                {allDone && !summary && <button onClick={() => show('summary')}>Итоги дня</button>}
                {next && next !== current ? (
                  <button onClick={() => navigate(next)}>
                    <Mark name="clock" size={19} />К делу на {next.time}
                  </button>
                ) : (
                  current && (
                    <button onClick={() => show('add')}>
                      <Mark name="add" size={21} />
                      Добавить запись
                    </button>
                  )
                )}
              </div>
            )}
          </div>
        )}
      </section>
      <aside className="oh-side" aria-label="Сегодня">
        {desktop && dayButton}
        {sensor && p.sensorSummary}
        {desktop && (
          <>
            <div className="oh-top">
              <h2>{total ? (allDone ? 'Всё выполнено' : 'План на день') : 'Мой дневник'}</h2>
              {!!total && count}
            </div>
            {agenda}
            {next && next !== current && (
              <button className="oh-link" onClick={() => navigate(next)}>
                К делу на {next.time}
                <Mark name="right" size={18} />
              </button>
            )}
          </>
        )}
        {!!timers.length && (
          <div className="oh-timers">
            <h3>Таймеры еды</h3>
            {timers.map((t) => (
              <div key={t.id}>
                <div>
                  <b>{t.medicineName}</b>
                  <p>
                    {t.dueAt > now
                      ? (t.kind === 'eat' ? 'До еды ' : 'До приёма ') + Math.ceil((t.dueAt - now) / 60000) + ' мин'
                      : 'Интервал прошёл'}{' '}
                    · {clock.format(t.dueAt)}
                  </p>
                </div>
                <button className="oh-link" onClick={() => p.onCancelMeal(t.id)}>
                  {t.dueAt > now ? 'Отменить таймер' : 'Закрыть'}
                </button>
              </div>
            ))}
          </div>
        )}
        <h3>Быстрые действия</h3>
        <div className="oh-actions">
          {choices.map((c) => (
            <button key={c.title} data-entry-shortcut={c.shortcut} onClick={c.go}>
              <Mark name={c.icon} />
              {c.title}
            </button>
          ))}
          {sections.cabinet && (
            <button onClick={() => onOpen('cabinet')}>
              <Mark name="case" />
              Аптечка
            </button>
          )}
          <button onClick={() => onOpen('report')}>
            <Mark name="page" />
            Отчёт врачу
          </button>
          <button onClick={() => onOpen('notifications')}>
            <Mark name="bell" />
            Напоминания
          </button>
          {sound.available && (
            <button aria-pressed={sound.enabled} onClick={sound.toggle}>
              <Mark name={sound.enabled ? 'audio' : 'mute'} />
              Щелчки при вращении
            </button>
          )}
        </div>
      </aside>
      {panel && (
        <Popup
          busy={saving}
          close={() => show(null)}
          title={
            panel === 'times'
              ? 'Выберите время'
              : panel === 'plan'
              ? 'Весь день'
              : panel === 'summary'
              ? 'Итоги дня'
              : panel === 'add'
              ? 'Добавить запись'
              : panel === 'group'
              ? 'Дела на ' + current?.time
              : 'Отметить заранее?'
          }
        >
          {panel !== 'plan' && <p className="oh-owner">
            {name} · {date.format(now)}
          </p>}
          {panel === 'early' && error?.id === early?.id && notice('popup')}
          {panel === 'plan' && (
            <DayHistory schedule={p} name={name} initialDay={initialDay} onToday={() => browse(true)}
              onEdit={p.onEditMeasurement} onIntake={p.onOpenIntakeDay}>
              {agenda}
            </DayHistory>
          )}
          {panel === 'summary' && (
            <>
              <p className="oh-count">
                Выполнено {done} из {total}
              </p>
              {log}
            </>
          )}
          {panel === 'add' && (
            <div className="oh-menu">
              {choices.map((c) => (
                <button key={c.title} onClick={c.go}>
                  <Mark name={c.icon} />
                  {c.title}
                  <Mark name="right" size={17} />
                </button>
              ))}
            </div>
          )}
          {panel === 'times' && (
            <div className="oh-menu">
              {times
                .slice()
                .sort((a, b) => a - b)
                .map((i) => (
                  <button key={i} data-slot={groups[i].time} onClick={() => openSlots([i])}>
                    <time>{groups[i].time}</time>
                    <span>{description(groups[i])}</span>
                    <Mark name="right" size={17} />
                  </button>
                ))}
            </div>
          )}
          {panel === 'group' && (
            <p className="day-status" role="status">
              {groupStatus}
            </p>
          )}
          {panel === 'group' &&
            groupItems?.map((task) => (
              <div
                className="oh-task"
                role="group"
                data-journal-target={task === sourceTask || undefined}
                tabIndex={task === sourceTask ? -1 : undefined}
                aria-label={
                  task === sourceTask ? name + ' · ' + task.time + ' · ' + taskLabel(task) : taskLabel(task)
                }
                key={task.id}
              >
                {task === sourceTask && (
                  <span className="oh-source" role="status">
                    {task.done ? 'Из записей' : 'Отметка снята'}
                  </span>
                )}
                <h3>
                  <Mark name={marks[task.kind]} />
                  {keepUnit(taskLabel(task))}
                </h3>
                {(task.done || task.detail) && (
                  <p>{[task.done && '✓ Готово', keepUnit(task.detail)].filter(Boolean).join(' · ')}</p>
                )}
                {linkControl(task)}
                <button
                  className="oh-primary"
                  data-done={task.done}
                  {...attributes(task)}
                  aria-disabled={frozen || protectedAction(task)}
                  aria-describedby={error?.id === task.id ? 'oh-error-group' : undefined}
                  aria-label={action(task) + ' · ' + taskLabel(task)}
                  onClick={() => act(task)}
                >
                  {savingLabel(task) ?? action(task)}
                </button>
                {timerButton(task)}
                {error?.id === task.id && notice('group')}
              </div>
            ))}
          {panel === 'group' && groupItems && undoStatus(groupItems)}
          {panel === 'early' &&
            (early ? (
              <div className="oh-early">
                <h3>
                  {taskLabel(early)} · {early.time}
                </h3>
                <p>{early.detail}</p>
                <p>Сейчас {clock.format(now)}. Приём по этому плану уже состоялся?</p>
                <button className="oh-primary" disabled={saving} onClick={() => void write(early)}>
                  {savingLabel(early) ?? 'Да, отметить приём'}
                </button>
                <button className="oh-link" disabled={saving} onClick={() => show(group ? 'group' : null)}>
                  Отмена
                </button>
              </div>
            ) : (
              <p>План изменился. Проверьте отметки.</p>
            ))}
        </Popup>
      )}
    </div>
  )
}
