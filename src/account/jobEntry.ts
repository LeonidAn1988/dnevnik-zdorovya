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
