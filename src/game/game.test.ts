import { describe, expect, it } from 'vitest'
import { PLAYABLE_ACTIONS } from '../config/actions'
import type { Guess } from '../ml/knnDtw'
import { createMatch, endRound, MATCH, nextRound, pickPrompts, scoreRound, startActing, totalScore } from './match'
import { GuessSmoother } from './smoothing'

describe('scoreRound', () => {
  it('gives a bigger speed bonus for faster correct guesses', () => {
    expect(scoreRound('correct', 0, 30_000)).toBe(200)
    expect(scoreRound('correct', 15_000, 30_000)).toBe(150)
    expect(scoreRound('correct', 30_000, 30_000)).toBe(100)
  })

  it('penalises skips and gives nothing for timeouts', () => {
    expect(scoreRound('skipped', 5_000, 30_000)).toBe(MATCH.points.skip)
    expect(scoreRound('timeout', 30_000, 30_000)).toBe(0)
  })
})

describe('pickPrompts', () => {
  it('picks distinct playable actions, never idle', () => {
    const prompts = pickPrompts(10)
    expect(new Set(prompts).size).toBe(10)
    expect(prompts).not.toContain('idle')
    expect(pickPrompts(99)).toHaveLength(PLAYABLE_ACTIONS.length)
  })
})

describe('match flow', () => {
  it('runs intro → acting → round end → next round → finished', () => {
    let m = createMatch(3, 0, { roundMs: 30_000 })
    expect(m.phase.kind).toBe('intro')
    m = startActing(m, 3_000)
    m = endRound(m, 'correct', 9_000) // 6 s in → 100 + 80
    expect(m.results[0]!.points).toBe(180)
    m = nextRound(m, 11_500)
    expect(m.phase).toMatchObject({ kind: 'intro', round: 1 })
    m = endRound(startActing(m, 14_500), 'skipped', 16_000)
    m = endRound(startActing(nextRound(m, 18_500), 21_500), 'timeout', 60_000)
    expect(m.results.map((r) => r.outcome)).toEqual(['correct', 'skipped', 'timeout'])
    expect(m.results[2]!.timeMs).toBe(30_000) // capped at the round length
    expect(nextRound(m, 70_000).phase.kind).toBe('finished')
    expect(totalScore(m)).toBe(180 - 25)
  })

  it('uses the chosen round length, defaulting to 20 s', () => {
    expect(createMatch(3, 0).roundMs).toBe(MATCH.defaultRoundMs)
    expect(createMatch(3, 0, { roundMs: 15_000 }).roundMs).toBe(15_000)
    // Speed bonus scales with the round: 7.5 s into a 15 s round = half the bonus.
    const m = endRound(startActing(createMatch(3, 0, { roundMs: 15_000 }), 3_000), 'correct', 10_500)
    expect(m.results[0]!.points).toBe(150)
  })

  it('ignores out-of-order events', () => {
    const m = createMatch(3, 0)
    expect(endRound(m, 'correct', 1_000)).toBe(m) // can't end a round that hasn't started
  })
})

const guess = (pairs: [string, number][]): Guess => ({
  ranked: pairs.map(([actionId, p]) => ({ actionId: actionId as Guess['ranked'][number]['actionId'], p, distance: 0 })),
  motionEnergy: 1,
  idleByEnergy: false,
})

describe('GuessSmoother', () => {
  it('only commits once a guess is both confident and stable', () => {
    const s = new GuessSmoother()
    expect(s.update(guess([['archery', 0.9], ['rowing', 0.1]])).confident).toBeNull() // only once so far
    expect(s.update(guess([['archery', 0.9], ['rowing', 0.1]])).confident).toBe('archery')
  })

  it("isn't flipped by a single odd guess", () => {
    const s = new GuessSmoother()
    s.update(guess([['archery', 0.9], ['rowing', 0.1]]))
    s.update(guess([['archery', 0.9], ['rowing', 0.1]]))
    const r = s.update(guess([['rowing', 0.9], ['archery', 0.1]]))
    expect(r.ranked[0]!.actionId).toBe('archery')
  })

  it('never commits to idle', () => {
    const s = new GuessSmoother()
    s.update(guess([['idle', 1]]))
    const r = s.update(guess([['idle', 1]]))
    expect(r.confident).toBeNull()
    expect(r.hunch).toBeNull()
  })

  it('offers a hunch below the confidence bar', () => {
    const s = new GuessSmoother()
    const r = s.update(guess([['darts', 0.4], ['boxing', 0.35], ['idle', 0.25]]))
    expect(r.confident).toBeNull()
    expect(r.hunch).toBe('darts')
  })
})
