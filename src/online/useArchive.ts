import { useEffect, useState } from 'react'
import { platform } from '../platform/ports'
import { CGM_HISTORY_FORMAT, CGM_HISTORY_SOURCE } from '../cgm/juggluco'
import { DAY, MAX_POINTS, type ArchivePoint } from './snapshot'

interface Archive {
  owner: string
  points: ArchivePoint[]
  error?: boolean
}

async function latest(owner: string): Promise<Archive> {
  const store = platform().storage
  // Only the existing Stream contract may appear in the temporary v1 viewer. A recent
  // local, manually mapped file must neither replace nor mask that series.
  const list = (await store.listCgmSeries(owner))
    .filter(item => item.source === CGM_HISTORY_SOURCE && item.format === CGM_HISTORY_FORMAT)
    .sort((a, b) => b.lastAt - a.lastAt)
  const first = list[0]
  if (!first) return { owner, points: [] }
  // An equal timestamp on two sensors has no unambiguous "latest" value.
  if (first.lastAt > Date.now() || first.lastAt === list[1]?.lastAt) return { owner, points: [], error: true }
  const history = await store.readCgmSeries(
    owner,
    first.sensor,
    { from: Math.max(0, first.lastAt - DAY + 1), to: first.lastAt + 1 },
    first.reference
  )
  if (!history || history.source !== first.source || history.format !== first.format ||
      history.samples.at(-1)?.measuredAt !== first.lastAt) return { owner, points: [], error: true }
  return {
    owner,
    points: history.samples
      .slice(-MAX_POINTS)
      .reverse()
      .map((p) => ({ ts: p.measuredAt, value: p.value, unit: history.unit })),
  }
}

export function useArchive(owner: string | null, revision: number) {
  const [data, setData] = useState<Archive>()
  useEffect(() => {
    if (!owner) {
      setData(undefined)
      return
    }
    let generation = 0
    let timer: ReturnType<typeof setTimeout>
    function load() {
      clearTimeout(timer)
      const current = ++generation
      setData(undefined)
      timer = setTimeout(() => {
        if (generation === current) setData({ owner: owner!, points: [], error: true })
      }, 4000)
      void latest(owner!)
        .catch(() => ({ owner: owner!, points: [], error: true }))
        .then((result) => {
          if (generation === current) {
            clearTimeout(timer)
            setData(result)
          }
        })
    }
    load()
    window.addEventListener('diary-cgm-changed', load)
    window.addEventListener('focus', load)
    return () => {
      clearTimeout(timer)
      generation++
      window.removeEventListener('diary-cgm-changed', load)
      window.removeEventListener('focus', load)
    }
  }, [owner, revision])
  return data?.owner === owner ? data : undefined
}
