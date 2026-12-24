import type { Medicine } from '../types'
import { startOfDay } from './days'

export type StockLot = NonNullable<Medicine['stockLots']>[number]
const rounded = (n: number) => Math.round(n * 1e6) / 1e6

// Старая запись с одним сроком уже содержит все данные для одной партии.
// Отдельный массив нужен только для запаса с разными сроками.
export function lotsOf(box: Medicine): StockLot[] {
  return normalizeLots(box.stockLots ?? [{ quantity: box.left ?? 0, expires: box.expires ?? null }])
}

function normalizeLots(lots: readonly StockLot[]): StockLot[] {
  const grouped = new Map<number | null, number>()
  for (const { quantity, expires } of lots) {
    if (quantity > 0) grouped.set(expires, (grouped.get(expires) ?? 0) + quantity)
  }
  return Array.from(grouped, ([expires, quantity]) => ({ quantity: rounded(quantity), expires }))
    .filter(lot => lot.quantity > 0)
    .sort((a, b) => (a.expires ?? Infinity) - (b.expires ?? Infinity))
}

export function lotTotal(lots: readonly StockLot[], at?: number): number {
  const day = at === undefined ? -Infinity : startOfDay(at)
  return rounded(lots.reduce((sum, lot) => lot.expires === null || lot.expires >= day ? sum + lot.quantity : sum, 0))
}

/** Уменьшает только рабочую копию, начиная с ближайшего годного срока. Возвращает нехватку. */
export function consumeLots(lots: StockLot[], amount: number, at: number): number {
  const day = startOfDay(at)
  for (const lot of lots) {
    if (amount <= 0) break
    if (lot.expires !== null && lot.expires < day) continue
    const used = Math.min(amount, lot.quantity)
    lot.quantity -= used
    amount -= used
  }
  return amount
}

export function nextExpiry(lots: readonly StockLot[], at: number): number | null {
  const day = startOfDay(at)
  const available = lots.find(lot => lot.quantity > 0 && (lot.expires === null || lot.expires >= day))
  return available ? available.expires : lots.find(lot => lot.quantity > 0)?.expires ?? null
}

export function snapshotLots(input: readonly StockLot[], now: number): Pick<Medicine, 'left' | 'expires' | 'stockLots'> {
  const lots = normalizeLots(input)
  return { left: lotTotal(lots), expires: nextExpiry(lots, now), stockLots: lots.length > 1 ? lots : undefined }
}

export function readLots(input: unknown, left: number | null): StockLot[] | undefined {
  if (input === undefined) return undefined
  if (left === null || !Array.isArray(input) || !input.length || input.some(lot =>
    !lot || !Number.isFinite(lot.quantity) || lot.quantity <= 0 ||
    (lot.expires !== null && (!Number.isFinite(lot.expires) || !Number.isFinite(new Date(lot.expires).getTime()))))) {
    throw new Error('В копии неверно указаны партии препарата. Проверьте остатки и сроки годности.')
  }
  const lots = normalizeLots(input)
  if (!lots.length || Math.abs(lotTotal(lots) - left) > 1e-6) {
    throw new Error('Сумма по партиям в копии не совпадает с остатком препарата.')
  }
  return lots
}
