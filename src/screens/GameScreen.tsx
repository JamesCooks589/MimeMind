import { useCallback, useEffect, useRef, useState } from 'react'
import { CameraView } from '../components/CameraView'
import { ConsentDialog } from '../components/ConsentDialog'
import { FramingOverlay } from '../components/FramingOverlay'
import { GuessMeter } from '../components/GuessMeter'
import { getAction, IDLE_ID, type ActionId } from '../config/actions'
import { SAMPLE_HZ, WINDOW_FRAMES } from '../config/pipeline'
import { buildClip, deleteClip, saveClip } from '../data/clips'
import { useConsent } from '../data/consent'
import type { StoredClip } from '../data/db'
import { syncPendingClips } from '../data/sync'
import {
  createMatch,
  endRound,
  MATCH,
  nextRound,
  startActing,
  totalScore,
  type Match,
  type RoundOutcome,
} from '../game/match'
import { clipsForRound, type CapturedClip } from '../game/roundCapture'
import { GuessSmoother, type Ranked } from '../game/smoothing'
import { useGuesser } from '../game/useGuesser'
import { voice } from '../game/voice'
import type { PoseSample } from '../ml/clip'
import { prepareWindow } from '../ml/knnDtw'
import { latestWindow } from '../ml/resample'
import { UPPER_BODY } from '../pose/landmarks'
import { PoseBuffer } from '../pose/poseBuffer'
import { useFraming } from '../pose/useFraming'
import type { PoseFrame } from '../pose/usePoseTracking'

/** How often I guess while the player acts (5 per second). */
const GUESS_INTERVAL_MS = 200
/** After a wrong guess, don't repeat that same guess for this long. */
const WRONG_COOLDOWN_MS = 3000
/** Keep a wrong-guess line on screen at least this long before replacing it. */
const LINE_HOLD_MS = 1500

type Tone = 'watching' | 'hunch' | 'wrong' | 'correct'
interface Live {
  ranked: Ranked[]
  line: string
  tone: Tone
}

const IDLE_LIVE: Live = { ranked: [], line: '', tone: 'watching' }

export function GameScreen() {
  const { framing, updateFraming } = useFraming()
  const { status: guesser, guess, addClips, removeClips } = useGuesser()
  const { consent, setConsent } = useConsent()

  const [mode, setMode] = useState<'lobby' | 'playing'>('lobby')
  const [rounds, setRounds] = useState(MATCH.defaultRounds)
  const [roundMs, setRoundMs] = useState(MATCH.defaultRoundMs)
  const [match, setMatchState] = useState<Match | null>(null)
  const [live, setLive] = useState<Live>(IDLE_LIVE)
  const [now, setNow] = useState(() => performance.now())
  /** Acting clips saved per round (for the optional "bad acting" button), and rounds the player flagged. */
  const [roundClips, setRoundClips] = useState<Record<number, string[]>>({})
  const [flagged, setFlagged] = useState<ReadonlySet<number>>(new Set())

  const matchRef = useRef<Match | null>(null)
  const bufferRef = useRef(new PoseBuffer())
  const smootherRef = useRef(new GuessSmoother())
  const lastGuessAt = useRef(0)
  const cooldowns = useRef(new Map<ActionId, number>())
  const lineHoldUntil = useRef(0)
  /** Everything seen during the current round's countdown and acting phase (for play-to-record). */
  const roundSamples = useRef<PoseSample[]>([])
  const aspectRef = useRef(16 / 9)
  const framingModeRef = useRef(framing.mode)
  useEffect(() => {
    framingModeRef.current = framing.mode
  }, [framing.mode])

  const setMatch = useCallback((update: (m: Match | null) => Match | null) => {
    const next = update(matchRef.current)
    matchRef.current = next
    setMatchState(next)
  }, [])

  /** Play-to-record: store this round's clips locally. Confirmed ones join the guesser immediately. */
  const saveRoundClips = useCallback(
    async (captured: CapturedClip[], round: number) => {
      try {
        const saved: StoredClip[] = []
        for (const c of captured) {
          const clip = buildClip({
            actionId: c.actionId,
            source: 'play',
            framingMode: framingModeRef.current,
            aspect: aspectRef.current,
            samples: c.samples,
            confirmed: c.confirmed,
            outcome: c.outcome,
          })
          await saveClip(clip)
          saved.push(clip)
        }
        addClips(saved.filter((c) => c.confirmed === 1))
        const acting = saved.filter((c) => c.outcome !== 'intro').map((c) => c.id)
        if (acting.length) setRoundClips((prev) => ({ ...prev, [round]: acting }))
      } catch (err) {
        console.warn('[record] could not save round clips', err) // never let storage problems break the game
      }
    },
    [addClips],
  )

  const finishRound = useCallback(
    (outcome: RoundOutcome) => {
      const m = matchRef.current
      if (!m || m.phase.kind !== 'acting') return
      const t = performance.now()
      const round = m.phase.round
      const captured = clipsForRound({
        prompt: m.prompts[round]!,
        outcome,
        actingStartT: m.phase.startedAt,
        endT: t,
        samples: roundSamples.current,
      })
      void saveRoundClips(captured, round)
      setMatch((mm) => (mm ? endRound(mm, outcome, t) : mm))
    },
    [setMatch, saveRoundClips],
  )

  /** Applies one guess from the worker to the live display, and ends the round if I got it. */
  const handleGuess = useCallback(
    (result: Parameters<GuessSmoother['update']>[0], round: number) => {
      const m = matchRef.current
      if (!m || m.phase.kind !== 'acting' || m.phase.round !== round) return // round moved on meanwhile
      const prompt = m.prompts[round]!
      const t = performance.now()
      const { ranked, confident, hunch } = smootherRef.current.update(result)
      const shown = ranked.filter((r) => r.actionId !== IDLE_ID).slice(0, 3)

      if (confident === prompt) {
        setLive({ ranked: shown, line: voice.correct(prompt), tone: 'correct' })
        finishRound('correct')
        return
      }
      if (confident && t >= (cooldowns.current.get(confident) ?? 0)) {
        cooldowns.current.set(confident, t + WRONG_COOLDOWN_MS)
        lineHoldUntil.current = t + LINE_HOLD_MS
        setLive({ ranked: shown, line: voice.wrong(confident), tone: 'wrong' })
        return
      }
      if (t < lineHoldUntil.current) {
        setLive((l) => ({ ...l, ranked: shown }))
        return
      }
      if (hunch) setLive({ ranked: shown, line: voice.hunch(hunch), tone: 'hunch' })
      else setLive((l) => ({ ranked: shown, line: l.tone === 'watching' && l.line ? l.line : voice.watching(), tone: 'watching' }))
    },
    [finishRound],
  )

  const handleFrame = useCallback(
    ({ landmarks, timestamp, aspect }: PoseFrame) => {
      updateFraming(landmarks, aspect, timestamp)
      aspectRef.current = aspect
      if (landmarks) bufferRef.current.push({ t: timestamp, landmarks })

      const m = matchRef.current
      if (landmarks && (m?.phase.kind === 'intro' || m?.phase.kind === 'acting')) {
        roundSamples.current.push({ t: timestamp, landmarks })
      }
      if (!m || m.phase.kind !== 'acting' || timestamp - lastGuessAt.current < GUESS_INTERVAL_MS) return
      lastGuessAt.current = timestamp

      const window = latestWindow(bufferRef.current.all, {
        joints: UPPER_BODY,
        aspect,
        endT: timestamp,
        frameCount: WINDOW_FRAMES,
        hz: SAMPLE_HZ,
      })
      const prepared = prepareWindow(window)
      if (!prepared) {
        // Not enough of the player seen yet (round just started) or they've left the frame.
        if (!landmarks && performance.now() >= lineHoldUntil.current) setLive((l) => ({ ...l, line: voice.lostYou(), tone: 'watching' }))
        return
      }
      const round = m.phase.round
      void guess(prepared.seq, prepared.energy)?.then((r) => r && handleGuess(r.guess, round))
    },
    [updateFraming, guess, handleGuess],
  )

  // Phase timers: intro → acting → round end → next round / results.
  const phase = match?.phase
  useEffect(() => {
    if (!phase) return
    const t = performance.now()
    if (phase.kind === 'intro') {
      roundSamples.current = []
      const id = setTimeout(() => {
        // Fresh start for the round: forget movement from the countdown and the last round.
        bufferRef.current.clear()
        smootherRef.current.reset()
        cooldowns.current.clear()
        lineHoldUntil.current = 0
        setLive({ ranked: [], line: voice.watching(), tone: 'watching' })
        setMatch((m) => (m ? startActing(m, performance.now()) : m))
      }, phase.until - t)
      return () => clearTimeout(id)
    }
    if (phase.kind === 'acting') {
      const length = matchRef.current?.roundMs ?? MATCH.defaultRoundMs
      const id = setTimeout(() => finishRound('timeout'), phase.startedAt + length - t)
      return () => clearTimeout(id)
    }
    if (phase.kind === 'roundEnd') {
      const id = setTimeout(() => setMatch((m) => (m ? nextRound(m, performance.now()) : m)), phase.until - t)
      return () => clearTimeout(id)
    }
  }, [phase, setMatch, finishRound])

  // A finished match is the results screen.
  const screen = mode === 'playing' && match?.phase.kind === 'finished' ? 'results' : mode

  // Clock for the countdown and timer displays.
  useEffect(() => {
    if (screen !== 'playing') return
    const id = setInterval(() => setNow(performance.now()), 100)
    return () => clearInterval(id)
  }, [screen])

  // Upload pending play clips (if sharing is on) when the app opens, when the connection
  // comes back, and whenever the player leaves the results screen.
  useEffect(() => {
    void syncPendingClips()
    const onOnline = () => void syncPendingClips()
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [])

  const startMatch = useCallback(() => {
    void syncPendingClips()
    setRoundClips({})
    setFlagged(new Set())
    setLive(IDLE_LIVE)
    setMatch(() => createMatch(rounds, performance.now(), { roundMs }))
    setMode('playing')
  }, [rounds, roundMs, setMatch])

  const skip = useCallback(() => {
    if (matchRef.current?.phase.kind === 'acting') finishRound('skipped')
  }, [finishRound])

  const flagRound = useCallback(
    (round: number) => {
      const ids = roundClips[round]
      if (!ids) return
      removeClips(ids)
      void Promise.all(ids.map(deleteClip))
      setFlagged((prev) => new Set(prev).add(round))
    },
    [roundClips, removeClips],
  )

  // Play can be pressed from anywhere (e.g. leaning in to the keyboard); the match itself
  // only starts once the player is properly in the box.
  const [waiting, setWaiting] = useState(false)
  const canPlay = guesser.state === 'ready' && consent !== null
  const requestStart = useCallback(() => {
    if (framing.ready) startMatch()
    else setWaiting(true)
  }, [framing.ready, startMatch])
  useEffect(() => {
    if (!waiting || !framing.ready) return
    const id = setTimeout(() => {
      setWaiting(false)
      startMatch()
    }, 0)
    return () => clearTimeout(id)
  }, [waiting, framing.ready, startMatch])

  // Keyboard: S skips during a match; Space/Enter starts one from the lobby or results,
  // so you don't have to lean out of the box to reach the mouse.
  useEffect(() => {
    if (consent === null) return // the consent dialog handles its own keys
    const onKey = (e: KeyboardEvent) => {
      if (screen === 'playing') {
        if (e.key === 's' || e.key === 'S') skip()
        return
      }
      if (e.key === 'Escape') setWaiting(false)
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault() // stops a focused button also "clicking" and starting twice
        if (canPlay) requestStart()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [screen, skip, canPlay, requestStart, consent])

  return (
    <main className="screen">
      <header className="screen__header">
        <h1 className="logo">
          Mime<span>Mind</span>
        </h1>
        <p className="tagline">Act it out. I'll read your mind.</p>
      </header>

      <CameraView onFrame={handleFrame}>
        {({ webcam, pose }) => {
          if (webcam.state === 'error') return <p className="notice notice--error">{webcam.message}</p>
          if (webcam.state === 'starting') return <p className="notice">Waking up your camera…</p>
          if (pose.state === 'error') return <p className="notice notice--error">{pose.message}</p>
          if (pose.state === 'loading') return <p className="notice">Tuning in to your movements…</p>
          if (screen !== 'playing' || !match)
            return (
              <>
                <FramingOverlay framing={framing} />
                {waiting && (
                  <div className="hud__center">
                    <p className="hud__kicker">Ready when you are</p>
                    <p className="hud__prompt">Step into the box and we'll begin.</p>
                  </div>
                )}
              </>
            )
          return <MatchHud match={match} live={live} now={now} onSkip={skip} />
        }}
      </CameraView>

      {screen === 'lobby' && (
        <section className="panel">
          <div className="panel__row">
            <span className="panel__label">Prompts</span>
            <div className="segmented" role="radiogroup" aria-label="Number of prompts">
              {Array.from({ length: MATCH.maxRounds - MATCH.minRounds + 1 }, (_, i) => i + MATCH.minRounds).map((n) => (
                <button key={n} role="radio" aria-checked={n === rounds} className={n === rounds ? 'is-active' : ''} onClick={() => setRounds(n)}>
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="panel__row">
            <span className="panel__label">Seconds</span>
            <div className="segmented" role="radiogroup" aria-label="Seconds per prompt">
              {MATCH.roundOptionsMs.map((ms) => (
                <button key={ms} role="radio" aria-checked={ms === roundMs} className={ms === roundMs ? 'is-active' : ''} onClick={() => setRoundMs(ms)}>
                  {ms / 1000}
                </button>
              ))}
            </div>
          </div>
          {waiting ? (
            <button className="btn btn--big" onClick={() => setWaiting(false)}>
              Cancel <kbd>Esc</kbd>
            </button>
          ) : (
            <button className="btn btn--primary btn--big" onClick={requestStart} disabled={!canPlay}>
              Play <kbd>Space</kbd>
            </button>
          )}
          <p className="muted small">
            {guesser.state === 'loading' && 'Loading my memories…'}
            {guesser.state === 'error' && `Something went wrong: ${guesser.message}`}
            {waiting && "Waiting for you to step back into the box. I'll start the countdown as soon as you're in."}
            {canPlay && !waiting && `Ready. I've studied ${guesser.clips} examples. You act, I guess. ${roundMs / 1000} seconds per prompt.`}
          </p>
          <a className="teach-link" href="/teach">
            New here? <strong>Teach me your moves</strong> (under 10 minutes) and I'll read you much better.
          </a>
          {consent !== null && (
            <label className="share-toggle">
              <input type="checkbox" checked={consent} onChange={(e) => {
                setConsent(e.target.checked)
                if (e.target.checked) void syncPendingClips()
              }} />
              Share the movement dots from my rounds to help improve guessing (never video)
            </label>
          )}
        </section>
      )}

      {screen === 'results' && match && (
        <section className="panel">
          <h2 className="results__score">
            {totalScore(match)} <span className="muted">points</span>
          </h2>
          <p className="muted small">Flubbed one? Mark it as bad acting and I won't learn from it.</p>
          <ol className="results__list">
            {match.results.map((r, i) => (
              <li key={i} className={`results__item results__item--${r.outcome}`}>
                <span>{getAction(r.actionId).prompt}</span>
                <span className="muted">
                  {r.outcome === 'correct' ? `read in ${(r.timeMs / 1000).toFixed(1)} s` : r.outcome === 'skipped' ? 'skipped' : 'time ran out'}
                </span>
                <strong>{r.points > 0 ? `+${r.points}` : r.points}</strong>
                {roundClips[i] && (
                  <button className="btn btn--small results__flag" onClick={() => flagRound(i)} disabled={flagged.has(i)}>
                    {flagged.has(i) ? 'Removed' : 'Bad acting'}
                  </button>
                )}
              </li>
            ))}
          </ol>
          <div className="panel__row">
            <button className="btn btn--primary" onClick={requestStart} disabled={!canPlay || waiting}>
              {waiting ? 'Step into the box…' : <>Play again <kbd>Space</kbd></>}
            </button>
            <button
              className="btn"
              onClick={() => {
                void syncPendingClips()
                setWaiting(false)
                setMode('lobby')
              }}
            >
              Change settings
            </button>
          </div>
        </section>
      )}

      {consent === null && <ConsentDialog onChoose={setConsent} />}
    </main>
  )
}

function MatchHud({ match, live, now, onSkip }: { match: Match; live: Live; now: number; onSkip: () => void }) {
  const { phase } = match
  if (phase.kind === 'finished') return null
  const prompt = getAction(match.prompts[phase.round]!)
  const header = (
    <div className="hud__top">
      <span className="hud__pill">
        {phase.round + 1} / {match.prompts.length}
      </span>
      <span className="hud__pill">{totalScore(match)} pts</span>
    </div>
  )

  if (phase.kind === 'intro') {
    const secs = Math.max(1, Math.ceil((phase.until - now) / 1000))
    return (
      <>
        {header}
        <div className="hud__center">
          <p className="hud__kicker">Act out</p>
          <p className="hud__prompt">{prompt.prompt}</p>
          <p className="hud__countdown">{secs}</p>
        </div>
      </>
    )
  }

  if (phase.kind === 'roundEnd') {
    const { result } = phase
    const title = result.outcome === 'correct' ? voice.correct(result.actionId) : result.outcome === 'skipped' ? voice.skipped(result.actionId) : voice.timeout(result.actionId)
    return (
      <>
        {header}
        <div className={`hud__center hud__result hud__result--${result.outcome}`}>
          <p className="hud__prompt">{title}</p>
          <p className="hud__points">{result.points > 0 ? `+${result.points}` : result.points}</p>
        </div>
      </>
    )
  }

  const remaining = Math.max(0, match.roundMs - (now - phase.startedAt))
  return (
    <>
      {header}
      <div className="hud__prompt-card">
        <span className="hud__kicker">Act out</span>
        <strong>{prompt.prompt}</strong>
      </div>
      <div className="hud__timer" aria-label={`${Math.ceil(remaining / 1000)} seconds left`}>
        <div style={{ width: `${(remaining / match.roundMs) * 100}%` }} className={remaining < match.roundMs * 0.25 ? 'is-low' : ''} />
      </div>
      <div className="hud__bottom">
        <div className="hud__guess">
          <p className={`bubble bubble--${live.tone}`}>{live.line || voice.watching()}</p>
          <GuessMeter ranked={live.ranked} />
        </div>
        <button className="btn hud__skip" onClick={onSkip}>
          Skip <kbd>S</kbd>
        </button>
      </div>
    </>
  )
}
