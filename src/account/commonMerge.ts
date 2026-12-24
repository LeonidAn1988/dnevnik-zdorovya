import type { AccountConflict, Resolution } from './types'

// В IndexedDB необязательное свойство может сохраниться как undefined.
// JSON на другой стороне его опускает, а порядок полей может измениться.
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]))
  if (Array.isArray(b)) return false
  const entries = (obj: object) => Object.entries(obj).filter(([, v]) => v !== undefined)
  const left = entries(a)
  return (
    left.length === entries(b).length &&
    left.every(([field, v]) => Object.hasOwn(b, field) && equal(v, (b as Record<string, unknown>)[field]))
  )
}

export function preview(value: unknown): string {
  if (value === undefined || value === null) return 'Нет записи'
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет'
  if (typeof value !== 'object') return String(value) || 'Пусто'
  if (Array.isArray(value)) return value.map(preview).join(', ') || 'Нет записей'
  const entries = Object.entries(value).filter(([, v]) => v !== undefined)
  return (
    entries
      .map(([key, v]) => {
        const title = entries.length > 1 ? labels.get(key) : undefined
        const text =
          timestampFields.has(key) && typeof v === 'number' ? new Date(v).toLocaleString('ru') : preview(v)
        return title ? title + ' ' + text : text
      })
      .join(' · ') || 'Не задано'
  )
}

const timestampFields = new Set([
  'day',
  'ts',
  'startedAt',
  'since',
  'planFrom',
  'stoppedAt',
  'endsAt',
  'dueAt',
  'due',
])

export class Merge {
  readonly conflicts: AccountConflict[] = []
  constructor(private readonly choices: Record<string, Resolution>) {}

  choose(path: string[], label: string, local: string, remote: string): Resolution {
    const key = JSON.stringify(path)
    if (Object.hasOwn(this.choices, key) && (this.choices[key] === 'local' || this.choices[key] === 'remote'))
      return this.choices[key]
    this.conflicts.push({ key, label, local: local.slice(0, 240), remote: remote.slice(0, 240) })
    // Черновик нельзя применять, пока есть хотя бы один неразрешённый вопрос.
    return 'local'
  }

  value<T>(
    path: string[],
    label: string,
    base: T | undefined,
    local: T,
    remote: T,
    describe: (value: T) => string = preview
  ): T {
    if (equal(local, remote) || equal(remote, base)) return local
    if (equal(local, base)) return remote
    return this.choose(path, label, describe(local), describe(remote)) === 'local' ? local : remote
  }

  // Зависимые поля выбираем целиком, чтобы не получить давление из двух
  // разных измерений или дозу одного назначения в часы другого.
  fields<T extends object>(
    path: string[],
    label: string,
    base: T | undefined,
    local: T,
    remote: T,
    skip: readonly string[] = [],
    groups: Record<string, string[]> = {}
  ): T {
    const used = new Set(skip)
    const result: [string, unknown][] = []
    const select = (name: string, fields: string[]) => {
      for (const key of fields) used.add(key)
      const pick = (obj?: T) =>
        Object.fromEntries(
          fields.flatMap((key) =>
            obj && Object.hasOwn(obj, key) && obj[key as keyof T] !== undefined ? [[key, obj[key as keyof T]]] : []
          )
        )
      const selected = this.value([...path, fields[0]], label + ' · ' + name, pick(base), pick(local), pick(remote))
      result.push(...Object.entries(selected))
    }
    for (const [group, keys] of Object.entries(groups)) select(group, keys)
    for (const field of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      if (!used.has(field)) select(labels.get(field) ?? field, [field])
    }
    return Object.fromEntries(result) as T
  }
}

const labels = new Map(
  Object.entries({
    name: 'название',
    dose: 'дозировка',
    purpose: 'назначение',
    form: 'форма выпуска',
    note: 'заметка',
    targets: 'границы давления',
    glucose: 'границы сахара',
    schedule: 'график',
    measurePlan: 'план измерений',
    unit: 'единица',
    maker: 'производитель',
    hidden: 'скрыт',
    supplyWarningDays: 'предупреждение об остатке',
    expiryWarningDays: 'предупреждение о сроке',
    trackGlucose: 'учёт сахара',
    person: 'человек',
    owner: 'человек',
    times: 'часы приёма',
    linkedReadingId: 'связанный замер',
    intakeSlots: 'время приёмов',
    perTime: 'за приём',
    perDay: 'в день',
    planFrom: 'с',
    endsAt: 'до',
    stoppedAt: 'остановлен',
    glucoseFastingMax: 'натощак',
    glucosePostMealMax: 'после еды',
    glucoseLow: 'нижняя граница',
    sys: 'верхнее',
    dia: 'нижнее',
    bpm: 'пульс',
    autoDeduct: 'автосписание',
  })
)

export const newest = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.max(a, b))

export function rows<T extends { id: string }>(
  base: T[] | undefined,
  local: T[],
  remote: T[],
  combine: (base: T | undefined, a: T, b: T) => T,
  options: {
    deleted?: Set<string>
    absence?: (base: T, a?: T, b?: T) => T | undefined
    order?: boolean
    always?: boolean
  } = {}
): T[] {
  const index = (items: T[]) => new Map(items.map((item) => [item.id, item]))
  const old = index(base ?? []),
    left = index(local),
    right = index(remote)
  const keys = new Set([...left.keys(), ...right.keys()])
  // Порядок уже известных профилей сохраняется. Новые записи упорядочены
  // по ID независимо от того, кто первым отправил пакет.
  const sorted = [...keys].sort()
  const ids = options.order ? new Set([...old.keys(), ...sorted]) : sorted
  const result: T[] = []
  for (const id of ids) {
    if (options.deleted?.has(id)) continue
    const before = old.get(id),
      a = left.get(id),
      b = right.get(id)
    let merged: T | undefined
    if (!a || !b) {
      merged = before && options.absence ? options.absence(before, a, b) : a ?? b
    } else if (options.always) merged = combine(before, a, b)
    else if (equal(a, b) || equal(b, before)) merged = a
    else if (equal(a, before)) merged = b
    else merged = combine(before, a, b)
    if (merged) result.push(merged)
  }
  return result
}
