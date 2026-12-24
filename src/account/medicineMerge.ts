import {
  historyState,
  intakeStates,
  mergeHistoryState,
  mergeIntakeStates,
  projectIntakes,
} from '../logic/intakeState'
import { consumeLots, lotsOf, snapshotLots } from '../logic/stockLots'
import { stockUnitOf } from '../logic/units'
import type { Medicine, Regimen, Tombstone } from '../types'
import { equal, Merge, newest, rows } from './commonMerge'

const stockFields = [
  'left',
  'leftAt',
  'expires',
  'stockLots',
  'stockUpdatedAt',
  'stockUnit',
  'manualDeductions',
  'stockLedgerVersion',
] as const
const stock = (box: Medicine) => Object.fromEntries(stockFields.map((key) => [key, box[key]]))
const describeStock = (box: Medicine) =>
  (box.left ?? 'Без учёта') +
  (box.stockLots?.length ? ' · партий ' + box.stockLots.length : '') +
  (box.expires ? ' · годен до ' + new Date(box.expires).toLocaleDateString('ru') : '') +
  (box.leftAt ? ' · ' + new Date(box.leftAt).toLocaleString('ru') : '')

type Ledger = Record<string, number>
function delta(box: Medicine, ledger: Ledger) {
  const events: { at: number; quantity: number }[] = []
  for (const [key, quantity] of Object.entries(ledger)) {
    const before = box.manualDeductions?.[key] ?? 0
    if (quantity > before) events.push({ at: Number(key.split(':').at(-1)), quantity: quantity - before })
  }
  return events.sort((x, y) => x.at - y.at)
}

// Общая точка отсчёта важнее часов устройств. При параллельных отметках
// каждая уникальная плановая доза списывается из неё только один раз.
function replay(box: Medicine, ledger: Ledger, now: number) {
  if (box.left === null) return { left: null, expires: box.expires, stockLots: undefined }
  const lots = lotsOf(box)
  for (const event of delta(box, ledger)) consumeLots(lots, event.quantity, Math.min(event.at, now))
  const result = snapshotLots(lots, now)
  if (!box.stockLots) result.expires = box.expires
  return result
}

function joinLedger(base: Medicine | undefined, a: Medicine, b: Medicine) {
  if (
    a.stockUpdatedAt === undefined ||
    a.stockUpdatedAt !== b.stockUpdatedAt ||
    stockUnitOf(a) !== stockUnitOf(b) ||
    (a.left === null) !== (b.left === null)
  )
    return
  const left = a.manualDeductions ?? {},
    right = b.manualDeductions ?? {}
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
  if (!keys.length) return
  if (
    keys.some(
      (key) =>
        Object.hasOwn(left, key) &&
        Object.hasOwn(right, key) &&
        left[key] !== right[key] &&
        Math.min(left[key], right[key]) !== 0
    )
  )
    return
  const ledger = Object.fromEntries(keys.map((key) => [key, Math.max(left[key] ?? 0, right[key] ?? 0)]))
  const leftAt = newest(a.leftAt, b.leftAt)
  if (leftAt === undefined) return
  const complete = a.stockLedgerVersion === 2 && b.stockLedgerVersion === 2
  let origin = base
  if (origin && (origin.stockUpdatedAt ?? origin.leftAt ?? 0) === a.stockUpdatedAt) {
    for (const [key, qty] of Object.entries(origin.manualDeductions ?? {})) {
      if (!(left[key] >= qty) || !(right[key] >= qty)) return
    }
    // Правка количества или срока вручную — отдельное решение пользователя.
    for (const box of [a, b]) {
      const expected = replay(origin, box.manualDeductions ?? {}, box.leftAt ?? leftAt)
      if (
        !equal(lotsOf({ ...origin, ...expected }), lotsOf(box)) ||
        (!origin.stockLots && box.expires !== origin.expires)
      )
        return
    }
  } else {
    // Первое соединение двух копий без базы. Сверяем обе реконструкции,
    // поэтому совпавшей даты пересчёта недостаточно для склейки.
    if (!complete) return
    if (!equal(replay(a, ledger, leftAt), replay(b, ledger, leftAt))) return
    origin = a
  }
  return {
    ...stock(a),
    ...replay(origin, ledger, leftAt),
    leftAt,
    manualDeductions: ledger,
    stockLedgerVersion: complete ? (2 as const) : undefined,
  }
}

export function medicine(ctx: Merge, base: Medicine | undefined, a: Medicine, b: Medicine): Medicine {
  const fields = ctx.fields(['medicine', a.id], a.name, base, a, b, [...stockFields, 'updatedAt'], {
    'единицы дозы': ['doseUnit', 'dropsPerMl'],
  })
  const one = stock(a),
    two = stock(b),
    before = base && stock(base)
  const merged =
    equal(one, two) || equal(two, before)
      ? one
      : equal(one, before)
      ? two
      : joinLedger(base, a, b) ??
        (ctx.choose(['stock', a.id], a.name + ' · проверьте остаток', describeStock(a), describeStock(b)) ===
        'local'
          ? one
          : two)
  return { ...fields, ...merged, updatedAt: newest(a.updatedAt, b.updatedAt) }
}

const bookkeeping = [
  'intakeState',
  'taken',
  'untaken',
  'historyState',
  'history',
  'foldedUntil',
  'scheduleUpdatedAt',
  'bindingUpdatedAt',
  'updatedAt',
  'legacySchedule',
]
const schedule = [
  'times',
  'perTime',
  'doseUnit',
  'perDay',
  'autoDeduct',
  'plan',
  'planFrom',
  'rhythm',
  'since',
  'startedAt',
  'endsAt',
  'stoppedAt',
  'meal',
  'mealMinutes',
]

function regimen(ctx: Merge, label: string, base: Regimen | undefined, a: Regimen, b: Regimen): Regimen {
  const result = ctx.fields(['regimen', a.id], label, base, a, b, bookkeeping, {
    'схема приёма': schedule,
    назначение: ['person', 'medicineId'],
  })
  result.updatedAt = newest(a.updatedAt, b.updatedAt)
  result.bindingUpdatedAt = newest(a.bindingUpdatedAt, b.bindingUpdatedAt)
  result.scheduleUpdatedAt = newest(a.scheduleUpdatedAt, b.scheduleUpdatedAt)
  if (a.legacySchedule && b.legacySchedule) result.legacySchedule = true
  result.foldedUntil = newest(a.foldedUntil, b.foldedUntil)
  const history = mergeHistoryState(historyState(a), historyState(b))
  const states = mergeIntakeStates(intakeStates(a), intakeStates(b))
  if (!Object.keys(states).length && !a.history && !b.history && !a.historyState && !b.historyState) return result
  return projectIntakes(result, states, history)
}

function nextCourse(course: Regimen, additions: Regimen[]) {
  if (course.stoppedAt === undefined || course.scheduleUpdatedAt === undefined) return []
  return additions.filter(
    (item) =>
      item.medicineId === course.medicineId &&
      item.person === course.person &&
      item.scheduleUpdatedAt === course.scheduleUpdatedAt &&
      item.planFrom !== undefined &&
      item.planFrom === item.since &&
      item.planFrom === item.startedAt &&
      item.planFrom <= course.stoppedAt!
  )
}

function describeChange(old: Regimen, next?: Regimen) {
  const course = next ?? old
  if (!next && old.stoppedAt !== undefined) return 'Остановить ' + new Date(old.stoppedAt).toLocaleString('ru')
  return (
    (next?.planFrom ? 'С ' + new Date(next.planFrom).toLocaleDateString('ru') + ' · ' : '') +
    (course.times?.join(', ') ?? 'За день') +
    ' × ' +
    (course.perTime ?? course.perDay ?? 1)
  )
}

export function courses(
  ctx: Merge,
  base: Regimen[],
  local: Regimen[],
  remote: Regimen[],
  graves: Map<string, Tombstone>,
  boxes: Medicine[]
) {
  const labels = new Map(boxes.map((box) => [box.id, box.name]))
  const old = new Set(base.map((course) => course.id))
  const deleted = new Set([...graves.values()].filter((item) => item.kind === 'regimen').map((item) => item.id))
  const left = local.filter((x) => !old.has(x.id) && !deleted.has(x.id))
  const right = remote.filter((x) => !old.has(x.id) && !deleted.has(x.id))
  const rejected = new Set<string>()
  const combined = rows(
    base,
    local,
    remote,
    (before, a, b) => {
      const label = 'Курс · ' + (labels.get(a.medicineId) ?? 'лекарство')
      // splitSchedule создаёт два связанных объекта. Два продолжения с
      // разными ID не должны автоматически стать двойным назначением.
      if (before && before.stoppedAt === undefined && a.stoppedAt !== undefined && b.stoppedAt !== undefined) {
        const first = nextCourse(a, left),
          second = nextCourse(b, right)
        if (first.length > 1 || second.length > 1)
          throw new Error('Проверьте продолжения курса на обоих устройствах.')
        if (first[0]?.id !== second[0]?.id) {
          const questions = ctx.conflicts.length
          const keepLocal =
            ctx.choose(
              ['course-change', a.id],
              label + ' · изменение курса',
              describeChange(a, first[0]),
              describeChange(b, second[0])
            ) === 'local'
          const discard = keepLocal ? second[0] : first[0]
          if (discard && ctx.conflicts.length === questions) {
            if (
              Object.keys(intakeStates(discard)).length ||
              discard.history ||
              discard.historyState ||
              boxes.some((box) =>
                Object.keys(box.manualDeductions ?? {}).some(
                  (key) => key.startsWith(discard.id + ':') || key.startsWith('daily-' + discard.id + ':')
                )
              )
            ) {
              throw new Error(
                'В продолжении курса уже есть отметки или списания. Сначала проверьте курс на обоих устройствах.'
              )
            }
            const at = Math.max(a.scheduleUpdatedAt ?? a.stoppedAt, b.scheduleUpdatedAt ?? b.stoppedAt)
            graves.set(discard.id, { id: discard.id, kind: 'regimen', at })
            rejected.add(discard.id)
          }
          const keep = keepLocal ? a : b
          const plan = Object.fromEntries(schedule.map((key) => [key, keep[key as keyof Regimen]]))
          return regimen(ctx, label, before, { ...a, ...plan }, { ...b, ...plan })
        }
      }
      // Возобновление получает новый id. Никогда не «размораживаем» старый
      // курс, даже если на втором устройстве осталась устаревшая копия.
      const stops = [before?.stoppedAt, a.stoppedAt, b.stoppedAt].filter((at): at is number => at !== undefined)
      if (stops.length) {
        const stoppedAt = Math.min(...stops)
        a = { ...a, stoppedAt }
        b = { ...b, stoppedAt }
      }
      // Даже при одной изменённой стороне старый импорт может не знать об
      // отмене. Сравнение снимков не заменяет версии отдельных отметок.
      if (equal(a, b)) return a
      return regimen(ctx, label, before, a, b)
    },
    { deleted, always: true }
  )
  return combined.filter((item) => !rejected.has(item.id))
}
