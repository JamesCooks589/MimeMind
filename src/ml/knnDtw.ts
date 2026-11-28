import { IDLE_ID, type ActionId } from '../config/actions'
import { SAMPLE_HZ, WINDOW_FRAMES } from '../config/pipeline'
import { UPPER_BODY } from '../pose/landmarks'
import { missingFraction, type Clip, type PoseSample } from './clip'
import { dtw } from './dtw'
import { normaliseClip } from './normalise'
import { resample } from './resample'
import { mirrorClip, motionEnergy, sliceClip, toSequence, type Sequence } from './sequence'

/** Settings for the kNN + DTW guesser. Tuned with scripts/evaluate-knn.ts. */
export const KNN = {
  /** DTW runs at SAMPLE_HZ / downsample (30 / 2 = 15 Hz): 4× cheaper, and it hides 15 vs 30 fps differences. */
  downsample: 2,
  /** Sakoe-Chiba band in DTW frames (6 at 15 Hz = 0.4 s of timing slack). */
  band: 6,
  /** Template windows start every this many 30 Hz frames (15 = 0.5 s). */
  templateStride: 15,
  /** Windows with more missing joints than this are skipped. */
  maxMissing: 0.5,
  /** Each action's distance = mean of its k closest source clips. */
  k: 2,
  /** Softmax temperature for turning distances into probabilities (smaller = more confident). */
  temperature: 0.04,
  /** Below this motion energy (shoulder widths per second) the player counts as idle. */
  idleEnergy: 0.25,
}

export interface TemplateSource {
  id: string
  actionId: ActionId
  aspect: number
  samples: readonly PoseSample[]
}

export interface Template {
  sourceId: string
  actionId: ActionId
  mirrored: boolean
  seq: Sequence
}

export interface Guess {
  /** Actions sorted by probability, highest first. */
  ranked: { actionId: ActionId; p: number; distance: number }[]
  motionEnergy: number
  /** True if the motion-energy shortcut decided "idle" without running DTW. */
  idleByEnergy: boolean
}

/** A normalised window → the sequence DTW compares, plus its motion energy. */
export function prepareWindow(window: Clip): { seq: Sequence; energy: number } | null {
  const normalised = normaliseClip(window)
  if (!normalised || missingFraction(normalised.clip) > KNN.maxMissing) return null
  return { seq: toSequence(normalised.clip, KNN.downsample), energy: motionEnergy(normalised.clip) }
}

/**
 * Cuts each recorded clip into overlapping 2 s windows (the same length the
 * live game looks at), normalises each one, and adds a mirrored copy for
 * left/right-handed versions.
 */
export function buildTemplates(sources: readonly TemplateSource[]): Template[] {
  const templates: Template[] = []
  for (const src of sources) {
    const first = src.samples[0]
    const last = src.samples[src.samples.length - 1]
    if (!first || !last) continue
    const frameCount = Math.floor(((last.t - first.t) * SAMPLE_HZ) / 1000) + 1
    const raw = resample(src.samples, { joints: UPPER_BODY, aspect: src.aspect, startT: first.t, frameCount, hz: SAMPLE_HZ })

    for (let start = 0; start + WINDOW_FRAMES <= frameCount; start += KNN.templateStride) {
      const normalised = normaliseClip(sliceClip(raw, start, WINDOW_FRAMES))
      if (!normalised || missingFraction(normalised.clip) > KNN.maxMissing) continue
      const base = { sourceId: src.id, actionId: src.actionId }
      templates.push({ ...base, mirrored: false, seq: toSequence(normalised.clip, KNN.downsample) })
      templates.push({ ...base, mirrored: true, seq: toSequence(mirrorClip(normalised.clip), KNN.downsample) })
    }
  }
  return templates
}

/**
 * k-nearest-neighbours over DTW distances.
 *
 * Every template is compared with the query. Each action gets the mean of its
 * k closest *source clips*: the best window per clip, so one clip's
 * overlapping windows can't outvote the others. Distances become
 * probabilities with a softmax: closer = likelier.
 */
export function classify(
  query: { seq: Sequence; energy: number },
  templates: readonly Template[],
  opts: { excludeSource?: string } = {},
): Guess {
  if (query.energy < KNN.idleEnergy) {
    return { ranked: [{ actionId: IDLE_ID, p: 1, distance: 0 }], motionEnergy: query.energy, idleByEnergy: true }
  }

  const bestPerSource = new Map<string, { actionId: ActionId; d: number }>()
  for (const t of templates) {
    if (t.sourceId === opts.excludeSource) continue
    const d = dtw(query.seq, t.seq, KNN.band)
    const prev = bestPerSource.get(t.sourceId)
    if (!prev || d < prev.d) bestPerSource.set(t.sourceId, { actionId: t.actionId, d })
  }

  const perAction = new Map<ActionId, number[]>()
  for (const { actionId, d } of bestPerSource.values()) {
    const list = perAction.get(actionId) ?? []
    list.push(d)
    perAction.set(actionId, list)
  }
  const distances = [...perAction].map(([actionId, ds]) => {
    ds.sort((a, b) => a - b)
    const top = ds.slice(0, KNN.k)
    return { actionId, distance: top.reduce((a, b) => a + b, 0) / top.length }
  })
  distances.sort((a, b) => a.distance - b.distance)

  const best = distances[0]?.distance ?? 0
  const weights = distances.map((d) => Math.exp(-(d.distance - best) / KNN.temperature))
  const total = weights.reduce((a, b) => a + b, 0)
  return {
    ranked: distances.map((d, i) => ({ ...d, p: weights[i]! / total })),
    motionEnergy: query.energy,
    idleByEnergy: false,
  }
}
