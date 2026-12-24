import { useCallback, useRef, useState } from 'react'
import { DEFAULT_SETTINGS, loadSettings, pendingSettingsBase, saveSettingsChange } from '../db/store'
import { ProfileChangedError } from '../logic/people'
import { normalizeSettings } from '../logic/settings'
import type { Settings, TextScale } from '../types'

type Edit = Settings | ((previous: Settings) => Settings)
type Change = { before: Settings; proposed: Settings; explicitSelection?: boolean }
const pendingScale = 'diary.pendingTextScale.v1'
const scales: readonly TextScale[] = ['small', 'normal', 'large', 'xlarge']

// A tab can be reloaded between the click and IndexedDB's commit event.
// Keep only the display choice, never the settings row or a profile identifier.
function rememberScale({ before, proposed }: Change) {
  if (before.textScale === proposed.textScale) return
  try {
    const earlier = readPendingScale()
    const bases = earlier?.value === before.textScale ? earlier.bases : []
    const payload = { at: Date.now(), bases: [...new Set([...bases, before.textScale])], value: proposed.textScale }
    const token = JSON.stringify(payload)
    sessionStorage.setItem(pendingScale, token)
    return token
  } catch { /* IndexedDB is still authoritative. */ }
}

function readPendingScale() {
  try {
    const token = sessionStorage.getItem(pendingScale)
    if (!token) return
    const row = JSON.parse(token)
    if (!Number.isFinite(row?.at) || row.at > Date.now() || Date.now() - row.at > 60_000 ||
        !Array.isArray(row.bases) || !row.bases.every((key: TextScale) => scales.includes(key)) ||
        !scales.includes(row.value)) {
      sessionStorage.removeItem(pendingScale)
      return
    }
    return { token, value: row.value as TextScale, bases: row.bases as TextScale[] }
  } catch { /* Storage may be disabled. */ }
}

function forgetScale(token?: string) {
  try {
    if (token && sessionStorage.getItem(pendingScale) === token) sessionStorage.removeItem(pendingScale)
  } catch { /* Private browsing. */ }
}

export async function loadDiarySettings() {
  const loaded = await loadSettings()
  const pending = readPendingScale()
  if (!pending) return loaded
  try {
    if (loaded.textScale === pending.value || !pending.bases.includes(loaded.textScale)) return loaded
    return await saveSettingsChange(loaded, { ...loaded, textScale: pending.value })
  } catch {
    // A concurrent edit wins. A failed preference must not block opening the diary.
    return await loadSettings().catch(() => loaded)
  } finally {
    forgetScale(pending.token)
  }
}

export function useDiarySettings(report: (message: 'settings' | ProfileChangedError | null) => void) {
  const [settings, render] = useState(DEFAULT_SETTINGS)
  const settingsRef = useRef(settings)
  const retry = useRef<Change[]>([])

  // Update the ref only from event/commit handlers. React may replay a render
  // or a state updater. Neither is allowed to perform a database write.
  const setSettings = useCallback((edit: Edit) => {
    const value = typeof edit === 'function' ? edit(settingsRef.current) : edit
    settingsRef.current = value
    render(value)
  }, [])

  const persist = useCallback(async (change: Change) => {
    const token = rememberScale(change)
    try {
      const committed = await saveSettingsChange(change.before, change.proposed, change.explicitSelection)
      forgetScale(token)
      if (settingsRef.current === change.proposed && committed !== change.proposed) setSettings(committed)
      return true
    } catch (error) {
      if (error instanceof ProfileChangedError) {
        forgetScale(token)
        report(error)
        const current = await loadSettings().catch(() => null)
        if (current && settingsRef.current === change.proposed) setSettings(current)
      } else {
        retry.current.push(change)
        report('settings')
      }
      return false
    }
  }, [report, setSettings])

  const updateSettings = useCallback((edit: Edit, selection?: 'activePerson') => {
    const before = settingsRef.current
    const proposed = normalizeSettings(typeof edit === 'function' ? edit(before) : edit)
    if (proposed === before) return
    setSettings(proposed)
    void persist({ before, proposed, explicitSelection: selection === 'activePerson' })
  }, [persist, setSettings])

  const retrySettings = useCallback(async () => {
    const failed = retry.current.splice(0)
    for (const [i, change] of failed.entries()) {
      const proposed = settingsRef.current
      const before = pendingSettingsBase(change.before, change.proposed, proposed)
      const explicitSelection = change.explicitSelection && proposed.activePerson === change.proposed.activePerson
      if (!before && !explicitSelection) continue
      if (!await persist({ before: before ?? proposed, proposed, explicitSelection })) {
        retry.current.push(...failed.slice(i + 1))
        return
      }
    }
    if (!retry.current.length) report(null)
  }, [persist, report])

  return { settings, settingsRef, setSettings, updateSettings, retrySettings }
}
