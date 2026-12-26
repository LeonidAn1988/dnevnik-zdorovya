import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useFormDraft } from './useDraftState'
import { FormDraftNotice } from './FormDraftNotice'
import type { DoseStage, IntakeSlot, Medicine, Person, Regimen, Rhythm } from '../types'
import { formatTime, normalizeTimes, parseTime, stageOn, courseEndDay } from '../logic/medicines'
import { normalizeRhythm } from '../logic/rhythm'
import { distinctName } from '../logic/people'
import { daysLeftOf, describeEnd, endsAfter, formatDay, lengthOf, regimenFinished, sameCourseMedicine } from '../logic/regimen'
import { hasCoursePast, previewDays, previewText, rhythmAtStart, scheduleChanged, splitSchedule } from '../logic/courseEdit'
import { addDays, startOfDay } from '../logic/days'
import { plural } from '../logic/plural'
import { unitsOf, doseUnit, doseUnitOf, stockUnitOf, UNIT_LABELS } from '../logic/units'
import { NumberField } from './NumberField'
import { revealEditorField } from './editorFocus'
import { Banner, Field } from './bits'
import { CourseMedicinePicker } from './CourseMedicinePicker'
import { CourseMedicineDialog } from './CourseMedicineDialog'
import { RhythmPicker } from './RhythmPicker'
import { describeRhythm } from '../logic/rhythm'

/**
 * Курс приёма отдельным экраном.
 *
 * До 0.42.0 курс заводился внутри формы препарата — и это было наследство от
 * времён, когда коробка и назначение были одной записью. Разделили их в
 * 0.27.0, а форма осталась общей: человек, которому надо поправить время
 * приёма, шёл через дозировку, производителя, размер упаковки и срок годности.
 *
 * Теперь вопросы разведены по экранам так же, как разведены записи: коробка
 * отвечает «что лежит в шкафу», курс — «кто это принимает, когда и до какого
 * дня». Один экран — один вопрос.
 */

const MEALS: { key: Regimen['meal']; title: string }[] = [
  { key: 'before', title: 'До еды' },
  { key: undefined, title: 'Независимо от еды' },
  { key: 'during', title: 'Во время еды' },
  { key: 'after', title: 'После еды' },
]

/**
 * Готовые времена: почти все схемы приёма укладываются в эти четыре.
 *
 * Часы приходят из настроек, а не зашиты сюда: у кого-то утро в шесть, а вечер
 * в семнадцать, и таким людям приходилось вводить время руками для каждого
 * препарата.
 */
type Presets = { time: string; title: string }[]

// В хранилище нулевая доза означает перерыв. В черновике это отдельный
// выбор, а текст дозы переживает очистку, смену вкладки и отмену перерыва.
type StageDraft = { dose: string; break: boolean; days: string; unlimited: boolean; times?: string[] }

function stageDraft(stage: DoseStage): StageDraft {
  return { dose: stage.perTime === 0 ? '' : String(stage.perTime), break: stage.perTime === 0,
    days: String(stage.days ?? ''), unlimited: stage.days === null, times: stage.times }
}

function doseNumber(raw: string): number {
  return /^(?:\d+|\d*[.,]\d+)$/.test(raw.trim()) ? Number(raw.replace(',', '.')) : NaN
}

function stageRange(start: number, stages: DoseStage[], i: number): string {
  if (!Number.isFinite(start)) return 'Укажите дату начала.'
  if (stages.slice(0, i).some(s => !s.days || s.days < 0 || s.days > 365)) return 'Уточните срок предыдущего этапа.'
  const from = addDays(new Date(start), stages.slice(0, i).reduce((n, s) => n + (s.days ?? 0), 0)).getTime()
  const days = stages[i].days
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) return 'Укажите число дней.'
  return `${formatDay(from)} — ${days === null ? 'без срока' : formatDay(endsAfter(from, days))}`
}

function presetsOf(slots: IntakeSlot[]): Presets {
  return slots.map((slot) => ({ time: slot.time, title: slot.title }))
}

// Введённое время уже входит в назначение, даже если человек сразу нажмёт
// «Сохранить». До подтверждения записи поле остаётся частью черновика.
function withTypedTime(times: string[], typed?: string): string[] {
  const parsed = typed ? parseTime(typed) : null
  return parsed === null ? times : normalizeTimes([...times, formatTime(parsed)])
}

/**
 * Время приёма кнопками плюс поле для своего.
 *
 * Набирать время руками на телефоне пожилому человеку тяжело, а четыре готовых
 * значения покрывают почти все назначения. Своё время остаётся для остальных.
 */
function TimePicker({
  times,
  presets,
  onChange,
  custom,
  onCustomChange,
  stage = false,
}: {
  times: string[]
  presets: Presets
  onChange: (next: string[]) => void
  custom: string
  onCustomChange: (next: string) => void
  stage?: boolean
}) {
  const toggle = (time: string) =>
    onChange(normalizeTimes(times.includes(time) ? times.filter((t) => t !== time) : [...times, time]))

  const addCustom = () => {
    if (parseTime(custom) === null) return
    onChange(normalizeTimes([...times, formatTime(parseTime(custom)!)]))
    onCustomChange('')
  }

  const extra = times.filter((t) => !presets.some((p) => p.time === t))

  return (
    <>
      <div className="chips">
        {presets.map(({ time, title }) => (
          <button key={time} type="button" className="chip" aria-pressed={times.includes(time)} onClick={() => toggle(time)}>
            {title} <span className="muted">{time}</span>
          </button>
        ))}
        {extra.map((time) => (
          <button key={time} type="button" className="chip" aria-pressed onClick={() => toggle(time)}>
            {time}
          </button>
        ))}
      </div>

      <div className="row regimen-time__custom" style={{ marginTop: 'var(--space-3)' }}>
        <label>
          <span className="tile__label">Своё время</span>
        <input
          type="time"
          value={custom}
          onChange={(e) => onCustomChange(e.target.value)}
          aria-label="Своё время приёма"
          style={{ maxWidth: 150 }}
        />
        </label>
        <button type="button" className="btn btn--sm" aria-label="Добавить время" onClick={addCustom} disabled={parseTime(custom) === null}>
          <span className="regimen-time__add-full">Добавить время</span>
          <span className="regimen-time__add-short">Добавить</span>
        </button>
      </div>

      {custom && parseTime(custom) !== null && <p className="muted" role="status">Время {custom} войдёт в расписание при сохранении.</p>}
      {times.length === 0 && !custom && (
        <p className="muted" style={{ margin: 'var(--space-2) 0 0' }}>
          {stage ? 'Выберите хотя бы одно время для этого этапа.' : 'Время не выбрано — напоминаний не будет. Расход тогда считается по полю «В день» ниже.'}
        </p>
      )}
    </>
  )
}

export function RegimenForm({
  regimen,
  guided = false,
  reviewing = false,
  onReview,
  onEditReview,
  template,
  repeatFromId,
  onRepeat,
  medicines,
  medicineId,
  intakeSlots,
  people,
  activePerson,
  onSave,
  onStop,
  onCancel,
  onAddMedicine,
  addingMedicine,
  onCloseMedicine,
  onSaveMedicine,
  onOwnerChange,
}: {
  /** Курс, который правим. Нет — заводим новый. */
  regimen?: Regimen
  /** A task started from Today finishes with review and returns to its result. */
  guided?: boolean
  reviewing?: boolean
  onReview?: () => void
  onEditReview?: () => void
  /** Scheduling-only defaults for a new repeat; no history or identity. */
  template?: Regimen
  repeatFromId?: string
  onRepeat?: () => void
  /** Вся аптечка: из неё выбирают препарат. */
  medicines: Medicine[]
  /** Препарат, выбранный заранее: пришли с его карточки. */
  medicineId?: string | null
  /** Часы стандартных приёмов из настроек. */
  intakeSlots: IntakeSlot[]
  /** Люди в дневнике. Пока он один, выбора человека нет вовсе. */
  people: Person[]
  /** Кто выбран сейчас — ему и достаётся новый курс. */
  activePerson: string
  onSave: (next: Regimen, medicine: Medicine, continuation?: Regimen) => Promise<void>
  /** Убрать курс совсем. Нет — курс новый, убирать нечего. */
  onStop?: () => Promise<void>
  onCancel: () => void
  /** Добавить препарат поверх текущего черновика курса. */
  onAddMedicine: (name?: string) => void
  addingMedicine?: { name: string }
  onCloseMedicine?: () => void
  onSaveMedicine?: (medicine: Medicine) => Promise<string>
  onOwnerChange?: (person: string | null) => void
}) {
  const initial = regimen ?? template
  const draftKey = `regimen:${regimen ? `existing:${regimen.id}` : repeatFromId ? `repeat:${repeatFromId}` : `new:${activePerson}:${medicineId ?? 'choose'}`}`
  const draft = useFormDraft(draftKey, initial ?? null)
  const сегодня = Date.now()
  const locked = regimen && hasCoursePast(regimen, сегодня)
  const [chosenPerson, setКому] = draft.field('кому', initial?.person || activePerson)
  const кому = locked ? regimen.person : chosenPerson
  // После семейного обмена в черновике может остаться отсутствующий человек.
  // Даже если остался всего один профиль, переназначать ему курс без выбора нельзя.
  const владелец = people.find(p => p.id === кому)
  const нетПрофиля = 'Выбранного человека больше нет в дневнике. Выберите профиль заново или отмените назначение.'
  useLayoutEffect(() => {
    onOwnerChange?.(кому)
    return () => onOwnerChange?.(null)
  }, [кому, onOwnerChange])
  const [medicineQuery, setMedicineQuery] = draft.field('medicineQuery', '')
  const [addedMedicine, setAddedMedicine] = useState(false)
  const [chosenMedicine, setЛекарство] = draft.field('лекарство', initial?.medicineId ?? medicineId ?? '')
  const лекарство = locked ? regimen.medicineId : chosenMedicine
  const [scheduleMode, setScheduleMode] = draft.field<'scheduled' | 'as-needed'>('scheduleMode', initial && !(initial.times?.length || initial.plan?.length) ? 'as-needed' : 'scheduled')
  const [savedTimes, setTimes] = draft.field<string[]>('times', normalizeTimes(initial?.times ?? []))
  const [customTime, setCustomTime] = draft.field('customTime', '')
  const [stageCustomTimes, setStageCustomTimes] = draft.field<string[]>('stageCustomTimes', [])
  const [perTime, setPerTime] = draft.field('perTime', String(initial?.perTime ?? 1))
  const [rawRhythm, setRhythm] = draft.field<Rhythm | undefined>('rhythm', normalizeRhythm(initial?.rhythm))
  const [cycleAnchor, setCycleAnchor] = draft.field<number | null>('cycleAnchor', null)
  const [mealMinutes, setMealMinutes] = draft.field('mealMinutes', String(initial?.mealMinutes ?? ''))
  const [meal, setMeal] = draft.field<Regimen['meal']>('meal', initial?.meal)
  const [savedPlan, setPlan] = draft.field<StageDraft[]>('plan', initial?.plan?.map(stageDraft) ?? [])
  const stageDrafts = scheduleMode === 'scheduled' ? savedPlan : []
  const times = scheduleMode === 'scheduled' ? (stageDrafts.length ? savedTimes : withTypedTime(savedTimes, customTime)) : []
  const plan: DoseStage[] = stageDrafts.map((s, i) => ({
    days: s.unlimited ? null : /^\d+$/.test(s.days) ? Number(s.days) : NaN,
    perTime: s.break ? 0 : doseNumber(s.dose),
    times: !s.break && stageCustomTimes[i] ? withTypedTime(s.times ?? times, stageCustomTimes[i]) : s.times,
  }))
  const editStage = (i: number, patch: Partial<StageDraft>) => {
    setError(null)
    setPlan(stageDrafts.map((s, j) => i === j ? { ...s, ...patch } : s))
  }
  const stageProblem = plan.map((s, i) => {
    if (!stageDrafts[i].break && (!Number.isFinite(s.perTime) || s.perTime <= 0 || s.perTime > 999))
      return { field: 'dose', message: 'Укажите положительную дозу до 999 или выберите «Перерыв».' }
    // Старую бессрочную паузу можно оставить. Для новой нужны обе даты.
    const oldPause = initial?.plan?.[i]?.perTime === 0 && initial.plan[i].days === null
    if (s.days === null ? i !== plan.length - 1 || (stageDrafts[i].break && !oldPause)
      : !Number.isInteger(s.days) || s.days < 1 || s.days > 365)
      return { field: 'days', message: 'Укажите от 1 до 365 дней. Только последний этап приёма может быть без срока.' }
    if (!stageDrafts[i].break && !normalizeTimes(s.times ?? times).length)
      return { field: 'time', message: 'Выберите время приёма.' }
  })
  const invalidStage = stageProblem.findIndex(Boolean)
  const stageId = useId()
  const stageHint = (i: number, field: 'days' | 'dose') => {
    const invalid = stageProblem[i]?.field === field
    return {
      'aria-invalid': invalid || undefined,
      'aria-describedby': `${stageId}-stage-${i}` + (invalid ? ` ${stageId}-error-${i}` : ''),
    }
  }
  const stages = useRef<HTMLDetailsElement>(null)
  const stageToFocus = useRef<number | null>(null)
  useLayoutEffect(() => {
    const index = stageToFocus.current
    stageToFocus.current = null
    if (index === null || !stages.current) return
    const field = stages.current.querySelector<HTMLElement>(
      index < 0 ? 'summary' : `[data-stage-dose="${index}"], [data-stage-days="${index}"]`,
    )
    if (field) {
      field.focus({ preventScroll: true })
      revealEditorField(field)
    }
  }, [plan.length])
  const [autoDeduct, setAutoDeduct] = draft.field('autoDeduct', initial?.autoDeduct ?? false)
  const [perDay, setPerDay] = draft.field('perDay',
    initial?.perDay !== null && initial?.perDay !== undefined ? String(initial.perDay).replace('.', ',') : '',
  )
  /** Local calendar date anchors course duration and staged dosing. */
  const dateValue = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }
  const [startedMonth, setStartedMonth] = draft.field('startedMonth', dateValue(initial?.planFrom ?? initial?.startedAt ?? initial?.since ?? Math.min(Date.now(), initial?.endsAt ?? Date.now())))
  const fromDate = new Date(`${startedMonth}T00:00:00`).getTime()

  const окончен = regimen ? regimenFinished(regimen, сегодня, stageOn(regimen, сегодня)) : false
  const осталось = regimen ? daysLeftOf(regimen, сегодня) : null
  // New/archived courses use full length from their first day. Active courses
  // retain the familiar “days remaining”, including a future start date.
  const durationFrom = regimen && !окончен ? Math.max(new Date(сегодня).setHours(0, 0, 0, 0), fromDate) : fromDate
  const initialStart = initial?.planFrom ?? initial?.startedAt ?? initial?.since ?? Math.min(сегодня, initial?.endsAt ?? сегодня)
  const initialLength = initial?.endsAt === undefined ? null : lengthOf(
    regimen && !окончен ? Math.max(new Date(сегодня).setHours(0, 0, 0, 0), initialStart) : initialStart,
    initial.endsAt,
  )
  const [длина, setДлина] = draft.field('длина', initialLength !== null && initialLength > 0 ? String(initialLength) : '')
  const [бессрочно, setБессрочно] = draft.field('бессрочно', initial?.endsAt === undefined)
  const maxDays = regimen && окончен ? Math.max(365, initialLength ?? 0) : 365
  const дней = Number(длина.replace(',', '.'))
  const endsAt = !Number.isFinite(fromDate) || бессрочно || !длина.trim() || !Number.isInteger(дней) || дней < 1 || дней > maxDays
    ? null : endsAfter(durationFrom, дней)

  const writing = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (!guided) return
    // A task step starts at its beginning, independent of the previous form's
    // scroll position. Announce review before the user can confirm it.
    window.scrollTo({ top: 0, behavior: 'instant' })
    if (reviewing) reviewHeading.current?.focus({ preventScroll: true })
  }, [guided, reviewing])
  const прекращён = regimen?.stoppedAt !== undefined && regimen.stoppedAt <= сегодня
  const stop = async () => {
    if (!onStop || writing.current) return
    writing.current = true
    setBusy(true)
    setError(null)
    try { await onStop(); draft.clear() }
    catch (caught) { setError('Не удалось прекратить приём. ' + (caught instanceof Error ? caught.message : 'История сохранена.')) }
    finally { writing.current = false; setBusy(false) }
  }

  const коробка = medicines.find((m) => m.id === лекарство)
  // Снимок живёт с черновиком, включая уход с экрана и повторное открытие.
  // Перерисовка после семейного обмена не означает выбор нового препарата.
  const [pickedBox, setPickedBox] = draft.field<Medicine | undefined>('pickedBox', undefined)
  useLayoutEffect(() => {
    // Снимок сам по себе не правка. После сохранения или сброса он не должен
    // создавать пустой черновик, конфликтующий со следующим открытием курса.
    if (draft.hasChanges && !pickedBox && коробка) setPickedBox({ ...коробка })
  }, [draft.hasChanges, pickedBox, коробка, setPickedBox])
  const boxChanged = !!pickedBox && (!коробка || !sameCourseMedicine(pickedBox, коробка))
  // Единицы зависят от формы выпуска: у капель приём в каплях, а не в штуках,
  // и подпись поля обязана это говорить.
  const [courseUnit, setCourseUnit] = draft.field('courseUnit', initial?.doseUnit)
  const selectedUnit = courseUnit ?? doseUnitOf(коробка ?? {})
  const единицы = unitsOf({ ...коробка, doseUnit: selectedUnit })

  const numberOrNull = (raw: string): number | null => {
    const value = Number(raw.replace(',', '.'))
    return raw.trim() === '' || !Number.isFinite(value) ? null : value
  }

  const nextSchedule: Regimen = {
    id: regimen?.id ?? '', person: кому, medicineId: лекарство,
    startedAt: fromDate, planFrom: fromDate, perDay: numberOrNull(perDay), doseUnit: selectedUnit,
    autoDeduct: autoDeduct || undefined,
    times: times.length ? times : undefined,
    perTime: times.length ? Number(perTime.replace(',', '.')) || 1 : undefined,
    rhythm: times.length || plan.length ? normalizeRhythm(rawRhythm) : undefined,
    plan: plan.length ? plan : undefined,
    meal: times.length || plan.length ? meal : undefined,
    mealMinutes: meal === 'before' || meal === 'after' ? Number(mealMinutes) || undefined : undefined,
  }
  const changed = locked && scheduleChanged({
    ...regimen, doseUnit: regimen.doseUnit ?? doseUnitOf(коробка ?? {}),
  }, nextSchedule, сегодня)
  const period = changed && !окончен && regimen.stoppedAt === undefined
  const tomorrow = addDays(new Date(сегодня), 1).getTime()
  const [effectiveDay, setEffectiveDay] = draft.field('effectiveDay', dateValue(tomorrow))
  const start = period ? new Date(effectiveDay + 'T00:00:00').getTime() : fromDate
  // При неизменном ритме действующего назначения сохраняем его фазу.
  const rhythm = rhythmAtStart(nextSchedule.rhythm, cycleAnchor ?? (regimen && period ? start : initialStart), start)
  const finalEnd = plan.length && invalidStage < 0 ? courseEndDay({ plan, planFrom: start }) ?? undefined : endsAt ?? undefined
  const proposed: Regimen = { ...nextSchedule, startedAt: start, planFrom: start, rhythm, endsAt: finalEnd }
  const days = invalidStage < 0 && Number.isFinite(start) && scheduleMode === 'scheduled' && !окончен &&
    (rhythm || period || plan.length) && (times.length || plan.length) ? previewDays(proposed, сегодня) : null
  const upcoming = days ? previewText(days) : undefined

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (writing.current) return
    if (draft.conflict || boxChanged || !владелец) return
    if (!locked && medicineQuery.trim()) {
      setError('Выберите препарат из результатов поиска или очистите поиск, чтобы оставить прежний выбор.')
      return
    }
    if (!коробка) {
      setError('Выберите препарат: курс — это приём чего-то конкретного из аптечки.')
      return
    }
    if (perDay.trim() && (numberOrNull(perDay) === null || numberOrNull(perDay)! < 0)) {
      setError('Расход в день должен быть числом не меньше нуля. Если он неизвестен, оставьте поле пустым.')
      return
    }
    if (scheduleMode === 'scheduled' && !plan.length && !times.length) {
      setError('Выберите хотя бы одно время приёма. Если принимаете по потребности, выберите этот вариант вместо расписания.')
      return
    }
    if (times.length && !plan.length && (!(Number(perTime.replace(',', '.')) > 0) || !Number.isFinite(Number(perTime.replace(',', '.'))))) {
      setError('Укажите положительную дозу за один приём.')
      return
    }
    if (invalidStage >= 0) {
      const problem = stageProblem[invalidStage]!
      setError(`Этап ${invalidStage + 1}. ${problem.message}`)
      if (stages.current) {
        stages.current.open = true
        const field = stages.current.querySelector<HTMLElement>(problem.field === 'time'
          ? `[data-stage-time="${invalidStage}"] button` : `[data-stage-${problem.field}="${invalidStage}"]`)
        if (field) { field.focus({ preventScroll: true }); revealEditorField(field) }
      }
      return
    }
    if (plan.length && !plan.some(s => s.perTime > 0)) {
      setError('Добавьте хотя бы один этап с приёмом препарата.')
      return
    }
    if (!Number.isFinite(fromDate) || ((meal === 'before' || meal === 'after') && mealMinutes.trim() && (!Number.isInteger(Number(mealMinutes)) || Number(mealMinutes) <= 0 || Number(mealMinutes) > 1440))) {
      setError('Проверьте дату начала и интервал еды: от 1 до 1440 минут.')
      return
    }
    if (selectedUnit !== stockUnitOf(коробка) && !(stockUnitOf(коробка) === 'ml' && selectedUnit === 'drop' && (коробка.dropsPerMl ?? 0) > 0)) {
      setError('Единица приёма не соответствует запасу. Выберите единицу упаковки; для капель укажите число капель в 1 мл в препарате.')
      return
    }
    if (!plan.length && !бессрочно && (!длина.trim() || !Number.isInteger(дней) || дней < 1 || дней > maxDays)) {
      setError(`Укажите срок курса: целое число дней от 1 до ${maxDays}.`)
      return
    }
    const previousEnd = regimen ? courseEndDay(regimen) : null
    if (окончен && !прекращён && (finalEnd === undefined || (previousEnd !== null && finalEnd > previousEnd) || !regimenFinished({ ...regimen!, endsAt: finalEnd, plan, planFrom: fromDate }, сегодня, stageOn({ plan, planFrom: fromDate }, сегодня)))) {
      setError('Этот курс уже завершён. Для нового приёма нажмите «Повторить курс» — история и перерыв сохранятся.')
      return
    }
    if (changed && !period) {
      setError(окончен ? 'Этот курс уже завершён. Чтобы изменить схему, нажмите «Повторить курс».'
        : 'Для курса уже задан следующий период. Откройте его, чтобы изменить схему.')
      return
    }
    if (regimen && (окончен || regimen.stoppedAt !== undefined) && finalEnd !== regimen.endsAt &&
        (previousEnd === null || (finalEnd !== undefined && finalEnd < previousEnd))) {
      setError('Такой срок изменит уже прошедшие приёмы. Сохраните прежний срок.')
      return
    }
    if (period && (!Number.isFinite(start) || start < startOfDay(Date.now()) || (finalEnd !== undefined && start > finalEnd))) {
      setError('Начало новой схемы должно попадать в срок курса, начиная с сегодняшнего дня.')
      return
    }
    if (days && !days.length && (period || !regimen || changed)) {
      setError(previewText(days))
      return
    }
    if (guided && !reviewing) { setError(null); onReview?.(); return }
    writing.current = true
    setBusy(true)
    setError(null)
    try {
      const scheduleVersion = Math.max(Date.now(), (regimen?.scheduleUpdatedAt ?? regimen?.updatedAt ?? 0) + 1, (regimen?.bindingUpdatedAt ?? 0) + 1)
      const next = {
        ...regimen,
        ...proposed,
        // У старых записей без даты начало отсчитывается по первой отметке.
        // Не сужаем прошлый период до сегодняшнего дня при правке, например, еды.
        ...locked && { startedAt: regimen.startedAt, planFrom: regimen.planFrom },
        legacySchedule: undefined,
        scheduleUpdatedAt: scheduleVersion,
        bindingUpdatedAt: scheduleVersion,
      }
      if (period) {
        const { previous, continuation } = splitSchedule(regimen, proposed, Date.now())
        await onSave({ ...previous, scheduleUpdatedAt: scheduleVersion }, pickedBox ?? коробка,
          { ...continuation, scheduleUpdatedAt: scheduleVersion, bindingUpdatedAt: scheduleVersion })
      } else await onSave(next, pickedBox ?? коробка)
      draft.clear()
    } catch (caught) {
      // Без этого отказ уходил в никуда: форма оставалась открытой со всеми
      // полями, ошибка не показывалась, и человек либо жал ещё раз, либо
      // уходил в уверенности, что курс заведён.
      setError(
        'Не удалось сохранить. Изменения остались в форме. ' +
          (caught instanceof Error ? caught.message : ''),
      )
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  if (guided && reviewing && коробка) return <form onSubmit={submit} className="stack course-review" data-busy={busy ? 'true' : undefined} aria-label="Проверка курса">
    <h3 ref={reviewHeading} tabIndex={-1}>Проверьте приём</h3>
    <p className="muted">Пока курс не сохранён. Проверьте человека и назначение.</p>
    {(draft.conflict || boxChanged) && <div role="alert" className="pill__alert pill__alert--critical">Курс или препарат изменился. Вернитесь к назначению, чтобы сверить изменения.</div>}
    {!владелец && <div role="alert" className="pill__alert pill__alert--critical">{нетПрофиля}</div>}
    <dl className="course-review__facts">
      <div><dt>Кто принимает</dt><dd>{владелец ? distinctName(people, владелец) : 'Профиль недоступен'}</dd></div>
      <div><dt>Препарат</dt><dd>{коробка.name} {коробка.dose}</dd></div>
      <div><dt>Когда и сколько</dt><dd>{scheduleMode === 'as-needed'
        ? 'По потребности. Плановых напоминаний не будет.'
        : plan.length ? plan.map((stage, index) => <div key={index}>
          Этап {index + 1} · {stageRange(start, plan, index)} · {stage.perTime === 0 ? 'Перерыв'
            : `${(stage.times ?? times).join(', ')}, по ${String(stage.perTime).replace('.', ',')} ${doseUnit({ ...коробка, doseUnit: selectedUnit }, stage.perTime)}`}
        </div>) : `${times.join(', ')} · по ${perTime} ${doseUnit({ ...коробка, doseUnit: selectedUnit }, Number(perTime.replace(',', '.')))}`}</dd></div>
      <div><dt>Дни приёма</dt><dd>{scheduleMode === 'as-needed' ? 'По потребности' : describeRhythm(rhythm) || 'Каждый день'}{upcoming ? `. ${upcoming}` : ''}</dd></div>
      <div><dt>Учёт остатка</dt><dd>{scheduleMode === 'as-needed' ? perDay.trim() ? `Примерный расход: ${perDay} ${UNIT_LABELS[selectedUnit]} в день` : 'Без расчётного ежедневного расхода' : autoDeduct ? 'Автоматическое списание по расписанию; оно не подтверждает приём' : 'Подтверждайте приём отметкой «Принял»; между отметками остаток рассчитывается по расписанию'}</dd></div>
      {scheduleMode === 'scheduled' && <div><dt>Относительно еды</dt><dd>{MEALS.find(m => m.key === meal)?.title || 'Независимо от еды'}{mealMinutes && (meal === 'before' || meal === 'after') ? ` · ${mealMinutes} мин` : ''}</dd></div>}
      <div><dt>Начало и срок</dt><dd>{formatDay(fromDate)} · {plan.length ? 'по этапам выше' : бессрочно ? 'без ограничения срока' : `${дней} ${plural(дней, 'день', 'дня', 'дней')}, до ${endsAt ? formatDay(endsAt) : '—'}`}</dd></div>
    </dl>
    {error && <div className="pill__alert pill__alert--critical" role="alert">{error}</div>}
    <button type="submit" className="btn btn--primary" disabled={busy || draft.conflict || boxChanged || !владелец}>{busy ? 'Сохраняю…' : scheduleMode === 'as-needed' ? 'Сохранить приём' : 'Добавить в расписание'}</button>
    <button type="button" className="btn" disabled={busy} onClick={onEditReview}>Изменить назначение</button>
    <button type="button" className="btn" disabled={busy} onClick={() => { draft.clear(); onCancel() }}>Отмена</button>
  </form>

  return (
    <>
    <form onSubmit={submit} className="stack" style={{ gap: 'var(--space-4)' }}>
      {окончен && <Banner tone="info">
        {describeEnd(regimen!, сегодня) || 'Курс завершён'}. История сохранена.
        {onRepeat && <div style={{ marginTop: 'var(--space-2)' }}>
          <button type="button" className="btn btn--primary" disabled={busy || draft.conflict} onClick={onRepeat}>Повторить курс</button>
          <p className="muted">Новый курс с сохранёнными настройками. Правки ниже относятся к прошлому курсу.</p>
        </div>}
      </Banner>}
      {template && <Banner tone="info">Проверьте дату, срок и дозу. Прошлый курс останется в истории.{plan.length > 0 && ' Этапы начнутся с первого.'}</Banner>}
      {/* Кнопки закреплены сверху — как в форме препарата: экран длинный, и
          «Сохранить» внизу приходилось бы искать прокруткой. */}
      <div className="row form-actions--top">
        <button type="submit" className={окончен ? "btn" : "btn btn--primary"} disabled={busy || draft.conflict || boxChanged || !коробка || !владелец}>
          {окончен ? 'Сохранить правки' : guided ? 'Проверить назначение' : 'Сохранить'}
        </button>
        <button type="button" className="btn" onClick={() => { draft.clear(); onCancel() }} disabled={busy}>
          Отмена
        </button>
      </div>

      {period && <Banner tone="info">
        <Field label="Новая схема с">
          <input type="date" min={dateValue(сегодня)} value={effectiveDay} onChange={event => setEffectiveDay(event.target.value)} />
        </Field>
        <p>Прежние отметки и расход сохранятся. {start === startOfDay(сегодня)
          ? 'Сразу после сохранения оставшиеся приёмы сегодня заменит новая схема.'
          : 'До выбранного дня действуют прежние часы и дозы.'}</p>
        {plan.length > 0 && <p>Этапы начнутся с первого.</p>}
        {scheduleMode === 'as-needed' && <p>С выбранного дня плановых напоминаний не будет.</p>}
      </Banner>}
      {regimen?.stoppedAt !== undefined && !прекращён && <Banner tone="info">
        Следующая схема действует с {formatDay(regimen.stoppedAt)}. Чтобы отменить её напоминания, откройте следующий период в списке курсов.
      </Banner>}

      {error && (
        <div className="pill__alert pill__alert--critical" role="alert">
          {error}
        </div>
      )}

      {boxChanged || (draft.conflict && (прекращён || (locked && (chosenPerson !== кому || chosenMedicine !== лекарство))))
        ? <div role="alert"><Banner tone="warning">
            {boxChanged ? 'Препарат или его единицы изменились. Проверьте назначение заново.'
              : прекращён ? 'Приём уже прекращён.' : 'В этом курсе появилась история.'} Ваш ввод остался в черновике.
            <div className="row">
              <button type="button" className="btn" onClick={() => { draft.clear(); setError(null) }}>Загрузить свежие данные</button>
            </div>
          </Banner></div>
        : <FormDraftNotice conflict={draft.conflict} onReload={() => { draft.clear(); setError(null) }} onKeep={() => { draft.keep(); setError(null) }} />}

      {/* Препарат — первым вопросом: всё остальное на экране относится к нему.
          Пока он не выбран, «по сколько» и «до какого дня» спрашивать не о
          чем. */}
      <div>
        <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
          Что принимать
        </div>
        {locked ? <div className="stack">
          <strong>{коробка?.name} {коробка?.dose} · {владелец ? distinctName(people, владелец) : 'Профиль недоступен'}</strong>
          <p className="muted">У курса есть история. Для другого человека или препарата создайте отдельный курс. Прежние отметки останутся здесь.</p>
          {onRepeat && !окончен && <button type="button" className="btn" disabled={busy || draft.conflict} onClick={onRepeat}>Создать отдельный курс</button>}
        </div> : <CourseMedicinePicker medicines={medicines} selected={коробка} query={medicineQuery}
          onQuery={setMedicineQuery} onPick={id => {
            const selected = medicines.find(m => m.id === id)
            setPickedBox(selected && { ...selected })
            setЛекарство(id); setCourseUnit(undefined); setAddedMedicine(false)
          }}
          onAdd={() => onAddMedicine(medicineQuery.trim())} />}
        {addedMedicine && <p className="muted" role="status">Препарат добавлен в аптечку. Завершите настройку и сохраните курс.</p>}
      </div>

      {коробка ? <div className="regimen-course-settings stack" style={{ gap: 'var(--space-4)' }}>

      {/* Кто принимает — вторым и только когда людей больше одного. Ошибиться
          человеком легко, а найти ошибку потом трудно: курс просто не
          показывается тому, кто его ищет. */}
      {!locked && (people.length > 1 || !владелец) && (
        <div>
          <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
            Кто принимает
          </div>
          {!владелец && <div role="alert" className="pill__alert pill__alert--critical">{нетПрофиля}</div>}
          <div className="segmented segmented--fill segmented--chips" role="group" aria-label="Кто принимает">
            {/* `type="button"` обязателен: кнопка внутри формы без него —
                отправка, и нажатие на имя человека сохраняло и закрывало
                форму вместо того, чтобы выбрать его. */}
            {people.map(person => (
              <button key={person.id} type="button" aria-pressed={кому === person.id} onClick={() => setКому(person.id)}>
                {distinctName(people, person)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="regimen-mode">
        <span className="tile__label">Как назначено принимать</span>
        <div className="segmented segmented--fill" role="group" aria-label="Режим приёма">
          <button type="button" aria-pressed={scheduleMode === 'scheduled'} onClick={() => setScheduleMode('scheduled')}>По расписанию</button>
          <button type="button" aria-pressed={scheduleMode === 'as-needed'} onClick={() => setScheduleMode('as-needed')}>По потребности</button>
        </div>
        {scheduleMode === 'as-needed' && <p className="muted">Без плановых приёмов и напоминаний. Расход можно указать ниже для приблизительного прогноза запаса.</p>}
      </div>

      <div>
        <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
          {plan.length > 0 ? 'Расписание по этапам' : 'Когда принимать'}
        </div>
        {plan.length > 0
          ? <p className="muted">Часы и доза задаются отдельно в каждом этапе ниже.</p>
          : scheduleMode === 'scheduled' ? <TimePicker times={savedTimes} presets={presetsOf(intakeSlots)} onChange={setTimes} custom={customTime} onCustomChange={setCustomTime} /> : null}

        {/* В какие дни — отдельный вопрос от «в котором часу», и стоит он
            сразу за временами: «через день по таблетке утром» читается в том
            же порядке, в каком это произносит врач. */}
        {(times.length > 0 || plan.length > 0) && (
          <div style={{ marginTop: 'var(--space-4)' }}>
            <RhythmPicker value={rhythm} now={Number.isFinite(start) ? start : сегодня}
              preview={rhythm ? upcoming : undefined}
              onChange={next => { setRhythm(next); setCycleAnchor(Number.isFinite(start) ? start : сегодня) }} />
          </div>
        )}

        {times.length > 0 && plan.length === 0 && (
          <div className="row" style={{ marginTop: 'var(--space-4)', alignItems: 'flex-end' }}>
            <div style={{ maxWidth: 150 }}>
              <NumberField
                label={единицы.doseLabel}
                value={perTime}
                onChange={setPerTime}
                min={0.5}
                step={0.5}
                decimals={2}
                max={999}
                start={1}
                size="compact"
              />
            </div>
          </div>
        )}
        {(times.length > 0 || plan.length > 0) && (
          <div style={{ marginTop: 'var(--space-4)' }}>
            <div style={{ flex: '1 1 12rem', minWidth: 0 }}>
              {/* Подпись обязательна. Три кнопки без неё стояли рядом с «штук
                  за приём», и было непонятно ни что они значат, ни что даст
                  выбор. «Условия приёма» — потому что еда здесь не
                  единственное возможное условие, а первое из них. */}
              <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
                Условия приёма
              </div>
              <div className="regimen__meals" role="group" aria-label="Условия приёма">
                {MEALS.map(({ key, title }) => (
                  <button
                    key={title}
                    className={meal === key || (key === undefined && (!meal || meal === 'any')) ? 'btn btn--primary' : 'btn'}
                    type="button"
                    aria-pressed={meal === key || (key === undefined && (!meal || meal === 'any'))}
                    onClick={() => setMeal(key)}
                  >
                    {title}
                  </button>
                ))}
              </div>
            </div>
            {(meal === 'before' || meal === 'after') && <div style={{ maxWidth: '14rem', marginTop: 'var(--space-3)' }}>
              <NumberField label={meal === 'before' ? 'За сколько минут до еды' : 'Через сколько минут после еды'} value={mealMinutes} onChange={setMealMinutes} min={1} max={1440} start={meal === 'before' ? 20 : 30}
                placeholder="—" hint="Можно оставить пустым, если точное время не указано." />
            </div>}
          </div>
        )}
        {(times.length > 0 || plan.length > 0) && meal && (
          // Что человек получит за этот выбор — прямым текстом. Иначе кнопка
          // нажата, а результат всплывает через сутки в уведомлении, и связать
          // одно с другим уже нечем.
          <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
            «{MEALS.find(m => m.key === meal)?.title.toLowerCase()}» будет приписано в напоминании, на экране приёма и в отчёте
            врачу.
          </div>
        )}

        {/* Без расписания остаётся расход: по нему считается, на сколько
            хватит пачки. С расписанием он считается сам, и спрашивать
            незачем. */}
        {times.length === 0 && plan.length === 0 && (
          <div style={{ maxWidth: '11rem', marginTop: 'var(--space-4)' }}>
            <NumberField
              label="В день"
              value={perDay}
              onChange={setPerDay}
              placeholder="1"
              min={0.5}
              max={12}
              start={1}
              step={0.5}
              decimals={1}
              size="compact"
            />
          </div>
        )}
      </div>

      <Field label={plan.length ? 'Первый день первого этапа' : 'Принимаю с'}>
        <input type="date" readOnly={!!locked} value={period ? effectiveDay : startedMonth} onChange={(e) => setStartedMonth(e.target.value)} />
      </Field>

      {/* Срок курса — свой вопрос, а не приписка к расписанию: врач говорит
          «курс десять дней» отдельно от того, по сколько принимать. */}
      {plan.length === 0 && <div>
        <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
          Срок курса
        </div>
        <div className="segmented segmented--fill" role="group" aria-label="Срок курса">
          <button type="button" aria-pressed={бессрочно} onClick={() => setБессрочно(true)}>
            Бессрочно
          </button>
          <button type="button" aria-pressed={!бессрочно} onClick={() => setБессрочно(false)}>
            Ограничен
          </button>
        </div>

          {бессрочно ? (
          <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
            {окончен ? 'Срок в истории — без ограничения. Курс остаётся завершённым; для нового приёма нажмите «Повторить курс».' : scheduleMode === 'as-needed' ? 'Приём по потребности, без плановых напоминаний.' : 'Приём без ограничения срока. Напоминания зависят от настроек этого телефона.'}
          </div>
        ) : (
          <>
            <div style={{ marginTop: 'var(--space-3)', maxWidth: '11rem' }}>
              <NumberField
                label={regimen && !окончен && осталось !== null && осталось > 0 ? 'Осталось дней' : 'Курс, дней'}
                value={длина}
                onChange={setДлина}
                min={1}
                max={maxDays}
                start={10}
                placeholder="—"
              />
            </div>
            <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
              {endsAt === null
                ? 'Впишите, на сколько дней назначен курс.'
                : окончен
                  ? `Последний день по сроку — ${formatDay(endsAt)}. Курс остаётся завершённым; для нового приёма нажмите «Повторить курс».`
                  : `Последний день — ${formatDay(endsAt)}. Потом напоминания молчат.`}
            </div>
          </>
        )}
      </div>}

        <details ref={stages} hidden={scheduleMode !== 'scheduled'} open={plan.length > 0}>
          <summary>Курс по этапам: доза и число приёмов</summary>
          <div className="stack" style={{ gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
            {plan.length === 0 ? (
              <div className="muted">Например: 14 дней два раза в день, затем 30 дней один раз в день.</div>
            ) : (
              stageDrafts.map((этап, i) => (
                <div className="card stack" key={i}>
                  <strong id={`${stageId}-stage-${i}`}>Этап {i + 1}</strong>
                  <div className="chips" role="group" aria-label={`Этап ${i + 1}, вид`}>
                    <button type="button" className="chip" aria-pressed={!этап.break} onClick={() => editStage(i, { break: false })}>Приём</button>
                    <button type="button" className="chip" aria-pressed={этап.break} onClick={() => editStage(i, { break: true, unlimited: false })}>Перерыв</button>
                  </div>
                  {!этап.break && <Field label={`Этап ${i + 1}: ${единицы.doseLabel.toLowerCase()}`}>
                    <input
                      data-stage-dose={i}
                      {...stageHint(i, 'dose')}
                      onKeyDown={event => {
                        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                        event.preventDefault()
                        stages.current?.querySelector<HTMLInputElement>(`[data-stage-days="${i}"]`)?.focus()
                      }}
                      type="text"
                      inputMode="decimal"
                      value={этап.dose}
                      onChange={e => editStage(i, { dose: e.target.value })}
                    />
                  </Field>}
                  <Field label="дней">
                    <input data-stage-days={i} {...stageHint(i, 'days')} inputMode="numeric" disabled={этап.unlimited && i === plan.length - 1 && !этап.break}
                      value={этап.unlimited ? '' : этап.days} placeholder={этап.unlimited ? 'без срока' : undefined}
                      onChange={e => editStage(i, { days: e.target.value, unlimited: false })} />
                  </Field>
                  {!этап.break && (i === plan.length - 1 || этап.unlimited) && <label className="badge">
                    <input type="checkbox" checked={этап.unlimited} onChange={e => editStage(i, { unlimited: e.target.checked })} />
                    Без срока
                  </label>}
                  {!этап.break && <div data-stage-time={i}>
                    <div className="tile__label">Время приёма на этом этапе</div>
                    <TimePicker
                      times={этап.times ?? times}
                      presets={presetsOf(intakeSlots)}
                      onChange={next => editStage(i, { times: next })}
                      custom={stageCustomTimes[i] ?? ''}
                      onCustomChange={next => setStageCustomTimes(previous =>
                        Array.from({ length: Math.max(plan.length, previous.length) }, (_, j) => i === j ? next : previous[j] ?? ''))}
                      stage
                    />
                  </div>}
                  <p className="muted">{этап.break && 'Без приёмов · '}{stageRange(start, plan, i)}</p>
                  {stageProblem[i] && <p id={`${stageId}-error-${i}`} className="pill__alert pill__alert--critical">{stageProblem[i]!.message}</p>}
                  <button type="button" className="btn btn--sm" onClick={() => {
                    stageToFocus.current = Math.min(i, plan.length - 2)
                    setPlan(stageDrafts.filter((_, j) => j !== i))
                    setStageCustomTimes(previous => previous.filter((_, j) => j !== i))
                  }}>
                    Убрать
                  </button>
                </div>
              ))
            )}
            <div className="row">
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  if (!plan.length && customTime) { setTimes(times); setCustomTime('') }
                  stageToFocus.current = plan.length
                  const previous = [...stageDrafts].reverse().find(s => !s.break)
                  setPlan([...stageDrafts, { dose: previous?.dose ?? perTime, break: false, days: '7',
                    unlimited: false, times: [...(previous ? plan[stageDrafts.indexOf(previous)].times ?? times : times)] }])
                }}
              >
                Добавить этап
              </button>
            </div>
            {plan.length > 0 && (
              <div className="muted">
                {stageDrafts.at(-1)?.break ? 'Во время перерыва приёмов и списаний нет.' : plan[plan.length - 1].days === null
                  ? 'Последний этап без срока — приём продолжается с этой дозой.'
                  : 'У последнего этапа указан срок: когда он выйдет, приём закончится.'}
              </div>
            )}
          </div>
        </details>

      {(times.length > 0 || plan.length > 0) && (
        <div>
          <label className="badge">
            <input type="checkbox" checked={autoDeduct} onChange={(e) => setAutoDeduct(e.target.checked)} />
            Списывать без подтверждения
          </label>
          <p className="muted" style={{ margin: 'var(--space-1) 0 0' }}>
            {autoDeduct
              ? 'Остаток уменьшается сам по расписанию. Отмечать приём не нужно — кнопка «Принял» пропадёт.'
              : 'Отметки подтверждают приём. Между отметками показываем расчётный остаток по расписанию.'}
          </p>
        </div>
      )}

      <Field label="Единица приёма">
        <select value={selectedUnit} onChange={e => setCourseUnit(e.target.value as typeof selectedUnit)}>
          {[...new Set([stockUnitOf(коробка ?? {}), ...(stockUnitOf(коробка ?? {}) === 'ml' ? ['drop' as const] : []), selectedUnit])].map(u => <option key={u} value={u}>{UNIT_LABELS[u]}</option>)}
        </select>
      </Field>

      {/* Прекращение сохраняет курс и его историю; будущие приёмы отменяются. */}
      {onStop && !окончен && (
        <div className="row">
          <button type="button" className="btn" disabled={busy || draft.conflict} onClick={() => void stop()}>
            {regimen?.stoppedAt !== undefined ? 'Завершить только этот период' : 'Больше не принимаю'}
          </button>
        </div>
      )}

      </div> : <p className="muted regimen-medicine-required" role="status">
        Сначала выберите препарат из аптечки или добавьте новый. Настройки курса появятся после выбора.
      </p>}

    </form>
    {addingMedicine && onSaveMedicine && onCloseMedicine && <CourseMedicineDialog name={addingMedicine.name} draftKey={draftKey}
      onClose={onCloseMedicine} onSave={async medicine => {
        const id = await onSaveMedicine(medicine)
        setPickedBox({ ...medicine, id })
        setЛекарство(id)
        setCourseUnit(undefined)
        setMedicineQuery('')
        setAddedMedicine(true)
        onCloseMedicine()
      }} />}
    </>
  )
}
