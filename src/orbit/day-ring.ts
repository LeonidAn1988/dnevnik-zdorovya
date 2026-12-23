// Degrees clockwise from midnight. The immutable pins mark real wall-clock
// minutes. Labels are packed independently and may share a list of times.
export const wrap = (v: number) => ((v % 360) + 360) % 360
export const delta = (to: number, from: number) => wrap(to - from + 180) - 180
export const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
export function displayTime(v: number) {
  const n = Math.floor(((v % 1440) + 1440) % 1440)
  return [Math.floor(n / 60), n % 60].map((k) => String(k).padStart(2, '0')).join(':')
}
// Screen angles start on the right. Only the projection rotates. Midnight
// stays at logical zero so sorting, grouping and circular distances are stable.
export const midnightBearing = 90
export const point = (angle: number, r: number) => {
  const a = ((angle + midnightBearing) * Math.PI) / 180
  return { x: 180 + r * Math.cos(a), y: 180 + r * Math.sin(a) }
}
export const angleAt = (x: number, y: number) => wrap((Math.atan2(y, x) * 180) / Math.PI - midnightBearing)
export function nearest(angles: number[], a: number) {
  let index = 0
  for (let i = 1; i < angles.length; i++)
    if (Math.abs(delta(angles[i], a)) < Math.abs(delta(angles[index], a))) index = i
  return index
}
// Shared by button CSS, packing and the post-packing proximity check.
export const markerDiameter = 48
export const markerRadius = 144 // on the 360 × 360 SVG
type Node = { ids: number[]; angle: number; center: number }
export function pack(angles: number[], diameter: number) {
  if (!angles.length) return []
  // Circle-shaped buttons, 48 CSS pixels plus a gap, also at the 00:00 seam.
  const gap =
    (2 * Math.asin(Math.min(0.98, (markerDiameter + 4) / 2 / ((diameter * markerRadius) / 360))) * 180) / Math.PI
  let cut = 0,
    space = -1
  for (let i = 0; i < angles.length; i++) {
    const start = i ? angles[i - 1] : angles.at(-1)! - 360
    if (angles[i] - start > space) {
      cut = i
      space = angles[i] - start
    }
  }
  const slots: Node[] = angles.map((_, k) => {
    const i = (cut + k) % angles.length,
      center = angles[i] + (i < cut ? 360 : 0)
    return { ids: [i], angle: center, center }
  })
  // Project each close run symmetrically around its true centre. If a
  // leader would drift too far, combine only the two closest labels.
  while (slots.length > 1) {
    const runs: { mean: number; n: number }[] = []
    for (const [i, s] of slots.entries()) {
      runs.push({ mean: s.center - i * gap, n: 1 })
      while (runs.length > 1 && runs.at(-2)!.mean > runs.at(-1)!.mean) {
        const b = runs.pop()!,
          a = runs.pop()!
        runs.push({ mean: (a.mean * a.n + b.mean * b.n) / (a.n + b.n), n: a.n + b.n })
      }
    }
    let k = 0
    for (const run of runs) for (let j = 0; j < run.n; j++, k++) slots[k].angle = run.mean + k * gap
    const tooFar = slots.map((s) => Math.abs(s.angle - s.center) > Math.max(14, gap * 0.64))
    if (!tooFar.some(Boolean) && slots[0].angle + 360 - slots.at(-1)!.angle >= gap - 0.0001) break
    let at = 0,
      best = Infinity
    for (let i = 0; i < slots.length - 1; i++) {
      const d = slots[i + 1].center - slots[i].center + (tooFar[i] || tooFar[i + 1] ? 0 : 360)
      if (d < best) {
        at = i
        best = d
      }
    }
    const a = slots[at],
      b = slots[at + 1],
      ids = [...a.ids, ...b.ids]
    const center = (a.center * a.ids.length + b.center * b.ids.length) / ids.length
    slots.splice(at, 2, { ids, angle: center, center })
  }
  return slots.sort((a, b) => a.ids[0] - b.ids[0])
}
