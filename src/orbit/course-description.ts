import { doseChangeOn, formatCount, perTimeOf, timesOf } from '../logic/medicines'
import { doseUnit } from '../logic/units'
import type { Dosing } from '../logic/regimen'

const meal = { before: 'до еды', after: 'после еды', during: 'во время еды', any: 'независимо от еды' }

export function quantity(course: Dosing, day: number) {
  const count = perTimeOf(course, day)
  return formatCount(count) + ' ' + doseUnit(course, count)
}
export function instructions(course: Dosing, day: number, hasQuantity = false) {
  const amount = quantity(course, day)
  const interval =
    course.mealMinutes && (course.meal === 'before' || course.meal === 'after')
      ? (course.meal === 'before' ? 'за ' : 'через ') + course.mealMinutes + ' мин '
      : ''
  const food = course.meal ? interval + meal[course.meal] : ''
  const change = doseChangeOn(course, day) ? 'Смена дозы. Сегодня в ' + timesOf(course, day).join(', ') : ''
  return [
    hasQuantity ? null : course.dose,
    [hasQuantity ? null : amount, food].filter(Boolean).join(', '),
    change,
    course.autoDeduct && 'Автосписание запаса',
  ]
    .filter(Boolean)
    .join(' · ')
}
