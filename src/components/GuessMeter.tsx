import { getAction } from '../config/actions'
import type { Ranked } from '../game/smoothing'

/** My top few guesses, as "mind-reading" bars. */
export function GuessMeter({ ranked }: { ranked: Ranked[] }) {
  if (ranked.length === 0) return null
  return (
    <ul className="meter" aria-label="My current guesses">
      {ranked.map((r) => (
        <li key={r.actionId}>
          <span className="meter__label">{getAction(r.actionId).displayName}</span>
          <span className="meter__bar">
            <span style={{ width: `${Math.round(r.p * 100)}%` }} />
          </span>
          <span className="meter__pct">{Math.round(r.p * 100)}%</span>
        </li>
      ))}
    </ul>
  )
}
