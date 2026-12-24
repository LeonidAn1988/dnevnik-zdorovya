import { storedAccount, updateAccount } from '../platform/web/account'
import { DataProblem, exchange } from './sync'
import { AccountError, leaveAccount, revokePeer, validAccountLink } from './transport'
import { prepareBackgroundReminders } from './backgroundReminders'

type Outcome = 'done' | 'review' | 'retry' | 'invalid' | 'disconnected' | 'reminders'

function notify(event: 'state' | 'apply') {
  // A suspended Activity can miss the message. It also checks the persisted
  // revision on resume. This is only a wake-up, never a data channel.
  try {
    const channel = new BroadcastChannel('diary-account-v2')
    channel.postMessage(event)
    channel.close()
  } catch {
    // Includes older WebViews without BroadcastChannel.
  }
}

// One bounded reconciliation, no invitations, default choices or long poll.
// Consent belongs to the native scheduler, bound to this exact device token's
// public identifier. A job that survived an unlink must never use a new pair.
export async function runAccountJob(device: string, signal: AbortSignal): Promise<Outcome> {
  for (let attempt = 0; attempt < 4 && !signal.aborted; attempt++) {
    const state = await storedAccount()
    if (!state || state.link?.device !== device || state.pendingJoin) return 'disconnected'
    if (!validAccountLink(state.link) || !state.link.endpoint.startsWith('https://')) return 'invalid'
    if (signal.aborted) return 'retry'
    try {
      if (state.closing) {
        await leaveAccount(state.link, signal)
        if (signal.aborted) return 'retry'
        if (!(await updateAccount(state, null))) continue
        notify('state')
        return 'disconnected'
      }
      if (state.pendingRevocation) {
        await revokePeer(state.link, signal)
        if (signal.aborted) return 'retry'
        if (await updateAccount(state, { ...state, pendingRevocation: false })) notify('state')
        continue
      }
      const result = await exchange(state, signal)
      if (result.kind === 'retry') continue
      if (result.kind === 'review') return 'review'
      if (result.changed) notify('apply')
      if (signal.aborted) return 'retry'
      try {
        await prepareBackgroundReminders(result.state, result.changed)
      } catch {
        return 'reminders'
      }
      return signal.aborted ? 'retry' : 'done'
    } catch (error) {
      if (signal.aborted) return 'retry'
      if (error instanceof AccountError) {
        if (error.code === 'conflict') continue
        if (error.code === 'revoked') {
          if (!(await updateAccount(state, null))) continue
          notify('state')
          return 'disconnected'
        }
        if (error.code === 'invalid' || error.code === 'unsupported') return 'invalid'
      }
      return error instanceof DataProblem ? 'invalid' : 'retry'
    }
  }
  return 'retry'
}
