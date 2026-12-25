import type { Measurement } from '../types'

/** Цифры переписываются с прибора. Паузы, предыдущие измерения и значения
 * соседних профилей не участвуют в выборе границы между числами. */
export type OrbitField = 'sys' | 'dia' | 'bpm' | 'mmol'
export type OrbitKind = 'bp' | 'gl'
export type OrbitValues = Record<OrbitField, string>

export interface OrbitInput extends OrbitValues {
  kind: OrbitKind
  /** Только для клавиатуры «Орбиты». В mmol всегда показанное число.
   * У старых форм это поле пустое, их целые числа уже заданы в ммоль/л. */
  glucoseKeys: string
  focus: OrbitField
  /** Первая следующая цифра заменит выделенное число целиком. */
  replace: boolean
  /** Запись запрещена, пока человек не исправит ошибку ввода. */
  reject: OrbitField | null
  /** Цифра, которая может завершить нижнее или начать пульс. */
  fork: string
  /** При точечной правке не переходить к соседнему числу. */
  single?: boolean
  omitPulse?: boolean
}

export function emptyOrbitInput(kind: OrbitKind): OrbitInput {
  return {
    kind, sys: '', dia: '', bpm: '', mmol: '', glucoseKeys: '',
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

/** У 12 пока два продолжения: записать 1,2 или дописать, например, 123 → 12,3. */
export function canExtendGlucose(s: OrbitInput): boolean {
  return /^(?:[1-4]\d|50)$/.test(s.glucoseKeys)
}

function glucoseInput(s: OrbitInput, key: string): OrbitInput {
  // Черновик из текстового поля остаётся буквальным, даже если его ещё
  // предстоит исправить. Удаление должно сокращать и слишком длинную строку.
  if (!s.glucoseKeys && s.mmol && (!s.replace || key === 'back')) {
    const mmol = key === 'back' ? s.mmol.slice(0, -1) : s.mmol + key
    if (key !== 'back' && !decimal.test(mmol)) return { ...s, reject: 'mmol' }
    return { ...s, mmol, replace: false, reject: null }
  }
  // Вручную набранная запятая тоже является клавишей. При её удалении
  // восстанавливаем предыдущее показание, не теряя ни одной цифры.
  const previous = s.glucoseKeys
  const keys = key === 'back' ? previous.slice(0, -1) : (s.replace ? '' : previous) + key
  if (!keys) return emptyOrbitInput('gl')
  const mmol = /^\d{2,3}$/.test(keys) ? keys.slice(0, -1) + ',' + keys.slice(-1) : keys
  if (!decimal.test(mmol)) return { ...s, reject: 'mmol' }
  return { ...s, glucoseKeys: keys, mmol, replace: false, reject: null }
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
  return !s.single && s.kind === 'bp' && s.focus === 'dia' && !s.replace && !s.reject && !s.fork &&
    !s.bpm && s.dia.length === 2 && inRange('dia', s.dia) && canFinishLower(s, Number(s.dia) * 10)
}

/** Переход только при однозначной границе и только в пустое поле.
 * В частности, верхнее 40–99 не может быть началом числа 100–300. */
export function orbitTarget(s: OrbitInput): OrbitField {
  if (s.kind === 'gl') return 'mmol'
  if (s.single || s.replace || s.reject || s.fork) return s.focus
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
  if (s.kind === 'gl') return glucoseInput(s, 'back')
  // На границе удаляем ровно одну цифру из предыдущего поля.
  if (s.single && !s[s.focus]) return s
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
  // Знак, дробная черта или экспонента не должны исчезать посреди числа.
  if (s.kind === 'gl' && /^[+\-−/eEеЕ]$/.test(key)) return { ...s, reject: 'mmol', replace: false }
  if (key === 'next') {
    const k = s.focus
    if (s.reject || k === 'mmol' || k === 'bpm') return s
    if (!inRange(k, s[k]) || (k === 'dia' && Number(s.dia) >= Number(s.sys))) {
      return { ...s, reject: k }
    }
    return orbitFocus(s, k === 'sys' ? 'dia' : 'bpm')
  }
  if (!/^[0-9.,]$/.test(key)) return s
  if (s.kind === 'gl') return glucoseInput(s, key === '.' ? ',' : key)
  let field = orbitTarget(s)
  if (field === 'dia' && orbitAmbiguous(s) && /^[0-9]$/.test(key)) {
    if (!canFinishLower(s, Number(s.dia + key))) field = 'bpm'
    // Ноль не может начинать пульс, в 220/200 он однозначно относится к нижнему.
    else if (key !== '0') return { ...s, fork: key }
  }
  const raw = (s.replace ? '' : s[field]) + key
  if (!digits.test(raw)) return { ...s, reject: field }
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
    if (!s.mmol) return pending('56 → 5,6   ·   123 → 12,3')
    if (s.glucoseKeys.length === 1) return pending('Добавьте ещё одну цифру')
    if (/[.,]$/.test(s.mmol)) return pending('Добавьте цифру после запятой')
    if (!validGlucose(s.mmol)) return pending('Сахар · введите 0,6–50,0', true)
    if (canExtendGlucose(s)) return complete('Для ' + s.glucoseKeys + ',0 нажмите 0')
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


/** Сохраняем точность импорта. Целое 12 из базы — 12,0, а не нажатия «12». */
export function orbitOriginal(row: Measurement): OrbitInput {
  if (row.kind === 'bp') return {
    ...emptyOrbitInput('bp'), sys: String(row.sys), dia: String(row.dia), bpm: String(row.bpm ?? ''),
    focus: row.bpm == null ? 'dia' : 'bpm',
  }
  const mmol = String(row.mmol).replace('.', ',') + (Number.isInteger(row.mmol) ? ',0' : '')
  return { ...emptyOrbitInput('gl'), mmol, glucoseKeys: validGlucose(mmol) ? mmol.replace(',', '') : '' }
}

export function orbitCorrectionKey(s: OrbitInput, original: OrbitInput, key: string): OrbitInput {
  if (key === 'noPulse') {
    if (!canOmitPulse(s, original)) return s
    return { ...s, bpm: '', omitPulse: true, focus: 'bpm', single: true, reject: null, replace: false }
  }
  // Набор с ходу заменяет всю строку. Тап по числу включает точечную правку.
  if (s === original && /^[0-9.,]$/.test(key)) return orbitKey(emptyOrbitInput(s.kind), key)
  const next = orbitKey(s, key)
  return next.omitPulse && next.bpm ? { ...next, omitPulse: false } : next
}

export function canOmitPulse(s: OrbitInput, original: OrbitInput): boolean {
  if (s.kind !== 'bp' || s.fork || s.reject && s.reject !== 'bpm' || s.replace && s.focus !== 'bpm') return false
  return !!s.bpm || s.reject === 'bpm' || !!(original.bpm && !s.omitPulse && s.sys && s.dia)
}

export function orbitCorrectionStatus(s: OrbitInput, original: OrbitInput): ReturnType<typeof orbitStatus> {
  const status = orbitStatus(s)
  if (s.reject || s.replace || s.fork) return status
  if (s === original) return complete('Введите заново или нажмите на число')
  // Старые данные с прибора можно снабдить заметкой без округления или
  // подгонки неизменённых полей под ограничения ручного ввода.
  if (s.kind === 'gl') {
    if (s.glucoseKeys.length === 1) return status
    return s.mmol === original.mmol ? complete('Сверьте с прибором') : status
  }
  if (s.sys !== original.sys || s.dia !== original.dia) {
    if (Number(s.dia) >= Number(s.sys)) return status
    for (const k of ['sys', 'dia'] as const) {
      if (s[k] !== original[k] && !inRange(k, s[k])) return status
    }
  }
  if (s.bpm && s.bpm !== original.bpm && !inRange('bpm', s.bpm)) return status
  if (!s.bpm && original.bpm) return s.omitPulse
    ? complete('Сохранится без пульса')
    : pending('Введите пульс или нажмите «Без пульса»')
  return status.valid ? status : complete('Сверьте с прибором')
}
