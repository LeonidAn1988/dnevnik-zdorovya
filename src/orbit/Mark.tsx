import { Icon, type Glyph } from './icons'

const paths = {
  case: 'M8 7V5q0-2 2-2h4q2 0 2 2v2M5 7h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM9 14h6m-3-3v6',
  tube: 'M8 3h8M10 3v6L4 19q-1 2 2 2h12q3 0 2-2L14 9V3M8 13h8',
  controls: 'M3 6h4m4 0h10M3 18h10m4 0h4M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  more: 'M5 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2M12 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2M19 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2',
  desktop: 'M4 4h16q2 0 2 2v10q0 1-2 1H4q-2 0-2-1V6q0-2 2-2ZM12 17v4M7 21h10',
  mobile: 'M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2ZM11 18h2',
  mute: 'M3 9h4l5-4v14l-5-4H3ZM16 10l5 5m0-5-5 5',
  audio: 'M3 9h4l5-4v14l-5-4H3ZM16 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14',
  type: 'M2 19 9 5l7 14M5 14h8m3-4h5l-1 1v8m-4-3h4',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  history: 'M3 5v5h5m-5 0a9 9 0 1 1 1.5 7M12 7v5l3 2',
}
export type Symbol = keyof typeof paths | Glyph
export function Mark({ name, size = 22 }: { name: Symbol; size?: number }) {
  if (!(name in paths)) return <Icon name={name as Glyph} size={size} />
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name as keyof typeof paths]} />
    </svg>
  )
}
