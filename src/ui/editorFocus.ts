import type { FocusEvent } from 'react'

/** После стандартной прокрутки браузера у редактора могут оставаться две
 * панели над полем. У диалога отдельная область прокрутки и своя панель. */
export function revealEditorField(target: HTMLElement) {
  if (!target.isConnected || target !== document.activeElement || target.closest('.form-actions--top')) return
  const form = target.closest('form')
  if (!form) return
  const dialog = form.closest('dialog')
  const viewport = window.visualViewport
  let top = viewport?.offsetTop ?? 0
  let bottom = top + (viewport?.height ?? window.innerHeight)
  if (dialog) {
    const bounds = dialog.getBoundingClientRect()
    top = Math.max(top, bounds.top)
    bottom = Math.min(bottom, bounds.bottom)
  } else {
    const header = document.querySelector('.topbar, .orb-bar')?.getBoundingClientRect()
    if (header) top = Math.max(top, header.bottom)
    const nav = document.querySelector('nav.tabs, .app > div > nav.orb-nav')
    if (nav && getComputedStyle(nav).position === 'fixed') {
      const tabs = nav.getBoundingClientRect()
      if (tabs.top > top && tabs.width > tabs.height) bottom = Math.min(bottom, tabs.top)
    }
  }
  const actions = form.querySelector(':scope > .form-actions--top')?.getBoundingClientRect()
  if (actions) top = Math.max(top, actions.bottom)
  const field = target.closest('.numfield, .field, label') ?? target
  const rect = field.getBoundingClientRect()
  const stage = target.matches('[data-stage-dose]') && field.previousElementSibling
  let start = stage ? stage.getBoundingClientRect().top : rect.top
  let end = rect.bottom
  // Если клавиатура заняла почти всё окно, приоритет у самого ввода.
  if (end - start > bottom - top - 16 && field !== target) {
    const input = target.getBoundingClientRect()
    start = input.top
    end = input.bottom
  }
  if (start >= top + 6 && end <= bottom - 6) return
  const offset = start - top - Math.max(8, (bottom - top - (end - start)) / 2)
  ;(dialog ?? window).scrollBy({ top: offset, behavior: 'instant' })
}

export function onEditorFocus(event: FocusEvent<HTMLElement>) {
  const target = event.target
  requestAnimationFrame(() => revealEditorField(target))
}
