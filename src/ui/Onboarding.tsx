/**
 * Знакомство при первом запуске.
 *
 * Два вопроса про предпочтения. С первого шага можно сразу открыть дневник.
 * Выбираем нужные функции и читаемое оформление без возрастной анкеты:
 * потребности зрения и привычки работы с телефоном различаются в любом возрасте.
 *
 * Первый вопрос убирает лишнее: человеку, которому нужны только лекарства, не
 * нужны три экрана про давление. Второй — про размер текста, потому что найти
 * его потом в настройках догадается не всякий, а увидев образец, человек решает
 * за секунду.
 *
 * Показывается один раз и только на пустом дневнике: тому, кто обновился с
 * записями, знакомиться уже не с чем.
 */

import { useEffect, useLayoutEffect, useState } from 'react'
import { PURPOSE } from '../logic/disclaimer'
import type { Settings as SettingsData, TextScale, Density, InterfaceStyle } from '../types'
import { DisplayPresets } from './DisplayPresets'
import { AppearanceChooser } from './AppearanceChooser'
import { appearanceTitle, isConceptStyle } from '../logic/appearance'
import { applyDisplay } from './theme'
import { platform } from '../platform/ports'

const ЧТО_ВЕСТИ = [
  { key: 'bp', title: 'Давление', hint: 'записи с тонометра и вручную, графики, отчёт врачу' },
  { key: 'meds', title: 'Лекарства', hint: 'расписание приёма, напоминания, запас и сроки годности' },
  { key: 'glucose', title: 'Сахар крови', hint: 'если ведёте дневник при диабете' },
] as const

type Что = (typeof ЧТО_ВЕСТИ)[number]['key']

const РАЗМЕРЫ: { key: TextScale; title: string }[] = [
  { key: 'small', title: 'Мельче' },
  { key: 'normal', title: 'Обычный' },
  { key: 'large', title: 'Крупный' },
  { key: 'xlarge', title: 'Очень крупный' },
]

export function Onboarding({
  settings,
  onApply,
  шаг,
  onШаг,
}: {
  settings: SettingsData
  /** Сохранить выбор и уйти в приложение. */
  onApply: (patch: Partial<SettingsData>) => void
  /**
   * Какой шаг показывать. Снаружи, а не своим состоянием: аппаратная «Назад»
   * на втором шаге должна возвращать на первый, а знает о ней только то место,
   * где живёт вся глубина приложения.
   */
  шаг: 1 | 2
  onШаг: (next: 1 | 2) => void
}) {
  const [выбрано, setВыбрано] = useState<Set<Что>>(new Set(['bp', 'meds']))
  // A new diary starts with readable, spacious controls. Existing users do
  // not see onboarding and keep their own presentation preferences.
  const привычныйПоУмолчанию = settings.interfaceStyle === 'classic' && settings.textScale === 'normal' && settings.density === 'normal'
  const [размер, setРазмер] = useState<TextScale>(привычныйПоУмолчанию ? 'large' : settings.textScale)
  const [плотность, setПлотность] = useState<Density>(привычныйПоУмолчанию ? 'roomy' : settings.density)
  const [стиль, setСтиль] = useState<InterfaceStyle>(settings.interfaceStyle)
  useEffect(() => applyDisplay(размер, плотность, стиль, { preview: true }), [размер, плотность, стиль])
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [шаг])

  function переключить(key: Что) {
    const next = new Set(выбрано)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setВыбрано(next)
  }

  const пусто = выбрано.size === 0
  function завершить() {
    const bp = пусто || выбрано.has('bp')
    const meds = пусто || выбрано.has('meds')
    const glucose = выбрано.has('glucose')
    // У «Орбиты» свой план на день даже без тонометра. Настройка
    // прежних дневников и выбор стартовой вкладки здесь не меняются.
    const overview = стиль === 'orbit' || bp
    window.scrollTo({ top: 0, behavior: 'instant' })
    onApply({
      onboarded: true,
      textScale: размер,
      density: плотность,
      interfaceStyle: стиль,
      sections: { overview, bp, glucose, intake: meds, cabinet: meds },
      trackGlucose: glucose,
      startTab: overview ? 'overview' : meds ? 'intake' : 'glucose',
    })
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar__title">
          <h1>Дневник здоровья</h1>
          <span className="topbar__sub">давление, сахар и лекарства</span>
        </div>
      </header>

      <div className="card">
        <div className="card__head">
          <h2>{шаг === 1 ? 'Что будете вести?' : 'Как вам удобнее?'}</h2>
          <span className="muted">шаг {шаг} из 2</span>
        </div>

        {шаг === 1 ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              Выберите нужные разделы. Позже их можно изменить в настройках.
            </p>
            <div className="stack" style={{ gap: 'var(--space-2)' }}>
              {ЧТО_ВЕСТИ.map((item) => (
                <label key={item.key} className="optrow__label">
                  <input type="checkbox" checked={выбрано.has(item.key)} onChange={() => переключить(item.key)} />
                  <span className="optrow__title">
                    {item.title}
                    <span className="fact__note">{item.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </>
        ) : (
          <>
            <AppearanceChooser value={стиль} onApply={setСтиль}
              onboarding={выбрано.has('meds') ? 'Лекарства' : выбрано.has('bp') ? 'Давление' : 'Сахар'} />
            <details open={!isConceptStyle(стиль)}><summary>Прежние режимы</summary>
            <DisplayPresets settings={{ textScale: размер, density: плотность, interfaceStyle: стиль }} onPatch={patch => {
              setРазмер(patch.textScale)
              setПлотность(patch.density)
              setСтиль(patch.interfaceStyle)
            }} /></details>
            <details style={{ marginTop: 'var(--space-3)' }}>
            <summary>Настроить размер текста</summary>
            <div className="segmented segmented--fill segmented--stack" role="group" aria-label="Размер текста">
              {РАЗМЕРЫ.map((item) => (
                <button
                  key={item.key}
                  aria-pressed={размер === item.key}
                  onClick={() => {
                    setРазмер(item.key)
                  }}
                >
                  {item.title}
                </button>
              ))}
            </div>
            <div className="sample">
              <div style={{ fontSize: 'var(--fs-3)', fontWeight: 600 }}>Сегодня, 08:00</div>
              <div style={{ fontSize: 'var(--fs-2)', marginTop: 'var(--space-2)' }}>
                {выбрано.has('meds') ? 'Утренний приём' : выбрано.has('bp') ? 'Записать давление' : 'Записать сахар'}
              </div>
              <div className="muted" style={{ marginTop: 'var(--space-1)' }}>Пример текста</div>
            </div>
            </details>
          </>
        )}

        {шаг === 1 && <p className="muted" role="status">
          {пусто ? 'Стандартный набор включает давление и лекарства.'
            : <>«Дальше» — выбрать оформление. «Начать» — открыть выбранные разделы в оформлении «{appearanceTitle(стиль)}».</>}
        </p>}
        <div className={шаг === 2 ? 'row setup-finish' : 'row'} style={{ marginTop: 'var(--space-5)' }}>
          {шаг === 1 ? (
            <>
              <button className="btn btn--primary" disabled={пусто} onClick={() => onШаг(2)}>Дальше</button>
              <button className="btn" onClick={завершить}>{пусто ? 'Оставить стандартный набор' : 'Начать'}</button>
            </>
          ) : (
            <>
              <button className="btn btn--primary" onClick={завершить}>
                {isConceptStyle(стиль) ? 'Готово · ' + appearanceTitle(стиль) : 'Готово'}
              </button>
              <button className="btn" onClick={() => onШаг(1)}>Назад</button>
            </>
          )}
        </div>

        {шаг === 1 && platform().kind === 'web' && (
          <div className="row" style={{ marginTop: 'var(--space-3)' }}>
            <a className="btn" href="./origin-migration.html">Перенести прежний дневник</a>
          </div>
        )}

        {/* Назначение — на первом же экране, одной строкой. Человек должен
            узнать, с чем имеет дело, до того как начнёт вносить давление, а не
            найти это в «О приложении» через полгода. */}
        <div className="muted" style={{ marginTop: 'var(--space-5)' }}>
          {PURPOSE}
        </div>
      </div>
    </div>
  )
}
