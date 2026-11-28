import { DTW_WEIGHTS, type Sequence } from './sequence'

/** Cost for comparing two frames that share too few visible joints to compare fairly. */
const MISSING_COST = 1.5
/** At least this share of the total joint weight must be visible in both frames. */
const MIN_SHARED_WEIGHT = 0.4

const TOTAL_WEIGHT = DTW_WEIGHTS.reduce((a, b) => a + b, 0)

/**
 * Distance between frame i of `a` and frame j of `b`: the weighted average,
 * over joints seen in both, of how far apart each joint is (in shoulder widths).
 */
export function frameDistance(a: Sequence, i: number, b: Sequence, j: number): number {
  const K = DTW_WEIGHTS.length
  let sum = 0
  let wsum = 0
  for (let k = 0; k < K; k++) {
    const ia = i * K + k
    const ib = j * K + k
    if (!a.mask[ia] || !b.mask[ib]) continue
    const w = DTW_WEIGHTS[k]!
    const dx = a.xy[ia * 2]! - b.xy[ib * 2]!
    const dy = a.xy[ia * 2 + 1]! - b.xy[ib * 2 + 1]!
    sum += w * Math.sqrt(dx * dx + dy * dy) // not Math.hypot: it's several times slower in V8, and this is the hot loop
    wsum += w
  }
  return wsum >= MIN_SHARED_WEIGHT * TOTAL_WEIGHT ? sum / wsum : MISSING_COST
}

let scratch = new Float64Array(0)

/**
 * Dynamic Time Warping distance between two sequences.
 *
 * DTW finds the cheapest way to line the two up, letting either one "wait"
 * (repeat a frame) so a slow punch can match a fast one. It fills a grid where
 * cell (i, j) = distance(frame i, frame j) + the cheapest way to reach it from
 * (i−1, j), (i, j−1) or (i−1, j−1). The bottom-right cell is the total.
 *
 * `band` is a Sakoe-Chiba band: frames more than `band` steps apart in time
 * are never matched. It's faster, and it stops silly alignments, like the first
 * frame of a punch matching the last frame of another.
 *
 * The result is divided by the sequence lengths, so it's an average per-step
 * distance in shoulder widths, comparable between sequences.
 */
export function dtw(a: Sequence, b: Sequence, band: number): number {
  const n = a.frames
  const m = b.frames
  const w = Math.max(band, Math.abs(n - m))
  const cols = m + 1
  if (scratch.length < (n + 1) * cols) scratch = new Float64Array((n + 1) * cols)
  const D = scratch
  D.fill(Infinity, 0, (n + 1) * cols)
  D[0] = 0

  for (let i = 1; i <= n; i++) {
    const jStart = Math.max(1, i - w)
    const jEnd = Math.min(m, i + w)
    for (let j = jStart; j <= jEnd; j++) {
      const cost = frameDistance(a, i - 1, b, j - 1)
      const up = D[(i - 1) * cols + j]!
      const left = D[i * cols + j - 1]!
      const diag = D[(i - 1) * cols + j - 1]!
      D[i * cols + j] = cost + Math.min(up, left, diag)
    }
  }
  return D[n * cols + m]! / (n + m)
}
