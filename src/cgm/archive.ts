import type { CgmHistory } from './juggluco'

/** Epoch milliseconds. Includes from and excludes to. */
export interface CgmWindow {
  from: number
  to: number
}

export interface CgmSeriesInfo {
  sensor: string
  /** Local archive label. It is generated independently of the sensor ID. */
  reference: string
  unit: CgmHistory['unit']
  source: CgmHistory['source']
  format: CgmHistory['format']
  count: number
  firstAt: number
  lastAt: number
}
