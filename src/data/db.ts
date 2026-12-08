import Dexie, { type EntityTable } from 'dexie'
import type { ActionId } from '../config/actions'
import type { FramingMode } from '../pose/framing'

/** Bump when the stored clip format changes in a way old readers can't handle. */
export const CLIP_SCHEMA_VERSION = 2

/** seed = my record mode; play = a game round; teach = a player's guided "Teach me" session. */
export type ClipSource = 'seed' | 'play' | 'teach'

/** Optional twist asked for in teach mode, so its effect can be analysed later. */
export type ClipVariant = 'standing' | 'turn_left' | 'turn_right' | 'other_hand'

/** How the game round ended, for clips captured during play. */
export type ClipOutcome = 'correct' | 'timeout' | 'intro'

/** One recorded clip, stored locally in IndexedDB. */
export interface StoredClip {
  id: string
  actionId: ActionId
  /** 'seed' = recorded in record mode; 'play' = captured during a game round. */
  source: ClipSource
  /**
   * 1 = the label is trusted: seed clips, and play clips I guessed correctly.
   * 0 = unconfirmed: rounds where time ran out (maybe good acting I couldn't
   * read, maybe not) and idle clips from the countdown. These are kept and
   * uploaded, but the guesser ignores them until they're reviewed.
   */
  confirmed: 0 | 1
  /** For play clips: which part of the round this came from. */
  outcome?: ClipOutcome
  /** For teach clips: the twist the player accepted, if any. */
  variant?: ClipVariant
  framingMode: FramingMode
  /** Date.now() when recorded. */
  createdAt: number
  /** Video width / height at recording time (needed to undo MediaPipe's per-axis scaling). */
  aspect: number
  /** Average real camera frame rate during the clip. */
  captureFps: number
  durationMs: number
  frameCount: number
  /** Raw landmarks: see PackedSamples in clipCodec.ts. */
  times: Float32Array
  landmarks: Float32Array
  deviceId: string
  appVersion: string
  schemaVersion: number
  /** 0 = not uploaded yet, 1 = uploaded. Numbers, because IndexedDB can't index booleans. */
  synced: 0 | 1
}

export type ClipDb = Dexie & { clips: EntityTable<StoredClip, 'id'> }

/**
 * Opens the clip database, upgrading older versions in place.
 * Upgrades only ever add fields. Existing recordings are never removed.
 */
export function openDb(name: string): ClipDb {
  const d = new Dexie(name) as ClipDb
  d.version(1).stores({
    // Primary key first, then indexed fields.
    clips: 'id, actionId, source, createdAt, synced',
  })
  d.version(2)
    .stores({ clips: 'id, actionId, source, createdAt, synced, confirmed' })
    .upgrade((tx) =>
      // Every clip from before version 2 was recorded in record mode, so its label is trusted.
      tx
        .table('clips')
        .toCollection()
        .modify((c: Partial<StoredClip>) => {
          c.confirmed ??= 1
        }),
    )
  return d
}

export const db = openDb('mimemind')
