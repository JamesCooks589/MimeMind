import { ACTIONS, IDLE_ID, type Action, type ActionId } from '../config/actions'
import type { ClipVariant } from '../data/db'

/**
 * "Teach me" session plan: a few takes of every action in random order.
 *
 * Why these choices:
 * - The first take of each action is always plain, to capture the player's own
 *   natural interpretation (the most important data).
 * - Later takes may come with an optional twist (stand up, turn, other hand),
 *   adding the variety one person normally wouldn't think to give. Players can
 *   turn twists off, or skip any single one.
 * - "Other hand" is only suggested for actions with a lead side (archery,
 *   darts…), never for symmetric ones like rowing.
 */
export const TEACH = {
  takesPerAction: 3,
  idleTakes: 3,
  /** Chance that a non-first take gets a twist (when twists are on). */
  twistChance: 0.5,
  clipMs: 3000,
  countdownS: 3,
}

export interface Take {
  actionId: ActionId
  variant: ClipVariant | null
}

/** Twist instructions, in my voice. Left/right are the player's own (the camera view is mirrored, so it matches). */
export const TWIST_TEXT: Record<ClipVariant, string> = {
  standing: 'Stand up for this one, so I can see all of you.',
  turn_left: 'Turn a little to your left this time.',
  turn_right: 'Turn a little to your right this time.',
  other_hand: 'Lead with your other hand this time.',
}

export const IDLE_TEXT = "Don't act. Just be yourself for a few seconds: think, fidget, look around."

function twistsFor(action: Action): ClipVariant[] {
  if (action.id === IDLE_ID) return ['standing']
  return action.handed ? ['standing', 'turn_left', 'turn_right', 'other_hand'] : ['standing', 'turn_left', 'turn_right']
}

function shuffle<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[items[i], items[j]] = [items[j]!, items[i]!]
  }
  return items
}

export function buildTeachPlan({ twists, random = Math.random }: { twists: boolean; random?: () => number }): Take[] {
  const takes: Take[] = []
  for (const action of ACTIONS) {
    const count = action.id === IDLE_ID ? TEACH.idleTakes : TEACH.takesPerAction
    const available = shuffle(twistsFor(action), random)
    for (let i = 0; i < count; i++) {
      const variant = twists && i > 0 && available.length > 0 && random() < TEACH.twistChance ? available.pop()! : null
      takes.push({ actionId: action.id, variant })
    }
  }
  return spreadOut(shuffle(takes, random))
}

/** Reorders so the same action rarely comes twice in a row (more varied, and less boring). */
function spreadOut(takes: Take[]): Take[] {
  for (let i = 1; i < takes.length; i++) {
    if (takes[i]!.actionId !== takes[i - 1]!.actionId) continue
    const swap = takes.findIndex((t, j) => j > i && t.actionId !== takes[i - 1]!.actionId && t.actionId !== takes[i + 1]?.actionId)
    if (swap > 0) [takes[i], takes[swap]] = [takes[swap]!, takes[i]!]
  }
  return takes
}

/** Rough session length, for the intro screen (reading + countdown + recording per take). */
export function estimateMinutes(takes: number): number {
  return Math.max(1, Math.round((takes * (2.5 + TEACH.countdownS + TEACH.clipMs / 1000)) / 60))
}
