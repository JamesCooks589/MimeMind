import { readConsent } from './consent'
import { db, type StoredClip } from './db'
import { roundedArrays } from './exportImport'

/**
 * Uploads play and teach clips to Supabase in the background.
 *
 * It uses Supabase's REST API (PostgREST) with plain fetch instead of the
 * supabase-js library: insert-only uploads need one POST, so the dependency
 * isn't worth it. The anon key is public by design. The database only allows
 * inserts, never reads (row-level security), and checks payload sizes.
 */
const URL = import.meta.env.VITE_SUPABASE_URL
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY

export const syncConfigured = Boolean(URL && KEY)

const BATCH = 5
/** A friendly client-side cap. It's not security (the client can't enforce that), just a guard against bugs looping uploads. */
const DAILY_LIMIT = 300
const LIMIT_KEY = 'mimemind.uploadsToday'

/** Column names match supabase/schema.sql. */
export function toRow(c: StoredClip) {
  const { times, landmarks } = roundedArrays(c)
  return {
    id: c.id,
    device_id: c.deviceId,
    action_id: c.actionId,
    source: c.source,
    confirmed: c.confirmed === 1,
    outcome: c.outcome ?? null,
    variant: c.variant ?? null,
    framing_mode: c.framingMode,
    aspect: c.aspect,
    capture_fps: c.captureFps,
    duration_ms: c.durationMs,
    frame_count: c.frameCount,
    app_version: c.appVersion,
    schema_version: c.schemaVersion,
    recorded_at: new Date(c.createdAt).toISOString(),
    times,
    landmarks,
  }
}

function uploadsToday(): { date: string; count: number } {
  const date = new Date().toISOString().slice(0, 10)
  try {
    const saved = JSON.parse(localStorage.getItem(LIMIT_KEY) ?? 'null') as { date: string; count: number } | null
    return saved?.date === date ? saved : { date, count: 0 }
  } catch {
    return { date, count: 0 }
  }
}

let running: Promise<number> | null = null

/** Uploads pending play clips if sharing is on. Returns how many were uploaded. Safe to call often. */
export function syncPendingClips(): Promise<number> {
  running ??= doSync().finally(() => {
    running = null
  })
  return running
}

async function doSync(): Promise<number> {
  if (!syncConfigured || readConsent() !== true || !navigator.onLine) return 0
  // Players' own clips only. My record-mode seed clips already ship with the app.
  const pending = await db.clips.where('synced').equals(0).filter((c) => c.source === 'play' || c.source === 'teach').toArray()
  let uploaded = 0
  const quota = uploadsToday()

  for (let i = 0; i < pending.length && quota.count < DAILY_LIMIT; i += BATCH) {
    const batch = pending.slice(i, i + BATCH)
    const res = await fetch(`${URL}/rest/v1/clips`, {
      method: 'POST',
      headers: {
        apikey: KEY!,
        // Legacy anon keys are JWTs and also go in Authorization; newer sb_publishable_ keys only go in apikey.
        ...(KEY!.startsWith('eyJ') ? { Authorization: `Bearer ${KEY}` } : {}),
        'Content-Type': 'application/json',
        // Don't send the rows back: the table can't be read by the public anyway.
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(batch.map(toRow)),
    }).catch(() => null)

    // 409 = these ids are already uploaded (e.g. a previous attempt succeeded but the tab closed).
    if (!res || (!res.ok && res.status !== 409)) {
      if (res) console.warn('[sync] upload failed', res.status, await res.text().catch(() => ''))
      break // try again on the next sync
    }
    await db.clips.bulkUpdate(batch.map((c) => ({ key: c.id, changes: { synced: 1 as const } })))
    uploaded += batch.length
    quota.count += batch.length
    try {
      localStorage.setItem(LIMIT_KEY, JSON.stringify(quota))
    } catch {
      // ignore
    }
  }
  return uploaded
}
