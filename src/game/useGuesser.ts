import { useCallback, useEffect, useRef, useState } from 'react'
import { db, type StoredClip } from '../data/db'
import { fromExport } from '../data/exportImport'
import type { Guess } from '../ml/knnDtw'
import type { Sequence } from '../ml/sequence'
import type { GuesserClip, WorkerRequest, WorkerResponse } from '../ml/guesser.worker'

export const SEED_URL = '/seed/seed-clips.json'

export type GuesserStatus =
  | { state: 'loading' }
  | { state: 'ready'; templates: number; clips: number }
  | { state: 'error'; message: string }

/**
 * Loads the example clips (the bundled seed set, plus anything recorded in
 * this browser) into the guesser worker, and exposes `guess()`.
 * Only one guess is in flight at a time. If one is still running, `guess()` returns null.
 */
export function useGuesser() {
  const [status, setStatus] = useState<GuesserStatus>({ state: 'loading' })
  const workerRef = useRef<Worker | null>(null)
  const pending = useRef<{ id: number; resolve: (g: { guess: Guess; ms: number } | null) => void } | null>(null)
  const nextId = useRef(1)

  useEffect(() => {
    const worker = new Worker(new URL('../ml/guesser.worker.ts', import.meta.url), { type: 'module' })
    workerRef.current = worker
    let cancelled = false

    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data
      if (msg.type === 'ready') setStatus({ state: 'ready', templates: msg.templates, clips: msg.clips })
      else if (msg.type === 'error') {
        console.error('[guesser]', msg.message)
        if (pending.current) {
          pending.current.resolve(null)
          pending.current = null
        } else setStatus({ state: 'error', message: msg.message })
      } else if (pending.current?.id === msg.id) {
        pending.current.resolve({ guess: msg.guess, ms: msg.ms })
        pending.current = null
      }
    }

    void (async () => {
      try {
        const res = await fetch(SEED_URL)
        if (!res.ok) throw new Error(`Couldn't load example clips (${res.status})`)
        const seed = fromExport(await res.json())
        // Clips recorded in this browser join the seed set (new actions work straight away).
        // Unconfirmed play clips (timeouts, countdown idle) wait for review instead.
        const local = await db.clips
          .filter((c) => c.confirmed !== 0)
          .toArray()
          .catch(() => [] as StoredClip[])
        const byId = new Map([...seed, ...local].map((c) => [c.id, c]))
        if (cancelled) return
        const clips = [...byId.values()].map(({ id, actionId, aspect, times, landmarks }) => ({ id, actionId, aspect, times, landmarks }))
        worker.postMessage({ type: 'init', clips } satisfies WorkerRequest)
      } catch (err) {
        if (!cancelled) setStatus({ state: 'error', message: err instanceof Error ? err.message : String(err) })
      }
    })()

    return () => {
      cancelled = true
      worker.terminate()
      workerRef.current = null
      pending.current?.resolve(null)
      pending.current = null
    }
  }, [])

  const guess = useCallback((seq: Sequence, energy: number): Promise<{ guess: Guess; ms: number } | null> | null => {
    const worker = workerRef.current
    if (!worker || pending.current) return null
    const id = nextId.current++
    return new Promise((resolve) => {
      pending.current = { id, resolve }
      worker.postMessage({ type: 'classify', id, seq, energy } satisfies WorkerRequest)
    })
  }, [])

  const addClips = useCallback((clips: GuesserClip[]) => {
    const slim = clips.map(({ id, actionId, aspect, times, landmarks }) => ({ id, actionId, aspect, times, landmarks }))
    workerRef.current?.postMessage({ type: 'add', clips: slim } satisfies WorkerRequest)
  }, [])

  const removeClips = useCallback((ids: string[]) => {
    workerRef.current?.postMessage({ type: 'remove', ids } satisfies WorkerRequest)
  }, [])

  return { status, guess, addClips, removeClips }
}
