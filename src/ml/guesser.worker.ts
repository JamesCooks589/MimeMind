/**
 * Runs the kNN + DTW guesser off the main thread, so comparing against ~1,000
 * templates never makes the camera feed stutter.
 */
import { unpackSamples } from '../data/clipCodec'
import type { StoredClip } from '../data/db'
import { buildTemplates, classify, type Guess, type Template } from './knnDtw'
import type { Sequence } from './sequence'

export type WorkerRequest =
  | { type: 'init'; clips: Pick<StoredClip, 'id' | 'actionId' | 'aspect' | 'times' | 'landmarks'>[] }
  | { type: 'classify'; id: number; seq: Sequence; energy: number }

export type WorkerResponse =
  | { type: 'ready'; templates: number; clips: number }
  | { type: 'result'; id: number; guess: Guess; ms: number }
  | { type: 'error'; message: string }

const scope = self as unknown as {
  postMessage(msg: WorkerResponse): void
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null
}

let templates: Template[] = []

scope.onmessage = (e) => {
  const msg = e.data
  try {
    if (msg.type === 'init') {
      templates = buildTemplates(
        msg.clips.map((c) => ({ id: c.id, actionId: c.actionId, aspect: c.aspect, samples: unpackSamples(c) })),
      )
      scope.postMessage({ type: 'ready', templates: templates.length, clips: msg.clips.length })
    } else {
      const t0 = performance.now()
      const guess = classify({ seq: msg.seq, energy: msg.energy }, templates)
      scope.postMessage({ type: 'result', id: msg.id, guess, ms: performance.now() - t0 })
    }
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}
