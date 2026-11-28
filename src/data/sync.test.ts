import { describe, expect, it } from 'vitest'
import { seatedPlayer } from '../test/poseFixtures'
import { buildClip } from './clips'
import { toRow } from './sync'

describe('toRow', () => {
  it('matches the shape the Supabase CHECK constraints expect', () => {
    const samples = Array.from({ length: 45 }, (_, i) => ({ t: i * 66.7, landmarks: seatedPlayer() }))
    const clip = buildClip({ actionId: 'darts', source: 'play', framingMode: 'sitting', aspect: 16 / 9, samples, confirmed: 0, outcome: 'timeout' })
    const row = toRow(clip)
    expect(row.frame_count).toBe(45)
    expect(row.times).toHaveLength(row.frame_count)
    expect(row.landmarks).toHaveLength(row.frame_count * 132)
    expect(row.confirmed).toBe(false)
    expect(row.outcome).toBe('timeout')
    expect(row.action_id).toMatch(/^[a-z0-9_]{1,40}$/)
    expect(() => new Date(row.recorded_at).toISOString()).not.toThrow()
  })
})
