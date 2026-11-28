import { useCallback, useState } from 'react'

const KEY = 'mimemind.shareClips'

/** null = not asked yet. */
export function readConsent(): boolean | null {
  try {
    const v = localStorage.getItem(KEY)
    return v === null ? null : v === 'yes'
  } catch {
    return null
  }
}

function writeConsent(value: boolean): void {
  try {
    localStorage.setItem(KEY, value ? 'yes' : 'no')
  } catch {
    // Storage blocked: the choice lasts for this visit only.
  }
}

/** Whether the player has agreed to upload the movement data from their rounds. */
export function useConsent() {
  const [consent, setState] = useState<boolean | null>(readConsent)
  const setConsent = useCallback((value: boolean) => {
    writeConsent(value)
    setState(value)
  }, [])
  return { consent, setConsent }
}
