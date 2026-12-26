import { useEffect, useState } from 'react'
import type { InterfaceStyle } from '../types'
import { CONCEPT_STYLES, appearanceTitle } from '../logic/appearance'

function OrbitPreview({ pill }: { pill: boolean }) {
  // Keep the preview independent of the diary, including the selected profile.
  return <svg className="appearance-orbit" viewBox="0 0 96 96" focusable="false">
    <circle cx="48" cy="48" r="39" fill="var(--preview-selected)" stroke="var(--preview-secondary)" />
    <path d="M48 87 A39 39 0 0 1 14.2 28.5" stroke="var(--preview-primary)" strokeWidth="4" fill="none" />
    <g fill="var(--preview-text)" textAnchor="middle" fontWeight="600" fontSize="10">
      <text x="48" y="23">12</text>
      <text x="48" y="78">00</text>
      <text x="48" y="54" fontSize="18">08:00</text>
    </g>
    <g fill="var(--preview-primary)" stroke="var(--preview-canvas)" strokeWidth="2">
      <circle cx="14.2" cy="28.5" r="11"/>
      <circle cx="67.5" cy="14.2" r="6"/>
      <circle cx="81.8" cy="67.5" r="6"/>
    </g>
    {pill ? <g transform="translate(14.2 28.5) rotate(-45)" fill="none" stroke="var(--preview-onPrimary)" strokeWidth="1.6">
      <rect x="-6" y="-3" width="12" height="6" rx="3"/>
      <path d="M0 -3V3"/>
    </g> : <path d="M9 29l4 4 7-9" fill="none" stroke="var(--preview-onPrimary)" strokeWidth="2" />}
  </svg>
}

export function AppearanceChooser({ value, onApply, onboarding }: {
  value: InterfaceStyle
  onApply: (style: InterfaceStyle) => void
  onboarding?: 'Лекарства' | 'Давление' | 'Сахар'
}) {
  // При знакомстве черновик общий для обоих шагов. В настройках можно
  // примерить несколько оформлений и вернуться к сохранённому.
  const [draft, setPreview] = useState(value)
  useEffect(() => setPreview(value), [value])
  const preview = onboarding ? value : draft
  const pill = !onboarding || onboarding === 'Лекарства'
  return <section className="appearance-chooser" data-setup={onboarding} aria-labelledby="appearance-title">
    <h3 id="appearance-title">Оформление</h3>
    <div className="appearance-choices" role="group" aria-label="Оформление приложения">
      {CONCEPT_STYLES.map(item => <button key={item.key} type="button" className="appearance-choice"
        aria-pressed={preview === item.key} onClick={() => onboarding ? onApply(item.key) : setPreview(item.key)}>
        <span className="appearance-preview" data-style={item.key} aria-hidden="true">
          <span className="appearance-preview__title">Сегодня</span>
          {item.key === 'orbit' ? <OrbitPreview pill={pill} /> :
            <span className="appearance-preview__row"><b>08:00</b><span>{onboarding ?? 'Препарат А'}</span></span>}
          <span className="appearance-preview__action">{pill ? 'Отметить приём' : 'Записать'}</span>
          <span className="appearance-preview__line" />
        </span>
        <strong>{item.title}</strong><span className="appearance-choice__hint">{item.hint}</span>
        {preview === item.key && <span className="appearance-choice__selected">
          {onboarding ? 'Выбрано' : preview === value ? 'Текущее оформление' : 'Выбрано для просмотра'}
        </span>}
      </button>)}
    </div>
    {!onboarding && <>
      <p className="muted">Все функции доступны в каждом оформлении. Размер текста и отступы выбираются отдельно.</p>
      <div className="row">
        <button type="button" className="btn btn--primary" disabled={preview === value} onClick={() => onApply(preview)}>
          Применить оформление
        </button>
        {preview !== value && <button type="button" className="btn" onClick={() => setPreview(value)}>Отменить просмотр</button>}
      </div>
      <p className="muted" role="status">Текущее оформление: {appearanceTitle(value)}</p>
    </>}
  </section>
}
