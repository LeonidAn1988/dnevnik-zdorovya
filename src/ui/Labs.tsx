/**
 * Анализы: когда сдавать и что получилось.
 *
 * **Чего здесь нет и не будет.** Ни цвета по значению, ни стрелок, ни слов
 * «норма», «повышен», «понижен». Приложение записывает числа со слов человека и
 * напоминает сдать; сравнение с нормой и вывод из него — это медицинское
 * изделие, а не дневник (письмо Росздравнадзора 02И-297/20, `BACKLOG.md` §11).
 * Про сроки говорить можно: «сдать сегодня» — факт о списке самого человека.
 *
 * Экран один, а не список плюс карточка: анализов у человека единицы, и второй
 * уровень навигации здесь дороже, чем стоит. Форма раскрывается на месте.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LabPhoto, LabResult, LabTest, Person, Regimen } from '../types'
import { regimenEndDay } from '../logic/regimen'
import {
  DEFAULT_LAB_TIME,
  dayStamp,
  describeDue,
  describeFrozen,
  formatDay,
  formatLabValues,
  labsOf,
  lastResult,
  newLabId,
  newResultId,
  parseLabNumber,
  sortLabs,
  withResultUnits,
} from '../logic/labs'
import { BackBar, Banner, Field } from './bits'
import { getLabPhotoBytes, getLabPhotos } from '../db/store'
import { platform, type LabDeletion } from '../platform/ports'
import { MAX_LABS_PER_PERSON, MAX_LAB_REMINDERS, labReminderQueue } from '../logic/reminders'
import { formatBytes } from './photo'
import { registerBackLayer } from './backLayers'
import { useDraftState, useFormDraft } from './useDraftState'
import { FormDraftNotice } from './FormDraftNotice'

/** Дата в поле ввода: «2026-10-05». */
function toInput(ts: number): string {
  const d = new Date(ts)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/** Обратно в местную полночь. Не `new Date(строка)`: та читает UTC. */
function fromInput(value: string): number | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime()
}

const ПОВТОРЫ = [
  { label: 'Один раз', months: 0, days: 0 },
  { label: 'Раз в месяц', months: 1, days: 0 },
  { label: 'Раз в 3 месяца', months: 3, days: 0 },
  { label: 'Раз в полгода', months: 6, days: 0 },
  { label: 'Раз в год', months: 12, days: 0 },
] as const

function LabForm({
  test,
  unavailable,
  photoRevision,
  regimens,
  person,
  now,
  onSave,
  onDelete,
  onCancel,
  busy,
}: {
  busy: boolean
  test: LabTest | null
  unavailable: boolean
  photoRevision: number
  regimens: Regimen[]
  person: string
  now: number
  onSave: (next: LabTest) => Promise<boolean>
  onDelete: (reviewed: LabDeletion) => Promise<boolean>
  onCancel: () => void
}) {
  const draft = useFormDraft(test ? 'lab:' + test.id : 'lab:new:' + person, test ?? null)
  const [owner] = draft.field('owner', test?.owner ?? person)
  const [name, setName] = draft.field('name', test?.name ?? '')
  const [deletion, reviewDeletion] = useState<LabDeletion>()
  const [checking, setChecking] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  const [photosChanged, setPhotosChanged] = useState(false)
  const stale = photosChanged || (!!deletion && JSON.stringify(deletion.expected) !== JSON.stringify(test))
  useEffect(() => {
    if (!deletion) return
    let active = true
    const expected = new Set(deletion.photoIds)
    const verify = async () => {
      try {
        const photos = await getLabPhotos(deletion.expected.id)
        if (active && (photos.length !== expected.size || photos.some(p => !expected.has(p.id)))) setPhotosChanged(true)
      } catch { if (active) setPhotosChanged(true) }
    }
    void verify()
    window.addEventListener('diary-photos-changed', verify)
    return () => {
      active = false
      window.removeEventListener('diary-photos-changed', verify)
    }
  }, [deletion, photoRevision])
  const blocked = unavailable || draft.conflict || busy || checking
  const prepareDeletion = async () => {
    if (!test || blocked) return
    setChecking(true)
    setDeleteError(undefined)
    try {
      const photos = await getLabPhotos(test.id)
      setPhotosChanged(false)
      reviewDeletion({ expected: test, photoIds: photos.map(photo => photo.id) })
    } catch { setDeleteError('Не удалось проверить снимки. Удаление отменено.') }
    finally { setChecking(false) }
  }
  const [unit, setUnit] = draft.field('unit', test?.unit ?? '')
  const [note, setNote] = draft.field('note', test?.note ?? '')
  const [хочуСрок, setХочуСрок] = draft.field('schedule', !!test?.schedule)
  const [due, setDue] = draft.field('due', toInput(test?.schedule?.due ?? now))
  const [time, setTime] = draft.field('time', test?.schedule?.time ?? DEFAULT_LAB_TIME)
  const repeatIndex = ПОВТОРЫ.findIndex(p => p.months === (test?.schedule?.everyMonths ?? 0))
  const [повтор, setПовтор] = draft.field('repeat', Math.max(0, repeatIndex))
  const [курс, setКурс] = draft.field('course', test?.schedule?.afterRegimen ?? '')
  const [черезДней, setЧерезДней] = draft.field('afterDays', String(test?.schedule?.afterDays ?? 14))
  const [ошибка, setОшибка] = draft.field<string | null>('error', null)

  // Привязать анализ можно только к курсу с концом: от бессрочного считать
  // нечего, и предлагать его значит обещать то, чего не будет.
  const скурсом = regimens.filter((r) => regimenEndDay(r) !== undefined)

  const сохранить = () => {
    if (!name.trim()) {
      setОшибка('Назовите анализ — иначе его не найти в списке')
      return
    }
    const день = fromInput(due)
    if (хочуСрок && день === null) {
      setОшибка('Проверьте дату сдачи')
      return
    }
    const next: LabTest = {
      id: test?.id ?? newLabId(now),
      name: name.trim(),
      owner,
      unit: unit.trim() || undefined,
      note: note.trim() || undefined,
      results: test ? withResultUnits(test) : [],
      schedule: хочуСрок
        ? {
            due: день as number,
            everyMonths: ПОВТОРЫ[повтор].months || undefined,
            afterRegimen: курс || undefined,
            afterDays: курс ? Math.max(0, Number(черезДней) || 0) : undefined,
            time: time || undefined,
          }
        : undefined,
    }
    if (!blocked) void onSave(next).then(saved => { if (saved) draft.clear() })
  }

  return (
    <div className="tile">
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <h2>{test ? 'Изменить анализ' : 'Новый анализ'}</h2>
        <FormDraftNotice conflict={draft.conflict} onReload={draft.clear} onKeep={draft.keep} />
        <Field label="Что сдаём">
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="ТТГ, общий анализ крови"
            autoFocus
          />
        </Field>
        <Field label="Единица измерения — не обязательно">
          <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="мкМЕ/мл" />
        </Field>
        {!!test?.results.length && <div className="muted">Новая единица применяется только к следующим результатам.</div>}
        <Field label="Заметка — не обязательно">
          <input
            className="input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="натощак, в той же лаборатории"
          />
        </Field>

        <label className="optrow__label" style={{ marginTop: 'var(--space-4)' }}>
          <input type="checkbox" checked={хочуСрок} onChange={(e) => setХочуСрок(e.target.checked)} />
          <span>Напоминать сдать</span>
        </label>

        {хочуСрок && (
          <>
            <Field label="Когда сдавать">
              <input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
            </Field>
            <Field label="Во сколько напомнить">
              <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </Field>
            <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>Повторять</div>
            <div className="segmented segmented--chips" role="group" aria-label="Повторять">
              {ПОВТОРЫ.map((p, i) => (
                <button key={p.label} aria-pressed={повтор === i} onClick={() => setПовтор(i)}>
                  {p.label}
                </button>
              ))}
            </div>

            {скурсом.length > 0 && (
              <>
                <Field label="Или считать от конца курса приёма">
                  <select className="input" value={курс} onChange={(e) => setКурс(e.target.value)}>
                    <option value="">Не привязывать</option>
                    {скурсом.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.stoppedAt !== undefined && r.stoppedAt <= now ? 'Приём прекращён' : 'Курс до'} {formatDay(regimenEndDay(r)!)}
                      </option>
                    ))}
                  </select>
                </Field>
                {курс && (
                  <Field label="Через сколько дней после курса">
                    <input
                      className="input"
                      inputMode="numeric"
                      value={черезДней}
                      onChange={(e) => setЧерезДней(e.target.value.replace(/\D/g, ''))}
                    />
                  </Field>
                )}
              </>
            )}

            <div className="muted" style={{ marginTop: 'var(--space-2)' }}>
              Напомним трижды: накануне вечером, в день сдачи и через два дня, если результата нет. Дальше — молча:
              просроченный анализ видно здесь и на «Обзоре».
            </div>
          </>
        )}

        {ошибка && (
          <div style={{ marginTop: 'var(--space-3)' }}>
            <Banner tone="warning">{ошибка}</Banner>
          </div>
        )}

        <div className="row row--stack" style={{ marginTop: 'var(--space-4)' }}>
          <button className="btn btn--primary" disabled={blocked} onClick={сохранить}>
            Сохранить
          </button>
          <button className="btn" onClick={() => { draft.clear(); onCancel() }}>
            Отмена
          </button>
        </div>

        {deleteError && <div role="alert"><Banner tone="warning">{deleteError}</Banner></div>}
        {test && !deletion && !unavailable && (
          <div className="row" style={{ marginTop: 'var(--space-4)' }}>
            <button className="btn btn--sm" disabled={blocked} onClick={() => void prepareDeletion()}>
              Удалить анализ
            </button>
          </div>
        )}
        {deletion && !unavailable && (
          <div style={{ marginTop: 'var(--space-3)' }}>
            <Banner tone="warning">
              {stale ? <div role="alert">Анализ или снимки изменились. Для удаления проверьте их заново.</div> :
                <div>
                  Удалить «{deletion.expected.name}» вместе со всеми результатами и снимками?
                  <p>Результатов {deletion.expected.results.length} · снимков {deletion.photoIds.length}</p>
                  Если подключён аккаунт, анализ удалится на обоих устройствах.
                </div>}
              <div className="row" style={{ marginTop: 'var(--space-2)' }}>
                <button className="btn btn--sm btn--danger" disabled={blocked || stale} onClick={async () => {
                  if (blocked || stale) return
                  if (await onDelete(deletion)) draft.clear()
                  reviewDeletion(undefined)
                }}>
                  Удалить
                </button>
                <button className="btn btn--sm" onClick={() => reviewDeletion(undefined)}>
                  Оставить
                </button>
              </div>
            </Banner>
          </div>
        )}
      </fieldset>
    </div>
  )
}

function ResultForm({
  test,
  unavailable,
  now,
  onSave,
  onCancel,
  busy,
}: {
  busy: boolean
  test: LabTest
  unavailable: boolean
  now: number
  onSave: (next: LabResult) => Promise<boolean>
  onCancel: () => void
}) {
  const draft = useFormDraft('lab-result:' + test.id, test)
  const [day, setDay] = draft.field('day', toInput(now))
  const [value, setValue] = draft.field('value', '')
  const [enteredUnit, setEnteredUnit] = draft.field<string | null | undefined>('unit', undefined)
  const unit = enteredUnit === undefined ? test.unit : enteredUnit
  const число = parseLabNumber(value)
  const [note, setNote] = draft.field('note', '')
  const [ошибка, setОшибка] = draft.field<string | null>('error', null)

  const сохранить = () => {
    const день = fromInput(day)
    if (день === null) {
      setОшибка('Проверьте дату сдачи')
      return
    }
    if (число === undefined) {
      setОшибка('Проверьте число. Введите его без пометок или перенесите в текст целиком.')
      return
    }
    if (число === null && !note.trim()) {
      setОшибка('Запишите число или перепишите бланк в заметку — иначе записывать нечего')
      return
    }
    if (draft.conflict || unavailable) return
    void onSave({
      id: newResultId(now),
      day: день,
      values: число === null ? [] : [число],
      unit: unit ?? null,
      note: note.trim() || undefined,
    }).then(saved => { if (saved) draft.clear() })
  }

  return (
    <div className="tile">
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="tile__label" style={{ marginBottom: 'var(--space-2)' }}>Результат: {test.name}</div>
        <FormDraftNotice conflict={draft.conflict} onReload={draft.clear} onKeep={draft.keep} />
        <Field label="Когда сдали">
          <input className="input" type="date" value={day} onChange={(e) => { setDay(e.target.value); setОшибка(null) }} />
        </Field>
        <Field label={unit ? `Число, ${unit}` : 'Число'}>
          <input
            className="input"
            inputMode="decimal"
            value={value}
            aria-invalid={ошибка && число === undefined ? true : undefined}
            onChange={(e) => {
              const next = e.target.value
              setValue(next)
              setEnteredUnit(next.trim() ? unit ?? null : undefined)
              setОшибка(null)
            }}
            placeholder="2,1"
            autoFocus
          />
        </Field>
        <Field label="Из бланка — своими словами">
          <textarea
            className="input"
            rows={3}
            value={note}
            onChange={(e) => { setNote(e.target.value); if (число !== undefined) setОшибка(null) }}
            placeholder="Гемоглобин 138, лейкоциты 6,2…"
          />
        </Field>
        {ошибка && (
          <div role="alert" style={{ marginTop: 'var(--space-2)' }}>
            <Banner tone="warning">{ошибка}</Banner>
            {число === undefined && <button className="btn" type="button" onClick={() => {
              const text = value + (unit ? ' ' + unit : '')
              setNote(note ? text + '\n' + note : text)
              setValue('')
              setEnteredUnit(undefined)
              setОшибка(null)
            }}>Перенести в текст</button>}
          </div>
        )}
        <div className="row row--stack" style={{ marginTop: 'var(--space-3)' }}>
          <button className="btn btn--primary" disabled={busy || unavailable || draft.conflict} onClick={сохранить}>
            Записать
          </button>
          <button className="btn" onClick={() => { draft.clear(); onCancel() }}>
            Отмена
          </button>
        </div>
      </fieldset>
    </div>
  )
}

/**
 * Снимки бланка у одного анализа.
 *
 * Файл резервной копии не содержит снимков. Аккаунт синхронизирует их отдельно.
 */
function Photos({
  labId,
  onAdd,
  onDelete,
}: {
  labId: string
  onAdd: (file: File) => Promise<void>
  onDelete: (id: string) => Promise<void>
}) {
  const [снимки, setСнимки] = useState<LabPhoto[]>([])
  const [ссылки, setСсылки] = useState<Record<string, string>>({})
  const [занято, setЗанято] = useState(false)
  const [ошибка, setОшибка] = useState<string | null>(null)
  const [крупно, setКрупно] = useState<string | null>(null)
  const [удаляем, setУдаляем] = useState<string | null>(null)
  const закрытьRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (крупно) return registerBackLayer(() => setКрупно(null))
  }, [крупно])
  const [отдаём, setОтдаём] = useState(false)
  const вход = useRef<HTMLInputElement>(null)
  // В браузере камеры нет, и обещать съёмку там нельзя — там выбирают файл.
  const умеетСнимать = platform().camera.canCapture()
  // В настольном браузере системного «поделиться» файлом нет вовсе — кнопку,
  // которая ничего не сделает, лучше не показывать.
  const умеетДелиться = platform().files.canShare()

  /**
   * Отдать снимок системному «поделиться».
   *
   * Имя собирается из даты: в чате и в облаке у получателя окажется десяток
   * файлов, и «blank.jpg» среди них ничего не значит.
   */
  const поделиться = async () => {
    const снимок = снимки.find((s) => s.id === крупно)
    if (!снимок) return
    setОтдаём(true)
    setОшибка(null)
    try {
      const тип = снимок.blob.type || 'image/jpeg'
      const хвост = тип === 'image/png' ? 'png' : 'jpg'
      await platform().files.shareBlob(`бланк-${dayStamp(снимок.day)}.${хвост}`, снимок.blob, тип)
    } catch (caught) {
      setОшибка(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setОтдаём(false)
    }
  }

  const перечитать = useCallback(async () => {
    const список = await getLabPhotos(labId)
    setСнимки(список)
  }, [labId])

  useEffect(() => {
    const refresh = () => { void перечитать() }
    refresh()
    window.addEventListener('diary-photos-changed', refresh)
    return () => window.removeEventListener('diary-photos-changed', refresh)
  }, [перечитать])

  // Ссылки на сами картинки заводим и отпускаем вместе со списком: `objectURL`
  // живёт до конца страницы, и без отзыва память течёт на каждом открытии.
  useEffect(() => {
    const свежие: Record<string, string> = {}
    for (const снимок of снимки) свежие[снимок.id] = URL.createObjectURL(снимок.blob)
    setСсылки(свежие)
    return () => {
      for (const url of Object.values(свежие)) URL.revokeObjectURL(url)
    }
  }, [снимки])

  const снять = async () => {
    setЗанято(true)
    setОшибка(null)
    try {
      const снимок = await platform().camera.take()
      // `null` — человек закрыл окно или отказал в разрешении. Это не ошибка,
      // и баннер здесь только напугал бы.
      if (снимок) {
        await onAdd(new File([снимок], 'blank.jpg', { type: снимок.type || 'image/jpeg' }))
        await перечитать()
      }
    } catch (caught) {
      setОшибка(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setЗанято(false)
    }
  }

  const выбрали = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Поле сбрасываем сразу: без этого второй выбор того же файла не сработает.
    event.target.value = ''
    if (!file) return
    setЗанято(true)
    setОшибка(null)
    try {
      await onAdd(file)
      await перечитать()
    } catch (caught) {
      setОшибка(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setЗанято(false)
    }
  }

  return (
    <div style={{ marginTop: 'var(--space-2)' }}>
      {снимки.length > 0 && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          {снимки.map((снимок) => (
            <button
              key={снимок.id}
              className="photo-thumb"
              onClick={() => { setУдаляем(null); setКрупно(снимок.id) }}
              aria-label={`Снимок от ${formatDay(снимок.day)}, открыть крупно`}
            >
              {ссылки[снимок.id] && <img src={ссылки[снимок.id]} alt="" />}
            </button>
          ))}
        </div>
      )}

      <div className="row" style={{ marginTop: снимки.length > 0 ? 'var(--space-2)' : 0 }}>
        <button
          className="btn btn--sm"
          disabled={занято}
          onClick={() => (умеетСнимать ? void снять() : вход.current?.click())}
        >
          {занято
            ? 'Готовим снимок…'
            : снимки.length > 0
              ? 'Добавить снимок'
              : умеетСнимать
                ? 'Снять бланк'
                : 'Выбрать снимок'}
        </button>
      </div>
      <input
        ref={вход}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => void выбрали(e)}
      />
      {снимки.length === 0 && (
        <div className="muted" style={{ marginTop: 'var(--space-1)' }}>
          Снимок синхронизируется с вашим вторым устройством, если подключён аккаунт. В файл резервной копии он не входит.
          {умеетДелиться && ' Отправить его в чат или в облако можно из самого снимка.'}
        </div>
      )}

      {ошибка && (
        <div style={{ marginTop: 'var(--space-2)' }}>
          <Banner tone="warning">{ошибка}</Banner>
        </div>
      )}

      {крупно && ссылки[крупно] && (
        <div className="photo-view" role="dialog" aria-label="Снимок бланка">
          <img src={ссылки[крупно]} alt="Снимок бланка" />
          <div className="row row--stack" style={{ marginTop: 'var(--space-3)' }}>
            <button ref={закрытьRef} className="btn" onClick={() => setКрупно(null)}>
              Закрыть
            </button>
            {умеетДелиться && (
              <button className="btn" disabled={отдаём} onClick={() => void поделиться()}>
                {отдаём ? 'Готовим снимок…' : 'Отправить снимок'}
              </button>
            )}
            {удаляем === крупно ? (
              <Banner tone="critical">
                <div id={`photo-delete-${крупно}`}>
                  <b>Удалить этот снимок?</b>
                  <p>Если подключён аккаунт, снимок удалится на обоих устройствах. В файл резервной копии он не входит.</p>
                </div>
                <div className="row">
                  <button className="btn" autoFocus aria-describedby={`photo-delete-${крупно}`} disabled={занято} onClick={() => { setУдаляем(null); закрытьRef.current?.focus() }}>Отмена</button>
                  <button className="btn btn--danger" aria-describedby={`photo-delete-${крупно}`} disabled={занято} onClick={async () => {
                    const id = крупно
                    setЗанято(true)
                    setОшибка(null)
                    try {
                      await onDelete(id)
                      setКрупно(null)
                      setУдаляем(null)
                      await перечитать()
                    } catch (caught) {
                      setОшибка(caught instanceof Error ? caught.message : String(caught))
                    } finally {
                      setЗанято(false)
                    }
                  }}>{занято ? 'Удаление…' : 'Да, удалить снимок'}</button>
                </div>
              </Banner>
            ) : (
              <button className="btn btn--sm btn--danger" onClick={() => setУдаляем(крупно)}>Удалить снимок</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function Labs({
  labs,
  regimens,
  person,
  personName,
  people = [{ id: person, name: personName ?? '' }],
  selectedPeople = [person],
  now,
  onSave,
  onDelete,
  onAddPhoto,
  onDeletePhoto,
  onBack,
}: {
  people?: Person[]
  selectedPeople?: readonly string[]
  labs: LabTest[]
  regimens: Regimen[]
  person: string
  personName: string | null
  now: number
  onSave: (next: LabTest, expected: LabTest | null) => Promise<void>
  onDelete: (expected: LabTest, photoIds: readonly string[]) => Promise<void>
  /** Добавить снимок бланка: уменьшение и запись — снаружи. */
  onAddPhoto: (test: LabTest, file: File) => Promise<void>
  onDeletePhoto: (id: string) => Promise<void>
  onBack: () => void
}) {
  // Keep the draft attached to its original lab if a sync removes the record.
  // An existing form must never turn into a new lab for another profile.
  const [форма, setФорма] = useDraftState<{ kind: 'test' | 'result'; original: LabTest | null } | null>('labs-form:' + person, null)
  const [saving, setSaving] = useDraftState('labs-saving:' + person, false)
  const [saveError, setSaveError] = useDraftState<string | null>('labs-error:' + person, null)
  const currentForm = useRef(форма)
  currentForm.current = форма
  const writing = useRef(false)
  useEffect(() => { setSaveError(null) }, [форма])
  const persist = async (operation: () => Promise<void>, failure: string) => {
    if (writing.current) return false
    writing.current = true
    const draft = форма
    setSaving(true)
    setSaveError(null)
    try {
      await operation()
      setФорма(current => current === draft ? null : current)
      return true
    } catch (error) {
      if (currentForm.current === draft) setSaveError(failure + ' ' + (error instanceof Error ? error.message : String(error)))
      return false
    } finally { writing.current = false; setSaving(false) }
  }
  const save = (next: LabTest, expected: LabTest | null) =>
    persist(() => onSave(next, expected), 'Не удалось сохранить. Введённые данные оставлены в форме.')
  /** Счётчик, который дёргают снимки: по нему пересчитывается занятая память. */
  const [обновление, setОбновление] = useState(0)

  const мои = useMemo(() => sortLabs(labsOf(labs, person), regimens, now), [labs, regimens, person, now])
  const waitlisted = useMemo(() => selectedPeople.includes(person)
    ? labReminderQueue(labs, regimens, now, people, selectedPeople).waitlisted.filter(t => t.owner === person)
    : [], [labs, regimens, now, people, selectedPeople, person])

  /**
   * Сколько занято снимками. Пока их нет — строки нет: пустое «0 Б» только
   * шумит. Телефон отца не новый, и молчать про занятую память нельзя.
   */
  const [занято, setЗанято] = useState(0)
  useEffect(() => {
    void getLabPhotoBytes().then(setЗанято).catch(() => undefined)
  }, [labs, обновление])
  const current = форма?.original && мои.find(t => t.id === форма.original?.id)
  const unavailable = !!форма?.original && !current
  const selected = current ?? форма?.original ?? null

  return (
    <div className="stack">
      <BackBar onBack={onBack} />

      <div className="tile">
        <h2>Анализы{personName ? ` · ${personName}` : ''}</h2>
        <div className="muted">
          Приложение записывает числа с ваших слов и напоминает сдать. Норму оно не знает и результат не оценивает —
          это дело врача.
        </div>
      </div>

      {saveError && <div role="alert"><Banner tone="warning">{saveError}</Banner></div>}
      {unavailable && <div role="alert"><Banner tone="warning">
        Анализ больше недоступен в этом профиле. Скопируйте нужные данные и закройте форму кнопкой «Отмена».
      </Banner></div>}
      {форма?.kind === 'test' && (
        <LabForm
          key={selected ? 'existing:' + selected.id : 'new:' + person}
          busy={saving}
          unavailable={unavailable}
          photoRevision={обновление}
          test={selected}
          regimens={regimens}
          person={person}
          now={now}
          onSave={next => save(next, selected)}
          onDelete={({ expected, photoIds }) => persist(() => onDelete(expected, photoIds), 'Удаление отменено.')}
          onCancel={() => setФорма(null)}
        />
      )}

      {selected && форма?.kind === 'result' && (
        <ResultForm
          key={`${person}:${selected.id}`}
          busy={saving}
          unavailable={unavailable}
          test={selected}
          now={now}
          onSave={(результат) => save({ ...selected, results: [...selected.results, результат] }, selected)}
          onCancel={() => setФорма(null)}
        />
      )}

      {мои.length === 0 && форма === null && (
        <div className="tile">
          <div className="muted">
            Пока ничего не заведено. Заведите анализ, если врач попросил сдавать его регулярно, — приложение напомнит.
          </div>
        </div>
      )}

      {мои.length > 0 && (
        <ul className="pills">
          {мои.map((test) => {
            const срок = describeDue(test, regimens, now)
            const последний = lastResult(test)
            const разрыв = describeFrozen(test, regimens)
            return (
              <li className="pill" key={test.id}>
                <div className="pill__head">
                  <span className="pill__title">
                    <span className="pill__name">{test.name}</span>
                  </span>
                  {срок && <span className="pill__why">{срок}</span>}
                </div>
                {test.note && <div className="muted">{test.note}</div>}
                {последний ? (
                  <div className="muted">
                    Последний — {formatDay(последний.day, now)}
                    {последний.values.length > 0
                      ? `: ${formatLabValues(test, последний)}`
                      : ''}
                    {последний.note ? ` · ${последний.note}` : ''}
                  </div>
                ) : (
                  <div className="muted">Результатов пока нет</div>
                )}
                {test.results.length > 1 && <details>
                  <summary>Предыдущие результаты ({test.results.length - 1})</summary>
                  {test.results.filter(row => row !== последний).sort((a, b) => b.day - a.day).map(row =>
                    <p key={row.id}>{[formatDay(row.day, now), formatLabValues(test, row), row.note].filter(Boolean).join(' · ')}</p>
                  )}
                </details>}
                {разрыв && (
                  <div style={{ marginTop: 'var(--space-2)' }}>
                    <Banner tone="info">{разрыв}</Banner>
                  </div>
                )}
                <Photos
                  labId={test.id}
                  onAdd={async (file) => {
                    await onAddPhoto(test, file)
                    setОбновление((n) => n + 1)
                  }}
                  onDelete={async (id) => {
                    await onDeletePhoto(id)
                    setОбновление((n) => n + 1)
                  }}
                />
                <div className="row" style={{ marginTop: 'var(--space-2)' }}>
                  <button className="btn btn--sm" onClick={() => setФорма({ kind: 'result', original: test })}>
                    Записать результат
                  </button>
                  <button className="btn btn--sm" onClick={() => setФорма({ kind: 'test', original: test })}>
                    Изменить
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {форма === null && (
        <div className="row row--stack" style={{ marginTop: 'var(--space-4)' }}>
          <button className="btn btn--primary" onClick={() => setФорма({ kind: 'test', original: null })}>
            Добавить анализ
          </button>
        </div>
      )}

      {waitlisted.length > 0 && (
        <div className="muted" style={{ marginTop: 'var(--space-3)' }}>
          В очереди до {MAX_LABS_PER_PERSON} анализов на человека и до {MAX_LAB_REMINDERS} сигналов на всю семью.
          Пока вне очереди — {waitlisted.map(test => test.name).join(', ')}.
        </div>
      )}

      {занято > 0 && (
        <div className="muted" style={{ marginTop: 'var(--space-3)' }}>
          Снимки занимают {formatBytes(занято)} на этом устройстве. Они синхронизируются при подключённом аккаунте.
          В файл резервной копии входят только результаты без снимков.
          {platform().files.canShare() && ' Снимок открывается нажатием, и оттуда его можно отправить в чат или в облако.'}
        </div>
      )}
    </div>
  )
}
