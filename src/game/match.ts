import { PLAYABLE_ACTIONS, type ActionId } from '../config/actions'

export const MATCH = {
  minRounds: 3,
  maxRounds: 10,
  defaultRounds: 5,
  /** Round lengths offered in the lobby. Shorter rounds hurt less while I can't read everyone yet. */
  roundOptionsMs: [15_000, 20_000, 30_000],
  defaultRoundMs: 20_000,
  /** Prompt shown with a countdown before acting starts. */
  introMs: 3_000,
  /** How long the round result stays up. */
  roundEndMs: 2_500,
  points: { correct: 100, maxSpeedBonus: 100, skip: -25 },
}

export type RoundOutcome = 'correct' | 'skipped' | 'timeout'

export interface RoundResult {
  actionId: ActionId
  outcome: RoundOutcome
  /** Time from acting start to the outcome. */
  timeMs: number
  points: number
}

export type MatchPhase =
  | { kind: 'intro'; round: number; until: number }
  | { kind: 'acting'; round: number; startedAt: number }
  | { kind: 'roundEnd'; round: number; result: RoundResult; until: number }
  | { kind: 'finished' }

export interface Match {
  prompts: ActionId[]
  roundMs: number
  results: RoundResult[]
  phase: MatchPhase
}

/** Points for a round: a correct guess earns a base plus a speed bonus that shrinks linearly to 0 at the buzzer. */
export function scoreRound(outcome: RoundOutcome, timeMs: number, roundMs: number): number {
  if (outcome === 'skipped') return MATCH.points.skip
  if (outcome === 'timeout') return 0
  const remaining = Math.max(0, Math.min(1, 1 - timeMs / roundMs))
  return MATCH.points.correct + Math.round(MATCH.points.maxSpeedBonus * remaining)
}

/** `rounds` distinct prompts in random order (Fisher–Yates shuffle). */
export function pickPrompts(rounds: number, random: () => number = Math.random): ActionId[] {
  const ids = PLAYABLE_ACTIONS.map((a) => a.id)
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[ids[i], ids[j]] = [ids[j]!, ids[i]!]
  }
  return ids.slice(0, Math.min(rounds, ids.length))
}

export function createMatch(
  rounds: number,
  now: number,
  { roundMs = MATCH.defaultRoundMs, random }: { roundMs?: number; random?: () => number } = {},
): Match {
  return {
    prompts: pickPrompts(rounds, random),
    roundMs,
    results: [],
    phase: { kind: 'intro', round: 0, until: now + MATCH.introMs },
  }
}

export function startActing(m: Match, now: number): Match {
  if (m.phase.kind !== 'intro') return m
  return { ...m, phase: { kind: 'acting', round: m.phase.round, startedAt: now } }
}

export function endRound(m: Match, outcome: RoundOutcome, now: number): Match {
  if (m.phase.kind !== 'acting') return m
  const timeMs = Math.min(now - m.phase.startedAt, m.roundMs)
  const result: RoundResult = {
    actionId: m.prompts[m.phase.round]!,
    outcome,
    timeMs,
    points: scoreRound(outcome, timeMs, m.roundMs),
  }
  return {
    ...m,
    results: [...m.results, result],
    phase: { kind: 'roundEnd', round: m.phase.round, result, until: now + MATCH.roundEndMs },
  }
}

export function nextRound(m: Match, now: number): Match {
  if (m.phase.kind !== 'roundEnd') return m
  const round = m.phase.round + 1
  if (round >= m.prompts.length) return { ...m, phase: { kind: 'finished' } }
  return { ...m, phase: { kind: 'intro', round, until: now + MATCH.introMs } }
}

export function totalScore(m: Match): number {
  return m.results.reduce((sum, r) => sum + r.points, 0)
}
