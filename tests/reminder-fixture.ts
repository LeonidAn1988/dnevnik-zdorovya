import { buildReminders } from '../src/logic/reminders'
import { dosings } from '../src/logic/regimen'
import { webStorage } from '../src/platform/web/storage'

// A cold tap must carry the same dose identity as the actual Android card.
export async function notificationKey(day: number, person: string, slot = '08:00') {
  const items = dosings(await webStorage.allMedicines(), await webStorage.allRegimens())
  const reminder = buildReminders(items, day, { repeat: false, personOf: item => item.person })
    .find(r => r.day === day && r.slot === slot && r.person === person)
  if (!reminder?.doseKey) throw new Error('Expected a scheduled dose for this test')
  return reminder.doseKey
}
