import { useCallback, useEffect, useRef, useState } from 'react'
import type { PoseSample } from '../ml/clip'
import type { PoseFrame } from '../pose/usePoseTracking'

export type RecordingPhase = { kind: 'idle' } | { kind: 'countdown'; remaining: number } | { kind: 'recording'; durationMs: number }

/**
 * Countdown → fixed-length recording. Feed it every pose frame with `onFrame`.
 * When the recording ends, `onComplete` gets the captured samples.
 */
export function useTimedRecording({
  durationMs,
  countdownS,
  onComplete,
}: {
  durationMs: number
  countdownS: number
  onComplete: (samples: PoseSample[], aspect: number) => void
}) {
  const [phase, setPhaseState] = useState<RecordingPhase>({ kind: 'idle' })
  const phaseRef = useRef<RecordingPhase>(phase)
  const rec = useRef<{ startT: number | null; samples: PoseSample[]; aspect: number }>({ startT: null, samples: [], aspect: 16 / 9 })
  const onCompleteRef = useRef(onComplete)
  useEffect(() => {
    onCompleteRef.current = onComplete
  })

  const setPhase = useCallback((p: RecordingPhase) => {
    phaseRef.current = p
    setPhaseState(p)
  }, [])

  useEffect(() => {
    if (phase.kind !== 'countdown') return
    const id = setTimeout(() => {
      if (phase.remaining > 1) setPhase({ kind: 'countdown', remaining: phase.remaining - 1 })
      else {
        rec.current = { startT: null, samples: [], aspect: rec.current.aspect }
        setPhase({ kind: 'recording', durationMs })
      }
    }, 1000)
    return () => clearTimeout(id)
  }, [phase, setPhase, durationMs])

  const onFrame = useCallback(
    ({ landmarks, timestamp, aspect }: PoseFrame) => {
      rec.current.aspect = aspect
      if (phaseRef.current.kind !== 'recording') return
      const r = rec.current
      r.startT ??= timestamp
      if (landmarks) r.samples.push({ t: timestamp, landmarks })
      if (timestamp - r.startT >= durationMs) {
        setPhase({ kind: 'idle' })
        onCompleteRef.current(r.samples, r.aspect)
      }
    },
    [durationMs, setPhase],
  )

  const start = useCallback(() => {
    if (phaseRef.current.kind === 'idle') setPhase({ kind: 'countdown', remaining: countdownS })
  }, [countdownS, setPhase])

  const cancel = useCallback(() => {
    if (phaseRef.current.kind !== 'idle') setPhase({ kind: 'idle' })
  }, [setPhase])

  return { phase, start, cancel, onFrame }
}
