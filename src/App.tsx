import { useLinxLive } from './account/useLinxLive'
import { LinxBanner, LinxSettings } from './ui/LinxLive'
import { useAccount } from './account/useAccount'
import { AccountPanel } from './ui/AccountPanel'
import { useDiarySettings, loadDiarySettings } from './ui/useDiarySettings'
import { invalidateOnlineIdentity, useOnline } from './online/useOnline'
import { OnlinePanel, OnlineSummary } from './ui/OnlinePanel'
import { MMOL_PER_MG_DL } from './cgm/metrics'
import { OrbitBar } from './ui/OrbitBar'
import { OrbitEditor } from './orbit/OrbitEditor'
import { OrbitEditContext } from './ui/EditRow'
import { useDayOpening } from './orbit/opening'
import { OrbitHome } from './orbit/Home'
import { useMeasurementNavigation } from './ui/useMeasurementNavigation'
import { momentOf } from './logic/days'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { reminderPeopleOf } from './logic/reminderAudience'
import { isConceptStyle } from './logic/appearance'
import { defaultRoute, groupOf, type DestinationGroup } from './logic/destinations'
import { ConceptNavigation, ROUTE_LABELS } from './ui/ConceptNavigation'
import { ConceptHeader, ConceptPageHeading } from './ui/ConceptHeader'
import { ConceptStockPreview } from './ui/ConceptStockPreview'
import { ConceptFamilyStatus, ConceptMeasureTask } from './ui/ConceptTasks'
import { isBp, isGlucose, type LabTest, type Measurement, type Medicine, type MealTimer, type Regimen, type Settings as SettingsData } from './types'
import {
  addNewMeasurements,
  clearMeasurements,
  deleteMeasurement,
  deletePerson,
  getAllMeasurements,
  getAllMedicines,
  getAllRegimens,
  getAllLabs,
  putLab,
  deleteLab,
  putLabPhoto,
  deleteLabPhoto,
  loadSettings,
  deleteMedicineWithCourses,
  deleteRegimen,
  newMedicineId,
  putMeasurements,
  saveMedicineEdit,
  restoreMeasurement,
  putRegimen,
  putIntake,
  saveSettingsChange,
  mergePeopleData,
} from './db/store'
import { PERIODS, filterByPeriod, summarize, summarizeGlucose, type PeriodKey } from './logic/stats'
import type { GlucoseTargets } from './logic/classify'
import { DayPartChart, GlucoseChart, PulseChart, TrendChart } from './ui/Charts'
import { LatestAlert, SummaryTiles } from './ui/Summary'
import { GlucoseTimerControl } from './ui/GlucoseTimer'
import { createGlucoseTimer, glucoseTimerEntry, glucoseTimerReminder } from './logic/glucoseTimers'
import { GlucoseEntry, GlucoseList, GlucoseTiles } from './ui/Glucose'
import { CgmArchive } from './ui/CgmArchive'
import { CgmDemoEntry } from './ui/CgmDemo'
import { Readings } from './ui/Readings'
import { ShortageCard, TodayCard } from './ui/Medicines'
import { SilenceCard } from './ui/SilenceCard'
import { CabinetIcon, DeviceIcon, GlucoseIcon, HelpIcon, OverviewIcon, PillIcon, PressureIcon, ReportIcon, SettingsIcon } from './ui/icons'
import { ModernOverview } from './ui/ModernOverview'
import { closeBackLayer } from './ui/backLayers'
import { depthOf, pathOf, pop, prune, push, replaceTop, rootStack, tabOf, tapTab, toTab, TOOL_ITEMS, type Node, type Stack } from './logic/nav'
import { platform } from './platform/ports'
import { normalizeSettings, SUBSCREENS, SUBSCREEN_TITLE, type Subscreen } from './logic/settings'
import { ReminderNudge } from './ui/ReminderNudge'
import { doseKey, medicinesForReminder } from './logic/reminders'
import { courseToday, measurePlanOf, measureSubjects, setMeasurePlan } from './logic/course'
import { Onboarding } from './ui/Onboarding'
import { WhosePhone } from './ui/WhosePhone'
import { CabinetPersonFilter, PersonSwitch } from './ui/People'
import { stockForPerson } from './logic/cabinet'
import { activePersonOf, confirmedReadingOwner, deviceUserOf, distinctName, glucoseTargetsOf, intakesOfPerson, namesakesOf, ProfileChangedError, redirectPerson, shouldAskWhose, tallyOf, targetsOf, intakeSlotsOf } from './logic/people'
import { attentionOf, attentionIn } from './logic/attention'
import { dosing, dosings, newRegimenId, orphanRegimens, RegimenConflictError, regimenFinished } from './logic/regimen'
import { Intake } from './ui/Intake'
import { Cabinet } from './ui/Cabinet'
import { Entry } from './ui/Entry'
import { Sync } from './ui/Sync'
import {
  countAlerts,
  dosesOn,
  plannedAt,
  stageOn,
  restockList,
  markTakenAt,
  stockOf,
  parseTime,
  pendingToday,
  startOfDay,
  undoTaken,
  foldHistory,
  type DayPart,
} from './logic/medicines'
import type { ImportResult } from './logic/io'
import { applyDisplay, applyTheme } from './ui/theme'
import { useBackup } from './ui/useBackup'
import { useFamilySync } from './ui/useFamilySync'
import { createMealTimer, doseEntries, reconcileMealTimers, stockEntries, stockReminders, timerEntry, timerReminder } from './logic/mealTimers'
import { MealTimers, NotificationCenter } from './ui/NotificationCenter'
import { useReminders } from './ui/useReminders'
import { BackupNudge } from './ui/Backup'
import { UpdateNudge } from './ui/Update'
import { useUpdate } from './ui/useUpdate'
import { ВЕРСИЯ } from './ui/version'
import { GuideScreen, Settings } from './ui/Settings'
import { Report } from './ui/Report'
import { Memo } from './ui/Memo'
import { Labs } from './ui/Labs'
import { describeDue, labsDue, labsOf, newPhotoId, nextDue, withResolvedDue } from './logic/labs'
import { shrink } from './ui/photo'
import { plural } from './logic/plural'
import { Compare } from './ui/Compare'
import { Course } from './ui/Course'
import { Tour } from './ui/Tour'
import { tourByKey } from './logic/tour'
import { Banner, NavRow, Reveal, Working } from './ui/bits'
import { ModernNavigation } from './ui/ModernNavigation'

/**
 * Разделы нижней навигации.
 *
 * Раньше давление, сахар и лекарства прятались за сегментированным
 * переключателем внутри «Записей» — до нужного дневника было два касания.
 * Теперь каждый живёт своим пунктом. `section` связывает пункт с настройкой
 * видимости: у одного пользователя все три дневника, у другого только лекарства.
 *
 * Короткая подпись — для нижней строки на телефоне, где на пункт приходится
 * около 70px. Значков без подписей здесь нет намеренно: пожилые их не узнают.
 */
const TABS = [
  { key: 'overview', label: 'Обзор', short: 'Обзор', section: 'overview', Icon: OverviewIcon },
  { key: 'bp', label: 'Давление', short: 'Давление', section: 'bp', Icon: PressureIcon },
  { key: 'glucose', label: 'Сахар', short: 'Сахар', section: 'glucose', Icon: GlucoseIcon },
  { key: 'intake', label: 'Приём лекарств', short: 'Приём', section: 'intake', Icon: PillIcon },
  { key: 'cabinet', label: 'Аптечка', short: 'Аптечка', section: 'cabinet', Icon: CabinetIcon },
] as const

/**
 * Разделы вне нижней строки: к ним обращаются редко, значок в шапке достаточен.
 *
 * Ключи, подписи и якоря — из `TOOL_ITEMS` (`logic/nav.ts`), оттуда же их берёт
 * гайд-курс. Здесь к ним добавляются только значки: это разметка.
 *
 * Справка — четвёртой и последней: три прежние остаются там, где их уже
 * выучили. В настройках она тоже есть, но там до неё шесть строк и прокрутка,
 * а за помощью идут не тогда, когда готовы искать.
 */
const ЗНАЧКИ: Record<string, () => React.ReactElement> = {
  sync: DeviceIcon,
  report: ReportIcon,
  settings: SettingsIcon,
  guide: HelpIcon,
}
const TOOLS = TOOL_ITEMS.map((item) => ({ ...item, Icon: ЗНАЧКИ[item.key] }))

/**
 * Памятка — экран-инструмент без кнопки в шапке.
 *
 * В шапке три места и они заняты. Памятку открывают из аптечки, где человек и
 * задумывается «а что мне на неделю раскладывать», — и возвращают туда же.
 */
/** Сколько держать предложение вернуть удалённую запись, мс. */
/**
 * Строка раздела анализов на «Обзоре».
 *
 * Про сроки, а не про результаты: «просрочен» — это факт о списке человека, а
 * не суждение о его здоровье. Числа приложение не оценивает вовсе.
 */
function описатьАнализы(labs: LabTest[], regimens: Regimen[], now: number): string {
  if (labs.length === 0) return 'ничего не заведено'
  const горят = labsDue(labs, regimens, now)
  if (горят.length > 0) return `сдать: ${горят.map((t) => t.name).join(', ')}`
  const ближайший = labs
    .map((t) => ({ t, когда: nextDue(t, regimens, now) }))
    .filter((x): x is { t: LabTest; когда: number } => x.когда !== null)
    .sort((a, b) => a.когда - b.когда)[0]
  if (!ближайший) return `${labs.length} ${plural(labs.length, 'анализ', 'анализа', 'анализов')}, без срока`
  return `${ближайший.t.name} — ${describeDue(ближайший.t, regimens, now)?.toLowerCase() ?? ''}`
}

function showRemoval(el: HTMLDivElement | null) {
  el?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
}

const UNDO_WINDOW = 30_000
const deletedAt = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
})

const СКРЫТЫЕ_ИНСТРУМЕНТЫ = ['memo', 'labs', 'notifications'] as const

type TabKey = (typeof TABS)[number]['key'] | (typeof TOOLS)[number]['key'] | (typeof СКРЫТЫЕ_ИНСТРУМЕНТЫ)[number]

/** Разделы из шапки: они ложатся поверх вкладки, а не заменяют её. */
const ИНСТРУМЕНТЫ = new Set<string>([...TOOLS.map((item) => item.key), ...СКРЫТЫЕ_ИНСТРУМЕНТЫ])

function PeriodPicker({ value, onChange }: { value: PeriodKey; onChange: (next: PeriodKey) => void }) {
  // `--fill` — равные доли и перенос подписи. В проекте он заведён ровно на
  // случай крупного системного шрифта, но этот переключатель его не
  // использовал: при 130 % «Всё время» начинало выходить за край.
  return (
    <div className="segmented segmented--fill" role="group" aria-label="Период">
      {PERIODS.map((item) => (
        <button key={item.key} aria-pressed={value === item.key} onClick={() => onChange(item.key)}>
          {item.label}
        </button>
      ))}
    </div>
  )
}

export default function App() {
  const [measurements, setMeasurements] = useState<Measurement[]>([])
  const [medicines, setMedicines] = useState<Medicine[]>([])
  const [regimens, setRegimens] = useState<Regimen[]>([])
  const [labs, setLabs] = useState<LabTest[]>([])
  /**
   * «Сейчас» с точностью до минуты.
   *
   * Сроки анализов считаются от этого значения, а `Date.now()` в разметке —
   * новое число на каждую отрисовку: мемоизация внутри экрана обнулялась бы
   * при каждом нажатии.
   */
  const минута = Math.floor(Date.now() / 60_000) * 60_000
  // Расчёты запасов зависят от календарного дня, а не от каждого рендера.
  // Пересчитываемся ровно на местной полуночи и при возвращении приложения из
  // фона, чтобы длительный сон телефона не оставлял вчерашний прогноз.
  const [appDay, setAppDay] = useState(() => startOfDay(Date.now()))
  const [courseStopRevision, setCourseStopRevision] = useState(0)
  useEffect(() => {
    const refreshDay = () => {
      const today = startOfDay(Date.now())
      setAppDay(current => current === today ? current : today)
    }
    const next = new Date(appDay)
    next.setDate(next.getDate() + 1)
    next.setHours(0, 0, 0, 0)
    const timer = window.setTimeout(refreshDay, Math.max(1, next.getTime() - Date.now() + 1))
    window.addEventListener('focus', refreshDay)
    document.addEventListener('visibilitychange', refreshDay)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refreshDay)
      document.removeEventListener('visibilitychange', refreshDay)
    }
  }, [appDay])
  // `stoppedAt` is an exact instant, unlike course end dates. Invalidate stock
  // warnings at the next stop time and when returning from the background.
  useEffect(() => {
    const refreshCourseState = () => setCourseStopRevision(value => value + 1)
    const now = Date.now()
    const nextStop = regimens
      .map(course => course.stoppedAt)
      .filter((at): at is number => at !== undefined && at > now)
      .sort((a, b) => a - b)[0]
    const timer = nextStop === undefined
      ? undefined
      : window.setTimeout(refreshCourseState, Math.min(2_147_483_647, Math.max(1, nextStop - now + 1)))
    window.addEventListener('focus', refreshCourseState)
    document.addEventListener('visibilitychange', refreshCourseState)
    return () => {
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('focus', refreshCourseState)
      document.removeEventListener('visibilitychange', refreshCourseState)
    }
  }, [regimens, courseStopRevision])
  /** Ошибка записи оставляет дневник доступным. Ошибка чтения при запуске показана отдельно. */
  const [saveFailed, setSaveFailed] = useState<string | ProfileChangedError | null>(null)
  const { settings, settingsRef, setSettings, updateSettings, retrySettings } = useDiarySettings(setSaveFailed)
  const [joiningFromPhone, setJoiningFromPhone] = useState(false)
  const [familyMergeNotice, setFamilyMergeNotice] = useState<string | null>(null)
  const [courseSavedNotice, setCourseSavedNotice] = useState<{ person: string; text: string } | null>(null)
  const [courseDraftOwner, setCourseDraftOwner] = useState<string | null>(null)
  const [cabinetPerson, setCabinetPerson] = useState<string | null>(null)
  const [period, setPeriod] = useState<PeriodKey>('30d')
  const [periodNow, setPeriodNow] = useState(() => Date.now())
  // Срок таймера может наступить между минутными обновлениями «Сегодня».
  // Обновляем план в этот момент и после возврата из фона, без секундного
  // опроса всего приложения.
  useEffect(() => {
    let next = Infinity
    for (const timer of settings.glucoseTimers ?? []) {
      if (timer.cancelledAt === undefined && timer.dueAt > periodNow) next = Math.min(next, timer.dueAt)
    }
    if (!Number.isFinite(next)) return
    const wait = Math.max(1, Math.min(2_147_483_647, next - Date.now() + 1))
    const id = window.setTimeout(() => setPeriodNow(Date.now()), wait)
    return () => window.clearTimeout(id)
  }, [periodNow, settings.glucoseTimers])
  useEffect(() => {
    const refreshPeriod = () => { if (document.visibilityState === 'visible') setPeriodNow(Date.now()) }
    const timer = window.setInterval(refreshPeriod, 60_000)
    window.addEventListener('focus', refreshPeriod)
    document.addEventListener('visibilitychange', refreshPeriod)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshPeriod)
      document.removeEventListener('visibilitychange', refreshPeriod)
    }
  }, [])
  /**
   * Где человек находится — стек экранов, а не одна вкладка.
   *
   * Дно стека всегда нижняя вкладка; разделы из шапки и подэкраны настроек
   * ложатся поверх. Из этого следует поведение аппаратной «Назад»: она снимает
   * верхний узел, а когда снимать нечего — сворачивает приложение. Раньше
   * глубины не существовало вовсе, и «Назад» из середины настроек выбрасывала
   * человека на рабочий стол.
   */
  const [stack, setStack] = useState<Stack>(() => rootStack('overview'))
  const stackRef = useRef<Stack>(stack)
  stackRef.current = stack
  /** Растёт при повторном нажатии на активную вкладку — сигнал разделу вернуться в начало. */
  const [rootSignal, setRootSignal] = useState(0)
  /** Стартовый экран из настроек применяется один раз, после загрузки данных. */
  const started = useRef(false)
  /** Приложение открылось нажатием по напоминанию — стартовый экран не навязываем. */
  const openedByReminder = useRef(false)
  /** День из напоминания: экран приёма обязан открыться именно на нём. */
  const [reminderDay, setReminderDay] = useState<number | null>(null)
  const [identityRevision, setIdentityRevision] = useState(0)
  const [archiveRequest, setArchiveRequest] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const showOnboarding = ready && !settings.onboarded && measurements.length === 0 && medicines.length === 0
  /** Хранилище не ответило. Молчать нельзя: экран «Загрузка…» висел бы вечно. */
  const [storageFailed, setStorageFailed] = useState(false)
  const [undo, setUndo] = useState<{ reading: Measurement; owner: string } | null>(null)
  const [restoring, setRestoring] = useState(false)
  const removalSequence = useRef(0)
  // ReturnType, а не number: в браузере таймер это число, в Node — объект.
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  /**
   * Какой экран показывать. Раздел из шапки лежит поверх вкладки, поэтому,
   * пока он открыт, показывается он, а вкладка ждёт под ним и получает
   * человека обратно по «Назад».
   */
  const инструмент = [...stack].reverse().find((node) => node.kind === 'sub' && ИНСТРУМЕНТЫ.has(node.sub))
  const tab = ((инструмент && инструмент.kind === 'sub' ? инструмент.sub : tabOf(stack)) || 'overview') as TabKey
  const orbit = settings.interfaceStyle === 'orbit'
  const concept = isConceptStyle(settings.interfaceStyle)
  const conceptRef = useRef(concept)
  conceptRef.current = concept
  const contemporary = settings.interfaceStyle === 'modern' || concept
  const rememberedRoutes = useRef<Partial<Record<DestinationGroup, string>>>({})
  rememberedRoutes.current[groupOf(tab)] = tab

  /**
   * Какой подэкран настроек открыт и чей человек внутри «Людей».
   *
   * Узел настроек лежит на стеке первым, подэкран — вторым: путь читается как
   * «intake/settings/backup». Значение приходит сюда, а не хранится в самих
   * настройках, потому что на подэкран ведут глубокие ссылки с «Обзора», где
   * настройки ещё не отрисованы.
   */
  // С конца, а не с начала: на стеке может лежать «settings/family/backup», и
  // первый найденный подэкран — это тот, с которого ушли, а не тот, что открыт.
  // Кнопка «К копии дневника» на экране «Семья» из-за этого не открывала ничего.
  const узелПодэкрана = [...stack]
    .reverse()
    .find((node, i, arr) => node.kind === 'sub' && arr.length - 1 - i > 0 && !ИНСТРУМЕНТЫ.has(node.sub))
  const подэкранНастроек =
    узелПодэкрана && узелПодэкрана.kind === 'sub' && (SUBSCREENS as readonly string[]).includes(узелПодэкрана.sub)
      ? (узелПодэкрана.sub as Subscreen)
      : null
  const узелЧеловека = stack.find((node) => node.kind === 'person')
  const открытыйЧеловек = узелЧеловека?.id
  const settingsRegion = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ready && tab === 'settings') settingsRegion.current?.focus({ preventScroll: true })
  }, [ready, tab, подэкранНастроек, открытыйЧеловек])

  /**
   * Открыть экран выбранного человека прямо из баннера «нет кнопки прибора».
   * Одно нажатие вместо «Настройки → Люди → нужный человек».
   */
  const кНастройкамЧеловека = useCallback(() => {
    const кто = activePersonOf(settingsRef.current)
    setStack([
      ...rootStack(tabOf(stackRef.current)),
      { kind: 'sub', sub: 'settings' },
      { kind: 'sub', sub: 'people' },
      ...(кто ? [{ kind: 'person', id: кто.id } as Node] : []),
    ])
  }, [])

  /** Шаг знакомства: тоже узел стека, чтобы «Назад» возвращала на первый шаг. */
  const узелШага = stack.find((node) => node.kind === 'step')
  const шагЗнакомства: 1 | 2 = узелШага && узелШага.kind === 'step' && узелШага.step === 2 ? 2 : 1

  /** Что открыто поверх аптечки. Форма выше карточки: из неё возвращаются в карточку. */
  const узелКарточки = stack.find((node) => node.kind === 'card')
  const узелФормы = stack.find((node) => node.kind === 'form')
  const открытаяКоробка =
    узелКарточки && узелКарточки.kind === 'card' ? { id: узелКарточки.id, edit: узелКарточки.edit } : null
  const открытаяФорма = узелФормы && узелФормы.kind === 'form' ? { id: узелФормы.id } : null
  const узелКурса = stack.find((node) => node.kind === 'regimen')
  const открытыйКурс =
    узелКурса && узелКурса.kind === 'regimen' ? { id: узелКурса.id, medicineId: узелКурса.medicineId, repeatFromId: узелКурса.repeatFromId, personId: узелКурса.personId, returnTo: узелКурса.returnTo, guided: узелКурса.guided } : null

  const courseMedicine = stack.find(node => node.kind === 'courseMedicine')

  /**
   * Открыть раздел. Нижняя вкладка заменяет стек целиком, раздел из шапки
   * ложится поверх текущей вкладки — «Назад» из настроек вернёт туда, откуда
   * человек в них зашёл, а не на «Обзор».
   */
  const setTab = useCallback((key: TabKey) => {
    setStack((текущий) => {
      if (!ИНСТРУМЕНТЫ.has(key)) return rootStack(key)
      if (conceptRef.current && key === 'settings') {
        const settingsIndex = текущий.findIndex(node => node.kind === 'sub' && node.sub === 'settings')
        return settingsIndex < 0 ? [...текущий, { kind: 'sub', sub: 'settings' }]
          : текущий.slice(0, settingsIndex + 1)
      }
      const firstTool = текущий.findIndex(node => node.kind === 'sub' && ИНСТРУМЕНТЫ.has(node.sub))
      // Keep the editor beneath tools. Back from appearance returns to the
      // same card/course rather than rebuilding its route from the root.
      return [...(firstTool < 0 ? текущий : текущий.slice(0, firstTool)), { kind: 'sub', sub: key } as Node]
    })
  }, [])

  /**
   * Идущий гайд-курс.
   *
   * Живёт здесь, а не в настройках, откуда его запускают: курс сам открывает
   * разделы и лежит поверх всего приложения, включая нижнюю навигацию.
   */
  const [курс, setКурс] = useState<string | null>(null)
  /** Идёт объединение людей — показываем полосу занятости. */
  const [слияние, setСлияние] = useState(false)
  // Ссылка, а не значение: `назад` подписана на системную кнопку один раз, и
  // пересобирать её на каждую смену шага нельзя — подписка бы копилась.
  const курсRef = useRef<string | null>(курс)
  курсRef.current = курс
  // Обязательно `useMemo`: `tourByKey` собирает курс заново на каждый вызов, а
  // курс сам просит открыть раздел — новый объект на каждую перерисовку дал бы
  // бесконечный круг «сменили раздел → перерисовка → снова сменили раздел».
  const идущийКурс = useMemo(
    () => (курс ? tourByKey(курс, settings, {
      reminders: platform().reminders.isSupported(),
      modern: settings.interfaceStyle === 'modern',
      concept: isConceptStyle(settings.interfaceStyle),
    }) : null),
    [курс, settings],
  )

  /** Открыть что-то поверх текущего экрана: карточку, форму, подэкран. */
  const открыть = useCallback((node: Node) => setStack((текущий) => push(текущий, node)), [])

  /**
   * Коробка из другого раздела: с «Обзора» и из списка покупок.
   *
   * Стек собирается целиком, а не кладётся поверх текущего: «Назад» из карточки
   * обязана вернуть в аптечку, где эта коробка лежит, а не на «Обзор», где её
   * уже нет в списке — она же только что перестала заканчиваться.
   */
  const открытьКоробку = useCallback(
    (id: string) => setStack([...rootStack('cabinet'), { kind: 'card', id, edit: 'left' }]),
    [],
  )

  /** Снять уровень. `false` — снимать нечего, платформа свернёт приложение. */
  const назад = useCallback(() => {
    // Курс снимается раньше листов и экранов: он лежит поверх всего, и
    // системная «Назад» при нём означает «хватит подсказок», а не «на уровень
    // выше в приложении, которое сейчас не видно».
    if (курсRef.current !== null) {
      setКурс(null)
      return true
    }
    // Открытый лист выбора снимается первым. Пока подписан слушатель
    // `backButton`, WebView своё поведение не применяет, и системная «Назад»
    // до `<dialog>` не доходит: без этой строки лист висел бы поверх экрана,
    // а нажатие уносило человека на уровень выше — проверено на Mate 60 Pro.
    const лист = Array.from(document.querySelectorAll('dialog[open]')).at(-1)
    if (лист instanceof HTMLDialogElement || document.querySelector('form[data-busy="true"]') || closeBackLayer()) {
      if (лист instanceof HTMLDialogElement && лист.dataset.busy !== 'true') лист.close()
      // Browser Back already consumed one history entry, but the page
      // beneath the dialog, busy form or editor still needs its own Back.
      platform().nav.sync(depthOf(stackRef.current))
      return true
    }
    const current = stackRef.current.at(-1)
    if (current?.kind === 'regimen' && current.returnTo) { setStack(rootStack(current.returnTo)); return true }
    const следующий = pop(stackRef.current)
    if (!следующий) return false
    setStack(следующий)
    return true
  }, [])

  // Единственное место, где приложение узнаёт о системной «Назад». Слот один:
  // накопить подписки при перерисовке нельзя, иначе одно нажатие снимало бы
  // несколько уровней разом.
  useEffect(() => platform().nav.onBack(назад), [назад])

  // Единственное место, где о глубине узнаёт платформа: забыть вызов негде.
  useEffect(() => platform().nav.sync(depthOf(stack)), [stack])

  useEffect(() => {
    /**
     * Хранилище может не ответить вовсе: другая вкладка держит обновление схемы,
     * браузер вытеснил базу, приватный режим запретил её. Запрос при этом не
     * падает, а просто молчит — без срока приложение остаётся на «Загрузка…»
     * навсегда, и человек думает, что потерял все записи.
     */
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('хранилище не ответило')), 8000),
    )

    Promise.race([
      Promise.all([getAllMeasurements(), loadDiarySettings(), getAllMedicines(), getAllRegimens(), getAllLabs()]),
      timeout,
    ]).then(async ([stored, loaded, pills, курсы, анализы]) => {
      setMeasurements(stored)
      setMedicines(pills)
      setRegimens(курсы)
      setLabs(анализы)
      // Дневник сахара включается сам, если данные по нему уже есть.
      setSettings(loaded.trackGlucose || stored.some(isGlucose) ? { ...loaded, trackGlucose: true } : loaded)
      // Стартовый экран применяется один раз при загрузке: дальше человек
      // переключается сам, и возвращать его к «своему» экрану было бы навязчиво.
      //
      // Нажатие по уведомлению — тоже «дальше»: приложение при этом запускается
      // с нуля, и система отдаёт событие раньше, чем дочитывается база. Без
      // этой оговорки человек, нажавший на напоминание, попадал не на экран
      // приёма, а на «Обзор» — и не понимал, куда делась таблетка.
      if (!started.current) {
        started.current = true
        const стартовый = toTab(loaded.startTab, TABS.map((item) => item.key))
        if (стартовый && !openedByReminder.current) setTab(стартовый as TabKey)
      }
      // Владелец проставляется явно, а не выводится на лету.
      //
      // Препараты, заведённые до появления людей, ничьи. Пока человек один, это
      // незаметно, а на втором превращается в вопрос без ответа: чья коробка.
      // Разбирать это, когда людей уже двое, поздно — и человек, и приложение
      // одинаково не знают.
      //
      // Свёртка истории — там же: препарат, который перестали отмечать, иначе
      // не свернулся бы никогда, а история нужна именно у него.
      //
      // Отметки живут шестьдесят дней. Препарат, который перестали отмечать,
      // иначе не свернулся бы никогда: свёртка живёт в обработчике отметки, а
      // отметок больше нет. Ровно у него история и нужна — врач спрашивает про
      // курс, который закончился.
      await (async () => {
        // Человека у курса проставляем и чиним: пусто у курсов, разобранных из
        // коробок, заведённых до появления людей, а указывать на удалённого он
        // может после удаления. Оба случая ведут к первому в списке — ровно
        // это и обещает окно подтверждения при удалении.
        /*
         * Человека проставляем только пустому курсу, и только ему.
         *
         * Пусто бывает ровно в одном случае: коробку завели до появления
         * людей, и при разборе брать человека было неоткуда. Это и чиним.
         *
         * Раньше здесь же «чинился» курс, указывающий на кого-то, кого нет в
         * списке, — его переводили первому. Так нельзя: список людей приходит
         * из настроек, а настройки при неудачном стечении могут оказаться
         * неполными, и тогда эта строка молча переписывает человека у половины
         * курсов. На живом дневнике это однажды и случилось: пять курсов
         * сменили владельца без единого нажатия.
         *
         * Что станет с курсами удалённого человека, решает само удаление —
         * там, где человек это видит и подтверждает (`People.tsx`).
         */
        const первый = loaded.people?.[0]?.id ?? null
        const обработанные = курсы.map((r) => {
          const свёрнут = foldHistory(r, Date.now())
          return !свёрнут.person && первый ? { ...свёрнут, person: первый } : свёрнут
        })
        const изменились = обработанные.filter((r, i) => r !== курсы[i])
        // Курс без коробки показывать не из чего, а в базе он мешает: следующий
        // обмен разнесёт его по семье снова. Коробку удалили — уходит и курс.
        const осиротевшие = orphanRegimens(pills, обработанные)
        if (изменились.length === 0 && осиротевшие.length === 0) return
        const originals = new Map(курсы.map(course => [course.id, course]))
        for (const item of изменились) await putRegimen(item, false, false, { expected: originals.get(item.id)! }).catch(() => undefined)
        for (const item of осиротевшие) await deleteRegimen(item.id).catch(() => undefined)
        setRegimens(await getAllRegimens())
      })()
      // Startup maintenance must finish before queued notification actions
      // or UI writes can modify the same courses.
      setReady(true)
    }).catch(() => setStorageFailed(true))
    return () => clearTimeout(undoTimer.current)
  }, [])

  // Тему ставит и скрипт в index.html — до первой отрисовки. Здесь она
  // приводится в соответствие с настройками: они главный источник истины.
  /*
   * Оформление применяется только после того, как настройки прочитаны.
   *
   * Раньше эффект срабатывал и на монтировании — с умолчаниями, потому что
   * база читается асинхронно. А умолчания это «как в системе» и «обычный
   * размер»: применение стирало и атрибуты, уже поставленные скриптом в
   * index.html, и дубликат в localStorage, из которого тот скрипт читает.
   * Экран мигал, а закройся приложение до конца загрузки — выбор пропадал
   * совсем. До готовности трогать нечего: скрипт всё поставил верно.
   */
  useEffect(() => {
    if (!ready) return
    applyTheme(settings.theme)
  }, [ready, settings.theme])

  useEffect(() => {
    // Onboarding previews its own unsaved selection. Reapplying the stored
    // defaults here would overwrite that preview on the first production render.
    if (!ready || showOnboarding) return
    applyDisplay(settings.textScale, settings.density, settings.interfaceStyle)
  }, [ready, showOnboarding, settings.textScale, settings.density, settings.interfaceStyle])

  const refresh = useCallback(async () => setMeasurements(await getAllMeasurements()), [])
  const refreshMedicines = useCallback(async () => {
    const [коробки, курсы, анализы] = await Promise.all([getAllMedicines(), getAllRegimens(), getAllLabs()])
    setMedicines(коробки)
    setRegimens(курсы)
    setLabs(анализы)
  }, [])

  // A read failure after a committed transaction is not a failed save.
  // Show the committed result locally. Retrying the write would duplicate it.
  const afterMeasurement = useCallback(async (committed: (rows: Measurement[]) => Measurement[]) => {
    try {
      await refresh()
    } catch {
      setMeasurements(committed)
      setSaveFailed('refresh-after-save')
    }
  }, [refresh])

  const handleAdd = useCallback(
    async (item: Measurement, owner: string | undefined) => {
      // Записанное руками принадлежит тому, чей дневник открыт: кнопка прибора
      // здесь ни при чём, её могли и не назначать вовсе.
      // Отказ хранилища здесь показывался только для лекарств; измерение
      // молча пропадало, а экран показывал старое. Тот же баннер и здесь.
      const committed = { ...item, ...(owner ? {person: owner} : {}), updatedAt: Date.now() }
      try {
        await putMeasurements([committed], false, true)
        setSaveFailed(null)
      } catch (caught) {
        setSaveFailed(caught instanceof Error ? caught.message : String(caught))
        throw caught
      }
      await afterMeasurement(rows => [...rows.filter(row => row.id !== item.id), committed].sort((a, b) => a.ts - b.ts))
    },
    [afterMeasurement],
  )

  const handleImport = useCallback(
    async (incoming: Measurement[], stats?: import('./types').MeasurementImportStats) => {
      const added = await addNewMeasurements(incoming, true, stats)
      await refresh()
      return added.length
    },
    [refresh],
  )

  // Dismiss immediately on a profile switch, including a deletion still
  // waiting for IndexedDB. Never reuse the previous profile's undo action.
  useEffect(() => {
    removalSequence.current++
    clearTimeout(undoTimer.current)
    setUndo(null)
  }, [settings.activePerson])

  const handleDelete = useCallback(
    async (victim: Measurement) => {
      const { id } = victim
      const owner = settings.activePerson
      if (!owner || (victim.person && victim.person !== owner)) throw new ProfileChangedError()
      const sequence = ++removalSequence.current
      try {
        await deleteMeasurement(id, victim, owner)
        setSaveFailed(null)
      } catch (caught) {
        setSaveFailed('measurement-delete-failed')
        // После конфликта заново открывать нужно уже актуальную строку.
        await refresh().catch(() => undefined)
        throw caught
      }
      await afterMeasurement(rows => rows.filter(row => row.id !== id))
      if (sequence !== removalSequence.current || settingsRef.current.activePerson !== owner) return
      setUndo({ reading: victim, owner })
      clearTimeout(undoTimer.current)
      // Полминуты, а не восемь секунд. Баннер стоит в потоке страницы, ничего
      // собой не закрывает, и лишнее время ему ничего не стоит. А вот восьми
      // секунд человеку в семьдесят пять не хватает: заметить строку, понять,
      // что удалил не то, и дотянуться — это дольше.
      undoTimer.current = setTimeout(() => setUndo(null), UNDO_WINDOW)
    },
    [refresh, afterMeasurement, settings.activePerson],
  )

  /**
   * Правка записи. Идентификатор не меняется даже при правке времени — и это
   * важно: повторная выгрузка с прибора пропускает записи, чьи идентификаторы
   * уже есть, поэтому исправление переживёт следующую синхронизацию.
   */
  const handleUpdate = useCallback(
    async (next: Measurement, expected: Measurement) => {
      const owner = settings.activePerson
      if (!owner || settingsRef.current.activePerson !== owner || (expected.person && expected.person !== owner)) {
        throw new ProfileChangedError()
      }
      const committed = { ...next, updatedAt: Date.now() }
      try {
        await putMeasurements([committed], false, true, expected, owner)
        setSaveFailed(null)
      } catch (caught) {
        setSaveFailed(caught instanceof Error ? caught.message : String(caught))
        await refresh().catch(() => undefined)
        throw caught
      }
      await afterMeasurement(rows => rows.map(row => row.id === next.id ? committed : row).sort((a, b) => a.ts - b.ts))
    },
    [afterMeasurement, refresh, settings.activePerson],
  )

  const handleUndo = useCallback(async () => {
    if (!undo || restoring || settingsRef.current.activePerson !== undo.owner) return
    setRestoring(true)
    // Не `putMeasurements`: та не пускает обратно то, у чего есть надгробие, а
    // надгробие только что поставило удаление. Кнопка из-за этого молча не
    // работала — баннер закрывался, запись не возвращалась.
    try {
      // Legacy records follow a device button. Pin the owner at deletion
      // so reassignment of that button cannot restore to the wrong diary.
      await restoreMeasurement({ ...undo.reading, person: undo.owner })
      setUndo(current => current === undo ? null : current)
      await afterMeasurement(rows => rows)
    } catch (error) {
      setSaveFailed(error instanceof Error ? error.message : 'Не удалось восстановить запись')
    } finally {
      setRestoring(false)
    }
  }, [undo, restoring, afterMeasurement])

  const handleClearAll = useCallback(async () => {
    await clearMeasurements()
    await refresh()
    setUndo(null)
  }, [refresh])

  /** Курсы — из ссылки: обработчик анализа не должен пересоздаваться от них. */
  const regimensRef = useRef(regimens)
  regimensRef.current = regimens

  /**
   * Восстановление из резервной копии. В отличие от импорта измерений, здесь
   * возвращается всё, что человек вводил руками: дневник, аптечка, настройки.
   *
   * Слияние только добавляющее. Копия — снимок прошлого, и перезаписывать ею
   * то, что уже есть на этом устройстве, значит откатывать более свежие правки.
   */
  const handleRestore = useCallback(
    async (incoming: ImportResult) => {
      const before = settingsRef.current
      const restored = await platform().storage.restoreBackup(incoming, before)
      invalidateOnlineIdentity()
      setIdentityRevision(value => value + 1)
      // Commit is confirmed. Update the UI together; no second settings write.
      setMeasurements(restored.measurements)
      setMedicines(restored.medicines)
      setRegimens(restored.regimens)
      setLabs(restored.labs)
      setSettings(prev => {
        const newer = Object.fromEntries(Object.entries(prev).filter(([key, value]) => value !== before[key as keyof SettingsData]))
        return normalizeSettings({ ...restored.settings, ...newer })
      })
      return { added: restored.added, medicines: restored.addedMedicines, settingsRestored: restored.settingsRestored }
    },
    [],
  )

  /**
   * Сохранить коробку: что лежит в шкафу. Курс пишется своим обработчиком.
   *
   * Возвращает идентификатор: у новой коробки он появляется здесь, а аптечке
   * он нужен, чтобы открыть её карточку — оттуда заводят курс приёма.
   */
  const handleSaveMedicine = useCallback(
    async (item: Medicine, expected?: Medicine): Promise<string> => {
      const id = item.id || newMedicineId()
      try {
        const { box: saved, linked } = await saveMedicineEdit({ ...item, id }, expected)
        setMedicines(current => [...current.filter(item => item.id !== id), saved])
        setRegimens(current => [...current.filter(row => row.medicineId !== id), ...linked])
        setSaveFailed(null)
      } catch (caught) {
        await refreshMedicines().catch(() => undefined)
        setSaveFailed(caught instanceof Error ? caught.message : String(caught))
        // Пробрасываем дальше: форма обязана остаться открытой и сказать своё.
        throw caught
      }
      return id
    },
    [refreshMedicines],
  )

  /**
   * Сохранить курс приёма.
   *
   * Отдельно от коробки с 0.42.0, когда курс уехал на свой экран. Коробку
   * курс не трогает вовсе: она уже лежит в аптечке, иначе выбрать её в форме
   * было бы не из чего.
   */
  const handleSaveRegimen = useCallback(
    async (курс: Regimen, expected: Regimen | null, medicine?: Medicine, continuation?: Regimen) => {
      try {
        // День заведения проставляется здесь и только здесь — в единственном
        // месте, где курс появляется. Без него расписание распространилось бы
        // на всё прошлое, и свежий курс показал бы пропуски за два месяца
        // назад.
        const человек = курс.person || activePersonOf(settingsRef.current)?.id || ''
        const now = Date.now()
        const saved = курс.id
          ? { ...курс, person: человек, updatedAt: Math.max(now, (expected?.updatedAt ?? 0) + 1) }
          : { ...курс, id: newRegimenId(now), person: человек, since: now, updatedAt: now }
        await putRegimen(saved, false, true, { expected, medicine, continuation })
        // A confirmed write is already success. Do not turn a later read
        // failure into “not saved” and let a retry duplicate the course.
        setRegimens(current => [...current.filter(item => item.id !== saved.id && item.id !== continuation?.id),
          saved, ...(continuation ? [continuation] : [])])
        setSaveFailed(null)
      } catch (caught) {
        // Обновляем также остаток и напоминания. Черновик хранится отдельно
        // до явного выбора пользователя в форме.
        if (caught instanceof RegimenConflictError) await refreshMedicines().catch(() => undefined)
        else setSaveFailed(caught instanceof Error ? caught.message : String(caught))
        throw caught
      }
    },
    [refreshMedicines],
  )

  const handleCreatePerson = async (draft: SettingsData['people'][number]) => {
    // Проверяем тот состав семьи, который видел человек. Хранилище повторно
    // сверяет его в одной транзакции с добавлением и выбором профиля.
    const origin = stackRef.current
    const before = settings
    if (settingsRef.current.people !== before.people) throw new ProfileChangedError()
    let saved: SettingsData
    try {
      saved = await saveSettingsChange(before, {
        ...before, people: [...before.people, draft], activePerson: draft.id,
      })
    } catch (error) {
      if (error instanceof ProfileChangedError) {
        const fresh = await loadSettings()
        if (settingsRef.current === before) setSettings(fresh)
      }
      throw error
    }
    setSettings(prev => prev === before ? saved : prev.people !== before.people ? prev : {
      ...prev, people: saved.people, activePerson: prev.activePerson === before.activePerson ? draft.id : prev.activePerson,
    })
    if (settingsRef.current.activePerson === draft.id) setCabinetPerson(draft.id)
    setStack(current => current === origin ? replaceTop(current, { kind: 'person', id: draft.id }) : current)
  }

  /** Удаляем только пустой профиль; записи никогда не меняют владельца автоматически. */
  const handleDeletePerson = useCallback(
    async (who: string) => {
      const next = await deletePerson(who, settingsRef.current)
      invalidateOnlineIdentity()
      setIdentityRevision(value => value + 1)
      setSettings(next)
    },
    [],
  )

  /** Прекратить приём, сохранив назначение и историю до этого момента. */
  const handleStopRegimen = useCallback(
    async (course: Regimen) => {
      const now = Date.now()
      if (regimenFinished(course, now, stageOn(course, now))) return
      await handleSaveRegimen({ ...course, stoppedAt: now, legacySchedule: undefined,
        scheduleUpdatedAt: Math.max(now, (course.scheduleUpdatedAt ?? course.updatedAt ?? 0) + 1) }, course)
    },
    [handleSaveRegimen],
  )

  const handleSaveLab = useCallback(
    async (item: LabTest, expected: LabTest | null) => {
      try {
        // Дату, посчитанную от конца курса, закрепляем в самой записи: иначе
        // после удаления курса заморозка вернёт не её, а то, что стояло в форме.
        await putLab(withResolvedDue(item, regimensRef.current), true, true, expected)
        setSaveFailed(null)
      } catch (caught) {
        // Keep the draft and let the editor compare it with the latest lab.
        await refreshMedicines().catch(() => undefined)
        throw caught
      }
      // A failure to refresh after a committed result must not invite a second insert.
      await refreshMedicines().catch(() => setSaveFailed('refresh-after-save'))
    },
    [refreshMedicines],
  )

  const handleDeleteLab = useCallback(
    async (expected: LabTest, photoIds: readonly string[]) => {
      try {
        await deleteLab(expected.id, { expected, photoIds })
        setSaveFailed(null)
      } catch (caught) {
        await refreshMedicines().catch(() => undefined)
        window.dispatchEvent(new Event('diary-photos-changed'))
        throw caught
      }
      await refreshMedicines().catch(() => setSaveFailed('refresh-after-save'))
    },
    [refreshMedicines],
  )

  /**
   * Снимок бланка. Уменьшение здесь, а не в хранилище: с камеры приходит
   * двенадцать мегапикселей, и класть их в базу целиком значит съесть память
   * телефона за десяток бланков.
   */
  const handleAddPhoto = useCallback(async (test: LabTest, file: File) => {
    const уменьшенный = await shrink(file)
    await putLabPhoto({
      id: newPhotoId(Date.now()),
      labId: test.id,
      day: startOfDay(Date.now()),
      blob: уменьшенный.blob,
      width: уменьшенный.width,
      height: уменьшенный.height,
      bytes: уменьшенный.bytes,
    })
  }, [])

  const handleDeletePhoto = useCallback(async (id: string) => {
    await deleteLabPhoto(id)
  }, [])

  const [glucoseReminderHint, setGlucoseReminderHint] = useState<string | null>(null)
  const [timerNotice, setTimerNotice] = useState<string | null>(null)
  const handleMealTimer = useCallback(async (regimenId: string, kind: MealTimer['kind'], planned: number, owner: string) => {
    const course = (await getAllRegimens()).find(r => r.id === regimenId)
    const medicine = course && (await getAllMedicines()).find(m => m.id === course.medicineId)
    const now = Date.now()
    if (!course || !medicine || (course.stoppedAt !== undefined && now >= course.stoppedAt)) return
    // В очереди могло остаться нажатие прежнего владельца курса.
    if (redirectPerson(owner, settingsRef.current.mergedPeople) !== course.person) {
      setTimerNotice('Владелец курса изменился. Таймер не запущен. Проверьте назначение.')
      return
    }
    if (kind === 'dose' && course.taken?.includes(planned)) return
    const actual = kind === 'eat' ? course.intakeState?.[String(planned)]?.at : now
    if (kind === 'eat' && (!course.taken?.includes(planned) || !actual)) return
    updateSettings(prev => {
      const timers = reconcileMealTimers(prev.mealTimers ?? [], [course], prev.mergedPeople, now)
      const timer = createMealTimer(course, medicine.name, kind, now, timers, actual ?? now, planned)
      if (!timer || timers.some(t => t.id === timer.id)) return prev
      return {...prev, mealTimers: [...timers.filter(t => t.dueAt > now - 7*86400000),{...timer, plannedAt: planned}]}
    })
    if (!reminderPeopleOf(settingsRef.current).includes(course.person)) { setTimerNotice('Таймер сохранён. Напоминания для этого человека выключены на этом устройстве. Включить их можно в настройках напоминаний.'); return }
    if (!platform().reminders.isSupported()) setTimerNotice('В браузере таймер показывает отсчёт без звука. Для звукового сигнала, в том числе при закрытом приложении, используйте версию для Android.')
    if (platform().reminders.isSupported() && await platform().reminders.permission() !== 'granted') { const permission = await platform().reminders.requestPermission(); if (permission !== 'granted') setTimerNotice('Таймер сохранён. Чтобы он напомнил при закрытом приложении, разрешите уведомления в настройках телефона.') }
  }, [updateSettings])

  const handleGlucoseTimer = useCallback(async () => {
    const person = settingsRef.current.activePerson
    if (!person) return
    updateSettings(prev => {
      const timers = prev.glucoseTimers ?? []
      const now = Date.now()
      const timer = createGlucoseTimer(person, now, timers)
      if (timers.some(t => t.id === timer.id)) return prev
      return {...prev, glucoseTimers: [...timers.filter(t => t.dueAt > now-7*86400000), timer]}
    })
    if (!reminderPeopleOf(settingsRef.current).includes(person)) { setTimerNotice('Таймер сохранён. Напоминания для этого человека выключены на этом устройстве.'); return }
    if (!platform().reminders.isSupported()) { setTimerNotice('В браузере доступен отсчёт без звука. Для напоминания при закрытом приложении используйте Android.'); return }
    try {
      if (await platform().reminders.permission() !== 'granted' && await platform().reminders.requestPermission() !== 'granted') setTimerNotice('Чтобы напоминание пришло при закрытом приложении, разрешите уведомления в настройках телефона.')
    } catch { setTimerNotice('Таймер сохранён. Проверьте разрешение уведомлений в настройках телефона.') }
  }, [updateSettings])

  /**
   * Отметить или снять отметку приёма.
   *
   * Препарат читается из хранилища, а не берётся из пропса экрана. Пропс —
   * слепок последней отрисовки, и два нажатия подряд собирали новое состояние
   * из одного и того же слепка: вторая отметка строилась на препарате без
   * первой и стирала её. Особенно верно для «Принял всё», где нажатие одно, а
   * отметок несколько.
   */
  const performMarkTaken = useCallback(
    async (regimenId: string, plannedTs: number, undo: boolean, owner: string, expectedDose?: string) => {
      const [cabinet, курсы] = await Promise.all([getAllMedicines(), getAllRegimens()])
      const курс = курсы.find((r) => r.id === regimenId)
      const коробка = курс && cabinet.find((item) => item.id === курс.medicineId)
      if (!курс || !коробка || курс.person !== owner) throw new ProfileChangedError('Назначение или владелец изменились. Проверьте план приёма.')
      const slots = dosesOn(dosing(коробка, курс), plannedTs, Date.now())
      const slot = slots.find(row => undo ? row.takenAt === plannedTs : plannedAt(plannedTs, row.time) === plannedTs)
      if (!slot) throw new Error('Время приёма изменилось. Проверьте расписание.')
      // Пока отметка ждала очереди, фоновый обмен мог изменить саму дозу.
      if (expectedDose && expectedDose !== doseKey([dosing(коробка, курс)], startOfDay(plannedTs), slot.time)) {
        throw new Error('Назначение изменилось. Проверьте состав приёма.')
      }
      if (!undo && slot.takenAt !== null && slot.takenAt !== plannedTs) return
      if (!undo && курс.taken?.includes(plannedTs) && (курс.intakeState?.[String(plannedTs)]?.at ?? 0) > 0) {
        if (курс.meal === 'before' && курс.mealMinutes && startOfDay(plannedTs) === startOfDay(Date.now())) await handleMealTimer(regimenId, 'eat', plannedTs, owner)
        return
      }
      const now = Date.now()
      try {
        if (undo) {
          await putRegimen(undoTaken(курс, plannedTs), true, true, { expected: курс })
          updateSettings(prev => ({ ...prev, mealTimers: (prev.mealTimers ?? []).map(timer => timer.regimenId === regimenId && timer.plannedAt === plannedTs && timer.kind === 'eat' && !timer.cancelledAt ? {...timer, cancelledAt: now} : timer) }))
        } else {
          // Расход считается по всем курсам этой коробки: из одной упаковки
          // могут принимать двое, и остаток у них общий.
          const соседи = dosings([коробка], курсы.filter((r) => r.medicineId === коробка.id))
          const { box, regimen } = markTakenAt(коробка, курс, соседи, plannedTs, now)
          await putIntake(regimen, box !== коробка ? box : undefined, { expected: курс, medicine: коробка })
          updateSettings(prev => ({...prev, mealTimers: (prev.mealTimers ?? []).map(timer => timer.regimenId === regimenId && timer.plannedAt === plannedTs && timer.kind === 'dose' && !timer.cancelledAt ? {...timer, cancelledAt: now} : timer)}))
          if (курс.meal === 'before' && курс.mealMinutes && startOfDay(plannedTs) === startOfDay(now)) {
            try { await handleMealTimer(regimenId, 'eat', plannedTs, owner) }
            catch { setTimerNotice('Приём сохранён. Не удалось проверить таймер — попробуйте запустить его кнопкой под препаратом.') }
          }
        }
        setSaveFailed(null)
      } catch (caught) {
        await refreshMedicines().catch(() => undefined)
        throw caught
      }
      await refreshMedicines()
    },
    [refreshMedicines, handleMealTimer, updateSettings],
  )

  // Serialize shared-stock writes and coalesce repeated taps on the same dose.
  const markQueue = useRef<Promise<void>>(Promise.resolve())
  const pendingMarks = useRef(new Map<string, Promise<void>>())
  const handleMarkTaken = useCallback((id: string, planned: number, undo: boolean, owner: string, expectedDose?: string) => {
    const key = JSON.stringify([owner, id, planned, undo])
    const pending = pendingMarks.current.get(key)
    if (pending) return pending
    const work = markQueue.current.catch(() => undefined).then(() => performMarkTaken(id, planned, undo, owner, expectedDose))
      .catch(error => {
        setSaveFailed(error instanceof Error ? error.message : String(error))
        throw error
      })
    markQueue.current = work
    pendingMarks.current.set(key, work)
    void work.then(() => pendingMarks.current.delete(key), () => pendingMarks.current.delete(key))
    return work
  }, [performMarkTaken])
  const handleManualMealTimer = useCallback((id: string, kind: MealTimer['kind'], planned: number) => {
    const owner = settingsRef.current.activePerson
    const work = markQueue.current.catch(() => undefined).then(() => handleMealTimer(id, kind, planned, owner))
    markQueue.current = work
    return work
  }, [handleMealTimer])


  /**
   * Убрать коробку из аптечки — вместе со всеми курсами, которые из неё пьют.
   *
   * Оставить курс сиротой нельзя: показывать назначение без препарата не из
   * чего, а следующий семейный обмен разнёс бы его по телефонам снова.
   */
  const handleDeleteMedicine = useCallback(
    async (expected: Medicine, reviewed: readonly Regimen[]) => {
      try {
        await deleteMedicineWithCourses(expected, reviewed)
        setRegimens(current => current.filter(row => row.medicineId !== expected.id))
        setMedicines(current => current.filter(row => row.id !== expected.id))
        setSaveFailed(null)
      } catch (error) {
        await refreshMedicines().catch(() => undefined)
        throw error
      }
    },
    [refreshMedicines],
  )


  /**
   * Развёрнутые предупреждения прячутся на неделю.
   *
   * Баннер, висящий до устранения причины, доносит ровно один раз: дальше его
   * перестают читать, и в тот день, когда он окажется важным, не заметят.
   * Точка на кнопке при этом остаётся — сигнал никуда не девается.
   */
  const nudgeHidden = useMemo(
    () => ({
      backup: Date.now() < (settings.nudgesUntil?.backup ?? 0),
      cabinet: Date.now() < (settings.nudgesUntil?.cabinet ?? 0),
      reminders: Date.now() < (settings.nudgesUntil?.reminders ?? 0),
    }),
    [settings.nudgesUntil],
  )

  const snoozeNudge = useCallback(
    (kind: 'backup' | 'cabinet' | 'reminders') => {
      const until = Date.now() + 7 * 24 * 60 * 60 * 1000
      updateSettings((prev) => ({
        ...prev,
        nudgesUntil: { ...prev.nudgesUntil, [kind]: until },
      }))
    },
    [updateSettings],
  )

  const applyAccount = useCallback(async () => {
    const before = settingsRef.current
    const [readings, pills, courses, results, shared] = await Promise.all([
      getAllMeasurements(), getAllMedicines(), getAllRegimens(), getAllLabs(), loadSettings(),
    ])
    const roster = (s: SettingsData) => s.people.map(p => p.id).sort().join('|')
    if (roster(before) !== roster(shared)) {
      invalidateOnlineIdentity()
      setIdentityRevision(value => value + 1)
      setCabinetPerson(null)
    }
    setMeasurements(readings)
    setMedicines(pills)
    setRegimens(courses)
    setLabs(results)
    setSettings(prev => prev === before ? shared : prev)
    window.dispatchEvent(new Event('diary-cgm-changed'))
    window.dispatchEvent(new Event('diary-photos-changed'))
  }, [setSettings, settingsRef])
  const account = useAccount(ready && !showOnboarding, applyAccount)
  const backup = useBackup(measurements, medicines, regimens, labs, settings, updateSettings, ready, account.status.connected)

  /*
   * Обновление без магазина.
   *
   * Приложение раздаётся файлом, и до сих пор обновиться можно было только
   * получив APK от владельца. На семье из нескольких телефонов это значит, что
   * часть из них вечно на старой версии — а старая ломает обмен (§24б) и
   * молчит об этом.
   */
  const обновление = useUpdate(ВЕРСИЯ)

  /**
   * Семейный обмен: читаем копии других телефонов при каждом открытии.
   *
   * Свой файл при этом пишет обычная автокопия — отдельного канала для «своего»
   * не нужно, это тот же файл, который человек уже выбрал.
   */
  const family = useFamilySync({
    ready,
    accountActive: account.status.connected,
    settings,
    onSettings: updateSettings,
    /*
     * Всё состояние — одним блоком, как на стартовой загрузке.
     *
     * Прежде здесь стояли два `await` подряд: `refresh()`, потом
     * `refreshMedicines()`. Это два раздельных рендера, и между ними экран
     * заведомо рассогласован — измерения уже новые, курсы ещё старые, а если
     * перед тем ещё и записаны новые люди, то и люди новые при старых курсах.
     * Ровно в такое окно и попала чужая карточка «Сегодня» (BACKLOG §24и).
     */
    onChanged: async (people) => {
      const [изм, коробки, курсы, анализы] = await Promise.all([
        getAllMeasurements(),
        getAllMedicines(),
        getAllRegimens(),
        getAllLabs(),
      ])
      setMeasurements(изм)
      setMedicines(коробки)
      setRegimens(курсы)
      setLabs(анализы)
      if (people) updateSettings((prev) => ({ ...prev, people: [
        ...prev.people,
        ...people.filter(p => !prev.people.some(local => local.id === p.id) && !prev.mergedPeople?.[p.id]),
      ] }))
    },
  })

  /**
   * Чем приложение занято прямо сейчас — одной строкой под шапкой.
   *
   * Порядок важен: сначала то, ради чего человек ждёт (чтение чужих копий при
   * открытии), потом фоновое (запись своей копии). Двух строк сразу быть не
   * должно — мелькание хуже молчания.
   */
  const занятость = слияние
    ? 'Объединяю людей…'
    : family.busy
      ? 'Идёт чтение записей семьи…'
      : backup.busy
        ? 'Сохраняется копия дневника…'
        : null

  // Напоминания живут здесь, а не на экране настроек: расписание правится в
  // аптечке, и пересобирать набор надо в тот же момент, а не при следующем
  // заходе в настройки.
  /**
   * «Принял» нажато прямо в уведомлении.
   *
   * Отмечаются все препараты этого приёма, у которых отметки ещё нет: в
   * уведомлении они перечислены вместе, и человек, нажимая одну кнопку, имеет
   * в виду именно их. Отметка ставится на **назначенное** время, а не на
   * текущее, — иначе повтор в 8:45 записался бы отдельным приёмом.
   */
  /** Объединить двух людей по состоянию базы на момент транзакции. */
  const handleMergePeople = useCallback(async (loser: string, winner: string, reviewed?: readonly Measurement[]) => {
    // Сотни записей меняют владельца и получают свежую отметку правки: на
    // медленном телефоне это заметная пауза, и молчать про неё нельзя.
    setСлияние(true)
    try {
      invalidateOnlineIdentity()
      setIdentityRevision(value => value + 1)
      const nextSettings = await mergePeopleData(reviewed
        ? { loser, winner, dropMeasurements: true, expectedMeasurements: reviewed }
        : { loser, winner }, settingsRef.current)
      setSettings(nextSettings)
      try { await refresh(); await refreshMedicines() }
      catch { setFamilyMergeNotice('Объединение сохранено, но не удалось обновить экран. Закройте и снова откройте приложение.') }
    } catch (error) {
      if (error instanceof ProfileChangedError) await refresh().catch(() => undefined)
      throw error
    } finally {
      setСлияние(false)
    }
  }, [])

  const handleReminderTaken = useCallback(
    async (day: number, slot: string, person?: string, expected?: string | null) => {
      const minutes = parseTime(slot)
      if (minutes === null) return
      // День приводим к местной полуночи заново. Уведомление несёт момент,
      // посчитанный в том поясе, где оно ставилось; после перелёта или перевода
      // часов простое сложение дало бы время из другого дня, и отметка легла бы
      // не на тот приём.
      const planned = momentOf(new Date(day), minutes)
      const now = Date.now()

      // Аптечка читается из хранилища, а не берётся из состояния экрана.
      //
      // Это не перестраховка. Нажатие «Принял» на заблокированном экране
      // запускает приложение с нуля, и система отдаёт удержанное событие
      // раньше, чем успевает прочитаться база: в состоянии в этот момент
      // пустой список, цикл не делает ни одного оборота, отметка не ставится,
      // а следом приходят три повтора «приём не отмечен». То есть главный
      // сценарий, ради которого кнопка и делалась, молча не работал.
      const [коробки, курсы] = await Promise.all([getAllMedicines(), getAllRegimens()])
      const cabinet = dosings(коробки, курсы)

      // Уведомление теперь на человека: отмечаем только его таблетки. Раньше
      // одно «Принял» ставило отметку каждому, у кого таблетка на это время, —
      // сын отмечал отцовский Метформин, а повторы к отцу не приходили.
      //
      // Люди читаются из хранилища по той же причине, что и аптечка: на
      // холодном старте действие приходит раньше, чем прочитаны настройки, и
      // в состоянии ещё пустой список — фильтр по человеку не нашёл бы никого.
      const настройки = await loadSettings()
      const { people } = настройки
      // Карточку могли показать до объединения людей: она несёт идентификатор,
      // которого больше нет, и без перецепки «Принял» по ней молча не отметил
      // бы ничего.
      const owner = person === undefined
        ? (people.length === 1 ? people[0].id : null)
        : redirectPerson(person, настройки.mergedPeople)
      if (!owner || !people.some(p => p.id === owner) || !settingsRef.current.people.some(p => p.id === owner)) {
        // Старую карточку без владельца нельзя приписать активному дневнику.
        setTimerNotice('Приём не отмечен. Не удалось определить владельца напоминания. Проверьте дневник.')
        if (person === undefined) setTab('intake')
        return
      }
      // Открываем именно проверенный дневник, в том числе при отказе записи.
      // День и экран меняются вместе, иначе эффект ухода с «Приёма» сбросит дату.
      updateSettings(prev => prev.people.some(p => p.id === owner) ? { ...prev, activePerson: owner } : prev)
      setReminderDay(startOfDay(day))
      setTab('intake')
      const items = medicinesForReminder(cabinet, people, slot, day, now, owner)
      if (!expected || expected !== doseKey(items, day, slot) || startOfDay(day) !== day ||
        !настройки.remindersOn || !reminderPeopleOf(настройки).includes(owner)) {
        setTimerNotice('Приём не отмечен. Напоминание устарело. Проверьте состав и дозировки.')
        return
      }
      for (const приём of items) {
        await handleMarkTaken(приём.regimenId, planned, false, owner, doseKey([приём], day, slot))
      }
    },
    [handleMarkTaken, setTab, updateSettings],
  )

  /**
   * Коробка вместе с курсом — то, чем оперирует расписание.
   *
   * Считается один раз на отрисовку: экраны спрашивают об этом десятки раз, а
   * складывать два списка в каждом значило бы складывать их по-разному.
   */
  const приёмы = useMemo(() => dosings(medicines, regimens), [medicines, regimens])

  /*
   * Кому напоминать измерить давление. Свой переключатель, а не общий: курс
   * измерений бывает у того, кто таблеток не пьёт вовсе.
   *
   * Через `useMemo` — не ради скорости: без него массив новый на каждую
   * отрисовку, и внести его в зависимости эффекта было бы нельзя. А без этого
   * напоминания об измерении не обновлялись вовсе: у того, кто не принимает
   * лекарств, ни одна зависимость эффекта не менялась ни от нового измерения,
   * ни от правки расписания, ни от самого переключателя.
   */
  const subjects = useMemo(
    () => (settings.measureRemindOn ? measureSubjects(settings, measurements, Date.now()) : []),
    [settings, measurements],
  )

  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [timerHistoryFromReminder, setTimerHistoryFromReminder] = useState(false)
  const [openIntakePart, setOpenIntakePart] = useState<DayPart | null>(null)
  const resolvedMedicines = useMemo(() => medicines.map(m => ({ ...m, defaultSupplyWarningDays: settings.supplyWarningDays ?? 7, defaultExpiryWarningDays: settings.expiryWarningDays ?? 7 })), [medicines, settings.supplyWarningDays, settings.expiryWarningDays])
  const notificationsNow = Date.now()
  const selectedReminderPeople = useMemo(() => reminderPeopleOf(settings), [settings.people, settings.reminderPeople, settings.mergedPeople])
  // Сразу исключаем чужой таймер из экрана и очереди уведомлений. Сохраняем
  // отмену и после загрузки или семейного обмена, даже если оповещения выключены.
  const mealTimers = useMemo(() => settings.mealTimers?.length
    ? reconcileMealTimers(settings.mealTimers, regimens, settings.mergedPeople, Date.now())
    : settings.mealTimers, [settings.mealTimers, settings.mergedPeople, regimens])
  useEffect(() => {
    if (!ready || mealTimers === settings.mealTimers) return
    updateSettings(prev => prev.mealTimers === settings.mealTimers && prev.mergedPeople === settings.mergedPeople
      ? { ...prev, mealTimers } : prev)
  }, [ready, mealTimers, settings.mealTimers, settings.mergedPeople, updateSettings])
  const validTimers = (mealTimers ?? []).filter(timer => timer.cancelledAt === undefined &&
    settings.people.some(p => p.id === timer.person) &&
    regimens.some(r => r.id === timer.regimenId && (r.stoppedAt === undefined ||
      (notificationsNow < r.stoppedAt && (timer.kind === 'eat' || timer.dueAt < r.stoppedAt)))))
  const validGlucoseTimers = (settings.glucoseTimers ?? []).filter(t => t.cancelledAt === undefined && settings.people.some(p => p.id === t.person))
  const glucoseNotificationTimers = validGlucoseTimers.filter(t => selectedReminderPeople.includes(t.person))
  const notificationTimers = validTimers.filter(t => selectedReminderPeople.includes(t.person))
  // Filter recipients, not consumption: a shared pack still serves every course.
  const stockEvents = useMemo(() => {
    const now = Date.now()
    const relevantStock = stockOf(resolvedMedicines, приёмы).filter(item => item.intakes.some(c => selectedReminderPeople.includes(c.person) && !regimenFinished(c, now, stageOn(c, now))))
    return stockEntries(relevantStock, now, settings.notificationHistory ?? [])
  }, [appDay, courseStopRevision, resolvedMedicines, приёмы, selectedReminderPeople, settings.notificationHistory])
  const reminderName = (id: string) => settings.people.length > 1
    ? distinctName(settings.people, settings.people.find(p => p.id === id)) : undefined
  const extraReminders = [
    ...glucoseNotificationTimers.filter(t => t.dueAt > notificationsNow).map(t => glucoseTimerReminder(t, reminderName(t.person))),
    ...notificationTimers.filter(t => t.dueAt > notificationsNow).map(t => timerReminder(t, reminderName(t.person))),
    ...(settings.remindersOn ? stockReminders(stockEvents, notificationsNow) : []),
  ]
  const doseEvents = settings.remindersOn ? doseEntries(приёмы.filter(c => selectedReminderPeople.includes(c.person)), notificationsNow) : []
  const eventsKey = JSON.stringify([...stockEvents, ...notificationTimers.map(timerEntry), ...glucoseNotificationTimers.map(glucoseTimerEntry), ...doseEvents])
  useEffect(() => {
    if (!ready) return
    updateSettings(prev => {
      const active = [...stockEvents, ...notificationTimers.map(timerEntry), ...glucoseNotificationTimers.map(glucoseTimerEntry), ...doseEvents]
      const byId = new Map((prev.notificationHistory ?? []).filter(e => e.at <= Date.now() || active.some(a => a.id === e.id)).map(e => [e.id,e]))
      active.forEach(e => {
        const prior = byId.get(e.id)
        if (!prior) byId.set(e.id, e)
        else if (e.kind === 'timer' && prior.person !== e.person) byId.set(e.id, { ...prior, person: e.person })
      })
      const history = [...byId.values()].sort((a,b) => b.at-a.at).slice(0,300)
      return JSON.stringify(history) === JSON.stringify(prev.notificationHistory ?? []) ? prev : {...prev, notificationHistory: history}
    })
  }, [eventsKey, ready, updateSettings])


  useReminders({
    selectedPeople: selectedReminderPeople,
    extraReminders,
    // Выбор напоминаний независим от открытого сейчас дневника.
    medicines: приёмы,
    // Кому напоминать измерить давление. Свой переключатель, а не общий:
    // курс измерений бывает у того, кто таблеток не пьёт вовсе.
    subjects: subjects,
    // Анализы всех, а не только выбранного: телефон один на семью.
    labs,
    regimens,
    enabled: settings.remindersOn,
    people: settings.people,
    sound: settings.reminderSound,
    repeat: settings.remindersRepeat,
    ready,
    onOpen: (day, about, owner) => {
      skipForReminder()
      const id = redirectPerson(owner, settingsRef.current.mergedPeople)
      if (owner && (!id || !settingsRef.current.people.some(p => p.id === id))) return
      if (id) updateSettings(prev => ({ ...prev, activePerson: id }))
      openedByReminder.current = true
      setReminderDay(startOfDay(day))
      /*
       * Ведём туда, куда позвали.
       *
       * Раньше любое нажатие открывало экран приёма таблеток — и то, что
       * звало измерить давление, и то, что звало сдать анализ. Человек нажимал
       * на «Измерить давление» и попадал в список таблеток.
       *
       * Род `undefined` — карточка из сборки, где его ещё не было: такие
       * ведём как приём, это прежнее поведение.
       */
      setTimerHistoryFromReminder(about === 'timer')
      if (about === 'timer') setNotificationsOpen(true)
      if (about === 'glucose') setGlucoseReminderHint(id ?? settingsRef.current.activePerson ?? null)
      setTab(about === 'glucose' ? 'glucose' : about === 'stock' ? 'cabinet' : about === 'measure' ? 'bp' : about === 'lab' ? 'labs' : 'intake')
    },
    // Третий аргумент — человек. Замыкание из двух параметров совместимо по типу,
    // и TypeScript не заметил бы потерю: проверка сквозной проводки — в тестах
    // `medicinesForReminder`, а не здесь.
    onTaken: (day, slot, person, expected) => {
      skipForReminder()
      openedByReminder.current = true
      void handleReminderTaken(day, slot, person, expected).catch(error => {
        setSaveFailed(error instanceof Error ? error.message : String(error))
      })
    },
  })

  /**
   * Кого показываем и какой памятью прибора он пользуется.
   *
   * Память — свойство человека, а не он сам: тонометр помнит двоих, а людей в
   * дневнике может быть больше. У кого памяти нет, у того дневник давления
   * пустой, и это нормальное состояние — лекарства и приём у него работают как
   * у всех.
   */
  const person = useMemo(() => activePersonOf(settings), [settings])
  const openMeasurement = useMeasurementNavigation(stack, setStack, tab, person?.id)
  useEffect(() => {
    if (tab !== 'glucose' || person?.id !== glucoseReminderHint) setGlucoseReminderHint(null)
  }, [tab, person?.id, glucoseReminderHint])
  const profileName = person ? distinctName(settings.people, person) : 'Я'
  const linx = useLinxLive(account.status, !!account.background?.enabled, person?.id ?? '', profileName)
  const courseOwner = settings.people.find(p => p.id === (courseDraftOwner ?? открытыйКурс?.personId))
  const cabinetPersonId = settings.people.some((p) => p.id === cabinetPerson) ? cabinetPerson : null

  /*
   * Пора ли спрашивать, чей это телефон.
   *
   * Ждём конца обмена: пока чужие файлы читаются, состав семьи ещё неполон, и
   * человек выбирал бы себя из половины списка. Отложенный ответ живёт до
   * перезапуска — вопрос вернётся сам.
   */
  /** Закрыли вопрос, не ответив: до перезапуска молчим, при следующем спросим. */
  const [отложилиЧей, setОтложилиЧей] = useState(false)
  const спроситьЧей = !отложилиЧей && (joiningFromPhone || (!family.busy && shouldAskWhose(settings)))
  const { opening, skipForReminder } = useDayOpening(ready && !showOnboarding,
    orbit && tab === 'overview' && !спроситьЧей && !идущийКурс && !слияние && !notificationsOpen
      ? person?.id ?? null : null)
  const deviceUser = deviceUserOf(person)

  /**
   * Цели — человека, а не дневника.
   *
   * Отчёт для врача уходит из приложения на бумаге, и считать в нём проценты
   * по чужой норме нельзя: у жены может быть 130/80 там, где у мужа 140/90.
   * У кого личных цифр нет, берутся общие — как было до этой версии.
   */
  const targets = useMemo(() => targetsOf(person, settings), [person, settings])
  const glucoseTargets: GlucoseTargets = useMemo(() => glucoseTargetsOf(person, settings), [person, settings])

  /**
   * Курсы приёма выбранного человека.
   *
   * Отбор живёт в ядре и на «человека нет» отвечает пустым списком — см.
   * `intakesOfPerson`. Здесь он стоял встроенным и отдавал в этом случае курсы
   * всех, то есть чужие приёмы под своим именем.
   */
  const myIntakes = useMemo(() => intakesOfPerson(приёмы, person?.id ?? null), [приёмы, person])

  /** Анализы выбранного человека. Пока человек один — все. */
  const myLabs = useMemo(() => labsOf(labs, person?.id ?? null), [labs, person])

  /** Аптечка дома целиком: коробка с 0.27.0 ничья, её курсы — рядом. */
  const stock = useMemo(() => stockOf(resolvedMedicines, приёмы), [resolvedMedicines, приёмы])

  /**
   * Тревоги аптечки — по коробкам, которые касаются этого человека.
   *
   * Это его курсы и коробки, которые не принимает никто: просроченная пачка в
   * общем шкафу — дело каждого, а чужой кончающийся препарат — нет. Точка на
   * вкладке и баннер горят у того, кто открыт; считать их по всему дому
   * значило звать человека разобраться с чужим лекарством, а своё при этом
   * молчало бы.
   */
  const myStock = useMemo(
    () =>
      person
        ? stock.filter((s) => s.intakes.length === 0 || s.intakes.some((п) => п.person === person.id))
        : stock,
    [stock, person],
  )
  const cabinetNow = useMemo(() => Date.now(), [stock, cabinetPersonId, appDay, courseStopRevision])
  const cabinetStock = useMemo(() => stockForPerson(stock, cabinetPersonId, cabinetNow), [stock, cabinetPersonId, cabinetNow])
  const cabinetBuyingStock = useMemo(() => stockForPerson(stock, cabinetPersonId, cabinetNow, true), [stock, cabinetPersonId, cabinetNow])
  const cabinetMetrics = useMemo(() => ({
    alerts: countAlerts(cabinetStock, cabinetNow),
    restock: restockList(cabinetBuyingStock, cabinetNow).length,
  }), [cabinetStock, cabinetBuyingStock, cabinetNow])

  /**
   * Всё, что ждёт решения, — одним списком, и каждое дело знает своё место.
   *
   * Пометки считались порознь: одна на шапке «Настроек», две на нижних
   * вкладках, каждая от своего условия. Цепочка от этого рвалась — копия
   * зажигала шапку, а внутри девять строк выглядели одинаково, и куда идти,
   * человек не знал. Теперь список один, а шапка, вкладки, строки настроек и
   * полоса аптечки спрашивают его про своё место.
   *
   * Считаем по своим записям: точка на «Приёме» у жены горела от отцовской
   * таблетки, пока счёт шёл по всей семье.
   */
  const внимание = useMemo(
    () =>
      attentionOf({
        backup: backup.warning,
        namesakes: namesakesOf(settings.people),
        // Отложенный выпуск тоже светится, но тихо — только в настройках.
        // Карточка на «Обзоре» после «Не сейчас» уходит, и найти её иначе
        // было бы негде: ровно та потеря, ради которой цепочка и заводится.
        updates: обновление.свежие.length,
        ...cabinetMetrics,
        pending: pendingToday(myIntakes.filter((п) => !п.autoDeduct), минута),
      }),
    [backup.warning, settings.people, обновление.свежие.length, cabinetMetrics, myIntakes, минута],
  )

  /**
   * Записи выбранного человека.
   *
   * У записей, сделанных с 0.8.0, есть человек — они принадлежат ему, даже
   * если кнопку прибора потом переназначили. У прежних поля нет, и они
   * по-прежнему следуют за кнопкой: так же, как до этой версии.
   */
  const mine = useMemo(() => person ? measurements.filter(m =>
    confirmedReadingOwner(settings.people, m) === person.id) : [],
    [measurements, settings.people, person],
  )
  const ambiguousMemory = deviceUser !== null && settings.people.filter(p => p.deviceUser === deviceUser).length > 1
    && measurements.some(m => !m.person && m.user === deviceUser)
  const [correction, setCorrection] = useState<{
    reading: Measurement; owner: string; route: string; deletable: boolean
  } | null>(null)
  const activeCorrection = orbit && correction && correction.owner === person?.id &&
    correction.route === pathOf(stack) ? correction : null
  useEffect(() => {
    if (correction && !activeCorrection) setCorrection(null)
  }, [correction, activeCorrection])
  function openOrbitEdit(reading: Measurement, deletable = false) {
    if (orbit && person && mine.includes(reading)) {
      setCorrection({ reading, owner: person.id, route: pathOf(stack), deletable })
    }
  }

  const bpAll = useMemo(() => mine.filter(isBp), [mine])
  const pressurePlan = measurePlanOf(person, settings)
  const pressureToday = pressurePlan ? courseToday(pressurePlan, bpAll.map(reading => reading.ts), минута) : null
  const glucoseAll = useMemo(() => mine.filter(isGlucose), [mine])

  const scopedNow = useMemo(() => Date.now(), [periodNow, period, bpAll, glucoseAll])
  const bpScoped = useMemo(() => filterByPeriod(bpAll, period, scopedNow), [bpAll, period, scopedNow])
  const glucoseScoped = useMemo(() => filterByPeriod(glucoseAll, period, scopedNow), [glucoseAll, period, scopedNow])

  const summary = useMemo(
    () => summarize(bpScoped, targets.sys, targets.dia),
    [bpScoped, targets],
  )
  const glucoseSummary = useMemo(() => summarizeGlucose(glucoseScoped, glucoseTargets), [glucoseScoped, glucoseTargets])

  const latestBp = bpAll.length ? bpAll[bpAll.length - 1] : null
  const showGlucose = (settings.trackGlucose || glucoseAll.length > 0) && settings.sections.glucose

  const online = useOnline({
    owner: ready && !спроситьЧей && !showOnboarding && !слияние ? person?.id ?? null : null,
    revision: identityRevision, records: mine, bp: settings.sections.bp, glucose: showGlucose, orbit,
  })
  const archivePoint = online.archive?.points[0]
  useEffect(() => { if (tab !== 'glucose') setArchiveRequest(null) }, [tab, person?.id])

  /**
   * Видимые разделы нижней строки.
   *
   * Состав меняется только прямым действием в настройках — исчезающие и
   * появляющиеся вкладки сбивают с толку сильнее, чем лишний пункт. Скрыть
   * можно любой раздел, включая обзор: он собран из сводок давления и сахара и
   * при выключенных дневниках пуст.
   *
   * Пустым список стать не должен — настройки не отдают последний раздел. Но
   * файл резервной копии приходит снаружи, и если в нём выключено всё, лучше
   * показать обзор, чем приложение без единой вкладки.
   */
  const shownTabs = TABS.filter((item) =>
    item.section === 'glucose' ? showGlucose : settings.sections[item.section],
  )
  const visibleTabs = shownTabs.length > 0 ? shownTabs : TABS.filter((item) => item.key === 'overview')
  const conceptRoutes = [...visibleTabs.map(item => item.key), 'labs', 'report', 'memo', 'settings', 'sync', 'guide', 'notifications']
  const selectConceptGroup = (group: DestinationGroup) => {
    if (group === 'today') { setReminderDay(null); setTab('overview'); setRootSignal(value => value + 1); return }
    if (groupOf(tab) === group) {
      if (stack.length > 1) {
        if (ИНСТРУМЕНТЫ.has(tab)) setTab(tab)
        else setStack(rootStack(tab))
      }
      else setRootSignal(value => value + 1)
      return
    }
    setTab(defaultRoute(group, conceptRoutes, rememberedRoutes.current[group]) as TabKey)
  }
  const navAttention = Object.fromEntries(
    [...visibleTabs, ...TOOLS].map(item => [item.key, attentionIn(внимание, item.key)?.title]),
  )

  /**
   * Если раздел спрятали прямо из-под ног, уходим на первый оставшийся.
   *
   * Без этого человек остаётся на экране, которого больше нет в навигации:
   * содержимое видно, а вернуться некуда — ни одна вкладка не подсвечена.
   * То же при стартовом экране, указывающем на скрытый раздел.
   */
  // Скрытые инструменты (памятка) тоже существуют, хоть кнопки в шапке у них
  // и нет: без этой проверки открытие памятки сбрасывало человека на «Обзор».
  const tabExists =
    (concept && tab === 'overview') ||
    visibleTabs.some((item) => item.key === tab) ||
    TOOLS.some((item) => item.key === tab) ||
    (СКРЫТЫЕ_ИНСТРУМЕНТЫ as readonly string[]).includes(tab)
  const fallbackTab = visibleTabs[0].key
  useEffect(() => {
    if (!tabExists) setStack(rootStack(fallbackTab))
  }, [tabExists, fallbackTab])

  /**
   * День из напоминания живёт ровно один заход на «Приём».
   *
   * Раньше он не сбрасывался никогда: нажав на вечернее уведомление о вчерашнем
   * приёме, человек попадал во вчера — и попадал туда снова каждый раз, когда
   * возвращался на «Приём» с другой вкладки. Экран инициализируется этим днём
   * при монтировании, а переход между вкладками его размонтирует.
   */
  const наПриёме = tab === 'intake'
  useEffect(() => {
    if (!наПриёме) setTimerHistoryFromReminder(false)
  }, [наПриёме])
  useEffect(() => {
    if (!наПриёме && reminderDay !== null) {
      setReminderDay(null)
      openedByReminder.current = false
    }
  }, [наПриёме, reminderDay])

  // Коробка могла исчезнуть, пока человек был в её карточке: восстановление из
  // копии применяет чужие удаления. Оставить его на экране пустой карточки
  // нельзя, а показывать «препарат не найден» незачем — возвращаем к списку.
  const идентификаторыКоробок = medicines.map((item) => item.id).join(',')
  // Курс — тоже узел стека, и исчезнуть он может так же: обмен принёс чужое
  // «больше не принимаю», а человек стоит в его правке.
  const идентификаторыКурсов = regimens.map((item) => item.id).join(',')
  useEffect(() => {
    setStack((текущий) => {
      const есть = new Set(идентификаторыКоробок ? идентификаторыКоробок.split(',') : [])
      const курсы = new Set(идентификаторыКурсов ? идентификаторыКурсов.split(',') : [])
      return prune(текущий, (node) =>
        node.kind === 'card'
          ? есть.has(node.id)
          : node.kind === 'form'
            ? node.id === null || есть.has(node.id)
            : node.kind === 'regimen'
              ? node.repeatFromId ? курсы.has(node.repeatFromId) : node.id === null || курсы.has(node.id)
              : true,
      )
    })
  }, [идентификаторыКоробок, идентификаторыКурсов])
  const periodLabel = PERIODS.find((p) => p.key === period)?.label ?? ''
  // Имя пациента в отчёте — имя человека, а не подпись кнопки на приборе.
  // «Я» именем в документе не считается: в отчёте, который несут врачу, это
  // выглядит так, будто дневник вели не глядя. Отчёт попросит вписать имя.
  const patientName = person ? distinctName(settings.people, person) : 'Пользователь'

  // Знакомство — до всего остального, но только на пустом дневнике: тому, кто
  // обновился с записями, знакомиться не с чем, и показывать ему анкету значит
  // спрашивать о том, что он уже решил.
  if (showOnboarding) {
    return (
      <Onboarding
        settings={settings}
        onApply={(patch) => {
          updateSettings((prev) => ({ ...prev, ...patch }))
          // Знакомство кончилось — стек начинается заново, с выбранного
          // раздела. Иначе шаг знакомства остался бы под приложением, и первое
          // нажатие «Назад» уходило бы в пустоту.
          setStack(rootStack(toTab(patch.startTab, TABS.map((item) => item.key)) ?? tabOf(stackRef.current)))
        }}
        шаг={шагЗнакомства}
        onШаг={(next) => (next === 1 ? назад() : открыть({ kind: 'step', step: next }))}
      />
    )
  }

  if (storageFailed) {
    return (
      <div className="app">
        <header className="topbar">
          <div className="topbar__title">
            <h1>{concept ? ROUTE_LABELS[tab] || 'Дневник здоровья' : 'Дневник здоровья'}</h1>
          </div>
        </header>
        <div className="card">
          <div className="card__head">
            <h2>Не удалось открыть хранилище</h2>
          </div>
          <p style={{ margin: '0 0 var(--space-4)' }}>
            Браузер не отдал сохранённые записи. Чаще всего это значит, что дневник открыт ещё в одной вкладке и она
            держит базу — закройте лишние вкладки и попробуйте снова.
          </p>
          <p className="muted" style={{ margin: '0 0 var(--space-4)' }}>
            Записи при этом никуда не делись. Если повторится и после перезапуска браузера — восстановите дневник из
            резервной копии: приложение читает её обычным файлом.
          </p>
          <button className="btn btn--primary" onClick={() => window.location.reload()}>
            Попробовать снова
          </button>
        </div>
      </div>
    )
  }

  if (!ready) {
    return (
      <div className="app">
        <header className="topbar">
          <div className="topbar__title">
            <h1>{concept ? ROUTE_LABELS[tab] || 'Дневник здоровья' : 'Дневник здоровья'}</h1>
          </div>
        </header>
        {/* Полоса, а не одно слово: на телефоне отца дневник открывается не
            мгновенно, и статичное «Загрузка…» неотличимо от зависшего экрана. */}
        <Working label="Открываю дневник…" />
      </div>
    )
  }

  /**
   * Отказ хранилища при записи — на весь экран, поверх любой вкладки.
   *
   * Показывается везде, а не только там, где нажали: человек мог нажать
   * «Принял» и уйти на другую вкладку, а приём при этом не сохранился.
   */
  const saveBanner = (
    <Reveal open={saveFailed !== null}>
      <div className="no-print" role="alert" style={{ paddingBottom: 'var(--space-3)' }}>
        <Banner tone={saveFailed === 'refresh-after-save' ? 'warning' : 'critical'}>
          <b>{saveFailed === 'refresh-after-save' ? 'Изменение сохранено' : saveFailed === 'settings' ? 'Настройки не сохранились' : 'Последнее изменение не сохранилось'}</b>
          <div style={{ marginTop: 4 }}>
            {saveFailed === 'refresh-after-save'
              ? 'Не удалось обновить весь список. Откройте дневник заново. Повторять запись не нужно.'
              : saveFailed === 'settings'
              ? 'Изменение пока действует в открытом приложении. Повторите сохранение: после закрытия оно может потеряться.'
              : saveFailed === 'measurement-delete-failed'
              ? 'Удаление отменено. Проверьте владельца и запись в истории.'
              : saveFailed instanceof ProfileChangedError
              ? saveFailed.message
              : saveFailed?.startsWith('Назначение или владелец изменились') || saveFailed?.startsWith('Время приёма изменилось')
              ? saveFailed
              : 'Проверьте, что изменилось в дневнике. Если запись не появилась, повторите действие.'}
          </div>
          {saveFailed === 'settings' && <button className="btn btn--sm" onClick={() => {
            void retrySettings()
          }}>Повторить сохранение</button>}
          <button className="btn btn--sm" style={{ marginTop: 'var(--space-3)' }} onClick={() => setSaveFailed(null)}>
            Понятно
          </button>
        </Banner>
      </div>
    </Reveal>
  )

  const undoBanner = undo && undo.owner === person?.id && (tab === undo.reading.kind || tab === 'intake') && (
    <div key={undo.reading.id} className="removed-reading no-print" role="status"
      ref={showRemoval}>
      <Banner tone="info">
        <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
          <span>Запись удалена. {profileName} · {isBp(undo.reading) ? 'давление' : 'сахар'} · {deletedAt.format(undo.reading.ts)}</span>
          <button type="button" className="btn" onClick={handleUndo} disabled={restoring}>
            {restoring ? 'Возвращаем…' : 'Вернуть'}
          </button>
        </div>
      </Banner>
    </div>
  )

  // Wait for IndexedDB before offering the inverse action. If another
  // settings edit arrived during the write, apply only this link to it.
  async function linkGlucoseTimer(timerId: string, linkedReadingId?: string) {
    const owner = person?.id
    const original = validGlucoseTimers.find(t => t.id === timerId && t.person === owner)
    if (!original || !owner) throw new Error('Таймер недоступен')
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = settingsRef.current
      const matches = (t: NonNullable<typeof original>) => t.id === timerId && t.person === owner &&
        t.dueAt === original.dueAt && t.cancelledAt === undefined && t.linkedReadingId === original.linkedReadingId
      if (current.activePerson !== owner || !current.glucoseTimers?.some(matches)) break
      const next = { ...current, glucoseTimers: current.glucoseTimers.map(t =>
        matches(t) ? { ...t, linkedReadingId } : t) }
      const saved = await saveSettingsChange(current, next)
      if (settingsRef.current !== current) continue
      setSettings(prev => prev === current ? saved : prev)
      return
    }
    throw new Error('Таймер или профиль изменился')
  }

  // Only an explicit diary selection scopes the cabinet. A fresh visit still
  // includes unassigned boxes, and the cabinet's «Все» never switches the diary.
  const selectDiaryPerson = (id: string) => {
    if (!settings.people.some(p => p.id === id)) return
    setCabinetPerson(id)
    updateSettings(prev => ({ ...prev, activePerson: id }), 'activePerson')
  }
  const chooseDiary = (fields: Partial<SettingsData>) => {
    if (fields.activePerson) selectDiaryPerson(fields.activePerson)
  }
  const headerPerson = tab === 'cabinet'
          ? stack.length === 1 ? <CabinetPersonFilter people={settings.people} selected={cabinetPersonId} onPick={setCabinetPerson} compact />
            : <span className="concept-tools__person">{открытыйКурс ? (courseOwner ? distinctName(settings.people, courseOwner) : 'Курс приёма') : 'Общая аптечка'}</span>
          : settings.people.length > 1
            ? <PersonSwitch settings={settings} compact onChange={chooseDiary} />
            : <span className="concept-tools__person">{person?.name || 'Я'}</span>
  const Body = orbit ? 'div' : Fragment
  const openSettingsPage = (sub: Subscreen) => setStack([...rootStack('settings'), { kind: 'sub', sub }])
  const openDiaryRoute = (route: string) => {
    if (route === 'intake') setReminderDay(startOfDay(Date.now()))
    if (route === 'overview') setReminderDay(null)
    setTab(route as TabKey)
  }
  const cancelMeal = (id: string) => updateSettings(prev => ({ ...prev,
    mealTimers: (prev.mealTimers ?? []).map(timer => timer.id === id ? { ...timer, cancelledAt: Date.now() } : timer),
  }))

  return (
    // `data-nav` — путь по стеку экранов («settings/backup»). Нужен проверкам:
    // судить о том, куда попал человек, по тексту экрана нельзя — свёрнутое
    // содержимое остаётся в разметке.
    <div className={concept ? 'app app--concept' : 'app'} data-nav={pathOf(stack)} data-style={settings.interfaceStyle}>
      {orbit ? <OrbitBar route={tab} routes={conceptRoutes} path={pathOf(stack)}
        person={headerPerson} choice={settings.theme} unread={(settings.notificationHistory ?? []).filter(entry => !entry.readAt).length}
        onTheme={theme => updateSettings(prev => ({ ...prev, theme }))}
        onRoute={openDiaryRoute} onSection={openSettingsPage} /> : concept ? <ConceptHeader title={ROUTE_LABELS[tab] || 'Дневник здоровья'} route={tab}
        style={settings.interfaceStyle as 'journal' | 'rhythm' | 'clear'} nested={stack.length > 1}
        person={headerPerson}
        onSettings={() => setTab('settings')} /> : (
      <header className="topbar">
        <div className="topbar__title">
          <h1>{concept ? ROUTE_LABELS[tab] || 'Дневник здоровья' : 'Дневник здоровья'}</h1>
          <span className="topbar__sub">давление, сахар и лекарства</span>
        </div>

        {/* Прибор, отчёт и настройки — редкие разделы. В нижней строке они
            вытеснили бы ежедневные, а прятать ежедневное нельзя.

            Значок и подпись вместе, а не то или другое. Значок опознаётся
            быстрее и делает кнопку кнопкой — без него три слова в ряд читались
            как строка текста. Подпись обязательна: шестерёнку узнают не все, а
            бургер спрятал бы три пункта ради места, которого хватает. */}
        {!concept && <ModernNavigation placement="tools" modern={settings.interfaceStyle === 'modern'}
          visibleTabs={visibleTabs} tools={TOOLS} activeKey={tab} personName={profileName}
          attention={navAttention} onSelect={key => setTab(key as TabKey)} />}
        {concept && <div className="concept-tools">
          {tab !== 'cabinet' && settings.people.length > 1 ? <PersonSwitch settings={settings} onChange={chooseDiary} />
            : tab !== 'cabinet' && <span className="concept-tools__person"><b>{person?.name || 'Я'}</b></span>}
          <button type="button" className="btn concept-settings" aria-label="Настройки" onClick={() => setTab('settings')}><SettingsIcon /></button>
        </div>}
      </header>

      )}
      <OrbitEditContext.Provider value={orbit ? openOrbitEdit : null}>
      <Body {...(orbit ? { className: 'orbit-body', 'data-page': tab } : {})}>
      {concept && !orbit && stack.length === 1 && (tab === 'overview' || tab === 'cabinet') && <ConceptPageHeading
        title={ROUTE_LABELS[tab]} style={settings.interfaceStyle as 'journal' | 'rhythm' | 'clear'} now={минута}
        today={tab === 'overview'} onOpenDay={() => { setReminderDay(null); setTab('intake') }} />}

      {/* Между шапкой и вкладками: смена человека меняет всё, что ниже, и
          выглядеть частью одного экрана она не должна. Появляется, только
          когда людей больше одного. */}
      <Working label={занятость} />
      {concept && tab === 'overview' && <ConceptFamilyStatus family={family} onOpen={() => setStack([...rootStack('settings'), { kind: 'sub', sub: 'family' }])} />}

      {/* В настройках полосы нет: всё личное живёт внутри «Людей». Фильтр
          аптечки закреплён внутри самого раздела вместе с его вкладками. */}
      {!concept && tab !== 'cabinet' && tab !== 'settings' && (
        <PersonSwitch settings={settings} onChange={chooseDiary} />
      )}
      {settings.interfaceStyle === 'modern' && settings.people.length === 1 && tab !== 'settings' && tab !== 'cabinet' && (
        <div className="modern-person-context no-print">Дневник: <b>{profileName}</b></div>
      )}

      {orbit ? null : concept ? <ConceptNavigation route={tab} routes={conceptRoutes} onGroup={selectConceptGroup} onRoute={key => setTab(key as TabKey)} /> :
      <ModernNavigation placement="tabs" modern={settings.interfaceStyle === 'modern'}
        visibleTabs={visibleTabs} tools={TOOLS} activeKey={tab} personName={profileName}
        attention={navAttention} onSelect={key => {
          const { stack: следующий, toRoot } = tapTab(stackRef.current, key)
          setStack(следующий)
          if (toRoot) setRootSignal(value => value + 1)
        }} />}

      {/* На первом экране каждого ежедневного раздела: предложение видно до
          длинных карточек и работает даже при выключенном «Обзоре». */}
      {stack.length === 1 && TABS.some(item => item.key === tab) && <UpdateNudge состояние={обновление} />}
      {saveBanner}
      <LinxBanner live={linx} />
      {account.status.connected && (account.status.review || account.status.error) &&
        stack.length === 1 && tab === visibleTabs[0].key &&
        <button type="button" className="online-summary no-print" onClick={() => openSettingsPage('online')}>
          <strong>{account.status.review ? 'Проверьте изменения дневника' : 'Обмен приостановлен'}</strong>
          {account.status.error || 'Откройте настройки синхронизации, чтобы продолжить.'}
        </button>}
      {online.link && stack.length === 1 && tab === visibleTabs[0].key &&
        <OnlineSummary online={online} open={() => openSettingsPage('online')} />}
      {familyMergeNotice && <div className="card" role="alert">{familyMergeNotice}</div>}
      {courseSavedNotice && courseSavedNotice.person === settings.activePerson && (tab === 'overview' || tab === 'intake') && <div className="card course-saved" role="status">{courseSavedNotice.text}<button className="btn" onClick={() => setCourseSavedNotice(null)}>Понятно</button></div>}
      {stack.length === 1 && (tab === 'overview' || tab === 'intake') &&
        !nudgeHidden.reminders && !settings.remindersOn && platform().reminders.isSupported() &&
        приёмы.some(r => !regimenFinished(r, минута, stageOn(r, минута)) &&
          ((r.times ?? []).length > 0 || r.plan?.some(s => (s.times ?? []).length > 0))) && (
          <ReminderNudge
            onEnable={() => updateSettings(prev => ({ ...prev, remindersOn: true }))}
            onSnooze={() => snoozeNudge('reminders')}
            onSettings={() => setStack([...rootStack(tabOf(stackRef.current)), { kind: 'sub', sub: 'settings' }, { kind: 'sub', sub: 'reminders' }])}
          />
        )}

      {tab === 'overview' && !concept && (
        <div className="stack overview">
          <LatestAlert latest={latestBp} />
          {settings.interfaceStyle === 'modern' && <ModernOverview now={минута}
            onPressure={visibleTabs.some(item => item.key === 'bp') ? () => openMeasurement('bp') : undefined}
            onGlucose={visibleTabs.some(item => item.key === 'glucose') ? () => openMeasurement('glucose') : undefined}
          />}
          <div className="overview-daily">
          <button className="btn" onClick={() => {
            const owner = settingsRef.current.activePerson
            setCabinetPerson(owner)
            setStack([...rootStack('cabinet'), { kind: 'regimen', id: null, personId: owner, returnTo: 'overview', guided: true }])
          }}>Добавить приём</button>
          <TodayCard medicines={myIntakes} personId={person?.id ?? null} now={минута}
            onOpen={(part) => { setOpenIntakePart(part ?? null); setTab('intake') }}
            title={settings.interfaceStyle === 'modern' ? 'Приёмы сегодня' : undefined}
            condensed={settings.interfaceStyle === 'modern'} modern={settings.interfaceStyle === 'modern'} />
          <button className="btn btn--sm overview-notification-history" onClick={() => setNotificationsOpen(true)}>
            История напоминаний
          </button>

          {/* Приглашение пройти курс. Один раз и только здесь: на «Обзоре»
              человек оказывается первым делом, а закрыв приглашение, найдёт
              курс в настройках. */}
          {!settings.guideOffered && (
            <div className="card">
              <div className="card__head">
                <h2>Показать, как всё устроено?</h2>
              </div>
              <p className="muted">
                Приложение само откроет нужный раздел и обведёт кнопку, о которой рассказывает. Меньше минуты.
                Откажетесь — курс останется в настройках, в «Как пользоваться».
              </p>
              <div className="row row--stack">
                <button
                  className="btn"
                  onClick={() => {
                    updateSettings((prev) => ({ ...prev, guideOffered: true }))
                    setКурс('basics')
                  }}
                >
                  Показать
                </button>
                {/* Не «Не сейчас»: карточка больше не появится никогда, а
                    «не сейчас» обещает, что предложение вернётся. */}
                <button
                  className="btn"
                  onClick={() => updateSettings((prev) => ({ ...prev, guideOffered: true }))}
                >
                  Больше не предлагать
                </button>
              </div>
            </div>
          )}

          {/* Сначала то, что не зависит от давления: приём на сегодня, что
              кончается, что купить, копия. Раньше всё это стояло внутри
              условия «есть измерения», и человек, который ведёт только
              аптечку, видел пустой экран с советом открыть тонометр. */}
          <ShortageCard stock={myStock} onOpen={() => { setCabinetPerson(person?.id ?? null); setTab('cabinet') }} onPick={открытьКоробку} />

          {/* «Купить» переехало разделом в «Аптечку»: оно стояло здесь и там
              одновременно — дважды, и оба раза посреди чужого содержимого. На
              «Обзоре» остаётся «Заканчивается»: это предупреждение, а список
              покупок — дело, и у дела теперь своё место. */}

          {/* Молчание своих. Только когда обмен настроен и людей больше одного:
              без обмена чужих записей взяться неоткуда, и блок говорил бы о
              пустоте, которая пустотой и должна быть. */}
          <SilenceCard
            people={settings.people}
            measurements={measurements}
            medicines={regimens}
            activePerson={settings.activePerson}
            enabled={!family.paused && (family.sources.length > 0 || family.cloud.connected)}
            onPick={selectDiaryPerson}
          />

          {!nudgeHidden.backup && (
            <BackupNudge
              status={backup}
              // Открываем сразу «Копию дневника»: баннер говорит про копию, и
              // высаживать человека в корень настроек значит заставлять искать
              // то, о чём его только что спросили.
              onOpenSettings={() =>
                setStack([
                  ...rootStack(tabOf(stackRef.current)),
                  { kind: 'sub', sub: 'settings' },
                  { kind: 'sub', sub: 'backup' },
                ])
              }
              onDismiss={() => snoozeNudge('backup')}
            />
          )}

          {/* Анализы живут своим экраном: в шапке четыре кнопки, внизу пять

              вкладок, и шестой строке места нет. Вход стоит до всякой ветки:

              он оказался внутри «есть хоть одно измерение», и у того, кто ещё

              ничего не мерил, раздела не было вовсе — при том что напоминания

              сдать анализ ему приходили. */}

          <div className="card">

            <ul className="pills">

              <NavRow

                title="Анализы"

                value={описатьАнализы(myLabs, regimens, минута)}

                onOpen={() => setTab('labs')}

              />

            </ul>

          </div>


          </div>
          <div className="overview-insights">
          {bpAll.length + glucoseAll.length === 0 ? (
            <div className="card">
              <div className="card__head">
                <h2>Измерений пока нет</h2>
              </div>
              {/* Кнопки, а не описание маршрута: человек нажимает, а не ищет. */}
              <div className="row row--stack">
                {deviceUser !== null && (
                  <button className="btn btn--primary" onClick={() => setTab('sync')}>
                    Выгрузить с прибора
                  </button>
                )}
                <button className={deviceUser !== null ? 'btn' : 'btn btn--primary'} onClick={() => setTab('bp')}>
                  Записать давление
                </button>
              </div>
            </div>
          ) : (
            <>
              {(summary || glucoseSummary) && (
                <div className="row no-print">
                  <PeriodPicker value={period} onChange={setPeriod} />
                </div>
              )}

              {summary && (
                <>
                  <SummaryTiles summary={summary} targetSys={targets.sys} targetDia={targets.dia} />
                  <details className="overview-charts">
                    <summary>Графики давления и пульса</summary>
                    <div className="stack">
                      <div className="card">
                        <div className="card__head">
                          <h2>Динамика давления</h2>
                          <span className="muted">точки — измерения, линия — среднее за 7 дней</span>
                        </div>
                        <TrendChart readings={bpScoped} targetSys={targets.sys} targetDia={targets.dia} />
                      </div>

                      <div className="grid grid--two">
                        <div className="card">
                          <div className="card__head">
                            <h2>По времени суток</h2>
                          </div>
                          <DayPartChart readings={bpScoped} />
                        </div>
                        <div className="card">
                          <div className="card__head">
                            <h2>Пульс</h2>
                            <span className="muted">ударов в минуту</span>
                          </div>
                          <PulseChart readings={bpScoped} />
                        </div>
                      </div>
                    </div>
                  </details>
                </>
              )}

              {glucoseSummary && (
                <>
                  <GlucoseTiles summary={glucoseSummary} targets={glucoseTargets} />
                  <details className="overview-charts">
                    <summary>График сахара</summary>
                    <div className="card">
                      <div className="card__head">
                        <h2>Динамика сахара</h2>
                        <span className="muted">ммоль/л, линия — среднее за 7 дней</span>
                      </div>
                      <GlucoseChart readings={glucoseScoped} targets={glucoseTargets} />
                    </div>
                  </details>
                </>
              )}

              {!summary && !glucoseSummary && (
                <div className="card">
                  <div className="card__head">
                    <h2>За этот период записей нет</h2>
                  </div>
                  <div className="row">
                    <button className="btn" onClick={() => setPeriod('all')}>
                      Показать всё время
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
          </div>
        </div>
      )}

      {tab === 'bp' && (
        <div className="stack">
          {/* Форма записи показывается всем.
              Кнопок у тонометра две, а людей в семье сколько угодно: раньше
              жена и дети видели вместо формы баннер «записывать давление здесь
              пока некуда» и кнопку «Назначить кнопку прибора», которая вела в
              тупик — свободных кнопок не было. Записать 120/80 с клавиатуры
              тонометр не нужен. */}
          <Entry orbit={orbit} owner={profileName} readings={bpAll} onCorrect={handleUpdate} key={person?.id ?? 'none'} draftKey={person?.id ?? 'none'} user={deviceUser} onAdd={reading => handleAdd(reading, person?.id)} />
          {deviceUser === null && (
            <Banner tone="info">
              <b>Выгрузка с прибора этому человеку недоступна.</b>
              <div style={{ marginTop: 4 }}>
                Тонометр помнит двоих, и обе кнопки заняты. Записывать давление руками это не мешает.
              </div>
              <div className="row" style={{ marginTop: 'var(--space-3)' }}>
                <button className="btn btn--sm" onClick={кНастройкамЧеловека}>
                  Кому назначены кнопки
                </button>
              </div>
            </Banner>
          )}
          {undoBanner}
          <div className="card">
            <div className="card__head">
              <h2>История давления</h2>
              <span className="muted">
                {bpScoped.length} из {bpAll.length}
              </span>
            </div>
            <div className="row no-print" style={{ marginBottom: 'var(--space-3)' }} data-tour="bp-period">
              <PeriodPicker value={period} onChange={setPeriod} />
            </div>
            <Readings key={person?.id ?? 'none'} readings={bpScoped} onDelete={handleDelete} onUpdate={handleUpdate} />
          </div>

          {/* Курс от врача — сразу под историей: человек приходит сюда от
              врача с назначением «две недели утром и вечером». */}
          <Course
            key={`measure-plan:${person?.id ?? 'single-person'}`}
            plan={measurePlanOf(person, settings)}
            readings={bpAll.map((r) => r.ts)}
            onChange={(next) =>
              updateSettings((prev) => ({
                ...prev,
                ...setMeasurePlan(prev, prev.people.length > 1 ? prev.activePerson : null, next),
              }))
            }
          />

          {/* «Стало ли лучше» — вопрос, ради которого дневник и ведут.
              Стоит под историей, а не над ней: сначала то, что человек пришёл
              записать или посмотреть, и только потом размышления. */}
          <Compare readings={bpAll} medicines={myIntakes} />
        </div>
      )}

      {tab === 'glucose' && (
        <div className="stack">
          {/* Запись сахара кнопки на тонометре не требует и не требовала:
              глюкометр к ней отношения не имеет вовсе. Форма показывается
              всем — как и на «Давлении». */}
          <GlucoseEntry orbit={orbit} owner={profileName} readings={glucoseAll} onCorrect={handleUpdate} key={person?.id ?? 'none'} draftKey={person?.id ?? 'none'} user={deviceUser} targets={glucoseTargets} initialContext={glucoseReminderHint === person?.id ? 'after-meal' : undefined} onAdd={async reading => { await handleAdd(reading, person?.id); setGlucoseReminderHint(null) }} />
          {undoBanner}
          {person && <CgmDemoEntry key={`demo:${person.id}`} person={person.id} profileName={profileName} />}
          <GlucoseTimerControl key={'glucose-timer:' + person?.id} person={person?.id ?? ''}
            timers={validGlucoseTimers.filter(t => t.person === person?.id)} readings={glucoseAll}
            onOpen={orbit ? openOrbitEdit : undefined} onLink={linkGlucoseTimer} onStart={handleGlucoseTimer}
            onCancel={id => updateSettings(prev => ({
              ...prev, glucoseTimers: (prev.glucoseTimers ?? []).map(t =>
                t.person === person?.id && t.id === id && t.cancelledAt === undefined ? { ...t, cancelledAt: Date.now() } : t),
            }))} />
          <div className="row no-print"><span>Показатели и история за период</span><PeriodPicker value={period} onChange={setPeriod} /></div>
          {glucoseSummary && <GlucoseTiles summary={glucoseSummary} targets={glucoseTargets} />}
          <div className="card">
            <div className="card__head">
              <h2>История сахара</h2>
              <span className="muted">
                {glucoseScoped.length} из {glucoseAll.length}
              </span>
            </div>
            <GlucoseList key={person?.id ?? 'none'}
              readings={glucoseScoped}
              targets={glucoseTargets}
              onDelete={handleDelete}
              onUpdate={handleUpdate}
            />
          </div>
          {person && <CgmArchive key={`cgm:${person.id}`} showArchive={archiveRequest === person.id} person={person} profileName={profileName} />}
        </div>
      )}

      {timerNotice && <div className="card" role="status">{timerNotice}<button className="btn" onClick={() => setTimerNotice(null)}>Понятно</button></div>}
      {(tab === 'overview' || tab === 'intake' || tab === 'glucose') && <>
        {(tab === 'overview' || (tab === 'intake' && timerHistoryFromReminder)) && notificationsOpen && <NotificationCenter people={settings.people} entries={settings.notificationHistory ?? []} onBack={() => { setNotificationsOpen(false); setTimerHistoryFromReminder(false) }} onRead={id => updateSettings(prev => ({...prev, notificationHistory: (prev.notificationHistory ?? []).map(e => e.id === id ? {...e, readAt: Date.now()} : e)}))} />}
        {tab !== 'glucose' && !(orbit && tab === 'overview') && <MealTimers timers={validTimers.filter(t => t.person === settings.activePerson)} onCancel={id => updateSettings(prev => ({...prev, mealTimers: (prev.mealTimers ?? []).map(t => t.id === id ? {...t, cancelledAt: Date.now()} : t)}))} />}
      </>}

      {orbit && tab === 'overview' && person && (
        <>
          <OrbitHome opening={opening} key={person.id} person={person.id} name={profileName}
            sections={{ ...settings.sections, glucose: showGlucose }} now={Date.now()}
            sensor={archivePoint && showGlucose ? {
              person: person.id, status: 'archive', measuredAt: archivePoint.ts,
              mmol: archivePoint.value * (archivePoint.unit === 'mg/dL' ? MMOL_PER_MG_DL : 1),
              onOpen: () => { setArchiveRequest(person.id); setTab('glucose') },
            } : null}
            medicines={myIntakes} readings={mine} plan={pressurePlan ?? undefined}
            glucoseTimers={validGlucoseTimers.filter(t => t.person === person.id)}
            mealTimers={validTimers.filter(t => t.person === person.id)}
            onMeasure={(shortcut, timer) => {
              if (shortcut === 'glucose' && timer) setGlucoseReminderHint(person.id)
              openMeasurement(shortcut)
            }}
            onMark={(id, planned, undo) => handleMarkTaken(id, planned, undo, person.id)}
            onOpenIntakeDay={day => { setReminderDay(day); setTab('intake') }}
            onEditMeasurement={openOrbitEdit}
            onLinkGlucose={linkGlucoseTimer}
            onMealTimer={handleManualMealTimer} onCancelMeal={cancelMeal}
            onOpen={openDiaryRoute}
            onAddCourse={() => {
              setCabinetPerson(person.id)
              setStack([...rootStack('cabinet'), { kind: 'regimen', id: null, personId: person.id, returnTo: 'overview', guided: true }])
            }} />
          {settings.sections.bp && <LatestAlert latest={latestBp} />}
          {settings.sections.cabinet && <ShortageCard stock={myStock} onOpen={() => { setCabinetPerson(person.id); setTab('cabinet') }} onPick={открытьКоробку} />}
          <SilenceCard people={settings.people} measurements={measurements} medicines={regimens}
            activePerson={settings.activePerson} enabled={!family.paused && (family.sources.length > 0 || family.cloud.connected)}
            onPick={selectDiaryPerson} />
          {!nudgeHidden.backup && <BackupNudge status={backup} onOpenSettings={() => openSettingsPage('backup')}
            onDismiss={() => snoozeNudge('backup')} />}
        </>
      )}

      {(tab === 'intake' || (tab === 'overview' && concept && !orbit)) && (
        <>
          <div className={concept && tab === 'overview' ? 'concept-today-grid' : undefined}>
          <div className={concept && tab === 'overview' ? 'concept-today-main' : undefined}>
          {(!concept || settings.sections.intake) ? <Intake
            medicines={myIntakes}
            onAddMedicine={() => {
              const owner = settingsRef.current.activePerson
              setCabinetPerson(owner)
              setStack([...rootStack('cabinet'), { kind: 'regimen', id: null, personId: owner, returnTo: tab === 'overview' ? 'overview' : 'intake', guided: true }])
            }}
            mealTimers={validTimers}
            onMealTimer={handleManualMealTimer}
            onCancelMealTimer={cancelMeal}
            onMark={(id, planned, undo) => handleMarkTaken(id, planned, Boolean(undo), settings.activePerson)}
            openPart={openIntakePart}
            onPartOpened={() => setOpenIntakePart(null)}
            modern={contemporary}
            presentation={orbit ? 'clear' : concept ? settings.interfaceStyle as 'journal' | 'rhythm' | 'clear' : undefined}
            fullDay={tab === 'intake'}
            todayOnly={concept && tab === 'overview'}
            measurementTask={concept && tab === 'overview' && pressureToday && settings.sections.bp ? <ConceptMeasureTask today={pressureToday} onOpen={() => openMeasurement('scheduled')} /> : undefined}
            quickActions={concept && tab === 'overview' ? <><ModernOverview now={минута} compact
              onPressure={visibleTabs.some(item => item.key === 'bp') ? () => openMeasurement('bp') : undefined}
              onGlucose={visibleTabs.some(item => item.key === 'glucose') ? () => openMeasurement('glucose') : undefined} />
              {settings.interfaceStyle === 'clear' && <ConceptStockPreview stock={myStock} now={минута}
                onAdd={() => { setCabinetPerson(person?.id ?? null); setStack([...rootStack('cabinet'), { kind: 'form', id: null }]) }}
                onOpen={() => { setCabinetPerson(person?.id ?? null); setTab('cabinet') }} onPick={открытьКоробку} />}
              </> : undefined}
            onOpenDay={concept && tab === 'overview' ? () => { setReminderDay(null); setTab('intake') } : undefined}
            scopeKey={settings.activePerson}
            toRoot={rootSignal}
            openDay={reminderDay}
            имя={person ? profileName : null}
          /> : <div className="card"><h3>План приёма скрыт</h3><p className="muted">Включите «Приём лекарств» в настройках экрана, когда он понадобится.</p><button className="btn" onClick={() => setStack(current => [...current, { kind: 'sub', sub: 'settings' }, { kind: 'sub', sub: 'display' }])}>Настроить разделы</button></div>}
          {concept && tab === 'overview' && <>
            {!settings.sections.intake && <ModernOverview now={минута} compact
              onPressure={visibleTabs.some(item => item.key === 'bp') ? () => openMeasurement('bp') : undefined}
              onGlucose={visibleTabs.some(item => item.key === 'glucose') ? () => openMeasurement('glucose') : undefined} />}
            <LatestAlert latest={latestBp} />
            {!settings.sections.intake && pressureToday && settings.sections.bp && <ConceptMeasureTask today={pressureToday} onOpen={() => openMeasurement('scheduled')} />}

            <div className="concept-day-links">
              <button className="concept-text-link" onClick={() => setTab('labs')}>Анализы{myLabs.length > 0 ? ` · ${описатьАнализы(myLabs, regimens, минута)}` : ''}</button>
              <button className="concept-text-link" onClick={() => setTab('report')}>Отчёт врачу</button>
            </div>
            <ShortageCard stock={myStock} onOpen={() => { setCabinetPerson(person?.id ?? null); setTab('cabinet') }} onPick={открытьКоробку} />
            <SilenceCard people={settings.people} measurements={measurements} medicines={regimens}
              activePerson={settings.activePerson} enabled={!family.paused && (family.sources.length > 0 || family.cloud.connected)}
              onPick={selectDiaryPerson} />
            {!nudgeHidden.backup && <BackupNudge status={backup} onOpenSettings={() =>
              setStack(current => [...current, { kind: 'sub', sub: 'settings' }, { kind: 'sub', sub: 'backup' }])}
              onDismiss={() => snoozeNudge('backup')} />}
          </>}
          </div>
          {concept && tab === 'overview' && (settings.interfaceStyle !== 'clear' || !settings.sections.intake) && <ConceptStockPreview stock={myStock} now={минута}
            onAdd={() => { setCabinetPerson(person?.id ?? null); setStack([...rootStack('cabinet'), { kind: 'form', id: null }]) }}
            onOpen={() => { setCabinetPerson(person?.id ?? null); setTab('cabinet') }} onPick={открытьКоробку} />}
          </div>
          {/* Запасная дверь в анализы — только когда «Обзор» спрятан.
              Единственный вход в анализы живёт на «Обзоре», а его можно
              выключить в настройках: раздел оставался без двери, при том что
              напоминания сдать анализ продолжали приходить. «Приём» выбран не
              случайно — это второй экран про обязательства по дням. */}
          {!settings.sections.overview && (
            <div className="card">
              <ul className="pills">
                <NavRow
                  title="Анализы"
                  value={описатьАнализы(myLabs, regimens, минута)}
                  onOpen={() => setTab('labs')}
                />
              </ul>
            </div>
          )}
        </>
      )}

      {tab === 'notifications' && <NotificationCenter people={settings.people} entries={settings.notificationHistory ?? []}
        onBack={назад} onRead={id => updateSettings(prev => ({ ...prev, notificationHistory: (prev.notificationHistory ?? []).map(entry => entry.id === id ? { ...entry, readAt: Date.now() } : entry) }))} />}

      {tab === 'cabinet' && (
        <>
          {undoBanner}
          <Cabinet
            compactControls={concept}
            stock={stock}
            loading={family.busy}
            personFilter={cabinetPersonId}
            onPersonFilterChange={setCabinetPerson}
            regimens={regimens}
            intakeSlots={intakeSlotsOf(settings.people.find((p) => p.id === cabinetPersonId) ?? person, settings)}
            people={settings.people}
            activePerson={person?.id ?? ''}
            onSave={handleSaveMedicine}
            onSaveRegimen={async (next, expected, medicine, continuation) => {
              await handleSaveRegimen(next, expected, medicine, continuation)
              if (открытыйКурс?.returnTo) {
                const starts = next.planFrom ?? next.startedAt ?? Date.now()
                setCourseSavedNotice({ person: next.person, text: `${next.times?.length || next.plan?.length ? 'Приём добавлен' : 'Приём по потребности сохранён, без плановых напоминаний'}: ${medicines.find(m => m.id === next.medicineId)?.name || 'препарат'} · ${distinctName(settings.people, settings.people.find(p => p.id === next.person))}. Начало ${new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(starts)}.` })
                selectDiaryPerson(next.person)
                setReminderDay(null)
                setStack(rootStack(открытыйКурс.returnTo))
                setRootSignal(value => value + 1)
              }
            }}
            onDelete={handleDeleteMedicine}
            onStopRegimen={handleStopRegimen}
            pharmacies={settings.pharmacies ?? []}
            attention={внимание}
            card={открытаяКоробка}
            form={открытаяФорма}
            regimen={открытыйКурс}
            reviewingCourse={stack.some(node => node.kind === 'courseReview')}
            onReviewCourse={() => setStack(current => current.at(-1)?.kind === 'courseReview' ? current : [...current, { kind: 'courseReview' }])}
            onReturnCourse={открытыйКурс?.returnTo ? () => setStack(rootStack(открытыйКурс.returnTo!)) : undefined}
            onCourseOwnerChange={setCourseDraftOwner}
            onExitCourse={() => setStack(current => {
              const index = current.findIndex(node => node.kind === 'regimen')
              return index > 0 ? current.slice(0, index) : rootStack('cabinet')
            })}
            addingMedicine={courseMedicine?.kind === 'courseMedicine' ? { name: courseMedicine.name } : undefined}
            onAddCourseMedicine={(name) => открыть({ kind: 'courseMedicine', name })}
            onCloseCourseMedicine={() => setStack(current => pop(current) ?? current)}
            onOpenCard={(id, edit) => открыть({ kind: 'card', id, edit })}
            onEditCard={(id) => открыть({ kind: 'form', id })}
            onOpenSaved={(id) => setStack((текущий) => replaceTop(текущий, { kind: 'card', id }))}
            onAdd={() => открыть({ kind: 'form', id: null })}
            onOpenRegimen={(id, medicineId) => открыть({ kind: 'regimen', id, medicineId, personId: cabinetPersonId ?? settings.activePerson, guided: concept && !id })}
            onRepeatRegimen={(id) => setStack(current => replaceTop(current, { kind: 'regimen', id: null, repeatFromId: id, guided: concept }))}
            onMemo={() => setTab('memo')}
            onBack={назад}
          />
        </>
      )}

      {tab === 'sync' && (
        <Sync
          pairingKey={settings.pairingKey}
          people={settings.people}
          person={person}
          onPairingKey={(next) => updateSettings((prev) => ({ ...prev, pairingKey: next }))}
          onImport={handleImport}
          onImportGlucose={handleImport}
          onGoManual={() => setTab('bp')}
          showGlucose={showGlucose}
        />
      )}

      {/* Справка из шапки — тот же список курсов, что в настройках. Экран один
          и компонент один: разойтись двум спискам помощи было бы делом времени. */}
      {tab === 'guide' && (
        <GuideScreen settings={settings} onStartTour={setКурс} onBack={назад} />
      )}

      {tab === 'memo' && (
        <Memo
          medicines={myIntakes}
          stockCourses={приёмы}
          slots={intakeSlotsOf(person, settings)}
          person={settings.people.length > 1 ? profileName : null}
          onBack={назад}
        />
      )}

      {tab === 'labs' && (
        <Labs key={person?.id ?? "none"}
          labs={labs}
          people={settings.people}
          selectedPeople={settings.remindersOn ? selectedReminderPeople : []}
          regimens={regimens}
          person={person?.id ?? ''}
          personName={settings.people.length > 1 ? profileName : null}
          now={минута}
          onSave={handleSaveLab}
          onDelete={handleDeleteLab}
          onAddPhoto={handleAddPhoto}
          onDeletePhoto={handleDeletePhoto}
          onBack={назад}
        />
      )}

      {tab === 'report' && (
        <>
        {ambiguousMemory && <div className="no-print" role="status">
          <Banner tone="warning">Кнопка {deviceUser} указана у нескольких людей. Замеры без владельца исключены.
            Проверьте привязки в разделе «Настройки → Люди».</Banner>
        </div>}
        {concept && <div className="stack concept-report-insights no-print">
          <div className="concept-heading"><h2>Динамика · {patientName || person?.name || 'Я'}</h2></div>
          <PeriodPicker value={period} onChange={setPeriod} />
          {summary && <>
            <SummaryTiles summary={summary} targetSys={targets.sys} targetDia={targets.dia} />
            <details className="overview-charts"><summary>Графики давления и пульса</summary>
              <div className="stack">
                <section className="card"><div className="card__head"><h3>Динамика давления</h3><span className="muted">точки — измерения, линия — среднее за 7 дней</span></div>
                  <TrendChart readings={bpScoped} targetSys={targets.sys} targetDia={targets.dia} /></section>
                <section className="card"><div className="card__head"><h3>Пульс</h3><span className="muted">ударов в минуту</span></div><PulseChart readings={bpScoped} /></section>
                <section className="card"><h3>По времени суток</h3><DayPartChart readings={bpScoped} /></section>
              </div>
            </details>
          </>}
          {bpAll.length > 0 && <Compare readings={bpAll} medicines={myIntakes} />}
          {glucoseSummary && <><GlucoseTiles summary={glucoseSummary} targets={glucoseTargets} />
            <details className="overview-charts"><summary>График сахара</summary><section className="card"><div className="card__head"><h3>Динамика сахара</h3><span className="muted">ммоль/л, линия — среднее за 7 дней</span></div><GlucoseChart readings={glucoseScoped} targets={glucoseTargets} /></section></details></>}
        </div>}
        <Report
          readings={bpScoped}
          courseReadings={bpAll}
          summary={summary}
          glucoseReadings={glucoseScoped}
          glucoseSummary={glucoseSummary}
          glucoseTargets={glucoseTargets}
          patient={patientName}
          family={settings.people.length > 1}
          onFixName={кНастройкамЧеловека}
          periodLabel={periodLabel}
          targetSys={targets.sys}
          targetDia={targets.dia}
          period={period}
          medicines={myIntakes}
          labs={myLabs}
          measurePlan={measurePlanOf(person, settings)}
          onPeriodChange={setPeriod}
        />
        </>
      )}

      {tab === 'settings' && (
        <div ref={settingsRegion} tabIndex={-1} role="region"
          aria-label={открытыйЧеловек === null ? 'Новый профиль' : открытыйЧеловек ? distinctName(settings.people, settings.people.find(p => p.id === открытыйЧеловек)) : подэкранНастроек ? SUBSCREEN_TITLE[подэкранНастроек] : 'Настройки'}>
        <Settings
          online={<>
            <AccountPanel account={account} linx={<LinxSettings live={linx} />} autoBackup={!!backup.target}
              familyConnected={family.cloud.connected || family.sources.length > 0} />
            <OnlinePanel key={person?.id} online={online} name={profileName} />
          </>}
          accountActive={account.status.connected}
          onlineActive={!!online.link && !online.link.closing}
          settings={settings}
          attention={внимание}
          onChange={updateSettings}
          regimens={regimens}
          update={обновление}
          labs={labs}
          intakes={приёмы}
          measurements={measurements}
          onRestore={handleRestore}
          onClearAll={handleClearAll}
          family={family}
          screen={подэкранНастроек}
          person={открытыйЧеловек}
          onStartTour={setКурс}
          onMerge={handleMergePeople}
          onDeletePerson={handleDeletePerson}
          onCreatePerson={handleCreatePerson}
          onOpen={(next) => открыть({ kind: 'sub', sub: next })}
          onOpenPerson={(id) => открыть({ kind: 'person', id })}
          onBack={назад}
          backup={backup}
        />
        </div>
      )}

      </Body>
      </OrbitEditContext.Provider>
      {activeCorrection && <OrbitEditor reading={activeCorrection.reading} owner={profileName}
        onClose={() => setCorrection(current => current === activeCorrection ? null : current)}
        onSave={handleUpdate}
        onDelete={activeCorrection.deletable ? handleDelete : undefined} />}

      {/* Курс лежит поверх всего приложения и сам переключает разделы: он
          объясняет настоящие кнопки, а не картинки с ними. */}
      {идущийКурс && (
        <Tour tour={идущийКурс} onTab={(next) => setTab(next as TabKey)} onClose={() => setКурс(null)} />
      )}

      {/* Вопрос «этот телефон чей?» — поверх всего и вперёд курса: пока не
          ясно, кто держит телефон, всё остальное приложение показывает записи
          неизвестно чьи. Ждём конца обмена: спрашивать, пока состав семьи ещё
          едет, значит предлагать неполный список. */}
      {спроситьЧей && person && (
        <WhosePhone
          people={settings.people}
          mine={person}
          tally={(id) => tallyOf(settings.people, measurements, regimens, labs, id)}
          onJoin={async winner => { setJoiningFromPhone(true); try { await handleMergePeople(person.id, winner) } finally { setJoiningFromPhone(false) } }}
          onRename={(name) =>
            updateSettings((prev) => ({
              ...prev,
              people: prev.people.map((p) => (p.id === person.id ? { ...p, name } : p)),
            }))
          }
          onDismiss={() => setОтложилиЧей(true)}
        />
      )}
    </div>
  )
}
