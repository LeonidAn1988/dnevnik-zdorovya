const event = 'omron:diary-write'
const channel = typeof window !== 'undefined' ? window : new EventTarget()

/** Payload-free signal shared by all diary writers in this window. */
export function onDiaryWrite(wake: () => void): () => void {
  const receive = () => {
    try {
      wake()
    } catch {
      /* An observer cannot invalidate a committed local change. */
    }
  }
  channel.addEventListener(event, receive)
  return () => channel.removeEventListener(event, receive)
}

/** Account commits do not use this helper, to avoid a self-triggering loop. */
export function diaryTransaction(
  db: IDBDatabase,
  stores: string | string[],
  mode: IDBTransactionMode = 'readwrite'
): IDBTransaction {
  const tx = db.transaction(stores, mode)
  if (mode === 'readwrite') tx.addEventListener('complete', () => channel.dispatchEvent(new Event(event)))
  return tx
}
