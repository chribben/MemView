import { useEffect, useState } from 'react'
import type { ProtectedChoice } from '@shared/types'
import { api } from '../api'

const CHOICE_TEXT: Record<Exclude<ProtectedChoice, 'ask'>, string> = {
  skip: 'Protected folders are skipped.',
  scan: 'Protected folders are scanned, so macOS asks for each one.'
}

/**
 * Start-page notice shown while MemView lacks Full Disk Access. It checks again
 * whenever the window regains focus (e.g. after visiting System Settings).
 */
export function AccessBanner(): React.JSX.Element | null {
  const [fda, setFda] = useState<boolean | null>(null)
  const [choice, setChoice] = useState<ProtectedChoice>('ask')

  useEffect(() => {
    const check = (): void => {
      void api.hasFullDiskAccess().then(setFda)
      void api.protectedChoice().then(setChoice)
    }
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [])

  if (fda !== false) return null

  return (
    <div className="banner" role="note">
      <span className="warn-icon" aria-hidden>
        !
      </span>
      <div className="banner-text">
        <strong>Give MemView Full Disk Access to avoid permission popups.</strong>
        <span className="muted">
          Without it, macOS asks separately before MemView reads Desktop, Documents, Downloads, iCloud Drive and
          each app’s data. Turn it on once in System Settings › Privacy &amp; Security › Full Disk Access, then
          reopen MemView.
          {choice !== 'ask' && (
            <>
              {' '}
              {CHOICE_TEXT[choice]}{' '}
              <button
                className="link"
                onClick={() => void api.setProtectedChoice('ask').then(() => setChoice('ask'))}
              >
                Ask again
              </button>
            </>
          )}
        </span>
      </div>
      <button className="btn" onClick={() => void api.openFullDiskAccess()}>
        Open System Settings…
      </button>
    </div>
  )
}
