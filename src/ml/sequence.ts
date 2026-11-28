import { LM } from '../pose/landmarks'
import type { Clip } from './clip'

/**
 * Joints the DTW guesser compares, with how much each one counts.
 * Wrists carry most of a mime; elbows add the arm shape; the head and
 * shoulders capture leaning and body turns. The Pose model's 3 hand points
 * are left out: they're noisy (see the palm test) and mostly repeat the wrist.
 */
export const DTW_JOINTS = [
  { lm: LM.nose, weight: 0.5 },
  { lm: LM.leftShoulder, weight: 0.5 },
  { lm: LM.rightShoulder, weight: 0.5 },
  { lm: LM.leftElbow, weight: 1 },
  { lm: LM.rightElbow, weight: 1 },
  { lm: LM.leftWrist, weight: 1.5 },
  { lm: LM.rightWrist, weight: 1.5 },
] as const

export const DTW_WEIGHTS = Float32Array.from(DTW_JOINTS, (j) => j.weight)

/** A compact sequence of the DTW joints: xy[(frame * K + k) * 2 + 0/1], mask[frame * K + k]. */
export interface Sequence {
  frames: number
  hz: number
  xy: Float32Array
  mask: Uint8Array
}

/** Picks the DTW joints out of a normalised clip, keeping every `step`-th frame (step 2: 30 Hz → 15 Hz). */
export function toSequence(clip: Clip, step = 1): Sequence {
  const K = DTW_JOINTS.length
  const J = clip.joints.length
  const slots = DTW_JOINTS.map(({ lm }) => {
    const s = clip.joints.indexOf(lm)
    if (s < 0) throw new Error(`Clip is missing joint ${lm}`)
    return s
  })
  const frames = Math.ceil(clip.frameCount / step)
  const xy = new Float32Array(frames * K * 2)
  const mask = new Uint8Array(frames * K)
  for (let f = 0; f < frames; f++) {
    const src = f * step
    for (let k = 0; k < K; k++) {
      const i = src * J + slots[k]!
      if (!clip.mask[i]) continue
      const o = f * K + k
      xy[o * 2] = clip.xy[i * 2]!
      xy[o * 2 + 1] = clip.xy[i * 2 + 1]!
      mask[o] = 1
    }
  }
  return { frames, hz: clip.hz / step, xy, mask }
}

/** Frames [start, start + count) of a clip. */
export function sliceClip(clip: Clip, start: number, count: number): Clip {
  const J = clip.joints.length
  return {
    hz: clip.hz,
    frameCount: count,
    joints: clip.joints,
    xy: clip.xy.slice(start * J * 2, (start + count) * J * 2),
    mask: clip.mask.slice(start * J, (start + count) * J),
  }
}

const MIRROR_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [LM.leftEyeInner, LM.rightEyeInner],
  [LM.leftEye, LM.rightEye],
  [LM.leftEyeOuter, LM.rightEyeOuter],
  [LM.leftEar, LM.rightEar],
  [LM.mouthLeft, LM.mouthRight],
  [LM.leftShoulder, LM.rightShoulder],
  [LM.leftElbow, LM.rightElbow],
  [LM.leftWrist, LM.rightWrist],
  [LM.leftPinky, LM.rightPinky],
  [LM.leftIndex, LM.rightIndex],
  [LM.leftThumb, LM.rightThumb],
  [LM.leftHip, LM.rightHip],
  [LM.leftKnee, LM.rightKnee],
  [LM.leftAnkle, LM.rightAnkle],
  [LM.leftHeel, LM.rightHeel],
  [LM.leftFootIndex, LM.rightFootIndex],
]
const MIRROR = new Map<number, number>()
for (const [a, b] of MIRROR_PAIRS) {
  MIRROR.set(a, b)
  MIRROR.set(b, a)
}

/**
 * Left/right mirror of a normalised clip (centred on the shoulders, so x → −x).
 * Left and right joints swap too: a mirrored right hand becomes a left hand.
 * This turns a right-handed tennis serve into a left-handed one.
 */
export function mirrorClip(clip: Clip): Clip {
  const J = clip.joints.length
  const partner = clip.joints.map((lm) => clip.joints.indexOf(MIRROR.get(lm) ?? lm))
  const out: Clip = { ...clip, xy: new Float32Array(clip.xy.length), mask: new Uint8Array(clip.mask.length) }
  for (let f = 0; f < clip.frameCount; f++) {
    for (let j = 0; j < J; j++) {
      const p = partner[j]!
      if (p < 0) continue
      const src = f * J + p
      const dst = f * J + j
      out.mask[dst] = clip.mask[src]!
      out.xy[dst * 2] = -clip.xy[src * 2]!
      out.xy[dst * 2 + 1] = clip.xy[src * 2 + 1]!
    }
  }
  return out
}

/**
 * Average speed of the wrists and elbows, in shoulder widths per second.
 * Near zero means the player is barely moving, so it's idle without needing DTW.
 */
export function motionEnergy(clip: Clip): number {
  const J = clip.joints.length
  const slots = [LM.leftWrist, LM.rightWrist, LM.leftElbow, LM.rightElbow].map((lm) => clip.joints.indexOf(lm))
  let total = 0
  let n = 0
  for (let f = 1; f < clip.frameCount; f++) {
    for (const s of slots) {
      if (s < 0) continue
      const a = (f - 1) * J + s
      const b = f * J + s
      if (!clip.mask[a] || !clip.mask[b]) continue
      total += Math.hypot(clip.xy[b * 2]! - clip.xy[a * 2]!, clip.xy[b * 2 + 1]! - clip.xy[a * 2 + 1]!)
      n++
    }
  }
  return n ? (total / n) * clip.hz : 0
}
