import { useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { Stack } from '../logic/nav'

type Shortcut = 'bp' | 'glucose' | 'scheduled'

/** Only the explicit Today shortcut has a return position. A tab change, a
 * profile switch or a reminder must not inherit another person's scroll. */
export function useMeasurementNavigation(
  stack: Stack, setStack: Dispatch<SetStateAction<Stack>>, tab: string, owner?: string,
) {
  const origin = useRef<{ shortcut: Shortcut; owner?: string; top: number } | null>(null)
  const root = stack[0]
  const quick = root?.kind === 'tab' && root.fromToday
  const previous = useRef<{ tab: string; owner?: string } | null>(null)

  // Stop native history from restoring the offset recorded after the
  // shortcut scrolled its form to zero. Other tabs keep their own policy.
  useLayoutEffect(() => {
    if (!quick || !('scrollRestoration' in history)) return
    const previousMode = history.scrollRestoration
    history.scrollRestoration = 'manual'
    return () => { history.scrollRestoration = previousMode }
  }, [quick])

  useLayoutEffect(() => {
    const prior = previous.current
    previous.current = { tab, owner }
    const saved = origin.current
    if (!quick || saved?.owner !== owner) origin.current = null
    if (prior?.tab === tab && prior.owner === owner) return
    if (tab === 'bp' || tab === 'glucose') {
      window.scrollTo({ top: 0, behavior: 'instant' })
      document.querySelector<HTMLElement>('[data-measure-entry] h2')?.focus({ preventScroll: true })
      return
    }
    if (!saved || tab !== 'overview' || saved.owner !== owner) return
    const action = document.querySelector<HTMLElement>('[data-entry-shortcut="' + saved.shortcut + '"]')
      ?? (saved.shortcut === 'scheduled' ? document.querySelector<HTMLElement>('.concept-measure-task') : null)
    if (!action) return
    window.scrollTo({ top: saved.top, behavior: 'instant' })
    action.focus({ preventScroll: true })
    const bounds = action.getBoundingClientRect()
    const header = document.querySelector('.topbar, .orb-bar')?.getBoundingClientRect().bottom ?? 0
    const nav = document.querySelector('nav.tabs, .app > div > nav.orb-nav')?.getBoundingClientRect()
    const bottom = nav && nav.top > 0 && nav.width > nav.height ? nav.top : innerHeight
    if (bounds.top < header || bounds.bottom > bottom) action.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [tab, owner, quick])

  return (shortcut: Shortcut) => {
    origin.current = { shortcut, owner, top: window.scrollY }
    setStack([{ kind: 'tab', tab: shortcut === 'glucose' ? 'glucose' : 'bp', fromToday: true }])
  }
}
