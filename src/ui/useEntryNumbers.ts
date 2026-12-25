import type { SetStateAction } from 'react'
import { emptyOrbitInput, type OrbitKind, type OrbitField } from '../logic/orbitEntry'
import { useDraftState } from './useDraftState'

/** One numeric draft per profile and measurement, including unfinished digits.
 * Changing the appearance cannot detach the caret from the corresponding values. */
export function useEntryNumbers(kind: OrbitKind, owner: string) {
  const [input, setInput] = useDraftState(`numbers:${kind}:${owner}`, () => emptyOrbitInput(kind))
  const field = (key: OrbitField) => (next: SetStateAction<string>) => setInput(previous => {
    const raw = typeof next === 'function' ? next(previous[key]) : next
    // В другом оформлении правка соседнего поля не завершает отложенный выбор.
    const fork = key === 'dia' || key === 'bpm' ? '' : previous.fork
    const reject = previous.reject === key ? null : previous.reject
    const replace = previous.replace && previous.focus !== key
    return {
      ...previous, [key]: raw, glucoseKeys: '', fork, reject, replace,
      focus: fork ? 'dia' : replace || reject ? previous.focus : key,
    }
  })
  return { input, setInput, field, reset: () => setInput(emptyOrbitInput(kind)) }
}
