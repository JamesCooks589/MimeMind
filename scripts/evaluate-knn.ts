/**
 * Leave-one-out evaluation of the kNN + DTW guesser on the seed clips.
 *
 * For every clip, each of its 2 s windows is guessed using all the *other*
 * clips as templates. The clip being tested is excluded, otherwise it would
 * just find itself. This estimates how well I'd guess a new recording of the
 * same person.
 *
 * Usage: npm run eval:knn [path/to/clips.json]
 */
import { readFileSync } from 'node:fs'
import { ACTIONS, IDLE_ID, type ActionId } from '../src/config/actions'
import { SAMPLE_HZ, WINDOW_FRAMES } from '../src/config/pipeline'
import { unpackSamples } from '../src/data/clipCodec'
import { fromExport } from '../src/data/exportImport'
import { buildTemplates, classify, KNN, prepareWindow, type TemplateSource } from '../src/ml/knnDtw'
import { resample } from '../src/ml/resample'
import { sliceClip } from '../src/ml/sequence'
import { UPPER_BODY } from '../src/pose/landmarks'
import type { PoseSample } from '../src/ml/clip'

const file = process.argv[2] ?? 'public/seed/seed-clips.json'
const clips = fromExport(JSON.parse(readFileSync(file, 'utf8')))
const sources: (TemplateSource & { captureFps: number })[] = clips.map((c) => ({
  id: c.id,
  actionId: c.actionId,
  aspect: c.aspect,
  samples: unpackSamples(c),
  captureFps: c.captureFps,
}))

function windowsOf(samples: readonly PoseSample[], aspect: number) {
  const first = samples[0]!
  const last = samples[samples.length - 1]!
  const frameCount = Math.floor(((last.t - first.t) * SAMPLE_HZ) / 1000) + 1
  const raw = resample(samples, { joints: UPPER_BODY, aspect, startT: first.t, frameCount, hz: SAMPLE_HZ })
  const out = []
  for (let s = 0; s + WINDOW_FRAMES <= frameCount; s += KNN.templateStride) {
    const w = prepareWindow(sliceClip(raw, s, WINDOW_FRAMES))
    if (w) out.push(w)
  }
  return out
}

const t0 = performance.now()
const templates = buildTemplates(sources)
console.log(`${clips.length} clips → ${templates.length} templates (incl. mirrored) in ${(performance.now() - t0).toFixed(0)} ms\n`)

const ids = ACTIONS.map((a) => a.id)
type Result = { truth: ActionId; guess: ActionId; fps: number; energy: number; ms: number; p: number; margin: number }

function run(label: string, prep: (s: (typeof sources)[number]) => readonly PoseSample[], idleShortcut: boolean) {
  const saved = KNN.idleEnergy
  if (!idleShortcut) KNN.idleEnergy = -1
  const results: Result[] = []
  for (const src of sources) {
    for (const w of windowsOf(prep(src), src.aspect)) {
      const t = performance.now()
      const g = classify(w, templates, { excludeSource: src.id })
      results.push({
        truth: src.actionId,
        guess: g.ranked[0]!.actionId,
        fps: src.captureFps,
        energy: w.energy,
        ms: performance.now() - t,
        p: g.ranked[0]!.p,
        margin: g.ranked[0]!.p - (g.ranked[1]?.p ?? 0),
      })
    }
  }
  KNN.idleEnergy = saved
  const acc = results.filter((r) => r.truth === r.guess).length / results.length
  const ms = results.reduce((a, r) => a + r.ms, 0) / results.length
  console.log(`${label}: ${(acc * 100).toFixed(1)}% of ${results.length} windows correct · ${ms.toFixed(1)} ms per guess`)
  return results
}

const main = run('DTW only (no idle shortcut)', (s) => s.samples, false)
run('DTW + motion-energy idle shortcut', (s) => s.samples, true)

// Confound check: make 30 fps clips look like 15 fps by dropping every other frame.
const thirty = sources.filter((s) => s.captureFps > 22)
const decimated = run(
  '30 fps clips decimated to 15 fps',
  (s) => (s.captureFps > 22 ? s.samples.filter((_, i) => i % 2 === 0) : s.samples),
  false,
).filter((r) => r.fps > 22)
const original30 = main.filter((r) => r.fps > 22)
const accOf = (rs: Result[]) => ((rs.filter((r) => r.truth === r.guess).length / rs.length) * 100).toFixed(1)
console.log(`  → the ${thirty.length} clips at 30 fps: ${accOf(original30)}% as recorded vs ${accOf(decimated)}% decimated\n`)

console.log('Per action (DTW only):')
const rows = ids.map((id) => {
  const rs = main.filter((r) => r.truth === id)
  const confusions = new Map<string, number>()
  for (const r of rs) if (r.guess !== id) confusions.set(r.guess, (confusions.get(r.guess) ?? 0) + 1)
  const top = [...confusions].sort((a, b) => b[1] - a[1]).slice(0, 2)
  const energies = rs.map((r) => r.energy).sort((a, b) => a - b)
  const pct = (q: number) => energies[Math.floor(q * (energies.length - 1))]!.toFixed(2)
  return {
    action: id,
    accuracy: `${accOf(rs)}%`,
    windows: rs.length,
    'mistaken for': top.map(([g, n]) => `${g} ×${n}`).join(', '),
    'energy p10/median': `${pct(0.1)} / ${pct(0.5)}`,
  }
})
console.table(rows)

const idleEnergies = main.filter((r) => r.truth === IDLE_ID).map((r) => r.energy)
const actionEnergies = main.filter((r) => r.truth !== IDLE_ID).map((r) => r.energy)
const below = (xs: number[], t: number) => ((xs.filter((x) => x < t).length / xs.length) * 100).toFixed(0)
console.log(`\nMotion energy below ${KNN.idleEnergy}: idle ${below(idleEnergies, KNN.idleEnergy)}% · actions ${below(actionEnergies, KNN.idleEnergy)}%`)

// Calibration: if I only commit when the top probability is at least t, how often am I right, and how often do I commit?
console.log('\nConfidence calibration (action windows, top guess is not idle):')
const acting = main.filter((r) => r.truth !== IDLE_ID && r.guess !== IDLE_ID)
console.table(
  [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.7].map((t) => {
    const committed = acting.filter((r) => r.p >= t)
    const right = committed.filter((r) => r.truth === r.guess).length
    return {
      'commit if p ≥': t,
      'windows committed': `${((committed.length / acting.length) * 100).toFixed(0)}%`,
      'right when committed': committed.length ? `${((right / committed.length) * 100).toFixed(1)}%` : '-',
    }
  }),
)
const pq = (xs: number[], q: number) => xs.sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))]!.toFixed(2)
const correctP = acting.filter((r) => r.truth === r.guess).map((r) => r.p)
const wrongP = acting.filter((r) => r.truth !== r.guess).map((r) => r.p)
console.log(`Top probability when right: median ${pq(correctP, 0.5)} · when wrong: median ${pq(wrongP, 0.5)}, p90 ${pq(wrongP, 0.9)}`)
