import { useState } from 'react'
import type { LinxColumns, LinxTable } from '../cgm/linx-export'

const labels = {
  time: 'Дата и время замера',
  glucose: 'Глюкоза',
  sensor: 'Номер датчика',
} as const

export function CgmLinxFields({ table, onReview }: {
  table: LinxTable
  onReview: (selection: LinxColumns) => void
}) {
  const [picked, setPicked] = useState(table.suggested)
  return <>
    <p>Строк с данными — {table.count.toLocaleString('ru-RU')}. Сверьте номера столбцов с файлом слева направо, начиная с первого.</p>
    <div className="cgm-report__filters">
      {(['time', 'glucose', 'sensor'] as const).map(field => {
        const options = table.columns.flatMap((column, i) => {
          if (column.field !== field) return []
          const unit = column.unit === 'mg/dL' ? 'мг/дл' : column.unit === 'mmol/L' ? 'ммоль/л' : ''
          return [{ value: i, label: `№ ${i + 1}${unit && ' · ' + unit}` }]
        })
        if (options.length === 1) return <div key={field} className="cgm-report__field">
          {labels[field]}<strong>{options[0].label}</strong>
        </div>
        return <label key={field} className="cgm-report__field">{labels[field]}
          <select className="input" value={picked[field]} onChange={event => {
            setPicked({ ...picked, [field]: Number(event.currentTarget.value) })
          }}>
            <option value="-1">Выберите столбец</option>
            {options.map(option => <option value={option.value} key={option.value}>{option.label}</option>)}
          </select>
        </label>
      })}
    </div>
    <div className="row">
      <button type="button" className="btn btn--primary" disabled={Object.values(picked).includes(-1)}
        onClick={() => onReview(picked)}>Сверить с архивом</button>
    </div>
  </>
}
