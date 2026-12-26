/**
 * Люди в дневнике.
 *
 * Понятие введено, чтобы отделить человека от памяти прибора. Тонометр помнит
 * двоих — это две кнопки на его корпусе, а не два человека в семье. Людей может
 * быть четверо, у ребёнка прибора нет вовсе, и лекарства у него всё равно свои.
 *
 * Здесь только чистые правила: как завести первого, как найти нынешнего, что
 * значит «ничей препарат». Экранов и хранилища этот модуль не касается.
 */

import type { IntakeSlot, IntakeTimes, LabTest, Measurement, Regimen, Person, Settings } from '../types'
import { plural } from './plural'

/** Имя, которое приложение ставит первому человеку, если своего нет. */
export const ПЕРВЫЙ = 'Я'

/**
 * Сколько людей помещается в один дневник. Предел не от жадности: номер
 * напоминания несёт человека одним разрядом из восьми значений, и девятый
 * получил бы номера первого — система заменила бы его уведомления молча.
 */
export const MAX_PEOPLE = 8

/** Old installations share p1. A second family ID corroborates the matched name. */
export function sameLegacyFamily(local: Person, incoming: Person, localPeople: Person[], sourcePeople: Person[]): boolean {
  return local.name.trim() === incoming.name.trim() && hasSharedStableProfile(localPeople, sourcePeople)
}

export function hasSharedStableProfile(localPeople: Person[], sourcePeople: Person[]): boolean {
  return localPeople.some(p => p.id !== 'p1' && sourcePeople.some(q => q.id === p.id))
}

/**
 * Завести первого человека из прежних настроек.
 *
 * Вызывается один раз при обновлении: до появления людей дневник вёлся на
 * одного, и этот один уже где-то назван — подписью пользователя прибора.
 * Подпись из коробки («Пользователь 1») именем не считаем: человек её не писал,
 * и видеть её вместо своего имени неприятно.
 *
 * Идентификатор — уникальный, а не `p1`. Прежнее постоянное значение означало,
 * что первый человек на каждом телефоне семьи получает один и тот же ключ: при
 * слиянии дневников отец и жена оказались бы одним человеком, а лечится это
 * потом только перебивкой, которая рвёт владельцев коробок и старые копии.
 */
export function firstPerson(settings: Pick<Settings, 'userNames' | 'activeUser'>, seed: string): Person {
  const подпись = (settings.userNames[settings.activeUser] ?? '').trim()
  const своё = подпись.length > 0 && !/^Пользователь\s*\d+$/.test(подпись)
  const memory: 1 | 2 = settings.activeUser === 2 ? 2 : 1
  return { id: defaultPersonId(seed), name: своё ? подпись : ПЕРВЫЙ, deviceUser: memory }
}

/**
 * Идентификатор первого человека — от установки, а не от часов.
 *
 * Это не украшение, а починка потока дублей. Заведённый по умолчанию человек
 * попадал в память, но не в хранилище: `loadSettings` его возвращает, а пишет
 * настройки только правка из интерфейса. Пока человек ничего не менял, при
 * каждом холодном старте рождался новый «Я» с новым ключом от часов, и
 * семейный обмен разносил их по телефонам — сопоставляются люди только по
 * ключу, имена не сравниваются нигде. У владельца так накопилось двое.
 *
 * Ключ установки живёт в хранилище отдельно от настроек и переживает всё, кроме
 * удаления приложения, поэтому один телефон теперь всегда даёт одного «Я».
 * Пустое зерно (платформа не ответила) — откат на прежнее поведение: лучше
 * лишний человек, чем человек без ключа.
 */
export function defaultPersonId(seed: string): string {
  const чистое = seed.trim()
  return чистое ? `p${чистое}` : newPersonId(Date.now())
}

/**
 * Новый идентификатор человека. Время в основе: двоих в одну миллисекунду не
 * заводят. Для добавленных руками это верно — их заводит человек, по одному.
 */
export function newPersonId(now: number): string {
  return `p${now.toString(36)}`
}

/**
 * Кто сейчас выбран.
 *
 * Возвращает первого, если выбранный пропал: человека могли удалить на другом
 * устройстве и прислать настройки копией. Пустой экран без объяснения хуже, чем
 * чужой дневник, — и то и другое человек заметит, но второе он поймёт.
 */
export function activePersonOf(settings: Pick<Settings, 'people' | 'activePerson'>): Person | null {
  if (settings.people.length === 0) return null
  return settings.people.find((p) => p.id === settings.activePerson) ?? settings.people[0]
}

/**
 * Курсы приёма выбранного человека.
 *
 * Пришло на смену `medicinesOf`: коробка с 0.27.0 ничья — она стоит в доме, а
 * не у человека, — и «мои лекарства» теперь значит «мои курсы приёма».
 */
export function regimensOfPerson(regimens: Regimen[], personId: string): Regimen[] {
  return regimens.filter((r) => r.person === personId)
}

/**
 * Курсы приёма выбранного человека — с явным ответом на «человека нет».
 *
 * Пустой список, а не все курсы всех. Раньше отбор стоял прямо в экране и при
 * неизвестном человеке отдавал **всё**: «Обзор» под одним именем показывал
 * чужие приёмы — с красным «!» и кнопкой «Принял» в двух касаниях. Найдено на
 * живом дневнике 23 сентября 2026 (`BACKLOG.md` §24и).
 *
 * Запасной путь «показать всех» был неверен и без этого случая. `activePersonOf`
 * возвращает `null`, только когда список людей пуст, — а при пустом списке «все
 * курсы» это не разумное умолчание, а показ чужого под своим именем. Пустая
 * карточка «Сегодня» на секунду человека не обманет; чужие таблетки обманут.
 *
 * Тип `T` вместо `Regimen`: экран приёма работает со склейкой коробки и курса
 * (`Dosing`), у которой своего `id` нет, а `person` есть.
 */
export function intakesOfPerson<T extends { person: string }>(intakes: T[], personId: string | null): T[] {
  return personId === null ? [] : intakes.filter((item) => item.person === personId)
}


/**
 * Память прибора, чьи измерения показывать.
 *
 * У человека без прибора её нет, и дневник давления у него пустой. Подставлять
 * ему чужие измерения нельзя: это чужое здоровье под его именем.
 */
export function deviceUserOf(person: Person | null): number | null {
  return person?.deviceUser ?? null
}

/**
 * Свободные памяти прибора.
 *
 * Их две, и занимать одну дважды нельзя: два человека на одной памяти означают
 * один дневник давления на двоих, где не разобрать, чьё измерение.
 */
export function freeDeviceUsers(people: Person[], exceptId?: string): (1 | 2)[] {
  const занято = new Set(people.filter((p) => p.id !== exceptId).map((p) => p.deviceUser))
  return ([1, 2] as const).filter((u) => !занято.has(u))
}

/**
 * Часы стандартных приёмов выбранного человека.
 *
 * У каждого они свои: у одного утро в шесть, у другого в девять. Пока своих
 * нет, берутся общие из настроек — так ведёт себя тот, кого завели до появления
 * этой возможности, и так же ведёт себя единственный человек, которому
 * разделение ни к чему.
 */
export function intakeTimesOf(person: Person | null, fallback: IntakeTimes): IntakeTimes {
  return person?.intakeTimes ?? fallback
}

/** Заголовки четырёх исходных кнопок — в том виде, в каком они были зашиты. */
const ИСХОДНЫЕ: { id: keyof IntakeTimes; title: string }[] = [
  { id: 'morning', title: 'Утром' },
  { id: 'day', title: 'Днём' },
  { id: 'evening', title: 'Вечером' },
  { id: 'night', title: 'На ночь' },
]

/**
 * Кнопки стандартных приёмов у человека.
 *
 * Своих нет — берутся общие; общих нет — четыре исходных из `intakeTimes`.
 * Так дневник, заведённый до появления настраиваемых кнопок, продолжает
 * работать ровно как прежде.
 */
export function intakeSlotsOf(
  person: Person | null,
  settings: Pick<Settings, 'intakeTimes' | 'intakeSlots'>,
): IntakeSlot[] {
  const свои = person?.intakeSlots ?? settings.intakeSlots
  if (свои && свои.length > 0) return свои
  const часы = intakeTimesOf(person, settings.intakeTimes)
  return ИСХОДНЫЕ.map(({ id, title }) => ({ id, title, time: часы[id] }))
}

/** Новый ключ кнопки приёма. Время в основе: двух за миллисекунду не заводят. */
export function newSlotId(now: number): string {
  return `s${now.toString(36)}`
}

/**
 * Записать кнопки приёма — человеку или в общие настройки.
 *
 * Заодно обновляются четыре старых поля `intakeTimes`: их читают копии,
 * снятые прежними версиями, и сборки, которые о настраиваемых кнопках не
 * знают. Совпадение по ключу, а не по месту: человек мог убрать «Днём», и
 * подставлять на его место «Вечером» значило бы сдвинуть чужое время.
 */
export function setIntakeSlots(
  settings: Pick<Settings, 'people' | 'intakeTimes' | 'intakeSlots'>,
  personId: string | null,
  slots: IntakeSlot[],
): Partial<Settings> {
  const прежние = settings.intakeTimes
  const время = (id: keyof IntakeTimes) => slots.find((slot) => slot.id === id)?.time ?? прежние[id]
  const совместимость: IntakeTimes = {
    morning: время('morning'),
    day: время('day'),
    evening: время('evening'),
    night: время('night'),
  }
  if (settings.people.length <= 1 || !personId) {
    return { intakeSlots: slots, intakeTimes: совместимость }
  }
  // В семье совместимые часы пишутся человеку, а не в общие настройки: иначе
  // правка кнопок отцу сдвигала бы часы жене — ровно то, чего личные кнопки и
  // должны были избежать.
  return {
    people: settings.people.map((p) => (p.id === personId ? { ...p, intakeSlots: slots, intakeTimes: совместимость } : p)),
  }
}

/**
 * Целевое давление человека. Своё, если назначено; иначе общее из настроек.
 *
 * Тот же приём, что с часами приёма: личное поле необязательно, и дневник,
 * заведённый до его появления, продолжает работать по общим цифрам.
 */
export function targetsOf(
  person: Person | null,
  fallback: Pick<Settings, 'targetSys' | 'targetDia'>,
): { sys: number; dia: number } {
  return person?.targets ?? { sys: fallback.targetSys, dia: fallback.targetDia }
}

/** Пороги сахара человека. Своё, если назначено; иначе общее из настроек. */
export function glucoseTargetsOf(
  person: Person | null,
  fallback: Pick<Settings, 'glucoseFastingMax' | 'glucosePostMealMax' | 'glucoseLow'>,
): { fastingMax: number; postMealMax: number; low: number } {
  return (
    person?.glucose ?? {
      fastingMax: fallback.glucoseFastingMax,
      postMealMax: fallback.glucosePostMealMax,
      low: fallback.glucoseLow,
    }
  )
}

/** Личный дневник и отправка наружу требуют однозначной привязки.
 * В старых копиях могли быть несколько людей с одной кнопкой Omron. */
export function confirmedReadingOwner(people: Person[], m: Pick<Measurement, 'person' | 'user'>): string | null {
  if (m.person) return people.some(p => p.id === m.person) ? m.person : null
  if (m.user !== 1 && m.user !== 2) return null
  const owners = people.filter(p => p.deviceUser === m.user)
  return owners.length === 1 ? owners[0].id : null
}

/** Прежнее правило для разбора дублей и миграций: первый с этой кнопкой. */
export function readingOwnerId(people: Person[], m: Pick<Measurement, 'person' | 'user'>): string | null {
  if (m.person) return people.some((p) => p.id === m.person) ? m.person : null
  return people.find((p) => p.deviceUser === m.user)?.id ?? null
}

export class ProfileChangedError extends Error {
  constructor(message = 'Состав семьи изменился. Выберите человека заново.') {
    super(message)
    this.name = 'ProfileChangedError'
  }
}

/** Удалять можно только пустой профиль: история принадлежит человеку навсегда. */
export function personDeletionBlockers(
  person: Person,
  measurements: Measurement[],
  regimens: Regimen[],
  labs: LabTest[],
  settings: Pick<Settings, 'mergedPeople' | 'mealTimers' | 'glucoseTimers' | 'notificationHistory'>,
): { label: string; count: number }[] {
  const belongs = (owner: string | undefined) => owner === person.id || redirectPerson(owner, settings.mergedPeople) === person.id
  const readings = measurements.filter((m) => m.person
    ? belongs(m.person)
    : person.deviceUser != null && m.user === person.deviceUser)
  return [
    { label: 'Измерения давления', count: readings.filter((m) => m.kind === 'bp').length },
    { label: 'Измерения сахара', count: readings.filter((m) => m.kind === 'glucose').length },
    { label: 'Курсы приёма и их история', count: regimens.filter((r) => belongs(r.person)).length },
    { label: 'Анализы и их снимки', count: labs.filter((lab) => belongs(lab.owner)).length },
    { label: 'Расписание измерений давления', count: person.measurePlan?.times.length ? 1 : 0 },
    { label: 'Таймеры еды и приёма', count: (settings.mealTimers ?? []).filter((timer) => belongs(timer.person)).length },
    { label: 'Таймеры измерения сахара', count: (settings.glucoseTimers ?? []).filter((timer) => belongs(timer.person)).length },
    { label: 'Записи в истории уведомлений', count: (settings.notificationHistory ?? []).filter((entry) => belongs(entry.person)).length },
  ].filter((item) => item.count > 0)
}

export interface MergeReport {
  /** Сколько измерений сменило владельца. */
  measurements: number
  /** Сколько курсов приёма сменило человека. */
  regimens: number
  /** Сколько анализов сменило владельца. */
  labs: number
  /** Сколько записей удалено вместо переноса. */
  removed: number
  /** Кнопка прибора, которая освободилась. `null` — ничего не освободилось. */
  freedDeviceUser: 1 | 2 | null
  /** Личные настройки взяты от проигравшего, потому что у выжившего их не было. */
  tookPersonal: boolean
}

/**
 * Объединить двух людей в одного.
 *
 * Понадобилось, когда у владельца в списке оказалось двое «Я»: приложение
 * заводило нового человека при каждом запуске, а семейный обмен разносил их по
 * телефонам. Кран починен в 0.25.0, но накопившихся это не убрало.
 *
 * **Просто удалить лишнего нельзя.** Измерения, помеченные его
 * идентификатором, исчезли бы отовсюду: поиск по человеку сравнивает только с
 * выбранным, а запасной путь «по кнопке прибора» работает лишь у записей, где
 * поля `person` нет вовсе. Поэтому сначала переписываются ссылки, и только
 * потом человек уходит из списка.
 *
 * Коробки здесь не трогаются: с 0.27.0 они ничьи и стоят в общей аптечке.
 * Переходят курсы приёма — вместе с отметками и историей.
 */
export function mergePeople(
  settings: Pick<Settings, 'people' | 'activePerson' | 'mergedPeople'>,
  measurements: Measurement[],
  regimens: Regimen[],
  labs: LabTest[],
  pair: { loser: string; winner: string },
  /**
   * Что делать с записями проигравшего.
   *
   * По умолчанию — перенести: обычно это один и тот же человек, и его
   * измерения нужны. Но бывает и наоборот: прибор дали проверить, замеры легли
   * на лишнего человека, и переносить их к себе — значит испортить свою
   * историю чужими числами. Руками их не вычистить: удаление у записи
   * поштучное, а «Удалить все измерения» сносит и чужие.
   */
  options: { dropMeasurements?: boolean } = {},
): {
  settings: Partial<Settings>
  measurements: Measurement[]
  regimens: Regimen[]
  labs: LabTest[]
  /** Идентификаторы записей под удаление. Пусто, когда записи переносятся. */
  removed: string[]
  report: MergeReport
} | null {
  const { loser, winner } = pair
  const проигравший = settings.people.find((p) => p.id === loser)
  const выживший = settings.people.find((p) => p.id === winner)
  if (!проигравший || !выживший || loser === winner) return null

  /*
   * Измерения переписываются у обоих, а не только у проигравшего.
   *
   * У старых записей поля `person` нет, и они ходят за кнопкой прибора. Если у
   * проигравшего была кнопка 2, а у выжившего 1, то после слияния «кнопка 2»
   * становится ничьей, и эти записи осиротели бы. Явная простановка снимает
   * зависимость от кнопок навсегда.
   */
  const изменённые: Measurement[] = []
  const удаляемые: string[] = []
  for (const m of measurements) {
    const чей = readingOwnerId(settings.people, m)
    if (чей !== loser && чей !== winner) continue
    // Записи проигравшего под снос — но только его. Свои у выжившего всё равно
    // надо закрепить явно: кнопка прибора после слияния перестаёт их разводить.
    if (options.dropMeasurements && чей === loser) {
      удаляемые.push(m.id)
      continue
    }
    if (m.person === winner) continue
    изменённые.push({ ...m, person: winner })
  }

  // Коробки не трогаем: с 0.27.0 они ничьи. Человек — у курса приёма.
  const курсы = regimens.filter((r) => r.person === loser).map((r) => ({ ...r, person: winner }))

  /*
   * Анализы — та же история, что с курсами, и их здесь однажды уже забыли.
   *
   * Правило простое: карта объединения обязана вести **всё**, у чего есть
   * владелец. Забытый анализ не ломается с грохотом — он просто исчезает с
   * экрана, потому что его `owner` указывает на человека, которого больше нет
   * в списке. Снимки бланков уходят вместе с ним: они привязаны к анализу, а
   * не к человеку.
   */
  const анализы = labs.filter((t) => t.owner === loser).map((t) => ({ ...t, owner: winner }))

  // Кнопка прибора: своя дороже чужой, но пустое место занимается.
  const кнопка = выживший.deviceUser ?? проигравший.deviceUser
  const освободилась = выживший.deviceUser && проигравший.deviceUser && выживший.deviceUser !== проигравший.deviceUser
    ? проигравший.deviceUser
    : null

  // Личное: своё держим, пустое дописываем. Заменять заполненное нельзя —
  // тот же приём, что при дописывании полей из копии.
  const слитый: Person = {
    ...выживший,
    deviceUser: кнопка,
    intakeTimes: выживший.intakeTimes ?? проигравший.intakeTimes,
    intakeSlots: выживший.intakeSlots ?? проигравший.intakeSlots,
    measurePlan: выживший.measurePlan ?? проигравший.measurePlan,
    targets: выживший.targets ?? проигравший.targets,
    glucose: выживший.glucose ?? проигравший.glucose,
  }
  const взялЛичное =
    (!выживший.intakeTimes && !!проигравший.intakeTimes) ||
    (!выживший.intakeSlots && !!проигравший.intakeSlots) ||
    (!выживший.measurePlan && !!проигравший.measurePlan) ||
    (!выживший.targets && !!проигравший.targets) ||
    (!выживший.glucose && !!проигравший.glucose)

  const люди = settings.people.filter((p) => p.id !== loser).map((p) => (p.id === winner ? слитый : p))

  // Карта с перецепкой хвостов: если A вёл к проигравшему, теперь он ведёт к
  // выжившему. Иначе цепочка упёрлась бы в мёртвый идентификатор.
  const карта: Record<string, string> = {}
  for (const [откуда, куда] of Object.entries(settings.mergedPeople ?? {})) {
    карта[откуда] = куда === loser ? winner : куда
  }
  карта[loser] = winner

  return {
    settings: collapsePersonal({
      people: люди,
      activePerson: settings.activePerson === loser ? winner : settings.activePerson,
      mergedPeople: карта,
    }),
    measurements: изменённые,
    regimens: курсы,
    labs: анализы,
    removed: удаляемые,
    report: {
      measurements: изменённые.length,
      regimens: курсы.length,
      labs: анализы.length,
      removed: удаляемые.length,
      freedDeviceUser: освободилась ?? null,
      tookPersonal: взялЛичное,
    },
  }
}

/**
 * Когда остался один человек, личное переезжает в общее.
 *
 * Иначе вскрывается давний дефект: при одном человеке записи личных настроек
 * уходят в общие (`setIntakeSlots`, `setTargets`, `setGlucoseTargets`,
 * `setMeasurePlan` все проверяют `people.length <= 1`), а чтение всё равно идёт
 * из человека. Правка часов приёма и норм просто перестаёт действовать. До
 * слияния до этого доходили редко — только удалив второго человека; слияние
 * делает случай обычным.
 */
export function collapsePersonal<T extends Partial<Settings> & { people: Person[] }>(patch: T): T {
  if (patch.people.length !== 1) return patch
  const один = patch.people[0]
  const общее: Partial<Settings> = {}
  if (один.targets) {
    общее.targetSys = один.targets.sys
    общее.targetDia = один.targets.dia
  }
  if (один.glucose) {
    общее.glucoseFastingMax = один.glucose.fastingMax
    общее.glucosePostMealMax = один.glucose.postMealMax
    общее.glucoseLow = один.glucose.low
  }
  if (один.intakeTimes) общее.intakeTimes = один.intakeTimes
  if (один.intakeSlots) общее.intakeSlots = один.intakeSlots
  if (один.measurePlan) общее.measurePlan = один.measurePlan

  const {
    targets: _t,
    glucose: _g,
    intakeTimes: _it,
    intakeSlots: _is,
    measurePlan: _mp,
    ...чистый
  } = один
  return { ...patch, ...общее, people: [чистый] }
}

/** Куда ведёт идентификатор после всех объединений. Незнакомый — сам к себе. */
export function redirectPerson(id: string | null | undefined, map: Record<string, string> | undefined): string | null {
  if (!id) return id ?? null
  return map?.[id] ?? id
}

/* ── Тёзки и «чей это телефон» ─────────────────────────────────────────────
 *
 * Дубли «Я» заводятся не от ошибки, а от устройства обмена: людей сопоставляют
 * только по ключу, а ключ у каждой установки свой. Значит двое «Я» — это либо
 * один человек с двумя телефонами, либо двое разных, каждый назвавшийся по
 * умолчанию. Различить их приложение не может, а вылечить их надо по-разному:
 * первых объединить, вторых переименовать. Поэтому оно обязано спросить — и
 * спросить в тот единственный момент, когда ответ ещё есть: когда обмен
 * впервые привёз состав семьи.
 */

/** Учитываем, что браузер схлопывает пробелы, а диктор не различает регистр. */
function ключИмени(name: string | undefined): string {
  return (name ?? '').normalize().trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru')
}

/**
 * Имена, которые носят двое и больше.
 *
 * Регистр не различаем: «Оля» и «оля» — один человек, набранный по-разному, и
 * показывать их как разных значит предлагать лечить то, чего нет. Возвращаем
 * написание первого — оно и стоит в списке выше.
 */
export function namesakesOf(people: Pick<Person, 'name'>[]): string[] {
  const сколько = new Map<string, { имя: string; счёт: number }>()
  for (const p of people) {
    const ключ = ключИмени(p.name)
    if (ключ === '') continue
    const было = сколько.get(ключ)
    if (было) было.счёт += 1
    else сколько.set(ключ, { имя: p.name.trim(), счёт: 1 })
  }
  return [...сколько.values()].filter((x) => x.счёт > 1).map((x) => x.имя)
}

/**
 * Кто уже носит это имя, кроме названного. `null` — имя свободно.
 *
 * Пустое имя не занято никем: человек, которого только что завели, ещё
 * безымянен, и запрещать безымянность было бы запретом на саму заготовку.
 */
export function nameTakenBy(people: Person[], id: string, name: string): Person | null {
  const ключ = ключИмени(name)
  if (ключ === '') return null
  return people.find((p) => p.id !== id && ключИмени(p.name) === ключ) ?? null
}

/**
 * Семья ещё не заведена: один человек с именем по умолчанию.
 *
 * Идентификатор не смотрим намеренно: после удаления и повторного добавления
 * он уже не тот, а дневник от этого незаведённым быть не перестаёт. То же
 * правило читает `takesPersonalFrom` — оно там и родилось, и держать его в
 * двух местах значит однажды их развести.
 */
export function familyUnset(people: Pick<Person, 'name'>[]): boolean {
  return people.length <= 1 && (people[0]?.name ?? ПЕРВЫЙ).trim() === ПЕРВЫЙ
}

/**
 * Пора ли спросить, чей это телефон.
 *
 * Два условия, и оба читаются из нынешнего состояния: людей больше одного —
 * иначе выбирать не из кого и дубля быть не может, — и выбранный человек всё
 * ещё зовётся именем по умолчанию, то есть здесь никто не назвался.
 *
 * Состоянием, а не событием обмена: приложение могли закрыть прямо посреди
 * чтения чужих файлов, и вопрос, привязанный к событию, тогда не задался бы
 * никогда, а дубль остался бы.
 *
 * Отдельной пометки «здесь уже отвечали» нет намеренно — она была и оказалась
 * лишней. Любой ответ сам делает это условие ложным: «это я» уводит местного
 * человека в объединение, «я здесь новый» даёт ему имя. Пометка же молча
 * дублировала бы то, что и так видно, и однажды разошлась бы с этим.
 * Закрывший вопрос, не ответив, увидит его снова — так и задумано.
 */
export function shouldAskWhose(settings: Pick<Settings, 'people' | 'activePerson'>): boolean {
  if (settings.people.length < 2) return false
  return (activePersonOf(settings)?.name ?? '').trim() === ПЕРВЫЙ
}

/** Сколько записей числится за человеком. */
export interface Tally {
  measurements: number
  regimens: number
  labs: number
}

export const ПУСТОЙ_СЧЁТ: Tally = { measurements: 0, regimens: 0, labs: 0 }

/**
 * Что числится за человеком — тем же счётом, каким это ищут экраны.
 *
 * Измерение человека не несло до 0.20.0, и у старых записей поле пустое: такие
 * ищутся по кнопке прибора, как их ищет и сам экран давления. Считать иначе
 * значит обещать перенести больше или меньше, чем перенесётся.
 */
export function tallyOf(
  people: Person[],
  measurements: Pick<Measurement, 'person' | 'user'>[],
  regimens: Pick<Regimen, 'person'>[],
  labs: Pick<LabTest, 'owner'>[],
  id: string,
): Tally {
  const кто = people.find((p) => p.id === id)
  return {
    measurements: measurements.filter((m) =>
      m.person ? m.person === id : кто?.deviceUser != null && m.user === кто.deviceUser,
    ).length,
    regimens: regimens.filter((r) => r.person === id).length,
    labs: labs.filter((t) => t.owner === id).length,
  }
}

/**
 * Имя, по которому человека можно отличить от тёзки.
 *
 * Ровно тот случай, ради которого всё и делается: в списке двое «Я», и
 * вопрос «вы который из них?» без различающей черты не имеет ответа.
 *
 * При выборе и записи подпись не должна меняться от нового измерения.
 * Счётчики передают только там, где разбирают дубли. Если кнопка прибора
 * тоже совпадает, используем позицию в полном списке семьи. В хранилище
 * и обработчиках выбора по-прежнему используется только id.
 */
export function distinctName(
  people: Person[],
  person: Person | null | undefined,
  tally?: (id: string) => Tally,
): string {
  if (!person) return 'без имени'
  const номер = (p: Person) => people.findIndex(other => other.id === p.id) + 1
  const имя = (p: Person) => p.name.trim().replace(/\s+/gu, ' ') ||
    (tally || !номер(p) ? 'без имени' : `Человек ${номер(p)}`)
  const своё = имя(person)
  const тёзки = people.filter(p => ключИмени(имя(p)) === ключИмени(своё))
  // В аптечке есть отдельный вариант «Все», в листе выбора — кнопка «Закрыть».
  if (тёзки.length < 2 && (tally || !['все', 'закрыть'].includes(ключИмени(своё)))) return своё
  const различает = (черта: (x: Person) => unknown) =>
    тёзки.filter((x) => черта(x) === черта(person)).length === 1
  const кнопка = person.deviceUser && различает(x => x.deviceUser)
  if (!tally) {
    const признак = кнопка ? `кнопка ${person.deviceUser}` : `профиль ${номер(person)}`
    let подпись = `${своё} (${признак})`
    // У другого человека такая подпись уже может быть введена вручную.
    while (people.some(p => ключИмени(имя(p)) === ключИмени(подпись))) {
      подпись = `Профиль ${номер(person)} · ${подпись}`
    }
    return подпись
  }
  if (кнопка) return `${своё} (кнопка ${person.deviceUser})`
  const записей = (x: Person) => tally(x.id).measurements
  if (различает(записей)) {
    const n = записей(person)
    return `${своё} (${n} ${plural(n, 'запись', 'записи', 'записей')})`
  }
  const курсов = (x: Person) => tally(x.id).regimens
  if (различает(курсов)) {
    const n = курсов(person)
    return `${своё} (${n} ${plural(n, 'курс приёма', 'курса приёма', 'курсов приёма')})`
  }
  return `${своё} (№ ${номер(person)} в списке)`
}

/**
 * Что перейдёт при объединении — словами, для подтверждения.
 *
 * Пусто — переходить нечему: телефон свежий, записей на нём ещё нет. Тогда и
 * пугать нечем, и подтверждение лишнее.
 */
export function describeTally(tally: Tally): string {
  const части: string[] = []
  if (tally.measurements > 0)
    части.push(`${tally.measurements} ${plural(tally.measurements, 'измерение', 'измерения', 'измерений')}`)
  if (tally.regimens > 0)
    части.push(`${tally.regimens} ${plural(tally.regimens, 'курс приёма', 'курса приёма', 'курсов приёма')}`)
  if (tally.labs > 0) части.push(`${tally.labs} ${plural(tally.labs, 'анализ', 'анализа', 'анализов')}`)
  return части.join(', ')
}
