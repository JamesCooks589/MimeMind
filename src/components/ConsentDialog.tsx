import { useState } from 'react'

/**
 * First-visit question: may I upload the movement data from your rounds?
 * Shown once. The choice can be changed any time from the lobby.
 */
export function ConsentDialog({ onChoose }: { onChoose: (share: boolean) => void }) {
  const [share, setShare] = useState(true)
  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="consent-title">
      <div className="dialog">
        <h2 id="consent-title">Help me get better at guessing?</h2>
        <p>
          I learn from watching people act. If you share, I save the <strong>movement dots</strong> from your rounds
          (the skeleton you see on screen), <strong>never video</strong>.
        </p>
        <ul className="dialog__list">
          <li>What's saved: joint positions over a few seconds, the prompt, whether I guessed it, and your camera's frame rate.</li>
          <li>Nothing that identifies you: no video, no images, no name. Just a random ID for this browser.</li>
          <li>You can change this any time on the start screen.</li>
        </ul>
        <label className="share-toggle">
          <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
          Share my movement dots
        </label>
        <button className="btn btn--primary" onClick={() => onChoose(share)} autoFocus>
          Continue
        </button>
      </div>
    </div>
  )
}
