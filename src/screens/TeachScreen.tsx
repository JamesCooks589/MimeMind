import { useCallback, useEffect, useMemo, useState } from 'react'
import { CameraView } from '../components/CameraView'
import { ConsentDialog } from '../components/ConsentDialog'
import { FramingOverlay } from '../components/FramingOverlay'
import { getAction, IDLE_ID } from '../config/actions'
import { buildClip, deleteClip, saveClip } from '../data/clips'
import { useConsent } from '../data/consent'
import { syncPendingClips } from '../data/sync'
import type { PoseSample } from '../ml/clip'
import { useFraming } from '../pose/useFraming'
import type { PoseFrame } from '../pose/usePoseTracking'
import { buildTeachPlan, estimateMinutes, IDLE_TEXT, TEACH, TWIST_TEXT, type Take } from '../teach/plan'
import { useTimedRecording } from '../teach/useTimedRecording'

const MIN_SAMPLES = 10

type Step = { kind: 'intro' } | { kind: 'teaching' } | { kind: 'done'; saved: number }

/**
 * "Teach me" mode at /teach: a guided session where a player records a few
 * takes of every action, shown only by name so I learn *their* interpretation.
 * Clips are trusted (the player chose the action), join their own guesser
 * straight away, and upload if sharing is on.
 */
export function TeachScreen() {
  const { framing, updateFraming } = useFraming()
  const { consent, setConsent } = useConsent()
  const [step, setStep] = useState<Step>({ kind: 'intro' })
  const [twists, setTwists] = useState(true)
  const [plan, setPlan] = useState<Take[]>([])
  const [index, setIndex] = useState(0)
  const [twistSkipped, setTwistSkipped] = useState(false)
  const [saved, setSaved] = useState(0)
  const [last, setLast] = useState<{ id: string; index: number } | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const take = plan[index]
  const variant = take && !twistSkipped ? take.variant : null

  const handleComplete = useCallback(
    async (samples: PoseSample[], aspect: number) => {
      if (!take) return
      if (samples.length < MIN_SAMPLES) {
        setMessage("I couldn't see you during that one. Let's try it again.")
        return
      }
      const clip = buildClip({
        actionId: take.actionId,
        source: 'teach',
        framingMode: framing.mode,
        aspect,
        samples,
        ...(variant ? { variant } : {}),
      })
      await saveClip(clip)
      setLast({ id: clip.id, index })
      setSaved((n) => n + 1)
      setMessage(null)
      setTwistSkipped(false)
      if (index + 1 >= plan.length) {
        setStep({ kind: 'done', saved: saved + 1 })
        void syncPendingClips()
      } else setIndex(index + 1)
    },
    [take, variant, framing.mode, index, plan.length, saved],
  )

  const recorder = useTimedRecording({ durationMs: TEACH.clipMs, countdownS: TEACH.countdownS, onComplete: (s, a) => void handleComplete(s, a) })
  const { onFrame: recorderOnFrame } = recorder
  const busy = recorder.phase.kind !== 'idle'
  const canRecord = step.kind === 'teaching' && !busy && !framing.current.issues.includes('no_person')

  const handleFrame = useCallback(
    (frame: PoseFrame) => {
      updateFraming(frame.landmarks, frame.aspect, frame.timestamp)
      recorderOnFrame(frame)
    },
    [updateFraming, recorderOnFrame],
  )

  const begin = () => {
    setPlan(buildTeachPlan({ twists }))
    setIndex(0)
    setSaved(0)
    setLast(null)
    setStep({ kind: 'teaching' })
  }

  const skipTake = useCallback(() => {
    if (busy || step.kind !== 'teaching') return
    setTwistSkipped(false)
    setMessage(null)
    if (index + 1 >= plan.length) {
      setStep({ kind: 'done', saved })
      void syncPendingClips()
    } else setIndex(index + 1)
  }, [busy, step.kind, index, plan.length, saved])

  const undo = async () => {
    if (!last || busy) return
    await deleteClip(last.id)
    setSaved((n) => n - 1)
    setIndex(last.index)
    setLast(null)
    setMessage('Removed. Have another go at that one.')
  }

  const finishEarly = () => {
    recorder.cancel()
    setStep({ kind: 'done', saved })
    void syncPendingClips()
  }

  useEffect(() => {
    if (step.kind !== 'teaching' || consent === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        e.preventDefault()
        if (canRecord) recorder.start()
      } else if (e.key === 'Escape') recorder.cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step.kind, consent, canRecord, recorder])

  const minutes = useMemo(() => estimateMinutes(buildTeachPlan({ twists: false }).length), [])

  return (
    <main className="screen">
      <header className="screen__header">
        <h1 className="logo">
          Mime<span>Mind</span>
        </h1>
        <p className="tagline">Teach me how you act.</p>
      </header>

      <CameraView onFrame={handleFrame}>
        {({ webcam, pose }) => {
          if (webcam.state === 'error') return <p className="notice notice--error">{webcam.message}</p>
          if (webcam.state === 'starting' || pose.state === 'loading') return <p className="notice">Starting up…</p>
          if (pose.state === 'error') return <p className="notice notice--error">{pose.message}</p>
          if (recorder.phase.kind === 'countdown') return <p className="countdown">{recorder.phase.remaining}</p>
          if (recorder.phase.kind === 'recording') {
            return (
              <>
                <span className="rec-badge">● Watching</span>
                <div className="rec-progress">
                  <div style={{ animationDuration: `${recorder.phase.durationMs}ms` }} />
                </div>
              </>
            )
          }
          return <FramingOverlay framing={framing} />
        }}
      </CameraView>

      {step.kind === 'intro' && (
        <section className="panel">
          <h2>Teach me your moves</h2>
          <p>
            I'll show you a sport, you act it out for 3 seconds, the way <em>you</em> would in charades. There's no right
            answer: I want to learn how different people mime things. It takes about {minutes} minutes, and you can stop
            any time.
          </p>
          <label className="share-toggle">
            <input type="checkbox" checked={twists} onChange={(e) => setTwists(e.target.checked)} />
            Variety challenges: sometimes I'll ask you to stand up, turn, or use your other hand. You can skip any of them.
          </label>
          {consent !== null && (
            <label className="share-toggle">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              Share the movement dots with me (never video)
            </label>
          )}
          <button className="btn btn--primary btn--big" onClick={begin} disabled={consent === null}>
            Start
          </button>
        </section>
      )}

      {step.kind === 'teaching' && take && (
        <section className="panel">
          <div className="teach__progress" aria-label={`Take ${index + 1} of ${plan.length}`}>
            <div style={{ width: `${(index / plan.length) * 100}%` }} />
          </div>
          <p className="muted small">
            {index + 1} / {plan.length}
          </p>
          <p className="hud__kicker">{take.actionId === IDLE_ID ? 'Take a breather' : 'Act out'}</p>
          <p className="teach__prompt">{take.actionId === IDLE_ID ? 'Nothing at all' : getAction(take.actionId).prompt}</p>
          {take.actionId === IDLE_ID && <p className="muted">{IDLE_TEXT}</p>}
          {variant && (
            <p className="teach__twist">
              {TWIST_TEXT[variant]}{' '}
              <button className="btn btn--small" onClick={() => setTwistSkipped(true)} disabled={busy}>
                Skip twist
              </button>
            </p>
          )}
          <div className="panel__row">
            <button className="btn btn--primary btn--big" onClick={recorder.start} disabled={!canRecord}>
              {busy ? 'Recording…' : 'Go'} <kbd>Space</kbd>
            </button>
            <button className="btn" onClick={skipTake} disabled={busy}>
              No idea, skip
            </button>
          </div>
          {message && <p className="warn">{message}</p>}
          <div className="panel__row">
            <button className="btn btn--small" onClick={() => void undo()} disabled={!last || busy}>
              Undo last take
            </button>
            <button className="btn btn--small" onClick={finishEarly}>
              Finish for now
            </button>
          </div>
        </section>
      )}

      {step.kind === 'done' && (
        <section className="panel">
          <h2>Thank you!</h2>
          <p>
            You taught me {step.saved} {step.saved === 1 ? 'move' : 'moves'}. I've already added them to what I know, so I
            should read you much better now.
          </p>
          <a className="btn btn--primary btn--big" href="/">
            Play a match
          </a>
        </section>
      )}

      {consent === null && <ConsentDialog onChoose={setConsent} />}
    </main>
  )
}
