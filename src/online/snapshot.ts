import type { Measurement } from '../types'

export const DAY = 86_400_000
export const MAX_POINTS = 1440
const MAX_READINGS = 100

export type ArchivePoint = { ts: number; value: number; unit: 'mg/dL' | 'mmol/L' }
type Pressure = { ts: number; sys: number; dia: number; bpm: number | null }
type Sugar = { ts: number; mmol: number }
export interface Snapshot {
  version: 1
  sentAt: number
  background?: true
  heartbeatAt?: number
  nativePoint?: ArchivePoint & { receivedAt: number }
  pressure: Pressure[]
  glucose: Sugar[]
  archive: ArchivePoint[]
  archiveUnavailable?: boolean
}

// Allow-list on both sides. A legacy device button can change owner.
// Never infer permission to transmit such a record from its current mapping.
export function project(
  owner: string,
  records: readonly Measurement[],
  archive: readonly ArchivePoint[],
  bp: boolean,
  sugar: boolean,
  now: number
): Snapshot {
  const snapshot: Snapshot = { version: 1, sentAt: now, pressure: [], glucose: [], archive: [] }
  const inWindow = (ts: number) => ts <= now && ts > now - DAY
  const ordered = records
    .filter((r) => owner && r.person === owner && inWindow(r.ts))
    .sort((a, b) => b.ts - a.ts)
  for (const r of ordered) {
    if (bp && r.kind === 'bp' && snapshot.pressure.length < MAX_READINGS) {
      snapshot.pressure.push({ ts: r.ts, sys: r.sys, dia: r.dia, bpm: r.bpm })
    }
    if (sugar && r.kind === 'glucose' && snapshot.glucose.length < MAX_READINGS) {
      snapshot.glucose.push({ ts: r.ts, mmol: r.mmol })
    }
  }
  if (owner && sugar)
    snapshot.archive = archive
      .filter((p) => inWindow(p.ts))
      .sort((a, b) => b.ts - a.ts)
      .slice(0, MAX_POINTS)
      .map(({ ts, value, unit }) => ({ ts, value, unit }))
  return snapshot
}

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
const timestamp = (v: unknown): v is number => positive(v) && Number.isSafeInteger(v) && v < 8.64e15
const whole = (v: unknown) => positive(v) && Number.isInteger(v) && v < 1000

export function decodeSnapshot(text: string): Snapshot | null {
  try {
    const data: Snapshot = JSON.parse(text)
    if (!data || data.version !== 1 || !timestamp(data.sentAt)) return null
    const { sentAt, pressure, glucose, archive, background, heartbeatAt, nativePoint } = data
    if (background !== undefined || heartbeatAt !== undefined || nativePoint !== undefined) {
      if (
        background !== true ||
        !timestamp(heartbeatAt) ||
        heartbeatAt < sentAt ||
        heartbeatAt - sentAt > 31 * 60_000
      )
        return null
      if (nativePoint !== undefined) {
        if (
          !nativePoint ||
          !timestamp(nativePoint.ts) ||
          !timestamp(nativePoint.receivedAt) ||
          nativePoint.ts < sentAt ||
          nativePoint.ts > nativePoint.receivedAt ||
          nativePoint.receivedAt > heartbeatAt ||
          !validPoint(nativePoint)
        )
          return null
      }
    }
    const series = <T extends { ts: number }>(list: T[], max: number, valid: (p: T) => boolean) =>
      Array.isArray(list) &&
      list.length <= max &&
      list.every(
        (p, i) =>
          p && timestamp(p.ts) && p.ts > sentAt - DAY && p.ts <= (i ? list[i - 1].ts : sentAt) && valid(p)
      )
    if (
      !series(
        pressure,
        MAX_READINGS,
        (p) => whole(p.sys) && whole(p.dia) && (p.bpm === null || whole(p.bpm))
      ) ||
      !series(glucose, MAX_READINGS, (p) => positive(p.mmol) && p.mmol < 1000) ||
      !series(archive, MAX_POINTS, validPoint)
    )
      return null
    return {
      version: 1,
      sentAt,
      ...(background ? { background, heartbeatAt } : {}),
      ...(nativePoint
        ? {
            nativePoint: {
              ts: nativePoint.ts,
              value: nativePoint.value,
              unit: nativePoint.unit,
              receivedAt: nativePoint.receivedAt,
            },
          }
        : {}),
      ...(data.archiveUnavailable === true ? { archiveUnavailable: true } : {}),
      pressure: pressure.map(({ ts, sys, dia, bpm }) => ({ ts, sys, dia, bpm })),
      glucose: glucose.map(({ ts, mmol }) => ({ ts, mmol })),
      archive: archive.map(({ ts, value, unit }) => ({ ts, value, unit })),
    }
  } catch {
    return null
  }
}

export function linkStatus(snapshot: Snapshot, now: number) {
  const age = now - (snapshot.heartbeatAt ?? snapshot.sentAt)
  return age < -15000 ? 'clock' : age > 45000 ? 'stale' : 'recent'
}

function validPoint(p: ArchivePoint) {
  return (
    positive(p.value) &&
    (p.unit === 'mg/dL'
      ? Number.isInteger(p.value) && p.value < 10000
      : p.unit === 'mmol/L' && p.value < 1000)
  )
}
