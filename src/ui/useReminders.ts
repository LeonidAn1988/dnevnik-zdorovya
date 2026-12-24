/**
 * Держит системные напоминания в согласии с аптечкой и слушает нажатия по ним.
 *
 * Живёт рядом с данными, а не на экране настроек: расписание правится в
 * аптечке, отметки о приёме ставятся на экране приёма, а настройки в это время
 * закрыты. Если бы пересборкой занимался раздел настроек, отмеченный приём
 * продолжал бы напоминать о себе до следующего захода в настройки.
 *
 * Набор переписывается целиком при каждом изменении. Это и есть механизм
 * «повторять, пока не отмечено»: сборщик просто не ставит напоминаний на уже
 * отмеченный приём, поэтому отметка снимает оставшиеся повторы сама.
 */

import { useEffect, useRef, useState } from 'react'
import type { MeasureSubject } from '../logic/course'
import { distinctName, MAX_PEOPLE } from '../logic/people'
import { doseKey, MAX_LABS_PER_PERSON, medicinesForReminder, planReminders, snoozeIsRelevant, type LabSubject } from '../logic/reminders'
import { reminderPeopleOf } from '../logic/reminderAudience'
import type { Reminder, ReminderAction, ReminderKey } from '../platform/ports'
import { getAllMedicines, getAllRegimens, loadSettings } from '../db/store'
import { startOfDay } from '../logic/days'
import { platform } from '../platform/ports'
import { dosings, type Dosing } from '../logic/regimen'
import type { LabTest, Person, Regimen } from '../types'

export interface RemindersInput {
  selectedPeople?: readonly string[]
  extraReminders?: Reminder[]
  medicines: Dosing[]
  /**
   * Кому напоминать измерить давление. Пусто — расписаний нет.
   *
   * Считается снаружи: этот хук о настройках и людях знает ровно столько,
   * сколько ему передали, и расписание измерений — не исключение.
   */
  subjects: MeasureSubject[]
  /**
   * Анализы — все, а не только выбранного человека.
   *
   * Они входят в тот же набор и тот же бюджет: напоминания ставятся одним
   * вызовом, и второй стёр бы первый.
   */
  labs: LabTest[]
  /** Курсы приёма — для анализов, привязанных к концу курса. */
  regimens: Regimen[]
  enabled: boolean
  /** Люди в дневнике: по ним уведомление решает, называть ли владельца. */
  people: Person[]
  sound: string
  /** Повторять, пока приём не отмечен. */
  repeat: boolean
  /** Данные загружены: до этого пустая аптечка ничего не значит. */
  ready: boolean
  /** Человек нажал на уведомление — ждёт экран, где ставится отметка. */
  onOpen: (day: number, about?: 'dose' | 'measure' | 'lab' | 'timer' | 'stock' | 'glucose', person?: string) => void
  /** Человек нажал «Принял» прямо в уведомлении. */
  onTaken: (day: number, slot: string, person?: string, key?: string | null) => void
}

// Холодный запуск может получить «Отложить» раньше первой отрисовки или
// пересборки. Смотрим именно в базу, куда уже пришли правки с компьютера.
export async function canSnooze(key: ReminderKey) {
  if (key.kind !== 'dose' || !key.doseKey || startOfDay(key.day) !== key.day) return false
  const [settings, boxes, regimens] = await Promise.all([loadSettings(), getAllMedicines(), getAllRegimens()])
  const person = key.person ?? (settings.people.length === 1 ? settings.people[0].id : null)
  if (!settings.remindersOn || !person || !reminderPeopleOf(settings).includes(person)) return false
  const items = medicinesForReminder(dosings(boxes, regimens), settings.people, key.slot, key.day, Date.now(), person)
  return items.some(item => !item.autoDeduct) && doseKey(items, key.day, key.slot) === key.doseKey
}

export function useReminders({
  medicines,
  extraReminders = [],
  subjects,
  labs,
  regimens,
  enabled,
  people,
  selectedPeople,
  sound,
  repeat,
  ready,
  onOpen,
  onTaken,
}: RemindersInput) {
  /**
   * Чьи это таблетки. Пока человек один — `null`, и уведомления выглядят как
   * прежде; при нескольких людях каждому ставится своё, с именем в заголовке.
   */
  // Человек берётся из самого курса: коробка с 0.27.0 ничья.
  const personOf = (приём: Dosing): string | null => (people.length <= 1 ? null : приём.person)
  const personName = (id: string): string | null => {
    const owner = people.find(p => p.id === id)
    return owner && people.length > 1 ? distinctName(people, owner) : null
  }
  const acceptsPerson = (id?: string | null) => id
    ? people.some(p => p.id === id) && (selectedPeople === undefined || selectedPeople.includes(id))
    : people.length === 1 ? selectedPeople === undefined || selectedPeople.includes(people[0].id)
    : selectedPeople === undefined || people.every(p => selectedPeople.includes(p.id))
  // Слепок последнего применённого состояния: React вызывает эффект и когда
  // ничего по сути не изменилось (новая ссылка на тот же список), а каждая
  // пересборка — это поход в системный планировщик.
  const applied = useRef<string | null>(null)
  const pending = useRef<Promise<void>>(Promise.resolve())

  /**
   * Горизонт напоминаний конечен, и время его подъедает. Пересобираем при
   * каждом возвращении к приложению — этого достаточно, потому что запас
   * измеряется неделями, а приложение открывают ради самих напоминаний.
   */
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const проснулись = () => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1)
    }
    document.addEventListener('visibilitychange', проснулись)
    const permissionChanged = () => setTick(n => n + 1)
    window.addEventListener('reminder-permissions-changed', permissionChanged)
    return () => {
      document.removeEventListener('visibilitychange', проснулись)
      window.removeEventListener('reminder-permissions-changed', permissionChanged)
    }
  }, [])

  // Обработчики держим в ссылке: подписка на уведомления должна пережить
  // перерисовку, а не пересоздаваться на каждый новый замыкающий колбэк.
  const handlers = useRef({ onOpen, onTaken })
  handlers.current = { onOpen, onTaken }
  const loaded = useRef(ready)
  loaded.current = ready
  const startupActions = useRef<ReminderAction[]>([])
  const dispatch = (action: ReminderAction) => {
    if (action.kind === 'taken') handlers.current.onTaken(action.day, action.slot, action.person, action.doseKey)
    else handlers.current.onOpen(action.day, action.about, action.person)
  }

  useEffect(() => {
    const reminders = platform().reminders
    if (!reminders.isSupported()) return
    return reminders.onAction((action) => {
      // Android can deliver the retained tap before IndexedDB has loaded the
      // people. Do not validate its owner against the empty startup settings.
      if (!loaded.current) startupActions.current.push(action)
      else dispatch(action)
    }, canSnooze)
  }, [])

  useEffect(() => {
    if (!ready) return
    const actions = startupActions.current.splice(0)
    actions.forEach(dispatch)
  }, [ready])

  useEffect(() => {
    // До загрузки аптечки список пуст не потому, что препаратов нет, а потому
    // что их ещё не прочитали. Пересборка в этот момент сняла бы все
    // напоминания — и вернула бы их только через мгновение, а при неудачном
    // стечении обстоятельств не вернула бы вовсе.
    if (!ready) return

    const reminders = platform().reminders
    if (!reminders.isSupported()) return

    // Older backups could keep more profiles than fit into reminder IDs.
    // Preserve roster order and use the existing slots without aliasing IDs.
    const расписаниеЛюдей = new Set(people.slice(0, MAX_PEOPLE).map(p => p.id))
    const принимаетРасписание = (id?: string | null) => acceptsPerson(id) && (!id || расписаниеЛюдей.has(id))

    // Оба рода — одним набором и одним бюджетом. Раздельно ставить нельзя:
    // плагин снимает всё, чего нет в поданном массиве, и второй вызов стёр бы
    // первый. Напоминания об измерении включаются своим переключателем, а не
    // общим: курс измерений бывает у того, кто таблеток не пьёт вовсе.
    // Анализы идут вместе с приёмами и меряются тем же переключателем: он
    // называется «напоминания», а не «напоминания о таблетках».
    const анализы: LabSubject[] = []
    const счётчик = new Map<string, number>()
    for (const test of labs) {
      if (!принимаетРасписание(test.owner)) continue
      const место = people.findIndex((p) => p.id === test.owner)
      const номер = счётчик.get(test.owner) ?? 0
      счётчик.set(test.owner, номер + 1)
      // Больше восьми на человека не ставим: в номере уведомления под анализ
      // отведено три разряда, и девятый получил бы номер первого — одно
      // напоминание сняло бы другое. Молча путать напоминания хуже, чем не
      // поставить их вовсе; сам анализ при этом виден на своём экране.
      if (номер >= MAX_LABS_PER_PERSON) continue
      анализы.push({
        test,
        person: test.owner,
        name: personName(test.owner),
        index: место >= 0 ? место : 0,
        testIndex: номер,
      })
    }

    const planInput = {
      medicines: enabled ? medicines.filter(m => принимаетРасписание(m.person)) : [],
      subjects: subjects.filter(s => принимаетРасписание(s.person)),
      labs: enabled ? анализы : [],
      regimens,
      now: Date.now(),
      options: { repeat, personOf, personName },
    }
    const wanted = [...planReminders(planInput), ...extraReminders.filter(r => r.kind === 'stock' ? people.some(p => acceptsPerson(p.id)) : acceptsPerson(r.person))].sort((a,b) => a.at-b.at).slice(0,400)
    // Из слепка исключены сами моменты показа: они сдвигаются с каждым
    // пересчётом, и сравнение по ним всегда давало бы «изменилось».
    const снимок = JSON.stringify([
      enabled,
      sound,
      repeat,
      selectedPeople,
      // Даже пустой будущий набор может иметь сохранённое «позже».
      // Прекращение курса и последняя отметка обязаны перепроверить его.
      medicines.map(m => [m.regimenId, m.person, m.stoppedAt, m.endsAt, m.scheduleUpdatedAt, m.taken]),
      // Расписания измерений — часть слепка: без них включение курса не
      // считалось бы изменением, и напоминания не появились бы до следующей
      // правки аптечки.
      subjects.map((s) => [s.person, s.index, s.plan.times.join(','), s.plan.days, s.plan.from, s.readings.length]),
      // Смещение часового пояса — часть слепка. Иначе после перелёта или
      // перевода часов набор считался бы неизменным: состав препаратов тот же,
      // а моменты показа съехали на час и больше.
      new Date().getTimezoneOffset(),
      // Подробный текст обязан входить в слепок: смена дозировки не меняет ни
      // идентификатор, ни короткую строку с названиями, и без этого в
      // уведомлении осталась бы старая цифра.
      wanted.map((item) => [item.id, item.at, item.title, item.body, item.details, item.person, item.kind, item.day, item.slot, item.markable, item.doseKey]),
    ])
    let живо = true
    pending.current = pending.current.catch(() => undefined).then(async () => {
      try {
        if (!живо) return
        const exact = await reminders.exactTiming()
        if (!живо) return
        const appliedSnapshot = JSON.stringify([снимок, exact])
        if (applied.current === appliedSnapshot) return
        if ((await reminders.permission()) !== 'granted') {
          if (живо && !wanted.length) await reminders.cancelAll()
          return
        }
        if (!живо) return
        await reminders.schedule(wanted, sound, key =>
          принимаетРасписание(key.person) && (key.kind !== 'dose' || !!key.doseKey) && snoozeIsRelevant(planInput, key),
        )
        if (живо) applied.current = appliedSnapshot
      } catch {
        // Планировщик мог отказать — например, разрешение отозвали в настройках
        // телефона, пока приложение работало. Слепок не запоминаем, чтобы
        // следующая попытка была настоящей, а не пропущенной по совпадению.
      }
    })

    return () => {
      живо = false
    }
  }, [medicines, extraReminders, subjects, labs, regimens, enabled, people, selectedPeople, sound, repeat, ready, tick])
}
