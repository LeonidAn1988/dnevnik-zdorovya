import { NumberField } from './NumberField'

/** У остатка нет лимита на размер одной упаковки. В аптечке могут
 * храниться несколько упаковок и дробные значения после списания. */
export function remainingError(value: string, required = false) {
  if (!value.trim()) return required ? 'Укажите остаток числом от 0. Пустое поле не означает ноль.' : undefined
  const parsed = Number(value.replace(',', '.'))
  if (!Number.isFinite(parsed) || parsed < 0) return 'Остаток должен быть числом не меньше нуля.'
}

export function RemainingField({ label, value, onChange, unit, inputRef, error, autoFocus }: {
  label: string
  value: string
  onChange: React.Dispatch<React.SetStateAction<string>>
  unit?: string
  inputRef: React.Ref<HTMLInputElement>
  error?: string
  autoFocus?: boolean
}) {
  return (
    <div className="medicine-remaining">
      <NumberField
        label={label}
        value={value}
        onChange={onChange}
        unit={unit}
        inputRef={inputRef}
        autoFocus={autoFocus}
        error={error}
        min={0}
        max={Number.POSITIVE_INFINITY}
        step={0.1}
        decimals={2}
        start={30}
        placeholder="30"
        size="compact"
      />
    </div>
  )
}
