import { useCallback, useEffect, useRef, useState } from 'react'

// Two damped resonances and a quieter rebound, rendered once per direction.
// The envelope ends before the next permitted click, even during a fast spin.
function makeClick(ctx: AudioContext, pitch: number) {
  const rate = ctx.sampleRate
  const buffer = ctx.createBuffer(1, Math.ceil(rate * 0.028), rate)
  const samples = buffer.getChannelData(0)
  const wave = (hz: number, t: number) => Math.sin(2 * Math.PI * hz * pitch * t)
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate
    const attack = 1 - Math.exp(-t / 0.00025)
    const body = 0.13 * wave(810, t) * Math.exp(-t / 0.0044)
    const edge = 0.09 * wave(2170, t) * Math.exp(-t / 0.0016)
    const r = Math.max(0, t - 0.0065)
    const rebound = 0.038 * wave(1360, r) * Math.exp(-r / 0.0023)
    samples[i] = (attack * (body + edge) + rebound) * Math.min(1, (0.028 - t) / 0.004)
  }
  return buffer
}

function audioConstructor() {
  if (typeof window === 'undefined') return undefined
  return (
    window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  )
}

type Player = {
  ctx: AudioContext
  up: AudioBuffer
  down: AudioBuffer
  source?: AudioBufferSourceNode
  last: number
}

function dispose(player: Player) {
  player.source?.disconnect()
  void player.ctx.close?.().catch(() => {})
}

export function useDialSound() {
  const [available, setAvailable] = useState(() => !!audioConstructor())
  const [enabled, setEnabled] = useState(false)
  const current = useRef<Player | null>(null)

  const stop = useCallback(() => {
    const player = current.current
    current.current = null
    if (player) dispose(player)
  }, [])
  useEffect(() => stop, [stop])

  const unavailable = useCallback(() => {
    stop()
    setEnabled(false)
    setAvailable(false)
  }, [stop])

  const tick = useCallback(
    (direction: number) => {
      const player = current.current
      if (!player || !direction || document.hidden) return
      const { ctx } = player
      // Drop intermediate steps rather than replaying them after an interruption.
      if (ctx.state !== 'running' || ctx.currentTime - player.last < 0.036) return
      try {
        const source = ctx.createBufferSource()
        source.buffer = direction > 0 ? player.up : player.down
        source.connect(ctx.destination)
        player.source = source
        player.last = ctx.currentTime
        source.start()
      } catch {
        unavailable()
      }
    },
    [unavailable]
  )

  // Called directly from a gesture, including the first one after returning
  // from the background. Ignore late completions after mute or unmount.
  const resume = useCallback(
    (player: Player, preview: boolean) => {
      const ready = () => {
        if (preview && current.current === player) tick(1)
      }
      try {
        if (player.ctx.state === 'running') ready()
        else
          void player.ctx.resume().then(ready, () => {
            if (current.current === player) unavailable()
          })
      } catch {
        unavailable()
      }
    },
    [tick, unavailable]
  )

  const unlock = useCallback(() => {
    if (current.current) resume(current.current, false)
  }, [resume])

  const toggle = useCallback(() => {
    if (current.current) {
      stop()
      setEnabled(false)
      return
    }
    const Audio = audioConstructor()
    if (!Audio || !available) return
    let ctx: AudioContext | undefined
    try {
      ctx = new Audio()
      current.current = { ctx, up: makeClick(ctx, 1), down: makeClick(ctx, 0.91), last: -Infinity }
      setEnabled(true)
      resume(current.current, true)
    } catch {
      if (ctx && !current.current) void ctx.close?.().catch(() => {})
      unavailable()
    }
  }, [available, resume, stop, unavailable])

  return { enabled, available, toggle, unlock, tick }
}
