import { describe, expect, it } from 'vitest'
import { LM, UPPER_BODY } from '../pose/landmarks'
import { seatedPlayer } from '../test/poseFixtures'
import type { PoseSample } from './clip'
import { dtw } from './dtw'
import { buildTemplates, classify, prepareWindow } from './knnDtw'
import { normaliseClip } from './normalise'
import { resample } from './resample'
import { mirrorClip, motionEnergy, toSequence } from './sequence'

/** A player whose right wrist moves in a circle (period `periodMs`) or a vertical line. */
function acting(kind: 'circle' | 'updown', periodMs: number, durationMs = 3000, fps = 30): PoseSample[] {
  const out: PoseSample[] = []
  for (let i = 0; i * (1000 / fps) <= durationMs; i++) {
    const t = (i * 1000) / fps
    const phase = (2 * Math.PI * t) / periodMs
    const lm = seatedPlayer()
    const dx = kind === 'circle' ? 0.08 * Math.cos(phase) : 0
    const dy = kind === 'circle' ? 0.08 * Math.sin(phase) : 0.12 * Math.sin(phase)
    lm[LM.rightWrist] = { x: 0.34 + dx, y: 0.45 + dy, z: 0, visibility: 1 }
    lm[LM.rightElbow] = { x: 0.32 + dx / 2, y: 0.65 + dy / 2, z: 0, visibility: 1 }
    out.push({ t, landmarks: lm })
  }
  return out
}

function windowOf(samples: PoseSample[]) {
  const raw = resample(samples, { joints: UPPER_BODY, aspect: 1, startT: 0, frameCount: 60, hz: 30 })
  return prepareWindow(raw)!
}

describe('dtw', () => {
  it('is zero for identical sequences and small for the same motion at a different speed', () => {
    const a = windowOf(acting('circle', 1000))
    const slower = windowOf(acting('circle', 1200))
    const other = windowOf(acting('updown', 1000))
    expect(dtw(a.seq, a.seq, 6)).toBeCloseTo(0)
    expect(dtw(a.seq, slower.seq, 6)).toBeLessThan(dtw(a.seq, other.seq, 6))
  })
})

describe('mirrorClip', () => {
  it('swaps left and right joints and flips x', () => {
    const raw = resample(acting('updown', 1000), { joints: UPPER_BODY, aspect: 1, startT: 0, frameCount: 10, hz: 30 })
    const clip = normaliseClip(raw)!.clip
    const m = mirrorClip(clip)
    const slot = (lm: number) => clip.joints.indexOf(lm)
    const rw = slot(LM.rightWrist)
    const lw = slot(LM.leftWrist)
    expect(m.xy[lw * 2]).toBeCloseTo(-clip.xy[rw * 2]!)
    expect(m.xy[lw * 2 + 1]).toBeCloseTo(clip.xy[rw * 2 + 1]!)
    expect(mirrorClip(m).xy).toEqual(clip.xy)
  })
})

describe('motionEnergy', () => {
  it('is near zero when still and larger when moving', () => {
    const still = Array.from({ length: 61 }, (_, i) => ({ t: (i * 1000) / 30, landmarks: seatedPlayer() }))
    const rawStill = resample(still, { joints: UPPER_BODY, aspect: 1, startT: 0, frameCount: 60, hz: 30 })
    expect(motionEnergy(normaliseClip(rawStill)!.clip)).toBeCloseTo(0)
    expect(windowOf(acting('circle', 1000)).energy).toBeGreaterThan(0.5)
  })
})

describe('classify', () => {
  it('picks the action whose examples move the same way, even at a different speed', () => {
    const templates = buildTemplates([
      { id: 'c1', actionId: 'swimming', aspect: 1, samples: acting('circle', 1000) },
      { id: 'c2', actionId: 'swimming', aspect: 1, samples: acting('circle', 900) },
      { id: 'u1', actionId: 'weightlifting', aspect: 1, samples: acting('updown', 1000) },
      { id: 'u2', actionId: 'weightlifting', aspect: 1, samples: acting('updown', 1100) },
    ])
    expect(templates.length).toBeGreaterThan(0)
    expect(templates.filter((t) => t.mirrored).length).toBe(templates.length / 2)

    const circleGuess = classify(windowOf(acting('circle', 1150)), templates)
    expect(circleGuess.ranked[0]!.actionId).toBe('swimming')
    const upDownGuess = classify(windowOf(acting('updown', 1250)), templates)
    expect(upDownGuess.ranked[0]!.actionId).toBe('weightlifting')
    expect(upDownGuess.ranked.reduce((s, r) => s + r.p, 0)).toBeCloseTo(1)
  })

  it('says idle straight away when the player is barely moving', () => {
    const still = Array.from({ length: 61 }, (_, i) => ({ t: (i * 1000) / 30, landmarks: seatedPlayer() }))
    const g = classify(windowOf(still), [])
    expect(g.idleByEnergy).toBe(true)
    expect(g.ranked[0]!.actionId).toBe('idle')
  })

  it('supports leaving one clip out (used for evaluation)', () => {
    const templates = buildTemplates([{ id: 'only', actionId: 'swimming', aspect: 1, samples: acting('circle', 1000) }])
    expect(classify(windowOf(acting('circle', 1000)), templates, { excludeSource: 'only' }).ranked).toEqual([])
  })
})

describe('toSequence', () => {
  it('downsamples 30 Hz to 15 Hz', () => {
    const raw = resample(acting('circle', 1000), { joints: UPPER_BODY, aspect: 1, startT: 0, frameCount: 60, hz: 30 })
    const seq = toSequence(normaliseClip(raw)!.clip, 2)
    expect(seq.frames).toBe(30)
    expect(seq.hz).toBe(15)
  })
})
