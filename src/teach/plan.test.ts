import { describe, expect, it } from 'vitest'
import { ACTIONS, getAction } from '../config/actions'
import { buildTeachPlan, TEACH } from './plan'

/** Deterministic pseudo-random numbers for repeatable tests. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32
    return seed / 2 ** 32
  }
}

describe('buildTeachPlan', () => {
  it('covers every action the right number of times', () => {
    const plan = buildTeachPlan({ twists: true, random: seeded(1) })
    for (const a of ACTIONS) {
      const expected = a.id === 'idle' ? TEACH.idleTakes : TEACH.takesPerAction
      expect(plan.filter((t) => t.actionId === a.id)).toHaveLength(expected)
    }
  })

  it('has no twists when they are turned off', () => {
    expect(buildTeachPlan({ twists: false, random: seeded(2) }).every((t) => t.variant === null)).toBe(true)
  })

  it('always keeps at least one plain take per action, and never repeats a twist within an action', () => {
    for (let seed = 0; seed < 50; seed++) {
      const plan = buildTeachPlan({ twists: true, random: seeded(seed) })
      for (const a of ACTIONS) {
        const takes = plan.filter((t) => t.actionId === a.id)
        expect(takes.some((t) => t.variant === null)).toBe(true)
        const variants = takes.map((t) => t.variant).filter(Boolean)
        expect(new Set(variants).size).toBe(variants.length)
      }
    }
  })

  it('only suggests "other hand" for actions with a lead side, and only "standing" for idle', () => {
    for (let seed = 0; seed < 50; seed++) {
      for (const t of buildTeachPlan({ twists: true, random: seeded(seed) })) {
        if (t.variant === 'other_hand') expect(getAction(t.actionId).handed).toBe(true)
        if (t.actionId === 'idle' && t.variant) expect(t.variant).toBe('standing')
      }
    }
  })

  it('rarely puts the same action twice in a row', () => {
    const plan = buildTeachPlan({ twists: true, random: seeded(7) })
    const repeats = plan.filter((t, i) => i > 0 && t.actionId === plan[i - 1]!.actionId).length
    expect(repeats).toBeLessThanOrEqual(1)
  })
})
