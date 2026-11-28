import { FramingCheckScreen } from './screens/FramingCheckScreen'
import { GameScreen } from './screens/GameScreen'
import { RecordScreen } from './screens/RecordScreen'

/**
 * Minimal path-based routing. There are only a few screens, so a router
 * library isn't worth it yet. /record and /framing are dev tools and aren't linked anywhere.
 */
export default function App() {
  const path = window.location.pathname.replace(/\/+$/, '')
  if (path === '/record') return <RecordScreen />
  if (path === '/framing') return <FramingCheckScreen />
  return <GameScreen />
}
