/**
 * Runs the kNN + DTW guesser off the main thread, so comparing against ~1,000
 * templates never makes the camera feed stutter.
 */
import { unpackSamples } from '../data/clipCodec'
import type { StoredClip } from '../data/db'
import { buildTemplates, classify, type Guess, type Template } from './knnDtw'
import type { Sequence } from './sequence'

export type GuesserClip = Pick<StoredClip, 'id' | 'actionId' | 'aspect' | 'times' | 'landmarks'>

export type WorkerRequest =
  | { type: 'init'; clips: GuesserClip[] }
  /** New confirmed clips from play: they join the examples straight away. */
  | { type: 'add'; clips: GuesserClip[] }
  /** Clips the player flagged as bad acting. */
  | { type: 'remove'; ids: string[] }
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
let clipCount = 0

const toTemplates = (clips: GuesserClip[]) =>
  buildTemplates(clips.map((c) => ({ id: c.id, actionId: c.actionId, aspect: c.aspect, samples: unpackSamples(c) })))

scope.onmessage = (e) => {
  const msg = e.data
  try {
    if (msg.type === 'init') {
      templates = toTemplates(msg.clips)
      clipCount = msg.clips.length
      scope.postMessage({ type: 'ready', templates: templates.length, clips: clipCount })
    } else if (msg.type === 'add') {
      const known = new Set(templates.map((t) => t.sourceId))
      const fresh = msg.clips.filter((c) => !known.has(c.id))
      templates = templates.concat(toTemplates(fresh))
      clipCount += fresh.length
      scope.postMessage({ type: 'ready', templates: templates.length, clips: clipCount })
    } else if (msg.type === 'remove') {
      const ids = new Set(msg.ids)
      const before = new Set(templates.map((t) => t.sourceId)).size
      templates = templates.filter((t) => !ids.has(t.sourceId))
      clipCount -= before - new Set(templates.map((t) => t.sourceId)).size
      scope.postMessage({ type: 'ready', templates: templates.length, clips: clipCount })
    } else {
      const t0 = performance.now()
      const guess = classify({ seq: msg.seq, energy: msg.energy }, templates)
      scope.postMessage({ type: 'result', id: msg.id, guess, ms: performance.now() - t0 })
    }
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}
