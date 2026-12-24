import { CGM_HISTORY_FORMAT, CGM_HISTORY_SOURCE, sameCgmSample } from '../cgm/juggluco'
import type { AccountData, AccountSample, AccountSeries } from './types'
import { equal, Merge } from './commonMerge'

type Archive = { session: AccountSeries; samples: Map<number, AccountSample> }
function archives(data: AccountData | null, person: (id: string) => string) {
  const result = new Map<string, Archive>()
  for (const series of data?.cgmSessions ?? []) {
    const session = { ...series, person: person(series.person) }
    result.set(series.sensor, { session, samples: new Map() })
  }
  for (const sample of data?.cgmSamples ?? []) {
    const archive = result.get(sample.sensor)
    if (!archive) throw new Error('В архиве датчика есть показания без сеанса.')
    const owner = person(sample.person)
    archive.samples.set(sample.minute, owner === sample.person ? sample : { ...sample, person: owner })
  }
  return result
}

function sameArchive(one: Archive, two: Archive) {
  if (!equal(one.session, two.session) || one.samples.size !== two.samples.size) return false
  for (const [minute, sample] of one.samples) if (!equal(sample, two.samples.get(minute))) return false
  return true
}

function describe(archive: Archive | undefined) {
  return archive ? 'Оставить показания · ' + archive.samples.size : 'Удалить архив'
}

function mergeArchive(ctx: Merge, sensor: string, before?: Archive, a?: Archive, b?: Archive): Archive | undefined {
  const label = 'Архив датчика …' + sensor.slice(-4)
  if (!a || !b) {
    const remaining = a ?? b
    if (!before || !remaining) return remaining
    if (sameArchive(before, remaining)) return
    return ctx.choose(['archive', sensor], label, describe(a), describe(b)) === 'local' ? a : b
  }
  const x = a.session,
    y = b.session
  if (
    x.person !== y.person ||
    x.unit !== y.unit ||
    (x.source ?? CGM_HISTORY_SOURCE) !== (y.source ?? CGM_HISTORY_SOURCE) ||
    (x.format ?? CGM_HISTORY_FORMAT) !== (y.format ?? CGM_HISTORY_FORMAT)
  ) {
    throw new Error('У одного датчика разные владельцы или единицы. Проверьте архивы до обмена.')
  }
  if (before && sameArchive(before, a)) return b
  if (before && sameArchive(before, b)) return a
  const session = x.reference < y.reference ? x : y
  const samples = new Map<number, AccountSample>()
  for (const minute of new Set([...a.samples.keys(), ...b.samples.keys()])) {
    const old = before?.samples.get(minute),
      left = a.samples.get(minute),
      right = b.samples.get(minute)
    if (left && right && sameCgmSample(left, right)) {
      // Повторный импорт той же минуты в другом поясе или с трендом.
      const winner =
        left.importedAt !== right.importedAt
          ? left.importedAt > right.importedAt
            ? left
            : right
          : JSON.stringify([left.rate, left.trend, left.offsetMinutes]) <
            JSON.stringify([right.rate, right.trend, right.offsetMinutes])
          ? left
          : right
      samples.set(minute, winner)
      continue
    }
    const selected = ctx.value(['sample', sensor, String(minute)], label, old, left, right, (row) =>
      row ? new Date(row.measuredAt).toLocaleString('ru') + ' · ' + row.value + ' ' + row.unit : 'Удалить показание'
    )
    if (selected) samples.set(minute, selected)
  }
  return { session, samples }
}

export function cgm(
  ctx: Merge,
  base: AccountData | null,
  local: AccountData,
  remote: AccountData,
  person: (id: string) => string
) {
  const old = archives(base, person),
    left = archives(local, person),
    right = archives(remote, person)
  const cgmSessions: AccountSeries[] = [],
    cgmSamples: AccountSample[] = []
  const references = new Set<string>()
  for (const id of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const result = mergeArchive(ctx, id, old.get(id), left.get(id), right.get(id))
    if (!result) continue
    if (references.has(result.session.reference))
      throw new Error('Два архива датчика имеют одинаковый номер. Проверьте импорт.')
    references.add(result.session.reference)
    cgmSessions.push(result.session)
    for (const minute of [...result.samples.keys()].sort((a, b) => a - b))
      cgmSamples.push(result.samples.get(minute)!)
  }
  return { cgmSessions, cgmSamples }
}
