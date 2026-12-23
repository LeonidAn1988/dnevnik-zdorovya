const paths = {
  back: 'M20 12H4m7-7-7 7 7 7',
  right: 'm9 5 7 7-7 7',
  down: 'm5 9 7 7 7-7',
  check: 'm4 12 5 5L20 6',
  close: 'M6 6 18 18M6 18 18 6',
  add: 'M12 5v14M5 12h14',
  pulse:
    'M12 21C4 15 2 12 2 8.5a5.5 5.5 0 0 1 10-3.15A5.5 5.5 0 0 1 22 8.5C22 12 20 15 12 21ZM3.2 12h5l2-4 3.2 7 2-3h5.3',
  pill: 'M4.6 19.4a5.45 5.45 0 0 1 0-7.7l7.1-7.1a5.45 5.45 0 0 1 7.7 7.7l-7.1 7.1a5.45 5.45 0 0 1-7.7 0ZM8 8l8 8M14 7q1.6-1.6 3.1 0',
  drop: 'M12 2c2.5 4 7 8.3 7 12.4a7 7 0 1 1-14 0C5 10 9.5 6 12 2Zm-3.8 12.6q.3 2.8 3.2 3.4',
  calendar:
    'M7 3v4m10-4v4M3 10h18M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM8 14h1m3 0h1m3 0h.3M8 17.5h1m3 0h1',
  people:
    'M6 8a3.75 3.75 0 1 0 7.5 0A3.75 3.75 0 0 0 6 8ZM2 20v-1a6 5 0 0 1 6-5h3a6 5 0 0 1 6 5v1m0-15a3.5 3.5 0 0 1 0 6.7m2 3q3 1 3 5.3',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  signal:
    'M7 7a7 7 0 0 0 0 10m10 0a7 7 0 0 0 0-10M4.1 4.1a11 11 0 0 0 0 15.8m15.8 0a11 11 0 0 0 0-15.8M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  exchange: 'M3 8h17l-5-5m6 13H4l5 5',
  retry: 'M3 4v6h6M3.3 10a9 9 0 1 1 1 7',
  undo: 'M9 4 3 10l6 6M3 10h11q7 0 7 6 0 3-2 4',
  clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  page: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M8 12h8M8 16h6',
  expand: 'M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7',
  moon: 'M20.9 13A9 9 0 0 1 11 3a9 9 0 1 0 9.9 10Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.5 1.5m11.2 11.2 1.5 1.5m-14.2 0 1.5-1.5M17.6 6.4l1.5-1.5',
  pen: 'm4 16 12-12a3 3 0 0 1 4 4L8 20l-5 1Zm10-10 4 4',
  bell: 'M5 11q0-7 7-7t7 7q0 4 2 6H3q2-2 2-6ZM10 20q2 2 4 0M12 2v2',
  home: 'M3 10 12 3l9 7v10H15v-7H9v7H3Z',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9.4 9a2.6 2.6 0 1 1 4.1 2.3Q12 12 12 14m0 3v.1',
}
export type Glyph = keyof typeof paths
export function Icon({ name, size = 22 }: { name: Glyph; size?: number }) {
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
      <path d={paths[name]} />
    </svg>
  )
}
