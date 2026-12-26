import { GLUCOSE_CONTEXT_ORDER, type GlucoseContext } from '../types'

/**
 * Классификация уровня артериального давления.
 *
 * Шкала категорий — офисная (ESC/ESH, те же градации в российских клинических
 * рекомендациях по артериальной гипертензии). Для домашних измерений порог
 * гипертензии ниже — 135/85, поэтому «норма дома» считается отдельно.
 *
 * Это справочная разметка, а не диагноз.
 */

export type Level = 'invalid' | 'low' | 'optimal' | 'normal' | 'high-normal' | 'ht1' | 'ht2' | 'ht3'

export interface Category {
  level: Level
  label: string
  /** Ключ CSS-переменной с цветом категории. */
  color: string
}

const CATEGORIES: Record<Level, Category> = {
  invalid: { level: 'invalid', label: 'Проверьте значения', color: 'var(--text-secondary)' },
  low: { level: 'low', label: 'Пониженное', color: 'var(--c-low)' },
  optimal: { level: 'optimal', label: 'Оптимальное', color: 'var(--c-optimal)' },
  normal: { level: 'normal', label: 'Нормальное', color: 'var(--c-normal)' },
  'high-normal': { level: 'high-normal', label: 'Высокое нормальное', color: 'var(--c-high-normal)' },
  ht1: { level: 'ht1', label: 'АГ 1 степени', color: 'var(--c-ht1)' },
  ht2: { level: 'ht2', label: 'АГ 2 степени', color: 'var(--c-ht2)' },
  ht3: { level: 'ht3', label: 'АГ 3 степени', color: 'var(--c-ht3)' },
}

export const ALL_CATEGORIES: Category[] = [
  CATEGORIES.low,
  CATEGORIES.optimal,
  CATEGORIES.normal,
  CATEGORIES['high-normal'],
  CATEGORIES.ht1,
  CATEGORIES.ht2,
  CATEGORIES.ht3,
]

/** Старые и импортированные записи могут не пройти проверку новой формы. */
function ordered(sys: number, dia: number) {
  return Number.isFinite(sys) && Number.isFinite(dia) && sys > dia && dia > 0
}

/** Категория определяется по более высокой группе. Низкое нижнее давление
 * не должно маскировать высокое верхнее. */
export function classify(sys: number, dia: number): Category {
  if (!ordered(sys, dia)) return CATEGORIES.invalid
  if (sys >= 180 || dia >= 110) return CATEGORIES.ht3
  if (sys >= 160 || dia >= 100) return CATEGORIES.ht2
  if (sys >= 140 || dia >= 90) return CATEGORIES.ht1
  if (sys < 90 || dia < 60) return CATEGORIES.low
  if (sys >= 130 || dia >= 85) return CATEGORIES['high-normal']
  if (sys >= 120 || dia >= 80) return CATEGORIES.normal
  return CATEGORIES.optimal
}

/** Домашний порог гипертензии — 135/85 (или индивидуальная цель врача). */
export function isWithinTarget(sys: number, dia: number, targetSys = 135, targetDia = 85): boolean {
  return ordered(sys, dia) && sys < targetSys && dia < targetDia
}

export type AlertKind = 'crisis' | 'severe' | 'hypotension'

export interface Alert {
  kind: AlertKind
  text: string
}

/** Значения, при которых стоит не откладывать обращение к врачу. */
export function alertFor(sys: number, dia: number): Alert | null {
  const { level } = classify(sys, dia)
  if (level === 'invalid') return null
  const lower = dia < 60 ? ' Нижнее давление понижено.' : ''
  if (sys >= 180 || dia >= 120) {
    return { kind: 'crisis', text: `Очень высокое давление.${lower} При плохом самочувствии вызывайте скорую помощь.` }
  }
  if (sys >= 160 || dia >= 100) {
    return { kind: 'severe', text: `Выраженно повышенное давление — обсудите с врачом.${lower}` }
  }
  if (sys < 90 || dia < 60) {
    const text = level === 'ht1' ? 'Нижнее давление понижено.' : 'Пониженное давление.'
    return { kind: 'hypotension', text: text + ' При слабости и головокружении обратитесь к врачу.' }
  }
  return null
}

// ── Глюкоза ────────────────────────────────────────────────────────────────

/**
 * Оценка уровня сахара.
 *
 * Отличие от давления принципиальное: норма зависит от того, когда сделан замер
 * (натощак или через два часа после еды), а низкий сахар — это жёсткий порог, а не
 * нижний край плавной шкалы. Поэтому отдельная функция, а не расширение classify().
 */
export type GlucoseLevel = 'unknown' | 'low' | 'normal' | 'elevated' | 'high'

export interface GlucoseCategory {
  level: GlucoseLevel
  label: string
  color: string
}

const GLUCOSE_CATEGORIES: Record<GlucoseLevel, GlucoseCategory> = {
  unknown: { level: 'unknown', label: 'Без оценки', color: 'var(--text-secondary)' },
  low: { level: 'low', label: 'Низкий', color: 'var(--c-low)' },
  normal: { level: 'normal', label: 'В норме', color: 'var(--c-optimal)' },
  elevated: { level: 'elevated', label: 'Повышенный', color: 'var(--c-high-normal)' },
  high: { level: 'high', label: 'Высокий', color: 'var(--c-ht2)' },
}

export interface GlucoseTargets {
  /** Верхняя граница нормы натощак, до еды, перед сном и ночью, ммоль/л. */
  fastingMax: number
  /** Верхняя граница нормы через 2 часа после еды, ммоль/л. */
  postMealMax: number
  /** Порог низкого сахара, ммоль/л. */
  low: number
}

/** Верхняя граница нормы для конкретного момента замера. */
export function glucoseCeiling(context: GlucoseContext, targets: GlucoseTargets): number | null {
  if (!GLUCOSE_CONTEXT_ORDER.includes(context)) return null
  return context === 'after-meal' ? targets.postMealMax : targets.fastingMax
}

/** Сигнал не зависит от момента замера. Расширенная личная цель не должна
 * скрывать сигнал или одновременно давать зелёную метку в списке. */
function glucoseSignal(mmol: number, targets: GlucoseTargets) {
  if (mmol < 3.0) return 'very-low'
  if (mmol >= 16.7) return 'very-high'
  if (mmol >= 13.9) return 'high'
  if (mmol < targets.low) return 'low'
  return null
}

export function classifyGlucose(mmol: number, context: GlucoseContext, targets: GlucoseTargets): GlucoseCategory {
  const signal = glucoseSignal(mmol, targets)
  if (signal === 'low' || signal === 'very-low') return GLUCOSE_CATEGORIES.low
  if (signal) return GLUCOSE_CATEGORIES.high
  const ceiling = glucoseCeiling(context, targets)
  if (ceiling === null) return GLUCOSE_CATEGORIES.unknown
  if (mmol < ceiling) return GLUCOSE_CATEGORIES.normal
  // «Повышенный» — умеренный выход за цель; дальше идёт уже «высокий».
  if (mmol < ceiling + 3) return GLUCOSE_CATEGORIES.elevated
  return GLUCOSE_CATEGORIES.high
}

/**
 * Значения, при которых стоит действовать, а не просто отметить в дневнике.
 * Формулировки намеренно осторожны: приложение не ставит диагноз и не назначает лечение.
 */
export function glucoseAlertFor(mmol: number, targets: GlucoseTargets): Alert | null {
  const signal = glucoseSignal(mmol, targets)
  if (signal === 'very-low') {
    return {
      kind: 'crisis',
      text: 'Очень низкий сахар. Примите быстрые углеводы и перемерьте. При спутанности сознания или потере сознания — вызывайте скорую.',
    }
  }
  if (signal === 'low') {
    return { kind: 'hypotension', text: 'Низкий сахар. Примите быстрые углеводы и перемерьте через 15 минут.' }
  }
  if (signal === 'very-high') {
    return { kind: 'crisis', text: 'Очень высокий сахар. Свяжитесь с врачом; при тошноте, рвоте или одышке — со скорой.' }
  }
  if (signal === 'high') {
    return { kind: 'severe', text: 'Высокий сахар — обсудите с врачом.' }
  }
  return null
}

/** Часть суток — для разбора утренних и вечерних средних. */
export type DayPart = 'night' | 'morning' | 'day' | 'evening'

export const DAY_PART_LABELS: Record<DayPart, string> = {
  night: 'Ночь (00–04)',
  morning: 'Утро (04–12)',
  day: 'День (12–18)',
  evening: 'Вечер (18–24)',
}

export function dayPart(date: Date): DayPart {
  const hour = date.getHours()
  if (hour < 4) return 'night'
  if (hour < 12) return 'morning'
  if (hour < 18) return 'day'
  return 'evening'
}
