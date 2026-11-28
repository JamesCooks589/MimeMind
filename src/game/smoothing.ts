import { IDLE_ID, type ActionId } from '../config/actions'
import type { Guess } from '../ml/knnDtw'

/** Tuning for turning a stream of raw guesses into announcements. */
export const SMOOTHING = {
  /** Average this many recent guesses (~5 per second, so 4 ≈ 0.8 s). */
  history: 4,
  /**
   * Smoothed probability needed before I commit to a guess. Chosen from
   * `npm run eval:knn` calibration: at ≥ 0.35 the top guess is right 98.3% of
   * the time and commits on 81% of windows. 0.55 was no more accurate (98.8%)
   * but only committed on 55%, which made me hesitate.
   */
  confident: 0.35,
  /** …and it must have been the top guess this many times in a row. */
  stableFor: 2,
  /** Above this I mention a hunch ("I sense… archery?") without committing. */
  hunch: 0.2,
}

export interface Ranked {
  actionId: ActionId
  p: number
}

/**
 * Averages the last few guesses so one odd window can't flip my answer, and
 * decides when I'm sure enough to say something.
 */
export class GuessSmoother {
  private recent: Map<ActionId, number>[] = []
  private streakId: ActionId | null = null
  private streak = 0

  reset(): void {
    this.recent = []
    this.streakId = null
    this.streak = 0
  }

  /** Adds a raw guess. Returns the smoothed ranking and whether the top guess is a confident one. */
  update(guess: Guess): { ranked: Ranked[]; confident: ActionId | null; hunch: ActionId | null } {
    this.recent.push(new Map(guess.ranked.map((r) => [r.actionId, r.p])))
    if (this.recent.length > SMOOTHING.history) this.recent.shift()

    const totals = new Map<ActionId, number>()
    for (const probs of this.recent) for (const [id, p] of probs) totals.set(id, (totals.get(id) ?? 0) + p)
    const ranked = [...totals]
      .map(([actionId, sum]) => ({ actionId, p: sum / this.recent.length }))
      .sort((a, b) => b.p - a.p)

    const top = ranked[0]
    if (top && top.actionId === this.streakId) this.streak++
    else {
      this.streakId = top?.actionId ?? null
      this.streak = 1
    }

    const isAction = top !== undefined && top.actionId !== IDLE_ID
    const confident =
      isAction && top.p >= SMOOTHING.confident && this.streak >= SMOOTHING.stableFor && this.recent.length >= SMOOTHING.stableFor
        ? top.actionId
        : null
    const hunch = isAction && !confident && top.p >= SMOOTHING.hunch ? top.actionId : null
    return { ranked, confident, hunch }
  }
}
