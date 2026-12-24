import { sendLinx } from './linx'
import { runAccountJob } from './backgroundJob'

// Loaded from the APK in a dedicated WebView without the Capacitor bridge.
// The host can start one transfer, interrupt it or read a short outcome.
type JobWindow = {
  diaryJobResult?: Awaited<ReturnType<typeof runAccountJob>> | 'running'
  runDiaryJob: (device: string) => void
  cancelDiaryJob: () => void
}
const job = window as Window & Partial<JobWindow>
const transfer = new AbortController()
const cancel = () => transfer.abort()
job.cancelDiaryJob = cancel
job.runDiaryJob = (device) => {
  if (job.diaryJobResult || transfer.signal.aborted) return
  job.diaryJobResult = 'running'
  const deadline = setTimeout(cancel, 115_000)
  void runAccountJob(device, transfer.signal)
    .then((result) => {
      job.diaryJobResult = result
    })
    .catch(() => {
      job.diaryJobResult = 'retry'
    })
    .finally(() => clearTimeout(deadline))
}

// The notification service has its own WebView, independent of the full
// diary exchange. JS gets a minimal event. The account key stays in IndexedDB.
type SignalWindow = {
  linxResult?: string
  sendLinxEvent: (device: string, pair: string, event: unknown) => void
}
const live = window as Window & Partial<SignalWindow>
live.sendLinxEvent = (device, pair, event) => {
  if (live.linxResult || transfer.signal.aborted) return
  live.linxResult = 'running'
  void sendLinx(device, pair, event, transfer.signal).then((result) => {
    live.linxResult = result
  })
}
