import { getAction, type ActionId } from '../config/actions'

/**
 * Everything I say during a match. Always first person, and never "MimeMind":
 * that's the app's name, not mine.
 */
const pick = <T,>(options: readonly T[]): T => options[Math.floor(Math.random() * options.length)]!

const name = (id: ActionId) => getAction(id).displayName

export const voice = {
  watching: () => pick(["I'm watching…", 'Show me…', 'Go on, act it out…', 'Tuning in…']),
  hunch: (id: ActionId) => `I sense… ${name(id)}?`,
  wrong: (id: ActionId) => pick([`Is it… ${name(id)}?`, `Hmm, ${name(id)}?`, `${capitalise(name(id))}? No…`]),
  correct: (id: ActionId) => `I think it's… ${name(id)}!`,
  skipped: (id: ActionId) => `Skipped! It was ${name(id)}.`,
  timeout: (id: ActionId) => `Time's up! I couldn't read ${name(id)}.`,
  lostYou: () => "I can't see you. Get back in the frame!",
}

function capitalise(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
