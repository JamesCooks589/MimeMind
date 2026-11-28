import { IDLE_ID, type ActionId } from '../config/actions'
import type { ClipOutcome } from '../data/db'
import type { PoseSample } from '../ml/clip'
import type { RoundOutcome } from './match'

/**
 * Play-to-record: which parts of a round become training clips.
 *
 * The prompt is the label, so nothing needs asking:
 * - correct → the 3 s leading up to my correct guess, confirmed (the movement proved the label)
 * - timeout → the last 3 s of the round, unconfirmed (good acting I couldn't read, or not:
 *   these are the most valuable clips, but they're reviewed before the guesser uses them)
 * - skipped → nothing (a skip usually means "no idea how to act this")
 * - every round → the end of the countdown as an unconfirmed idle clip (people
 *   stand, think and fidget while they read the prompt)
 */
export const CAPTURE = {
  clipMs: 3000,
  introIdleMs: 2500,
  /** Clips shorter than this, or with fewer samples, aren't worth keeping. */
  minSpanMs: 1500,
  minSamples: 10,
}

export interface CapturedClip {
  actionId: ActionId
  confirmed: 0 | 1
  outcome: ClipOutcome
  samples: PoseSample[]
}

function between(samples: readonly PoseSample[], from: number, to: number): PoseSample[] {
  return samples.filter((s) => s.t >= from && s.t <= to)
}

function usable(samples: readonly PoseSample[]): boolean {
  const first = samples[0]
  const last = samples[samples.length - 1]
  return samples.length >= CAPTURE.minSamples && !!first && !!last && last.t - first.t >= CAPTURE.minSpanMs
}

export function clipsForRound(round: {
  prompt: ActionId
  outcome: RoundOutcome
  /** When acting started and when the round ended (same clock as the samples). */
  actingStartT: number
  endT: number
  /** Everything captured during the countdown and the acting phase. */
  samples: readonly PoseSample[]
}): CapturedClip[] {
  const { prompt, outcome, actingStartT, endT, samples } = round
  const clips: CapturedClip[] = []

  const idle = between(samples, actingStartT - CAPTURE.introIdleMs, actingStartT)
  if (usable(idle)) clips.push({ actionId: IDLE_ID, confirmed: 0, outcome: 'intro', samples: idle })

  if (outcome !== 'skipped') {
    // Never reach back into the countdown: that's not acting.
    const acting = between(samples, Math.max(actingStartT, endT - CAPTURE.clipMs), endT)
    if (usable(acting)) {
      clips.push({ actionId: prompt, confirmed: outcome === 'correct' ? 1 : 0, outcome, samples: acting })
    }
  }
  return clips
}
