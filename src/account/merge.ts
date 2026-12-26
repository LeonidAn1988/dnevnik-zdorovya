import { sameLegacyFamily } from '../logic/people'
import { labRowsForMerge } from '../logic/labs'
import type { LabResult, LabTest, Measurement, Regimen, Tombstone } from '../types'
import { cgm } from './cgmMerge'
import { Merge, newest, rows } from './commonMerge'
import { courses, medicine } from './medicineMerge'
import { profiles } from './profileMerge'
import type { AccountConflict, AccountData, AccountPhoto, Resolution } from './types'

function tombstones(...all: (AccountData | null)[]) {
  const result = new Map<string, Tombstone>()
  for (const data of all)
    for (const item of data?.tombstones ?? []) {
      const prior = result.get(item.id)
      if (prior && prior.kind !== item.kind) throw new Error('В дневниках разные типы записи с одним номером.')
      if (!prior || item.at > prior.at || (item.at === prior.at && (item.by ?? '') > (prior.by ?? '')))
        result.set(item.id, item)
    }
  return result
}

function lab(ctx: Merge, old: LabTest | undefined, a: LabTest, b: LabTest) {
  const label = 'Анализ · ' + a.name
  const fields = ctx.fields(['lab', a.id], label, old, a, b, ['results', 'updatedAt'])
  const resultsOf = labRowsForMerge(a, b, old)
  const results = rows(
    old && resultsOf(old),
    resultsOf(a),
    resultsOf(b),
    (before, left, right) =>
      ctx.fields(['result', a.id, left.id], label, before, left, right, [], { результат: ['values', 'day', 'unit'] }),
    {
      absence: (before, left, right) =>
        ctx.value(['result', a.id, before.id], label, before, left, right, (row?: LabResult) =>
          row ? row.values.join(', ') + ' · ' + (row.note ?? '') : 'Удалить результат'
        ),
    }
  ).sort((l, r) => r.day - l.day)
  return { ...fields, results, updatedAt: newest(a.updatedAt, b.updatedAt) }
}

function describePhoto(row?: AccountPhoto) {
  return row
    ? new Date(row.day).toLocaleDateString('ru') + ' · ' + row.width + '×' + row.height + ' · ' + row.bytes + ' Б'
    : 'Удалить снимок'
}

/** base — последний подтверждённый снимок именно этой пары устройства и аккаунта.
 * Вызов чистый. Черновик с конфликтами нельзя отправлять или применять. */
export function mergeAccount(
  base: AccountData | null,
  local: AccountData,
  remote: AccountData,
  choices: Record<string, Resolution> = {}
): { data: AccountData; conflicts: AccountConflict[] } {
  const ctx = new Merge(choices)
  const legacyA = local.people.find((p) => p.id === 'p1'),
    legacyB = remote.people.find((p) => p.id === 'p1')
  if (!base && legacyA && legacyB && !sameLegacyFamily(legacyA, legacyB, local.people, remote.people)) {
    throw new Error('Нельзя определить владельца старого профиля. Уточните состав семьи перед подключением.')
  }
  const { person, ...family } = profiles(ctx, base, local, remote)
  const graves = tombstones(base, local, remote)
  // Отсутствие записи в одной копии само по себе её не удаляет.
  // Для четырёх основных хранилищ удаление подтверждает только tombstone.
  const deleted = (kind: Tombstone['kind']) =>
    new Set([...graves.values()].filter((item) => item.kind === kind).map((item) => item.id))
  const move = <T extends { person?: string }>(item: T): T =>
    item.person && item.person !== person(item.person) ? { ...item, person: person(item.person) } : item
  const moveLab = (item: LabTest) =>
    item.owner === person(item.owner) ? item : { ...item, owner: person(item.owner) }
  const readings = (data: AccountData) => data.measurements.map(move<Measurement>)
  const measurements = rows(
    base ? readings(base) : undefined,
    readings(local),
    readings(remote),
    (before, a, b) => ({
      ...ctx.fields(
        ['reading', a.id],
        'Измерение · ' + new Date(a.ts).toLocaleString('ru'),
        before,
        a,
        b,
        ['updatedAt'],
        {
          показания: ['ts', 'kind', 'sys', 'dia', 'bpm', 'ihb', 'mov', 'arm', 'mmol', 'context'],
        }
      ),
      updatedAt: newest(a.updatedAt, b.updatedAt),
    }),
    { deleted: deleted('measurement') }
  )
  const medicines = rows(
    base?.medicines,
    local.medicines,
    remote.medicines,
    (before, a, b) => medicine(ctx, before, a, b),
    { deleted: deleted('medicine') }
  )
  const regimens = courses(
    ctx,
    (base?.regimens ?? []).map(move<Regimen>),
    local.regimens.map(move<Regimen>),
    remote.regimens.map(move<Regimen>),
    graves,
    medicines
  )
  if (regimens.some((r) => graves.get(r.medicineId)?.kind === 'medicine')) {
    throw new Error(
      'На одном устройстве препарат удалён, на другом ему добавили курс. Проверьте курс перед обменом.'
    )
  }
  const labs = rows(
    base?.labs.map(moveLab),
    local.labs.map(moveLab),
    remote.labs.map(moveLab),
    (before, a, b) => lab(ctx, before, a, b),
    { deleted: deleted('lab'), always: true }
  )
  const lookup = new Map(labs.map((item) => [item.id, item.name]))
  const photo = (before: AccountPhoto | undefined, a?: AccountPhoto, b?: AccountPhoto) => {
    const row = (a ?? b)!
    return ctx.value(
      ['photo', row.id],
      'Снимок · ' + (lookup.get(row.labId) ?? 'анализ'),
      before,
      a,
      b,
      describePhoto
    )
  }
  const photos = rows(base?.photos, local.photos, remote.photos, (before, a, b) => photo(before, a, b)!, {
    absence: photo,
  }).filter((item) => lookup.has(item.labId))
  const archive = cgm(ctx, base, local, remote, person)
  const known = new Set(family.people.map((item) => item.id))
  const orphan = (entry: { person?: string }) => entry.person !== undefined && !known.has(entry.person)
  if (
    measurements.some(orphan) ||
    regimens.some(orphan) ||
    labs.some((item) => !known.has(item.owner)) ||
    archive.cgmSessions.some(orphan) ||
    family.settings.mealTimers?.some(orphan) ||
    family.settings.glucoseTimers?.some(orphan) ||
    family.settings.notificationHistory?.some(orphan)
  ) {
    throw new Error('На другом устройстве есть записи удалённого человека. Проверьте их перед обменом.')
  }
  const data = {
    schema: 1 as const,
    ...family,
    measurements,
    medicines,
    regimens,
    labs,
    photos,
    ...archive,
    tombstones: [...graves.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
  }
  return { data, conflicts: ctx.conflicts }
}
