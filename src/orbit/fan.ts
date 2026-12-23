import { angleAt, point, markerDiameter } from './day-ring.ts'

type Spot = { x: number; y: number }
type Box = { left: number; top: number; width: number; height: number }
export type EventItem = {
  doseLabel?: string
  similar?: boolean
  id: string
  kind: 'glucose' | 'pill' | 'bp'
  title: string
  done: boolean
}
export type Slot = {
  time: string
  kind: EventItem['kind']
  title: string
  count: number
  done: boolean
  items: EventItem[]
}
export function taskLabel(task: EventItem) {
  return task.doseLabel ? task.title + ' · ' + task.doseLabel : task.title
}
export function slotLabel(slot: Slot) {
  return slot.time + ' · ' + slot.items.map(taskLabel).join(', ')
}

// CSS pixels of free space between circular hit targets, after pack().
// A button can represent several times. Only directly adjacent buttons
// participate, so A—B—C never offers C when the user taps A.
// Tune by the pointer that actually activated this marker. A hybrid
// computer may use a finger, a pen and a mouse in the same session.
export const fanGaps = { touch: 12, pen: 6, mouse: 2, keyboard: 8 } as const
export type Input = keyof typeof fanGaps
export function pointerKind(kind: string): Input {
  return kind === 'mouse' || kind === 'pen' ? kind : 'touch'
}
export function neighbours(positions: Spot[], diameter: number, input: Input) {
  const fanGap = fanGaps[input]
  const scale = diameter / 360
  return positions.map((a, i) =>
    positions
      .map((b, j) => ({ j, gap: Math.hypot(a.x - b.x, a.y - b.y) * scale - markerDiameter }))
      .filter(({ j, gap }) => i !== j && gap < fanGap)
      .sort((a, b) => a.gap - b.gap || a.j - b.j)
      .map(({ j }) => j)
  )
}

export function choices(events: Slot[], ids: number[]) {
  // Keep the tapped slot first when there are more than four choices.
  const all = ids.flatMap((i) => events[i].items.map((item) => ({ ...item, time: events[i].time })))
  return all.slice(0, 4).sort((a, b) => a.time.localeCompare(b.time))
}

const center = (b: Box) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 })
const clamp = (v: number, edge: number, limit: number) => Math.min(limit - edge, Math.max(edge, v))

// Leave a gap towards the thumb. Size the orbit by the shorter viewport
// edge, then fit each circular target between the hub and its neighbours.
export function fanLayout(dial: Box, trigger: Box, width: number, height: number, count: number) {
  const origin = center(trigger),
    dialCenter = center(dial)
  const radius = Math.min(0.39 * dial.width, (Math.min(width, height) - 18) / 3)
  const diameter = Math.min(136, Math.floor(radius))
  const hub = Math.min(88, diameter - 24)
  const edge = radius + diameter / 2 + 8
  const x = clamp(dialCenter.x, edge, width),
    y = clamp(dialCenter.y, edge, height)
  const distance = Math.hypot(origin.x - x, origin.y - y)
  // After scrolling, a visible edge of a cropped dial can put the thumb
  // on the central hub. Keep the existing accessible list in that case.
  if (diameter < 92 || distance < hub / 2 + 36 || count < 2 || count > 4) return null
  const start = angleAt(origin.x - x, origin.y - y)
  const step = Math.min(102, 360 / (count + 1))
  const positions = Array.from({ length: count }, (_, i) => {
    const a = start + 180 + (i - (count - 1) / 2) * step
    const p = point(a, radius)
    return { x: x + p.x - 180, y: y + p.y - 180 }
  })
  return { x, y, radius, diameter, hub, origin, positions }
}

export type FanLayout = NonNullable<ReturnType<typeof fanLayout>>
// A shallow bend in the flight instead of four buttons sliding in a line.
export function flight(origin: Spot, p: Spot, index: number, count: number) {
  const dx = origin.x - p.x,
    dy = origin.y - p.y
  const bend = (index - (count - 1) / 2) * 0.12
  return {
    '--dx': dx + 'px',
    '--dy': dy + 'px',
    '--mx': 0.37 * dx - dy * bend + 'px',
    '--my': 0.37 * dy + dx * bend + 'px',
    '--delay': index * 18 + 'ms',
  }
}
