import { describe, expect, it } from 'vitest'
import { seatedPlayer } from '../test/poseFixtures'
import type { PoseSample } from '../ml/clip'
import { clipsForRound } from './roundCapture'

/** 30 fps samples from `from` to `to` ms. */
function samples(from: number, to: number): PoseSample[] {
  const out: PoseSample[] = []
  for (let t = from; t <= to; t += 1000 / 30) out.push({ t, landmarks: seatedPlayer() })
  return out
}

// Countdown from 0–3000 ms, acting from 3000 ms.
const base = { prompt: 'archery' as const, actingStartT: 3000, samples: samples(0, 20_000) }

describe('clipsForRound', () => {
  it('saves a confirmed clip of the 3 s before a correct guess, plus an idle clip from the countdown', () => {
    const clips = clipsForRound({ ...base, outcome: 'correct', endT: 10_000 })
    const acting = clips.find((c) => c.actionId === 'archery')!
    expect(acting.confirmed).toBe(1)
    expect(acting.outcome).toBe('correct')
    expect(acting.samples[0]!.t).toBeGreaterThanOrEqual(7000)
    expect(acting.samples[acting.samples.length - 1]!.t).toBeLessThanOrEqual(10_000)

    const idle = clips.find((c) => c.actionId === 'idle')!
    expect(idle.confirmed).toBe(0)
    expect(idle.samples[0]!.t).toBeGreaterThanOrEqual(500)
    expect(idle.samples[idle.samples.length - 1]!.t).toBeLessThanOrEqual(3000)
  })

  it('saves timeouts as unconfirmed', () => {
    const clips = clipsForRound({ ...base, outcome: 'timeout', endT: 33_000, samples: samples(0, 33_000) })
    expect(clips.find((c) => c.actionId === 'archery')).toMatchObject({ confirmed: 0, outcome: 'timeout' })
  })

  it('saves nothing from the acting phase of a skipped round', () => {
    const clips = clipsForRound({ ...base, outcome: 'skipped', endT: 8000 })
    expect(clips.map((c) => c.actionId)).toEqual(['idle'])
  })

  it("doesn't reach back into the countdown for a very quick guess", () => {
    const clips = clipsForRound({ ...base, outcome: 'correct', endT: 5000 })
    const acting = clips.find((c) => c.actionId === 'archery')!
    expect(acting.samples[0]!.t).toBeGreaterThanOrEqual(3000)
  })

  it('skips clips that are too short or where I barely saw the player', () => {
    expect(clipsForRound({ ...base, outcome: 'correct', endT: 4000 }).find((c) => c.actionId === 'archery')).toBeUndefined()
    expect(clipsForRound({ ...base, outcome: 'correct', endT: 10_000, samples: [] })).toEqual([])
  })
})
