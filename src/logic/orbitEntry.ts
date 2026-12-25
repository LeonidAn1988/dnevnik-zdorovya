/** Цифры переписываются с прибора. Паузы, предыдущие измерения и значения
 * соседних профилей не участвуют в выборе границы между числами. */
export type OrbitField = 'sys' | 'dia' | 'bpm' | 'mmol'
export type OrbitKind = 'bp' | 'gl'
export type OrbitValues = Record<OrbitField, string>

export interface OrbitInput extends OrbitValues {
  kind: OrbitKind
  focus: OrbitField
  /** Первая следующая цифра заменит выделенное число целиком. */
  replace: boolean
  /** Запись запрещена, пока человек не исправит ошибку ввода. */
  reject: OrbitField | null
  /** Цифра, которая может завершить нижнее или начать пульс. */
  fork: string
}

export function emptyOrbitInput(kind: OrbitKind): OrbitInput {
  return {
    kind, sys: '', dia: '', bpm: '', mmol: '',
    focus: kind === 'bp' ? 'sys' : 'mmol', replace: false, reject: null, fork: '',
  }
}

type PressureField = Exclude<OrbitField, 'mmol'>
const order: PressureField[] = ['sys', 'dia', 'bpm']
const titles = { sys: 'Верхнее', dia: 'Нижнее', bpm: 'Пульс', mmol: 'Сахар' }
const digits = /^[1-9]\d{0,2}$/
const decimal = /^(?:0|[1-9]\d?)(?:,\d?)?$/

export function validGlucose(value: string): boolean {
  const raw = value.replace('.', ',')
  const n = Number(raw.replace(',', '.'))
  return decimal.test(raw) && !raw.endsWith(',') && n >= 0.6 && n <= 50
}

export function inRange(field: PressureField, raw: string): boolean {
  const n = Number(raw)
  return digits.test(raw) && (field === 'sys' ? n >= 40 && n <= 300 : n >= 20 && n <= 250)
}

function canFinishLower(s: OrbitInput, n: number): boolean {
  return n <= 250 && n < Number(s.sys)
}

/** У 220/20 следующая цифра может относиться к любому из двух полей.
 * Человек может сразу нажать «Пульс» или записать пару без пульса. */
export function orbitAmbiguous(s: OrbitInput): boolean {
  return s.kind === 'bp' && s.focus === 'dia' && !s.replace && !s.reject && !s.fork &&
    !s.bpm && s.dia.length === 2 && inRange('dia', s.dia) && canFinishLower(s, Number(s.dia) * 10)
}

/** Переход только при однозначной границе и только в пустое поле.
 * В частности, верхнее 40–99 не может быть началом числа 100–300. */
export function orbitTarget(s: OrbitInput): OrbitField {
  if (s.kind === 'gl') return 'mmol'
  if (s.replace || s.reject || s.fork) return s.focus
  if (s.focus === 'sys' && !s.dia && inRange('sys', s.sys)) return 'dia'
  if (s.focus === 'dia' && !s.bpm && inRange('dia', s.dia) &&
      Number(s.dia) < Number(s.sys) && !orbitAmbiguous(s)) return 'bpm'
  return s.focus
}

export function orbitFocus(s: OrbitInput, field: OrbitField): OrbitInput {
  if ((s.kind === 'gl') !== (field === 'mmol') || s.fork || (s.reject && s.reject !== field)) return s
  const replace = (!!s[field] || !!s.reject) && !(s.focus === field && s.replace)
  return { ...s, focus: field, replace }
}

function back(s: OrbitInput): OrbitInput {
  if (s.reject || s.fork) return { ...s, reject: null, fork: '', replace: false }
  // На границе удаляем ровно одну цифру из предыдущего поля.
  let k = s.focus
  if (k === 'bpm' && !s.bpm) k = 'dia'
  if (k === 'dia' && !s.dia) k = 'sys'
  return { ...s, focus: k, [k]: s[k].slice(0, -1), replace: false }
}

export function orbitKey(s: OrbitInput, key: string): OrbitInput {
  if (key === 'clear') return emptyOrbitInput(s.kind)
  if (key === 'back') return back(s)
  if (s.fork) {
    if (key === 'third') return { ...s, dia: s.dia + s.fork, fork: '' }
    if (key === 'first') return { ...s, bpm: s.fork, focus: 'bpm', fork: '' }
    return s
  }
  if (s.reject && !s.replace) return s
  if (key === 'next') {
    const k = s.focus
    if (s.reject || k === 'mmol' || k === 'bpm') return s
    if (!inRange(k, s[k]) || (k === 'dia' && Number(s.dia) >= Number(s.sys))) {
      return { ...s, reject: k }
    }
    return orbitFocus(s, k === 'sys' ? 'dia' : 'bpm')
  }
  if (!/^[0-9.,]$/.test(key)) return s
  let field = orbitTarget(s)
  if (field === 'dia' && orbitAmbiguous(s) && /^[0-9]$/.test(key)) {
    if (!canFinishLower(s, Number(s.dia + key))) field = 'bpm'
    // Ноль не может начинать пульс, в 220/200 он однозначно относится к нижнему.
    else if (key !== '0') return { ...s, fork: key }
  }
  const raw = (s.replace ? '' : s[field]) + (key === '.' ? ',' : key)
  if (!(field === 'mmol' ? decimal : digits).test(raw)) return { ...s, reject: field }
  return { ...s, focus: field, [field]: raw, replace: false, reject: null }
}

const pending = (message: string, error = false) => ({ valid: false, message, error })
const complete = (message: string) => ({ valid: true, message, error: false })

/** Только числовая часть. Дата, профиль и момент замера сахара проверяются формой. */
export function orbitStatus(s: OrbitInput): { valid: boolean; message: string; error: boolean } {
  if (s.fork) return pending('Уточните, к какому числу относится ' + s.fork)
  if (s.reject) return pending(titles[s.reject] + ' · проверьте ввод и нажмите ⌫', true)
  if (s.replace) return pending('Введите заново или нажмите ⌫')
  if (s.kind === 'gl') {
    if (!s.mmol) return pending('Введите сахар в ммоль/л')
    if (s.mmol === '0') return pending('Добавьте запятую и десятые')
    if (s.mmol.endsWith(',')) return pending('Добавьте цифру после запятой')
    if (!validGlucose(s.mmol)) return pending('Сахар · введите 0,6–50,0', true)
    return complete('Сверьте с прибором')
  }
  for (const k of order) {
    const raw = s[k]
    if (!raw || inRange(k, raw)) continue
    const n = Number(raw)
    const upper = k === 'sys' ? 300 : k === 'dia' && s.sys ? Math.min(Number(s.sys) - 1, 250) : 250
    if (digits.test(raw) && n * 10 <= upper) {
      return pending(raw.length === 1 ? 'Продолжайте ввод' : 'Введите третью цифру')
    }
    return pending(titles[k] + ' · введите ' + (k === 'sys' ? '40–300' : '20–250'), true)
  }
  if (!s.sys) return pending(s.dia ? 'Введите верхнее давление' : 'Набирайте цифры подряд')
  if (!s.dia) return pending('Теперь нижнее давление')
  if (Number(s.dia) >= Number(s.sys)) return pending('Нижнее должно быть меньше верхнего', true)
  if (orbitAmbiguous(s)) return complete('Ещё цифра нижнего или кнопка «Пульс»')
  return complete(s.bpm ? 'Сверьте с прибором' : 'Можно записать без пульса')
}
