/**
 * Люди в дневнике: кого ведём и у кого какая кнопка на приборе.
 *
 * Отдельная сущность появилась потому, что прежние «Пользователь 1» и
 * «Пользователь 2» — это две кнопки на корпусе тонометра, а не два человека в
 * семье. Людей может быть четверо, у ребёнка прибора нет вовсе, и лекарства у
 * него всё равно свои.
 *
 * Список и человек — два экрана, а не одна длинная карточка: у каждого есть имя,
 * кнопка прибора, часы приёма и удаление, и вчетвером это было четыре
 * одинаковых блока подряд, в которых легко удалить не того.
 */

import { useRef, useState } from 'react'
import type { IntakeSlot, LabTest, Measurement, Regimen, Person, Settings as SettingsData } from '../types'
import {
  distinctName,
  freeDeviceUsers,
  intakeSlotsOf,
  MAX_PEOPLE,
  nameTakenBy,
  namesakesOf,
  newSlotId,
  ПЕРВЫЙ,
  personDeletionBlockers,
  ProfileChangedError,
  readingOwnerId,
  regimensOfPerson,
  setIntakeSlots,
  tallyOf,
} from '../logic/people'
import { describePerson } from '../logic/settings'
import { plural } from '../logic/plural'
import { BackBar, Banner, Field, NavRow } from './bits'
import { FilterButton } from './Picker'

/** Кнопка пользователя на приборе: своя, чужая занятая или никакой. */
function DeviceMemory({
  person,
  people,
  onChange,
  disabled = false,
}: {
  person: Person
  people: Person[]
  onChange: (next: 1 | 2 | undefined) => void
  disabled?: boolean
}) {
  const свободные = freeDeviceUsers(people, person.id)

  return (
    <div>
      <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
        Кнопка пользователя на тонометре
      </div>
      <div className="segmented segmented--fill" role="group" aria-label={`Кнопка на тонометре, ${distinctName(people, person)}`}>
        <button type="button" disabled={disabled} aria-pressed={person.deviceUser === undefined} onClick={() => onChange(undefined)}>
          Нет
        </button>
        {([1, 2] as const).map((memory) => (
          <button
            type="button"
            key={memory}
            aria-pressed={person.deviceUser === memory}
            // Занятую другим кнопку не отдаём: два человека на одной памяти —
            // это один дневник давления на двоих, где не разобрать, чьё
            // измерение, и разобрать потом уже нельзя.
            disabled={disabled || !свободные.includes(memory)}
            onClick={() => onChange(memory)}
          >
            {memory}
          </button>
        ))}
      </div>
      <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
        {person.deviceUser === undefined
          ? 'С прибора записи не загружаются. Давление можно записывать вручную.'
          : 'Измерение ложится тому, чья кнопка нажата на приборе.'}
      </div>
    </div>
  )
}

/** Черновик живёт только на этом экране. Закрытие любым способом его сбрасывает. */
export function NewPersonScreen({ people, measurements, onCreate, onBack }: {
  people: Person[]
  measurements: Measurement[]
  onCreate: (person: Person) => Promise<void>
  onBack: () => void
}) {
  const [name, setName] = useState('')
  const [deviceUser, setDeviceUser] = useState<Person['deviceUser']>()
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const clean = name.trim().replace(/\s+/gu, ' ')
  const duplicate = nameTakenBy(people, '', clean)
  const nameError = !clean && name ? 'Введите имя.'
    : clean === ПЕРВЫЙ ? 'Укажите имя человека, чтобы различать дневники.'
    : duplicate ? 'Такое имя уже есть. Добавьте фамилию или другое уточнение.' : ''
  const blocked = people.length >= MAX_PEOPLE ? `В дневнике уже ${MAX_PEOPLE} человек.`
    : deviceUser && !freeDeviceUsers(people).includes(deviceUser)
      ? 'Кнопка уже занята. Выберите другую или нажмите «Нет».' : ''
  const inherited = deviceUser ? measurements.filter(m => !m.person && m.user === deviceUser).length : 0
  const valid = clean && !nameError && !blocked
  return (
    <div className="stack">
      <BackBar onBack={onBack} />
      <form className="card stack" aria-label="Новый профиль" data-busy={busy} onSubmit={async event => {
        event.preventDefault()
        if (!valid || submitting.current) return
        submitting.current = true
        setBusy(true)
        setFailure('')
        try {
          await onCreate({ id: `p${crypto.randomUUID()}`, name: clean, deviceUser })
        } catch (error) {
          setFailure(error instanceof ProfileChangedError ? error.message
            : 'Не удалось создать профиль. Проверьте имя и повторите попытку.')
        } finally {
          submitting.current = false
          setBusy(false)
        }
      }}>
        <h2>Новый профиль</h2>
        <Field label="Имя">
          <input required value={name} disabled={busy} placeholder="Как называть в дневнике"
            aria-invalid={!!nameError} aria-describedby={nameError ? 'new-person-name-error' : undefined}
            onChange={event => { setName(event.target.value); setFailure('') }} />
        </Field>
        {nameError && <div className="critical-text" id="new-person-name-error" role="alert">{nameError}</div>}
        <DeviceMemory person={{ id: '', name: 'новый профиль', deviceUser }} people={people} disabled={busy}
          onChange={memory => { setDeviceUser(memory); setFailure('') }} />
        {!blocked && inherited > 0 && <Banner tone="warning">В новый дневник попадут прежние измерения без имени с кнопки {deviceUser} ({inherited}). Проверьте, кому они принадлежат.</Banner>}
        <div className="muted">Новый профиль сразу станет активным.</div>
        {(blocked || failure) && <div className="critical-text" role="alert">{blocked || failure}</div>}
        <div className="row row--stack">
          <button type="submit" className="btn btn--primary" disabled={!valid || busy}>{busy ? 'Сохраняю…' : 'Создать профиль'}</button>
          <button type="button" className="btn" disabled={busy} onClick={onBack}>Отмена</button>
        </div>
      </form>
    </div>
  )
}

/** Экран одного человека: имя, кнопка прибора, часы приёма, удаление. */
export function PersonScreen({
  person,
  settings,
  regimens,
  labs,
  familyOutdated,
  measurements,
  onChange,
  onMerge,
  onDelete,
  onBack,
}: {
  person: Person
  settings: SettingsData
  /** Курсы и их история запрещают удаление человека. */
  regimens: Regimen[]
  /** Нужны, чтобы перед объединением назвать и анализы: они переезжают вместе
      со снимками бланков, а снимки в копию дневника не идут. */
  labs: LabTest[]
  /** Сколько телефонов семьи прислали файл сборки, не знающей про курсы. */
  familyOutdated: number
  /** Нужны, чтобы показать до объединения, сколько записей перейдёт. */
  measurements: Measurement[]
  onChange: (next: Partial<SettingsData>) => void
  /**
   * Объединить: курсы, анализы и лишний человек уходят к выжившему.
   *
   * `reviewed` — стереть только подтверждённые измерения вместо переноса.
   * Нужно, когда прибор давали проверить и замеры легли на лишнего человека:
   * переносить их к себе значит испортить свою историю чужими числами.
   */
  onMerge: (loser: string, winner: string, reviewed?: readonly Measurement[]) => Promise<void>
  /** Проверить хранилище и удалить только пустой профиль. */
  onDelete: (who: string) => Promise<void>
  onBack: () => void
}) {
  const [удаляем, setУдаляем] = useState(false)
  /** Стереть записи проигравшего вместо переноса. По умолчанию — переносим. */
  const [стеретьЗаписи, setСтеретьЗаписи] = useState(false)
  // Capture both candidates when opening the preview. Neither a sync rerender
  // nor a change of winner may silently expand the confirmed deletion set.
  const [preview, setPreview] = useState<{
    self: string; other: string; rows: Map<string, Measurement[]>
  } | null>(null)
  /** Кто остаётся главным. */
  const [главный, setГлавный] = useState<string>(person.id)
  const [занято, setЗанято] = useState(false)
  const [ошибкаСлияния, setОшибкаСлияния] = useState<string | null>(null)
  const [ошибкаУдаления, setОшибкаУдаления] = useState<string | null>(null)
  const { people } = settings
  const мешаетУдалить = personDeletionBlockers(person, measurements, regimens, labs, settings)
  /** Имя уже занято другим человеком — об этом говорим прямо под полем. */
  const занятоИмя = nameTakenBy(people, person.id, person.name) !== null
  const последний = people.length === 1

  /** Сколько записей числится за человеком — считаем так же, как их ищет экран. */
  const записейУ = (id: string) => {
    const кто = people.find((p) => p.id === id)
    return measurements.filter((m) => (m.person ? m.person === id : кто?.deviceUser != null && m.user === кто.deviceUser))
      .length
  }
  /** Курсов приёма у человека. Коробки с 0.27.0 ничьи и в счёт не идут. */
  const курсовУ = (id: string) => regimensOfPerson(regimens, id).length
  const анализовУ = (id: string) => labs.filter((t) => t.owner === id).length
  const другие = people.filter((p) => p.id !== person.id)
  const сливаемС = preview?.self === person.id && другие.some(p => p.id === preview.other) ? preview.other : null
  const второй = сливаемС ? people.find((p) => p.id === сливаемС) : null
  const проигравший = второй && (главный === person.id ? второй : person)
  const выживший = второй && (главный === person.id ? person : второй)
  const reviewed = проигравший ? preview?.rows.get(проигравший.id) : undefined
  const stale = стеретьЗаписи && проигравший && reviewed?.length !== записейУ(проигравший.id)
  const имя = (p: Person | null | undefined) => distinctName(people, p, id => tallyOf(people, measurements, regimens, labs, id))

  /**
   * Кто из двоих главнее по умолчанию.
   *
   * Одних записей мало: у тёзок на настоящем дневнике их поровну — оба сидят
   * на первой кнопке прибора и видят одни и те же. Тогда решают курсы приёма, а
   * если и их поровну — тот, чей дневник открыт. Иначе главным по умолчанию
   * вставал бы пустой, и владельцу пришлось бы это заметить.
   */
  const весомее = (a: Person, b: Person) => {
    const вес = (p: Person) => [записейУ(p.id), курсовУ(p.id), p.id === settings.activePerson ? 1 : 0]
    const [x, y] = [вес(a), вес(b)]
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i] > y[i] ? a : b
    return b
  }

  /**
   * Кто ещё сейчас показывает записи без пометки, которые уедут выжившему.
   *
   * Экран измерений отдаёт запись без пометки каждому, кто сидит на её кнопке
   * прибора, а после объединения она закрепляется за человеком явно. Для
   * третьего с той же кнопкой это значит, что записи из его списка пропадут —
   * и знать об этом надо до нажатия, а не после.
   */
  const теряют = (() => {
    if (!выживший || !проигравший) return []
    const кнопки = new Set(
      measurements
        .filter((m) => !m.person)
        .filter((m) => {
          const чей = readingOwnerId(people, m)
          return чей === выживший.id || чей === проигравший.id
        })
        .map((m) => m.user),
    )
    return people.filter(
      (p) => p.id !== выживший.id && p.id !== проигравший.id && p.deviceUser != null && кнопки.has(p.deviceUser),
    )
  })()

  const заменить = (fields: Partial<Person>) =>
    onChange({ people: people.map((p) => (p.id === person.id ? { ...p, ...fields } : p)) })

  const приёмы = intakeSlotsOf(person, settings)
  const заменитьПриём = (index: number, fields: Partial<IntakeSlot>) =>
    onChange(setIntakeSlots(settings, person.id, приёмы.map((slot, i) => (i === index ? { ...slot, ...fields } : slot))))
  const добавитьПриём = () => {
    const now = Date.now()
    // Время новой кнопки — через три часа после последней: подставлять полночь
    // значит заставить человека крутить барабан от нуля.
    const последняя = приёмы[приёмы.length - 1]?.time ?? '08:00'
    const [ч, м] = последняя.split(':').map(Number)
    const дальше = `${String((ч + 3) % 24).padStart(2, '0')}:${String(м || 0).padStart(2, '0')}`
    onChange(setIntakeSlots(settings, person.id, [...приёмы, { id: newSlotId(now), title: `В ${дальше}`, time: дальше }]))
  }

  return (
    <div className="stack">
      <BackBar onBack={onBack} />

      <div className="card">
        <div className="card__head">
          <h2>{distinctName(people, person)}</h2>
        </div>

        <div className="stack" style={{ gap: 'var(--space-5)' }}>
          <div>
            <Field label="Имя">
              <input
                value={person.name}
                placeholder="как называть в дневнике"
                onChange={(event) => заменить({ name: event.target.value })}
              />
            </Field>
            {/* Предупреждение, а не запрет: поле живое, сохранения у него нет,
                и отбирать буквы по ходу набора значит драться с человеком.
                Сказать надо в тот же момент, когда имя стало общим, — тогда
                поправить его стоит одного движения. */}
            {занятоИмя ? (
              <div className="critical-text" style={{ marginTop: 'var(--space-2)' }}>
                Такое имя уже есть. Добавьте фамилию или другое уточнение, чтобы различать людей и в отчёте для врача.
              </div>
            ) : (
              <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
                Попадёт в отчёт для врача.
              </div>
            )}
          </div>

          <details>
            <summary>Память тонометра: {person.deviceUser ?? 'не выбрана'}</summary>
            <DeviceMemory person={person} people={people} onChange={(next) => заменить({ deviceUser: next })} />
          </details>

          <details>
            <summary>Часы для новых курсов · {приёмы.map(slot => slot.time).join(', ')}</summary>
            <div className="muted" style={{ marginBottom: 'var(--space-3)' }}>
              Эти часы подставляются при создании курса. Время уже назначенных курсов не изменится.
            </div>

            <div className="stack" style={{ gap: 'var(--space-4)' }}>
              {приёмы.map((slot, index) => (
                <div className="slotrow" key={slot.id}>
                  <Field label="Название">
                    <input
                      value={slot.title}
                      placeholder="Утром"
                      onChange={(e) => заменитьПриём(index, { title: e.target.value })}
                    />
                  </Field>
                  <Field label="Время">
                    <input
                      type="time"
                      value={slot.time}
                      onChange={(e) => заменитьПриём(index, { time: e.target.value || slot.time })}
                    />
                  </Field>
                  <button
                    className="btn btn--sm"
                    // Последнюю не убираем: без кнопок форма препарата теряет
                    // быстрый ввод времени вовсе, а вернуть их будет негде.
                    disabled={приёмы.length <= 1}
                    onClick={() => onChange(setIntakeSlots(settings, person.id, приёмы.filter((_, i) => i !== index)))}
                  >
                    Убрать
                  </button>
                </div>
              ))}
            </div>

            <div className="row" style={{ marginTop: 'var(--space-4)' }}>
              <button className="btn" onClick={добавитьПриём}>
                Добавить время
              </button>
            </div>

          </details>
        </div>
      </div>

      {/* Объединение — выше удаления и не в красной рамке: это склейка, а не
          снос. Понадобилось оно после того, как приложение само наплодило
          двоих «Я» (починено в 0.25.0), и удалением такое не лечится: записи
          удалённого исчезают отовсюду, потому что искать их по человеку уже
          нечем, а по кнопке прибора — только те, у кого нет пометки. */}
      {другие.length > 0 && (
        <div className="card">
          <details open={сливаемС !== null}>
            <summary>Объединить дубли человека</summary>
          {!сливаемС ? (
            <>
              <p className="muted">
                Если это один и тот же человек, записи и коробки можно свести вместе. Выберите, с кем.
              </p>
              {/* Предупреждение, а не запрет: приложение не вправе запрещать —
                  оно обязано сказать. Объединение необратимо, а телефон со
                  старой сборкой будет и дальше присылать записи на имя,
                  которого в дневнике уже нет. */}
              {familyOutdated > 0 && (
                <div style={{ marginBottom: 'var(--space-3)' }}>
                  <Banner tone="warning">
                    <b>Сначала обновите остальные телефоны</b>
                    <div style={{ marginTop: 4 }}>
                      {familyOutdated === 1
                        ? 'Один телефон семьи прислал файл старой версии. '
                        : `${familyOutdated} телефона семьи прислали файлы старой версии. `}
                      После объединения он будет присылать записи на имя, которого у вас больше не будет.
                    </div>
                  </Banner>
                </div>
              )}
              <ul className="pills">
                {другие.map((p) => (
                  <NavRow
                    key={p.id}
                    title={имя(p)}
                    value={`${записейУ(p.id)} ${plural(записейУ(p.id), 'измерение', 'измерения', 'измерений')}, ${курсовУ(p.id)} ${plural(курсовУ(p.id), 'курс приёма', 'курса приёма', 'курсов приёма')}`}
                    onOpen={() => {
                      const rows = new Map<string, Measurement[]>()
                      for (const owner of [person, p]) {
                        rows.set(owner.id, measurements.filter(m => readingOwnerId(people, m) === owner.id).map(m => ({ ...m })))
                      }
                      setPreview({ self: person.id, other: p.id, rows })
                      setСтеретьЗаписи(false)
                      setОшибкаСлияния(null)
                      setГлавный(весомее(p, person).id)
                    }}
                  />
                ))}
              </ul>
            </>
          ) : (
            <>
              <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
                Кто остаётся
              </div>
              <div className="segmented segmented--fill segmented--chips" role="group" aria-label="Кто остаётся">
                {[person, второй!].map((p) => (
                  <button key={p.id} type="button" aria-pressed={главный === p.id} disabled={занято} onClick={() => {
                    if (главный !== p.id) setСтеретьЗаписи(false)
                    setГлавный(p.id)
                  }}>
                    {имя(p)}
                  </button>
                ))}
              </div>

              {/* Выбор появляется только когда есть что терять. Обычно записи
                  переносят — это один и тот же человек. Но прибор дают
                  проверить, и тогда десятки чужих замеров ложатся на лишнего
                  человека: перенести их к себе — испортить свою историю, а
                  вычистить руками нечем (удаление у записи поштучное, а
                  «Удалить все измерения» сносит и чужие). */}
              {записейУ(проигравший!.id) > 0 && (
                <div style={{ marginTop: 'var(--space-4)' }}>
                  <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>
                    Записи {имя(проигравший)}
                  </div>
                  <div
                    className={`segmented segmented--fill segmented--chips${стеретьЗаписи ? ' segmented--danger' : ''}`}
                    role="group"
                    aria-label={`Записи ${имя(проигравший)}`}
                  >
                    <button type="button" aria-pressed={!стеретьЗаписи} onClick={() => setСтеретьЗаписи(false)}>
                      Перенести
                    </button>
                    <button type="button" aria-pressed={стеретьЗаписи} onClick={() => setСтеретьЗаписи(true)}>
                      Стереть
                    </button>
                  </div>
                </div>
              )}

              <Banner tone="warning">
                <b>Останется {имя(выживший)}</b>
                <div style={{ marginTop: 4 }}>
                  {стеретьЗаписи && записейУ(проигравший!.id) > 0 ? (
                    <>
                      <b>
                        Будет стёрто записей: {записейУ(проигравший!.id)}
                      </b>{' '}
                      — насовсем, и на других телефонах семьи тоже.
                      {' '}Курсов приёма перейдёт: {курсовУ(проигравший!.id)}
                    </>
                  ) : (
                    <>Перейдёт записей: {записейУ(проигравший!.id)}, курсов приёма: {курсовУ(проигравший!.id)}</>
                  )}
                  {/* Анализы называем отдельно и только когда они есть: у них
                      с собой снимки бланков, а снимок — единственное в
                      дневнике, чего нет в копии. Человек вправе знать, что
                      переезжает, до нажатия, а не после. */}
                  {анализовУ(проигравший!.id) > 0 && (
                    <>
                      , анализов: {анализовУ(проигравший!.id)} — вместе со снимками бланков
                    </>
                  )}
                  . Сами препараты останутся в аптечке — она общая на дом.
                  {выживший!.deviceUser && проигравший!.deviceUser && выживший!.deviceUser !== проигравший!.deviceUser && (
                    <> Кнопка прибора останется {выживший!.deviceUser}, кнопка {проигравший!.deviceUser} освободится.</>
                  )}{' '}
                  {/* Без имени выжившего в конце: по-русски оно тут требует
                      дательного падежа («достанутся Леониду»), а склонять
                      введённое человеком имя нечем — выходило «будут ложиться
                      Леонид». Имя выжившего и так стоит в заголовке плашки. */}
                  Записи, которые придут с других телефонов на имя {имя(проигравший)}, тоже будут ложиться сюда.{' '}
                  <b>Отменить это нельзя.</b>
                </div>
                {теряют.length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    Сейчас записи с прибора показываются ещё{' '}
                    {теряют.length === 1 ? 'в одной карточке' : `в ${теряют.length} карточках`} с той же кнопкой —{' '}
                    {теряют.map(имя).join(', ')}.{' '}
                    {стеретьЗаписи
                      ? `После объединения часть из них будет стёрта, а остальные закрепятся за ${имя(выживший)} и из тех карточек пропадут.`
                      : `После объединения они закрепятся за ${имя(выживший)} и оттуда пропадут.`}
                  </div>
                )}
              </Banner>

              <div className="row row--stack" style={{ marginTop: 'var(--space-3)' }}>
                <button
                  className="btn"
                  onClick={() => {
                    setPreview(null)
                    // Опасный выбор не должен пережить «Отмену»: следующий
                    // заход в объединение начинается с безопасного переноса.
                    setСтеретьЗаписи(false)
                  }}
                  disabled={занято}
                >
                  Отмена
                </button>
                <button
                  className="btn btn--primary"
                  disabled={занято || !!stale}
                  onClick={async () => {
                    setЗанято(true)
                    setОшибкаСлияния(null)
                    try {
                      if (стеретьЗаписи && !reviewed) throw new ProfileChangedError()
                      await onMerge(проигравший!.id, выживший!.id, стеретьЗаписи ? reviewed : undefined)
                      onBack()
                    } catch (error) {
                      setОшибкаСлияния(error instanceof ProfileChangedError
                        ? error.message
                        : 'Не удалось сохранить объединение. Люди и записи не изменены. Повторите попытку.')
                    } finally {
                      setЗанято(false)
                    }
                  }}
                >
                  {занято ? 'Объединяю…' : `Объединить в ${имя(выживший)}`}
                </button>
              </div>
              {stale ? <div role="alert">Измерения изменились. Нажмите «Отмена» и заново выберите человека.</div>
                : ошибкаСлияния && <div role="alert">{ошибкаСлияния}</div>}
            </>
          )}
          </details>
        </div>
      )}

      {!последний && (
        <div className="card">
          <details open={удаляем}>
            <summary>Удалить человека</summary>
          {удаляем ? (
            <Banner tone="critical">
              <b>{мешаетУдалить.length ? `Нельзя удалить: ${имя(person)}` : `Удалить профиль «${имя(person)}»?`}</b>
              <div style={{ marginTop: 4 }}>
                {мешаетУдалить.length > 0 ? (
                  <>
                    За этим человеком сохранены записи:
                    <ul>{мешаетУдалить.map(({ label, count }) => <li key={label}>{label}: {count}</li>)}</ul>
                    Они должны остаться в его дневнике. Если это два профиля одного человека, используйте «Объединить».
                  </>
                ) : !ошибкаУдаления ? (
                  <>У этого человека нет связанных записей. Будет удалён только его профиль.</>
                ) : null}
              </div>
              {ошибкаУдаления && <div role="alert" style={{ marginTop: 'var(--space-3)' }}>{ошибкаУдаления}</div>}
              <div className="row" style={{ marginTop: 'var(--space-3)' }}>
                {/* «Отмена» первой: опасное действие не должно подставляться
                    под палец там, где только что была безобидная кнопка. */}
                <button className="btn" disabled={занято} onClick={() => { setУдаляем(false); setОшибкаУдаления(null) }}>
                  {мешаетУдалить.length || ошибкаУдаления ? 'Вернуться' : 'Отмена'}
                </button>
                {!мешаетУдалить.length && <button
                  className="btn btn--danger"
                  disabled={занято}
                  onClick={async () => {
                    setЗанято(true)
                    setОшибкаУдаления(null)
                    try {
                      // Обработчик заново проверяет БД и сам удаляет профиль:
                      // данные могли прийти с другого устройства после рендера.
                      await onDelete(person.id)
                      onBack()
                    } catch (error) {
                      setОшибкаУдаления(error instanceof Error ? error.message : 'Не удалось проверить записи. Человек не удалён. Попробуйте ещё раз.')
                    } finally {
                      setЗанято(false)
                    }
                  }}
                >
                  {занято ? 'Проверяю записи…' : 'Удалить'}
                </button>}
              </div>
            </Banner>
          ) : (
            <div className="row">
              <button className="btn btn--danger" onClick={() => setУдаляем(true)}>
                Удалить человека
              </button>
            </div>
          )}
          </details>
        </div>
      )}
    </div>
  )
}

/** Список людей. */
export function People({
  settings,
  measurements,
  regimens,
  labs,
  onOpenPerson,
  onBack,
}: {
  settings: SettingsData
  /** Нужны, чтобы отличить одного тёзку от другого: у них разные записи. */
  measurements: Measurement[]
  regimens: Regimen[]
  labs: LabTest[]
  onOpenPerson: (id: string | null) => void
  onBack: () => void
}) {
  const { people } = settings
  const тёзки = namesakesOf(people)
  /** Сами двойники — по ним и нажимают: у каждого своя различающая черта. */
  const двойники = people.filter(p => nameTakenBy(people, p.id, p.name))
  const счёт = (id: string) => tallyOf(people, measurements, regimens, labs, id)

  return (
    <div className="stack">
      <BackBar onBack={onBack} />

      <div className="card">
        <div className="card__head">
          <h2>Люди</h2>
          <span className="muted">настройки и часы приёма</span>
        </div>

        {/* Тёзки заводятся не ошибкой, а устройством обмена: людей сводят по
            ключу, а ключ у каждой установки свой. Значит это либо один человек
            с двумя телефонами, либо двое разных, каждый назвавшийся по
            умолчанию, — и лечится это противоположно.

            Обе дороги названы вслух, и к каждому двойнику ведёт своя кнопка с
            различающей чертой: «откройте любого из них» без неё было советом,
            который не выполнить — в списке двое «Я», и какой из них какой,
            неоткуда узнать. */}
        {двойники.length > 0 && (
          <Banner tone="info">
            <b>Одинаковые имена в дневнике · {тёзки.join(', ')}</b>
            <div style={{ marginTop: 4 }}>
              Если это разные люди, добавьте фамилию или другое уточнение. Объединяйте профили только тогда,
              когда оба принадлежат одному человеку.
            </div>
            <div className="row row--stack" style={{ marginTop: 'var(--space-3)' }}>
              {двойники.map((p) => (
                <button key={p.id} className="btn btn--sm" onClick={() => onOpenPerson(p.id)}>
                  Открыть {distinctName(people, p, счёт)}
                </button>
              ))}
            </div>
          </Banner>
        )}

        <ul className="pills">
          {people.map(person => (
            <NavRow
              key={person.id}
              title={distinctName(people, person)}
              value={describePerson(person, settings.intakeTimes)}
              onOpen={() => onOpenPerson(person.id)}
            />
          ))}
        </ul>

        <div className="row" style={{ marginTop: 'var(--space-4)' }}>
          <button className="btn" onClick={() => onOpenPerson(null)} disabled={people.length >= MAX_PEOPLE}>
            Добавить человека
          </button>
        </div>
        {people.length >= MAX_PEOPLE ? (
          <div className="muted" style={{ marginTop: 'var(--space-3)' }}>
            Больше {MAX_PEOPLE} человек нельзя.
          </div>
        ) : (
          people.length === 1 && (
            <div className="muted" style={{ marginTop: 'var(--space-3)' }}>
              Пока человек один, переключателя нигде нет. Он появится, как только людей станет двое.
            </div>
          )
        )}
      </div>
    </div>
  )
}

/**
 * Переключатель человека.
 *
 * Показывается, только когда людей больше одного. У того, кто ведёт дневник на
 * себя, лишнего элемента на экране не появляется — а таких большинство.
 */
export function PersonSwitch({
  settings,
  onChange,
  compact = false,
}: {
  settings: SettingsData
  onChange: (next: Partial<SettingsData>) => void
  compact?: boolean
}) {
  // Один человек — выбирать не из кого.
  if (settings.people.length <= 1) return null

  const варианты = settings.people.map(person => ({
    id: person.id,
    title: distinctName(settings.people, person),
  }))
  return (
    <div className="personbar no-print" data-tour="person">
      <FilterButton
        context={compact}
        label="Чей дневник"
        selected={settings.activePerson}
        options={варианты}
        onPick={(id) => onChange({ activePerson: id })}
      />
    </div>
  )
}

/** Фильтр аптечки: «Все» включает и домашние запасы без назначений. */
export function CabinetPersonFilter({ people, selected, onPick, compact = false }: {
  people: Person[]
  selected: string | null
  onPick: (id: string | null) => void
  compact?: boolean
}) {
  const all = '\u0000все'
  return (
    <div className="personbar personbar--cabinet no-print">
      {!compact && <span className="muted">Чьи лекарства</span>}
      <FilterButton context={compact} label="Чьи лекарства" selected={selected ?? all}
        options={[{ id: all, title: 'Все' }, ...people.map(person => ({
          id: person.id, title: distinctName(people, person),
        }))]}
        onPick={(id) => onPick(id === all ? null : id)} />
    </div>
  )
}
