import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { describe, expect, it } from 'vitest'
import { openDb } from './db'

describe('database upgrade v1 → v2', () => {
  it('keeps every existing clip and marks them confirmed', async () => {
    const name = 'upgrade-test'
    // Build a version-1 database exactly as milestone 2 shipped it.
    const v1 = new Dexie(name)
    v1.version(1).stores({ clips: 'id, actionId, source, createdAt, synced' })
    const old = { id: 'a', actionId: 'boxing', source: 'seed', createdAt: 1, synced: 0, times: new Float32Array([0, 33]), landmarks: new Float32Array(264).fill(0.5) }
    await v1.table('clips').bulkAdd([old, { ...old, id: 'b', actionId: 'rowing' }])
    v1.close()

    const v2 = openDb(name)
    const clips = await v2.clips.toArray()
    expect(clips.map((c) => c.id).sort()).toEqual(['a', 'b'])
    expect(clips.every((c) => c.confirmed === 1)).toBe(true)
    expect(clips[0]!.landmarks).toBeInstanceOf(Float32Array)
    expect(clips[0]!.landmarks[10]).toBeCloseTo(0.5)
    expect(await v2.clips.where('confirmed').equals(1).count()).toBe(2)
    v2.close()
  })
})
