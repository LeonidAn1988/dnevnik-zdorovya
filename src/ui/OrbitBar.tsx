import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { DESTINATION_GROUPS, groupOf } from '../logic/destinations'
import { ROUTE_LABELS } from './ConceptNavigation'
import { Mark, type Symbol } from '../orbit/Mark'
import { Landscape } from '../orbit/Landscape'
import { daySky } from '../orbit/DayRing'
import type { ThemeChoice } from '../types'
import { SUBSCREEN_TITLE, type Subscreen } from '../logic/settings'
import { registerBackLayer } from './backLayers'

function useMatch(query: string) {
  const [yes, setYes] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const update = () => setYes(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return yes
}

const title: Record<string, string> = {
  ...ROUTE_LABELS,
  sync: 'Приборы',
  ...SUBSCREEN_TITLE,
  person: 'Профиль',
  form: 'Препарат',
  regimen: 'Курс приёма',
}
const icons: Record<string, Symbol> = {
  overview: 'sun',
  intake: 'calendar',
  bp: 'pulse',
  glucose: 'drop',
  labs: 'tube',
  cabinet: 'case',
  report: 'page',
  memo: 'list',
  settings: 'controls',
  sync: 'signal',
  guide: 'help',
  notifications: 'bell',
  display: 'type',
  people: 'people',
  targets: 'pulse',
  reminders: 'clock',
  online: 'signal',
  family: 'exchange',
  backup: 'history',
  about: 'help',
  pharmacies: 'case',
  today: 'sun',
  diary: 'list',
  reports: 'page',
  more: 'more',
}
const extra: Subscreen[] = [
  'online',
  'people',
  'display',
  'reminders',
  'targets',
  'backup',
  'family',
  'pharmacies',
  'about',
]
const hints: Record<string, string> = {
  overview: 'План, ближайшее дело, отметка и отмена',
  intake: 'Календарь, приёмы и таймеры еды',
  bp: 'Замер, история, график и средние',
  glucose: 'Замер, таймер, история датчика',
  labs: 'Результаты, снимки и повторная сдача',
  cabinet: 'Препараты, остатки и личные курсы',
  report: 'Период, состав отчёта и печать',
  memo: 'Схема приёма и список лекарств',
  sync: 'Тонометр и глюкометр',
  notifications: 'События и прочитанные сообщения',
  guide: 'Обучение на экранах дневника',
  settings: 'Дневники, профили, обмен и копии',
}
type Props = {
  route: string
  routes: string[]
  path: string
  person: ReactNode
  choice: ThemeChoice
  unread: number
  onRoute: (route: string) => void
  onSection: (key: Subscreen) => void
  onTheme: (value: Exclude<ThemeChoice, 'auto'>) => void
}
export function OrbitBar({ route, routes, path, person, choice, unread, onRoute, onSection, onTheme }: Props) {
  const desktop = useMatch('(min-width: 940px)')
  const dark = useMatch('(prefers-color-scheme: dark)')
  const theme = choice === 'auto' ? (dark ? 'dark' : 'light') : choice
  const [menu, setMenu] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const header = useRef<HTMLElement>(null)
  const nav = useRef<HTMLElement>(null)
  const previous = useRef(path)
  const group = groupOf(route)
  const groups = DESTINATION_GROUPS.map((g) => ({
    ...g,
    routes: g.routes.filter((k) => routes.includes(k)),
  })).filter((g) => g.routes.length)
  const local = groups.find((g) => g.key === group)?.routes ?? []
  const next = theme === 'dark' ? 'light' : 'dark'
  const jump = (key: string) => {
    ref.current?.close()
    setMenu(false)

    // An explicit choice of destination is different from Back or an in-place edit.
    window.scrollTo({ top: 0, behavior: 'instant' })
    if (extra.includes(key as Subscreen)) onSection(key as Subscreen)
    else onRoute(key)
  }
  useLayoutEffect(() => {
    const h = header.current,
      n = nav.current
    if (!n || !h) return
    const app = h.closest<HTMLElement>('.app')!
    const resize = () => {
      app.style.setProperty('--bottom-tabs-height', desktop ? '0px' : n.offsetHeight + 'px')
      app.style.setProperty('--concept-header-height', h.offsetHeight + 'px')
    }
    const observer = new ResizeObserver(resize)
    observer.observe(h)
    observer.observe(n)
    resize()
    return () => {
      observer.disconnect()
      app.style.removeProperty('--bottom-tabs-height')
      app.style.removeProperty('--concept-header-height')
    }
  }, [desktop])
  useLayoutEffect(() => {
    if (previous.current === path) return
    const back = previous.current.startsWith(path + '/')
    if (!back && !path.includes('/')) window.scrollTo({ top: 0, behavior: 'instant' })
    previous.current = path
    const body = document.querySelector<HTMLElement>('.orbit-body')
    if (!body || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const transition = body.animate(
      [
        { opacity: 0.42, translate: (back ? '-12px' : '12px') + ' 0' },
        { opacity: 1, translate: '0 0' },
      ],
      { duration: 245, easing: 'cubic-bezier(.15,.72,.24,1)' }
    )
    return () => transition.cancel()
  }, [path])
  useEffect(() => {
    if (!menu) return
    const dialog = ref.current!
    dialog.showModal()
    const unregister = registerBackLayer(() => dialog.close())
    return () => {
      unregister()
      dialog.close()
    }
  }, [menu])
  const drawNav = (
    <nav className="orb-nav no-print" ref={nav} data-tour="concept-navigation" aria-label="Основные разделы">
      {groups.map((g) => (
        <button
          key={g.key}
          type="button"
          aria-current={g.key === group ? 'page' : undefined}
          aria-haspopup={g.key === 'more' ? 'dialog' : undefined}
          data-group={g.key}
          data-tour={g.key === 'more' ? 'concept-more' : 'tab-' + g.routes[0]}
          onClick={() => (g.key === 'more' ? setMenu(true) : jump(g.routes[0]))}
        >
          <Mark name={icons[g.key]} size={23} />
          <span>
            {g.key === 'today' && !routes.includes('overview')
              ? 'Приём'
              : g.key === 'diary' && g.routes.length === 1
              ? 'Анализы'
              : g.title}
          </span>
        </button>
      ))}
    </nav>
  )
  const measurement = route === 'bp' || route === 'glucose'
  const last = path.split('/').at(-1)!
  const sky = daySky(new Date().getHours() + new Date().getMinutes() / 60)
  const compact = group === 'more' ? ['settings', 'sync', 'guide'] : local
  return (
    <>
      <header className="orb-bar no-print" ref={header}>
        {desktop && (
          <button className="orb-brand" aria-label="Орбита" onClick={() => jump(routes[0])}>
            <svg viewBox="0 0 42 42" width="38" height="38" fill="none" aria-hidden="true">
              <circle cx="21" cy="21" r="13" stroke="currentColor" strokeWidth="2" />
              <ellipse
                cx="21"
                cy="21"
                rx="21"
                ry="7"
                stroke="currentColor"
                strokeWidth="2"
                transform="rotate(-32 21 21)"
              />
              <circle cx="36" cy="11" r="4" fill="currentColor" />
            </svg>
            Орбита
          </button>
        )}
        {desktop && drawNav}
        <div className="orb-person">{person}</div>
        <button className="orb-plain" onClick={() => jump('settings')} aria-label="Настройки">
          <Mark name="controls" />
        </button>
        <button
          className="orb-plain"
          aria-label={next === 'dark' ? 'Тёмная тема' : 'Светлая тема'}
          data-theme-toggle
          onClick={() => onTheme(next)}
        >
          <Mark name={theme === 'light' ? 'moon' : 'sun'} />
        </button>
        <button
          className="orb-plain orb-bell"
          aria-label={'Уведомления' + (unread ? ', непрочитанных ' + unread : '')}
          onClick={() => jump('notifications')}
        >
          <Mark name="bell" />
          {unread > 0 && <i />}
        </button>
      </header>
      {!desktop && (
        <div className="no-print" data-tour="tabs">
          {drawNav}
        </div>
      )}
      {route !== 'overview' && (
        <div className={measurement ? "orb-scenery orb-scenery--entry no-print" : "orb-scenery no-print"} data-tour="tools">
          {!measurement && <div className="orb-range" style={sky.style}>
            <Landscape sky={sky} panorama />
          </div>}
          <h1>{title[last] ?? title[route]}</h1>
          {compact.length > 1 && route !== 'notifications' && (
            <nav aria-label="В разделе" className="orb-sections">
              {compact.map((k) => (
                <button
                  type="button"
                  key={k}
                  data-route={k}
                  aria-current={route === k ? 'page' : undefined}
                  data-tour={k === 'guide' ? 'tool-guide' : 'tab-' + k}
                  onClick={() => jump(k)}
                >
                  {title[k]}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}
      <dialog
        ref={ref}
        className="orb-dialog orb-map"
        aria-labelledby="map-title"
        onClose={() => setMenu(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget && e.clientY < e.currentTarget.getBoundingClientRect().top)
            ref.current?.close()
        }}
      >
        <div className="orb-dtop">
          <h2 id="map-title">Все разделы</h2>
          <button className="orb-plain" aria-label="Закрыть" onClick={() => ref.current?.close()}>
            <Mark name="close" />
          </button>
        </div>
        <div className="orb-menu">
          {['settings', 'sync', 'guide', 'notifications', ...routes.filter((k) => groupOf(k) !== 'more')].map(
            (k) => (
              <button
                key={k}
                data-route={k}
                onClick={() => jump(k)}
                aria-current={route === k ? 'page' : undefined}
              >
                <Mark name={icons[k]} />
                <span>
                  {title[k]}
                  <small>{hints[k]}</small>
                </span>
                <Mark name="right" size={17} />
              </button>
            )
          )}
        </div>
        <h3>Быстрый доступ</h3>
        <div className="orb-menu orb-quick">
          {extra.map((k) => (
            <button key={k} data-section={k} onClick={() => jump(k)}>
              <Mark name={icons[k]} />
              {title[k]}
            </button>
          ))}
        </div>
      </dialog>
    </>
  )
}
