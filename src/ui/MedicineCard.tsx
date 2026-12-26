import { useRef, useState } from 'react'
import { cabinetCourses } from '../logic/cabinet'
import { distinctName } from '../logic/people'
import type { Medicine, Person, Regimen } from '../types'
import {
  type Stock,
  addPack,
  displayAlert,
  effectiveLeft,
  isEstimated,
  perDayOf,
  runsOutAt,
  setLeft,
  supplyDays,
  soonDaysOf,
  stageOn,
  formatCount,
  historyTotal,
  projectedLots,
  stockOnDay,
  monthToExpiry,
  expiryToMonth,
  setStockLots,
  timesOf,
  trackedSince,
} from '../logic/medicines'
import { instructionUrl } from '../logic/drugs'
import { cleanTradeName, pharmacyLinks, searchEngineUrl } from '../logic/pharmacies'
import { platform } from '../platform/ports'
import { addDays, daysBetween } from '../logic/days'
import { calendarDay } from '../logic/intakeState'
import { plural } from '../logic/plural'
import { describeEnd, describeSchedule, formatDay, regimenFinished } from '../logic/regimen'
import { describeRhythm } from '../logic/rhythm'
import { packUnit, unitsOf, doseUnit, toPackUnits } from '../logic/units'
import { NumberField } from './NumberField'
import { RemainingField, remainingError } from './RemainingField'
import { MenuButton } from './Picker'
import { Banner, BackBar, Field } from './bits'
import { lotTotal, lotsOf } from '../logic/stockLots'
import { PencilIcon, TrashIcon } from './icons'
import { alertText, ALERT_TONE, KindTag, monthYear, substanceLabel, Supply } from './Medicines'

/**
 * Экран одного препарата.
 *
 * Отдельный экран, а не раскрытие в списке. Подробностей у препарата на десяток
 * полей — это заведомо больше, чем помещается в строку списка, а две цели
 * нажатия в одной карточке (открыть и раскрыть) дают промахи, особенно у
 * пожилых. На своём экране влезают и крупный шрифт, и полноразмерные кнопки.
 */

function Row({ label, value, note }: { label: string; value: React.ReactNode; note?: string }) {
  const empty = value === null || value === undefined || value === ''
  return (
    <div className="detail__row">
      <dt>{label}</dt>
      <dd>
        {empty ? <span className="fact__empty">не указано</span> : value}
        {note && <span className="fact__note">{note}</span>}
      </dd>
    </div>
  )
}

export function MedicineCard({
  stock,
  linked,
  onBack,
  onSave,
  onDelete,
  onOpenRegimen,
  onEdit,
  owner,
  people = [],
  personFilter = null,
  pharmacies = [],
  editLeft = false,
}: {
  /** Коробка вместе с курсами, которые из неё принимают. */
  stock: Stock
  linked: readonly Regimen[]
  onBack: () => void
  /** Отдаёт идентификатор коробки — карточке он не нужен, но подпись общая. */
  onSave: (item: Medicine, expected: Medicine) => Promise<unknown>
  onDelete: (item: Medicine, reviewed: readonly Regimen[]) => Promise<void>
  /** Открыть курс приёма: `null` — завести новый на эту коробку. */
  onOpenRegimen?: (id: string | null) => void
  onEdit: () => void
  /** Кто её принимает. Пусто — человек один или не принимает никто. */
  owner?: string | null
  people?: Person[]
  personFilter?: string | null
  /** Выбранные аптеки: по кнопке на каждую. */
  pharmacies?: readonly string[]
  /**
   * Открыть сразу с полем остатка.
   *
   * Из «Заканчивается» и «Купить» приходят с одним намерением — вписать новое
   * число. Показывать им карточку и заставлять искать кнопку значит вернуть то
   * самое лишнее касание, ради которого строка и сделана нажимаемой.
   */
  editLeft?: boolean
}) {
  const medicine = stock.box
  const приёмы = stock.intakes
  const personName = (id: string) => distinctName(people, people.find(p => p.id === id))
  const [addingPack, setAddingPack] = useState(false)
  const [newExpiry, setNewExpiry] = useState('')
  const [packValue, setPackValue] = useState(String(medicine.packSize ?? ''))
  const packRef = useRef<HTMLInputElement>(null)
  const [checkPack, setCheckPack] = useState(false)
  const packAmount = Number(packValue.replace(',', '.'))
  const invalidPack = !/^\d+(?:[.,]\d{1,2})?$/.test(packValue.trim()) || packAmount < 0.1 || packAmount > 500
  const packError = invalidPack && (checkPack || packValue !== '') ? 'Укажите от 0,1 до 500, не более двух знаков после запятой.' : undefined
  const [editingLeft, setEditingLeft] = useState(editLeft)
  const leftRef = useRef<HTMLInputElement>(null)
  const [checkLeft, setCheckLeft] = useState(false)
  const [leftValue, setLeftValue] = useState(
    editLeft ? String(effectiveLeft(medicine, приёмы, Date.now()) ?? '') : String(medicine.left ?? ''),
  )
  const [confirming, setConfirming] = useState<{ box: Medicine; courses: readonly Regimen[] } | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const leftBase = useRef(medicine)
  const editableLots = () => (projectedLots(medicine, приёмы, Date.now()) ?? lotsOf(medicine)).map(lot => ({
    value: String(Math.round(lot.quantity * 1e6) / 1e6), month: lot.expires === null ? '' : expiryToMonth(lot.expires), expires: lot.expires,
  }))
  const [lotDraft, setLotDraft] = useState(editableLots)
  const lotRefs = useRef<(HTMLInputElement | null)[]>([])
  const [stockBusy, setStockBusy] = useState(false)
  const [stockError, setStockError] = useState<string | null>(null)
  const stockWriting = useRef(false)
  const saveStock = async (next: () => Medicine, base = medicine) => {
    if (stockWriting.current) return false
    stockWriting.current = true
    setStockBusy(true)
    setStockError(null)
    try { await onSave(next(), base); return true }
    catch (error) {
      setStockError(error instanceof Error ? error.message : 'Не удалось сохранить запас. Введённое число осталось в форме.')
      return false
    } finally { stockWriting.current = false; setStockBusy(false) }
  }

  const remove = async () => {
    if (!confirming || stockWriting.current) return
    stockWriting.current = true
    setStockBusy(true)
    setDeleteError('')
    try { await onDelete(confirming.box, confirming.courses) }
    catch (error) {
      setConfirming(null)
      setDeleteError(error instanceof Error ? error.message : 'Удаление отменено. Проверьте аптечку.')
    } finally { stockWriting.current = false; setStockBusy(false) }
  }

  const purchase = async (size?: number) => {
    if (await saveStock(() => {
      const expiry = newExpiry ? monthToExpiry(newExpiry) : null
      if (newExpiry && expiry === null) throw new Error('Проверьте месяц и год на новой упаковке.')
      return addPack(medicine, приёмы, Date.now(), size, expiry)
    })) {
      setAddingPack(false)
      setNewExpiry('')
      setEditingLeft(false)
    }
  }

  const now = Date.now()
  const { alert: shownAlert, showSupply, enough } = displayAlert(medicine, приёмы, now)
  const supply = supplyDays(medicine, приёмы, now)
  const left = effectiveLeft(medicine, приёмы, now)
  const lots = projectedLots(medicine, приёмы, now)
  const available = lots && lotTotal(lots, now)
  const split = !!medicine.stockLots || available !== left
  const [checkDate, setCheckDate] = useState('')
  const date = checkDate ? new Date(checkDate + 'T00:00:00').getTime() : null
  const forecast = date === null ? null : stockOnDay(medicine, приёмы, now, date)
  const estimated = isEstimated(medicine, приёмы, now)
  const { visible, active, single: курс, shared } = cabinetCourses(stock, personFilter, now)
  const schedule = (c: Stock['intakes'][number]) => {
    if (regimenFinished(c, now, stageOn(c, now))) return describeEnd(c, now) || 'Курс завершён'
    const day = Math.max(trackedSince(c, now), now)
    const stage = stageOn(c, day)
    const text = stage?.perTime === 0 ? 'Перерыв'
      : describeSchedule(timesOf(c, day), describeRhythm(c.rhythm), perDayOf(c, day)) || 'По потребности'
    return day > now ? `С ${formatDay(day)} · ${text}` : text
  }
  const схема = (() => {
    if (!курс) return null
    const этап = stageOn(курс, now)
    if (!этап || этап.finished) return null
    const доза = этап.perTime === 0 ? 'Перерыв' : `по ${formatCount(этап.perTime)} ${doseUnit(курс, этап.perTime)} · ${timesOf(курс, now).join(' и ')}`
    if (этап.endsAt === null) return `${доза}, дальше так же`
    const дней = Math.max(0, daysBetween(now, этап.endsAt))
    const следующий = курс.plan?.[этап.index + 1]
    const дальше = !следующий ? 'дальше приём заканчивается' : следующий.perTime === 0 ? 'дальше перерыв'
      : `дальше по ${formatCount(следующий.perTime)} ${doseUnit(курс, следующий.perTime)} · ${(следующий.times ?? курс.times ?? []).join(' и ')}`
    return `${доза} ещё ${дней} ${plural(дней, 'день', 'дня', 'дней')}, ${дальше}`
  })()

  const аптеки = pharmacyLinks(medicine, pharmacies)
  const поВеществу = аптеки.filter((а) => а.innHref)

  return (
    <div className="stack">
      <BackBar onBack={onBack} />

      <div className="card">
        <div className="card__head">
          <h2>
            {medicine.name}
            <KindTag kind={medicine.kind} />
          </h2>
          <span className="muted">
            {/* Владелец назван прямо: карточку открывают и из общей аптечки,
                где рядом лежат чужие коробки, а экран при этом на другого
                человека не переключается. */}
            {[owner, medicine.dose].filter(Boolean).join(' · ')}
          </span>
        </div>

        <p><strong>{left === null ? 'Остаток не рассчитан' : `${split ? 'Всего ' : ''}${estimated ? '≈ ' : ''}${formatCount(left)} ${packUnit(medicine)}`}</strong>{medicine.expires && !medicine.stockLots ? ` · годен по ${new Date(medicine.expires).getDate()} ${monthYear(medicine.expires)}` : ''}</p>
        {split && available !== null && <p>Доступно сегодня <strong>{formatCount(available)} {packUnit(medicine)}</strong></p>}
        {medicine.stockLots && <>
          <ul>{(lots ?? lotsOf(medicine)).map(lot => <li key={String(lot.expires)}>
            {formatCount(lot.quantity)} {packUnit(medicine)} · {lot.expires === null ? 'срок не указан' :
              `${daysBetween(now, lot.expires) < 0 ? 'срок истёк' : 'годен по'} ${new Date(lot.expires).getDate()} ${monthYear(lot.expires)}`}
          </li>)}</ul>
          <p className="muted">Расчёт начинается с ближайшего срока годности. Просроченный остаток исключён. Упаковки без срока учитываются, проверьте дату на них.</p>
        </>}
        {приёмы.some(c => !Number.isFinite(toPackUnits(c, 1))) && <Banner tone="warning">Проверьте единицы связанных курсов и число капель в 1 мл. Пока они несовместимы, прогноз остатка недоступен.</Banner>}
        {shownAlert && (
          <div className={`pill__alert pill__alert--${ALERT_TONE[shownAlert.kind]}`}>
            {alertText(shownAlert, medicine)}
          </div>
        )}

        {showSupply && <Supply warningDays={soonDaysOf(medicine)} days={supply!} until={runsOutAt(medicine, приёмы, now)} />}

        {/* Курс кончается раньше, чем запас: докупать нечего, и полоса запаса
            тут только пугала бы месячной меркой. */}
        {enough && active.length > 0 && <div className="supply supply--ok">Хватит до конца курса</div>}
        {left !== null && (medicine.stockLots || medicine.expires != null) && <details>
          <summary>Проверить запас на дату</summary>
          <Field label="Дата проверки">
            <input type="date" min={calendarDay(now)} max={calendarDay(addDays(new Date(now), 3660).getTime())}
              value={checkDate} onChange={event => setCheckDate(event.target.value)} />
          </Field>
          <p aria-live="polite">{!checkDate ? 'На будущую дату показан расчёт к началу дня по текущим курсам.' :
            forecast ? `Всего ${formatCount(forecast.total)} ${packUnit(medicine)} · доступно ${formatCount(forecast.available)} ${packUnit(medicine)}` :
              'Нет прогноза. Проверьте дату и расход по курсам.'}</p>
        </details>}

        {visible.length === 1 && onOpenRegimen && <button className="btn btn--primary" onClick={() => onOpenRegimen(visible[0].regimenId)}>Курс приёма</button>}
        <details style={{ marginTop: 'var(--space-4)' }}>
        <summary>Пополнить запас</summary>
        <Field label="Годен до · новая упаковка">
          <input type="month" value={newExpiry} onChange={event => setNewExpiry(event.target.value)} />
        </Field>
        <p className="muted">Если оставить поле пустым, срок новой упаковки будет неизвестен. Срок старой упаковки сохранится отдельно.</p>
        {left === null && medicine.left !== null && <p className="muted">Остаток не рассчитан. Проверьте единицы курсов или нажмите «Поправить остаток» и укажите общий запас после покупки.</p>}
        <div className="row row--stack" style={{ marginTop: 'var(--space-3)' }}>
          {medicine.packSize ? (
            <button className="btn btn--primary" disabled={stockBusy || (left === null && medicine.left !== null)} onClick={() => void purchase()}>
              Купил упаковку — {medicine.packSize} {packUnit(medicine)}
            </button>
          ) : null}
          {/* Третьей кнопкой, а не парой в строку: две кнопки разной длины
              рядом дают ту самую лесенку, ради которой здесь и появился
              столбик во всю ширину. */}
          <button
            className="btn"
            disabled={stockBusy || (left === null && medicine.left !== null)}
            onClick={() => {
              // Размер подставляем привычный: чаще всего это поле открывают,
              // чтобы поменять 30 на 60, а не набрать число с нуля.
              if (!addingPack) setPackValue(String(medicine.packSize ?? ''))
              setCheckPack(false)
              setEditingLeft(false)
              setAddingPack((open) => !open)
            }}
          >
            {medicine.packSize ? 'Другая упаковка' : 'Купил упаковку'}
          </button>
        </div>
        </details>
        <div className="row row--stack" style={{ marginTop: 'var(--space-3)' }}>
          <button
            className="btn"
            onClick={() => {
              // Поле заполняется при открытии редактора, а не при показе
              // карточки: остаток к этому моменту мог списаться расписанием.
              if (!editingLeft) setLeftValue(String(effectiveLeft(medicine, приёмы, Date.now()) ?? ''))
              leftBase.current = medicine
              setLotDraft(editableLots())
              setCheckLeft(false)
              setAddingPack(false)
              setEditingLeft((open) => !open)
            }}
          >
            Поправить остаток
          </button>
        </div>

        {/* Коробку завели, а принимать её никто не назначен.
         *
         * Сюда приходят сразу после «Сохранить» в форме препарата, и здесь
         * человек обязан узнать, что дело сделано наполовину: напоминаний не
         * будет, и на сколько хватит пачки — тоже неизвестно. Раньше расписание
         * задавалось в той же форме, и спотыкаться было негде; теперь это
         * отдельный экран, и молчать о нём — значит оставить человека в
         * карточке с колонкой «не указано» без единого намёка, что делать.
         *
         * Коробка без курса — не ошибка: так лежит бинт, активированный уголь,
         * запасная пачка. Поэтому подсказка, а не предупреждение, и убрать её
         * можно, просто уйдя назад. */}
        {!visible.length && onOpenRegimen && (
          <div style={{ marginTop: 'var(--space-4)' }}>
            <Banner tone="info">
              <b>{приёмы.length && personFilter ? `${personName(personFilter)} · курс не задан` : 'Курс приёма не задан'}</b>
              <div style={{ marginTop: 4 }}>
                {приёмы.length ? 'Запас учитывает назначения других людей в семье.'
                  : 'Пока курса нет, напоминания не приходят и запас не считается. Если коробка просто лежит в шкафу, так и оставьте.'}
              </div>
              <div className="row" style={{ marginTop: 'var(--space-3)' }}>
                <button className="btn btn--primary" onClick={() => onOpenRegimen(null)}>
                  Завести курс приёма
                </button>
              </div>
            </Banner>
          </div>
        )}

        {stockError && <div role="alert"><Banner tone="warning">{stockError}</Banner></div>}

        {addingPack && (
          <form
            className="pill__left-edit"
            onSubmit={async (event) => {
              event.preventDefault()
              if (invalidPack) { setCheckPack(true); packRef.current?.focus(); return }
              await purchase(packAmount)
            }}
          >
            <div style={{ maxWidth: 170 }}>
              <NumberField
                label={unitsOf(medicine).packLabel}
                inputRef={packRef}
                error={packError}
                value={packValue}
                onChange={setPackValue}
                min={0.1}
                decimals={2}
                step={0.1}
                max={500}
                start={30}
                size="compact"
                autoFocus
              />
            </div>
            <div className="row">
              <button type="submit" disabled={stockBusy} className="btn btn--primary btn--sm">
                Добавить
              </button>
              <button type="button" className="btn btn--sm" onClick={() => setAddingPack(false)}>
                Отмена
              </button>
            </div>
          </form>
        )}

        {editingLeft && (
          <form
            className="pill__left-edit"
            onSubmit={async (event) => {
              event.preventDefault()
              const parsed = Number(leftValue.replace(',', '.'))
              if (leftBase.current.stockLots) {
                const invalid = lotDraft.findIndex(lot => remainingError(lot.value, true))
                if (invalid >= 0) { setCheckLeft(true); lotRefs.current[invalid]?.focus(); return }
                if (await saveStock(() => setStockLots(leftBase.current, lotDraft.map(lot => ({
                  quantity: Number(lot.value.replace(',', '.')),
                  expires: lot.expires !== null && expiryToMonth(lot.expires) === lot.month ? lot.expires : monthToExpiry(lot.month),
                })), Date.now()), leftBase.current)) setEditingLeft(false)
                return
              }
              if (remainingError(leftValue, true)) {
                setCheckLeft(true)
                setStockError(null)
                leftRef.current?.focus()
                return
              }
              if (await saveStock(() => setLeft(leftBase.current, parsed, Date.now()), leftBase.current)) setEditingLeft(false)
            }}
          >
            {leftBase.current.stockLots ? lotDraft.map((lot, index) => <div key={index} className="stack">
              <RemainingField label={`Партия ${index + 1} · осталось`} value={lot.value} unit={packUnit(leftBase.current)}
                onChange={value => setLotDraft(current => current.map((row, i) => i !== index ? row :
                  { ...row, value: typeof value === 'string' ? value : value(row.value) }))}
                inputRef={node => { lotRefs.current[index] = node }} error={remainingError(lot.value, checkLeft)} autoFocus={index === 0} />
              <Field label={`Партия ${index + 1} · годен до`}>
                <input type="month" value={lot.month} onChange={event => {
                  const month = event.target.value
                  setLotDraft(current => current.map((row, i) => i === index ? { ...row, month } : row))
                }} />
              </Field>
            </div>) : <RemainingField label="Сколько осталось" value={leftValue} onChange={setLeftValue}
              inputRef={leftRef} error={remainingError(leftValue, checkLeft)} autoFocus />}
            <div className="row">
              <button type="submit" disabled={stockBusy} className="btn btn--primary btn--sm">
                Сохранить
              </button>
              <button type="button" className="btn btn--sm" onClick={() => setEditingLeft(false)}>
                Отмена
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="card">
        <div className="card__head">
          <h2>Запас и приём</h2>
        </div>

        <dl className="detail">
          <Row
            label={shared ? 'Общий остаток' : 'Остаток'}
            // Половинки — дробью и с запятой: «55.5 шт.» это машинный вывод.
            value={left === null ? '' : `${estimated ? '≈ ' : ''}${formatCount(left)} ${packUnit(medicine)}`}
            note={shared ? 'Учитываются курсы всей семьи' : estimated ? 'по расчёту' : undefined}
          />
          <Row
            label={курс && people.length > 1 ? `Приём · ${personName(курс.person)}` : 'Приём'}
            value={курс ? schedule(курс) : active.length > 1 ? 'Несколько схем' : visible.length === 1 ? schedule(visible[0]) : visible.length ? 'Курсы завершены' : 'Нет курсов'}
            note={курс?.meal === 'before' ? (курс.mealMinutes ? `за ${курс.mealMinutes} мин до еды` : 'до еды') : курс?.meal === 'after' ? (курс.mealMinutes ? `через ${курс.mealMinutes} мин после еды` : 'после еды') : курс?.meal === 'during' ? 'во время еды' : undefined}
          />
          {/* Конец курса отдельной строкой, а не припиской к расписанию: после
              него препарат перестаёт напоминать о себе, и это самостоятельный
              факт — такой же, как срок годности у коробки. */}
          {курс && describeEnd(курс, now) && <Row label="Принимать до" value={describeEnd(курс, now)!} />}

          {курс?.autoDeduct && <Row label="Списание" value="Автоматически, отмечать не нужно" />}
          {схема && <Row label="Как принимать" value={схема} />}
          {/* `== null` ловит и `undefined`: у коробки, пришедшей из копии или
              слияния, поля может не быть вовсе, и `monthYear` печатал «undefined NaN». */}
          <Row label="Годен по" value={medicine.stockLots ? 'Разные сроки по партиям' : medicine.expires == null ? '' : `${new Date(medicine.expires).getDate()} ${monthYear(medicine.expires)}`} />
        </dl>
        {visible.length > 1 && onOpenRegimen && <div className="stack">{visible.map(c =>
          <button key={c.regimenId} className="btn" onClick={() => onOpenRegimen(c.regimenId)}>
            {people.length > 1 && `${personName(c.person)} · `}{schedule(c)}
            {!regimenFinished(c, now, stageOn(c, now)) && ` · ${describeEnd(c, now) || 'без срока'}`}
          </button>)}</div>}
        <details style={{ marginTop: 'var(--space-4)' }}>
          <summary>Подробности препарата</summary>
          <dl className="detail">
          <Row label="Форма выпуска" value={medicine.form ?? ''} />
          <Row label={substanceLabel(medicine.kind)} value={medicine.inn ?? ''} />
          <Row label="Производитель" value={medicine.maker ?? ''} />
          <Row label="В упаковке" value={medicine.packSize ? `${medicine.packSize} ${packUnit(medicine)}` : ''} />
          {medicine.note && <Row label="Примечание" value={medicine.note} />}
          </dl>
          {medicine.rx && <p className="muted">Отпускается по рецепту</p>}
          <p className="muted">Предупреждать: запас — за {medicine.supplyWarningDays ?? medicine.defaultSupplyWarningDays ?? 7} дней, годность — за {medicine.expiryWarningDays ?? medicine.defaultExpiryWarningDays ?? 7} дней.</p>
        </details>

        {/* Один абзац фактов, без назиданий: что человеку принимать — его дело,
            наше дело — не выдавать одно за другое. */}
        {medicine.kind === 1 && (
          <Banner tone="info">
            <b>Это БАД, а не лекарство.</b>
            <div style={{ marginTop: 4 }}>
              Добавки регистрируются как пищевая продукция: лечебного действия они не заявляют и клинических испытаний,
              как лекарства, не проходят. Назначенные препараты БАД не заменяет.
            </div>
          </Banner>
        )}
        {medicine.kind === 2 && (
          <Banner tone="info">
            <b>Это гомеопатическое средство.</b>
            <div style={{ marginTop: 4 }}>
              Оно зарегистрировано как лекарство, но действующего вещества в проверяемом количестве не содержит.
              Назначенные препараты им не заменяют.
            </div>
          </Banner>
        )}

        {/* `row--stack`, а не просто `row`: шесть кнопок разной длины —
            «Изменить», «Инструкция», аптеки, «Больше не принимаю», «Удалить» —
            складывались лесенкой из прямоугольников разной ширины. Правило
            заведено ещё в 0.8.2 (экран копии, аптечка, карточка препарата), но
            при разделении коробки и курса в 0.27.0 с этой карточки потерялось.
            Столбик одной ширины читается как список действий, лесенка — как
            случайность вёрстки. */}
        <div className="row row--stack" style={{ marginTop: 'var(--space-5)' }}>
          <button className="btn" onClick={onEdit}>
            <PencilIcon />
            Изменить
          </button>
          <a
            className="btn"
            href={instructionUrl(medicine.name, medicine.dose)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Инструкция
          </a>
          {/* Выбранные аптеки — по кнопке на каждую, поиск сразу по названию и
              дозировке. Если ни одна не выбрана, остаётся общий поиск: он ищет
              по действующему веществу и находит дешёвые аналоги. Запрос в обоих
              случаях уходит с устройства человека, от нас наружу не идёт ничего. */}
          {аптеки.length > 0 ? (
            аптеки.map((аптека) => (
              <a
                key={аптека.id}
                className="btn"
                href={аптека.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  void platform().files.openExternal(аптека.href)
                }}
              >
                {аптека.name}
              </a>
            ))
          ) : (
            <a className="btn" href={searchEngineUrl(medicine)} target="_blank" rel="noopener noreferrer">
              Найти в аптеке
            </a>
          )}
          {поВеществу.length > 0 && (
            // Запасной путь, когда торговое имя не находится: та же сеть, но
            // по действующему веществу. Одной кнопкой, а не по кнопке на сеть:
            // рядом уже стоит ряд аптек, и второй такой же ряд не читается.
            // Куда идти, спрашиваем — молча вести в первую попавшуюся нельзя.
            <MenuButton
              className="btn btn--sm"
              title={`По веществу: ${cleanTradeName(medicine.inn ?? '')}`}
              label="В какой аптеке искать"
              options={поВеществу.map((а) => ({ id: а.id, title: а.name }))}
              onPick={(id) => {
                const сеть = поВеществу.find((а) => а.id === id)
                if (сеть) void platform().files.openExternal(сеть.innHref!)
              }}
            />
          )}
          {/* Курс приёма живёт своим экраном с 0.42.0, и отсюда на него
              ведёт одна кнопка. Две разные подписи, потому что это два разных
              дела: у коробки без курса её заводят, у коробки с курсом —
              правят. Прекратить приём можно там же: курс кончился, а пачка
              осталась в шкафу, и выбрасывать её незачем. */}
          {deleteError && <p role="alert">{deleteError}</p>}
          <button type="button" className="btn" disabled={stockBusy} onClick={async () => {
            if (await saveStock(() => ({ ...medicine, hidden: !medicine.hidden }))) onBack()
          }}>{medicine.hidden ? 'Вернуть в запасы' : 'Скрыть из запасов'}</button>
          <span className="muted">Скрытие сохраняет курсы, историю и напоминания. Вернуть препарат можно через «Показать скрытые».</span>
          {confirming ? (
            <>
              {/* «Отмена» занимает место, где только что была кнопка
                  «Удалить». Раньше туда вставало «Удалить насовсем», и второе
                  нажатие подряд — обычное дело у пожилого человека и на
                  медленном телефоне — стирало препарат без единого вопроса.
                  Опасное действие обязано переехать, а не подставиться под
                  палец. */}
              <button className="btn" disabled={stockBusy} onClick={() => setConfirming(null)}>
                Отмена
              </button>
              <div role="alert">
                <strong>«{confirming.box.name}» будет удалён из общей аптечки.</strong>
                {confirming.courses.length > 0 && <>
                  <p>Удалятся курсы и все отметки. Напоминания прекратятся.</p>
                  <ul>{confirming.courses.map((row, index) => <li key={row.id}>
                    {personName(row.person)} · курс {index + 1} · отметок {historyTotal(row).taken + (row.taken?.length ?? 0)}
                  </li>)}</ul>
                </>}
                <p>Отменить удаление нельзя. При синхронизации оно затронет и другие устройства.</p>
              </div>
              <button className="btn btn--danger" disabled={stockBusy} onClick={remove}>
                Удалить насовсем
              </button>
            </>
          ) : (
            <button className="btn btn--danger" disabled={stockBusy} onClick={() => { setDeleteError(''); setConfirming({ box: medicine, courses: linked }) }}>
              <TrashIcon />
              Удалить из аптечки
            </button>
          )}
        </div>

        {/* Одной строкой вместо абзаца: человеку важно знать, куда он сейчас
            попадёт, а не как устроен реестр. */}
        <div className="muted" style={{ marginTop: 'var(--space-3)' }}>
          Инструкция и аптеки открываются в браузере.
        </div>
      </div>
    </div>
  )
}
