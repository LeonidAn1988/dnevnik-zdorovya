import { collapsePersonal, MAX_PEOPLE } from '../logic/people'
import type { Person } from '../types'
import { equal, Merge, newest, rows } from './commonMerge'
import type { AccountData, SharedSettings } from './types'

function redirects(all: (AccountData | null)[]) {
  // При одновременных A→B и B→C даже запоздавшие записи A идут к C.
  // Два разных конечных владельца нельзя разрешать часами устройств.
  const links = new Map<string, Set<string>>()
  for (const data of all)
    for (const [from, to] of Object.entries(data?.settings.mergedPeople ?? {})) {
      if (!links.has(from)) links.set(from, new Set())
      links.get(from)!.add(to)
    }
  const result = new Map<string, string>()
  const visiting = new Set<string>()
  function destination(id: string): string {
    if (!links.has(id)) return id
    if (result.has(id)) return result.get(id)!
    if (visiting.has(id))
      throw new Error('Встречные объединения профилей. Проверьте владельцев дневника на обоих устройствах.')
    visiting.add(id)
    const targets = new Set([...links.get(id)!].map(destination))
    visiting.delete(id)
    if (targets.size !== 1)
      throw new Error('Профиль объединили с разными людьми. Проверьте состав семьи на обоих устройствах.')
    const [target] = targets
    result.set(id, target)
    return target
  }
  for (const id of links.keys()) destination(id)
  return result
}

function inherit(person: Person, settings: SharedSettings): Person {
  // При подключении двух ранее независимых семей сохраняем их собственные
  // границы и часы даже после выбора общего значения для будущих профилей.
  const p = { ...person }
  const { targetSys, targetDia, glucoseFastingMax, glucosePostMealMax, glucoseLow } = settings
  if (targetSys !== undefined && targetDia !== undefined) p.targets ??= { sys: targetSys, dia: targetDia }
  if (glucoseFastingMax !== undefined && glucosePostMealMax !== undefined && glucoseLow !== undefined) {
    p.glucose ??= { fastingMax: glucoseFastingMax, postMealMax: glucosePostMealMax, low: glucoseLow }
  }
  p.intakeSlots ??= settings.intakeSlots
  p.intakeTimes ??= settings.intakeTimes
  p.measurePlan ??= settings.measurePlan
  return p
}

function memberships(base: string[], a: string[], b: string[]) {
  const prior = new Set(base),
    left = new Set(a),
    right = new Set(b)
  return [...new Set([...a, ...b])].filter((item) => !prior.has(item) || (left.has(item) && right.has(item))).sort()
}

export function profiles(ctx: Merge, base: AccountData | null, local: AccountData, remote: AccountData) {
  const links = redirects([base, local, remote])
  const deletedProfiles = [
    ...new Set([...(base?.deletedProfiles ?? []), ...local.deletedProfiles, ...remote.deletedProfiles]),
  ].sort()
  const deleted = new Set([...links.keys(), ...deletedProfiles])
  const person = (id: string) => links.get(id) ?? id
  function roster(data: AccountData, peer: AccountData) {
    if (base) return data.people
    const others = new Set(peer.people.map((p) => p.id))
    return data.people.map((p) => (others.has(p.id) ? p : inherit(p, data.settings)))
  }
  const people = rows(
    base?.people,
    roster(local, remote),
    roster(remote, local),
    (old, a, b) =>
      ctx.fields(['people', a.id], 'Профиль · ' + a.name, old, a, b, [], {
        'часы приёма': ['intakeTimes', 'intakeSlots'],
      }),
    { deleted, order: true }
  )
  if (!people.length) throw new Error('После обмена не останется ни одного человека. Проверьте состав семьи.')
  if (people.length > MAX_PEOPLE)
    throw new Error('Слишком много профилей. Сначала проверьте состав семьи на обоих устройствах.')
  const old = base?.settings,
    a = local.settings,
    b = remote.settings
  const settings = ctx.fields(
    ['settings'],
    'Общие настройки',
    old,
    a,
    b,
    ['mergedPeople', 'mealTimers', 'glucoseTimers', 'notificationHistory', 'pharmacies'],
    {
      'границы давления': ['targetSys', 'targetDia'],
      'границы сахара': ['glucoseFastingMax', 'glucosePostMealMax', 'glucoseLow'],
      'часы приёма': ['intakeTimes', 'intakeSlots'],
    }
  )
  if (links.size || a.mergedPeople || b.mergedPeople) settings.mergedPeople = Object.fromEntries(links)
  if (a.pharmacies || b.pharmacies)
    settings.pharmacies = equal(a.pharmacies, b.pharmacies)
      ? a.pharmacies
      : memberships(old?.pharmacies ?? [], a.pharmacies ?? [], b.pharmacies ?? [])

  function timers<T extends { id: string; person: string; startedAt: number; cancelledAt?: number }>(
    type: string,
    before?: T[],
    left?: T[],
    right?: T[]
  ) {
    const move = (item: T) => ({ ...item, person: person(item.person) })
    return rows(
      before?.map(move),
      (left ?? []).map(move),
      (right ?? []).map(move),
      (previous, l, r) => ({
        ...ctx.fields([type, l.id], 'Таймер', previous, l, r, ['cancelledAt'], { время: ['startedAt', 'dueAt'] }),
        cancelledAt: newest(l.cancelledAt, r.cancelledAt),
      }),
      { absence: () => undefined }
    ).sort((l, r) => r.startedAt - l.startedAt)
  }
  if (a.mealTimers || b.mealTimers)
    settings.mealTimers = timers('meal', old?.mealTimers, a.mealTimers, b.mealTimers)
  if (a.glucoseTimers || b.glucoseTimers)
    settings.glucoseTimers = timers('glucose', old?.glucoseTimers, a.glucoseTimers, b.glucoseTimers)
  if (a.notificationHistory || b.notificationHistory) {
    settings.notificationHistory = rows(
      old?.notificationHistory,
      a.notificationHistory ?? [],
      b.notificationHistory ?? [],
      (previous, l, r) => ({
        ...ctx.fields(['notice', l.id], 'Уведомление', previous, l, r, ['readAt', 'at']),
        at: Math.max(l.at, r.at),
        readAt: newest(l.readAt, r.readAt),
      }),
      { absence: () => undefined }
    )
      .map((item) => (item.person ? { ...item, person: person(item.person) } : item))
      .sort((l, r) => r.at - l.at)
      .slice(0, 300)
  }
  const { people: normalized, ...shared } = collapsePersonal({ ...settings, people })
  return { people: normalized, settings: shared, deletedProfiles, person }
}
