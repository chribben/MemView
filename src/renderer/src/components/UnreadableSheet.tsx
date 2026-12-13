import { useEffect, useState } from 'react'
import type { ScanStatus, UnreadableDir } from '@shared/types'
import { api } from '../api'
import { formatCount } from '../format'

function reason(u: UnreadableDir, fda: boolean): string {
  if (u.measured) return 'Size measured as administrator'
  if (u.code === 'EACCES') return 'Owned by macOS or another user'
  if (u.code === 'EPERM') return fda ? 'Protected by System Integrity Protection' : 'Needs Full Disk Access'
  return u.code
}

interface Props {
  status: ScanStatus
  onClose: () => void
  onShow: (id: number) => void
}

/** Lists folders the scan could not read, and offers to measure them as administrator. */
export function UnreadableSheet({ status, onClose, onShow }: Props): React.JSX.Element {
  const [list, setList] = useState<UnreadableDir[] | null>(null)
  const [fda, setFda] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    void api.unreadable().then(setList)
    void api.hasFullDiskAccess().then(setFda)
  }, [status.version])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const pending = list?.filter((u) => !u.measured).length ?? 0

  const measure = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await api.measureAsAdmin()
      if (res) {
        const left = (await api.unreadable()).filter((u) => !u.measured).length
        setMessage(
          `Measured ${formatCount(res.measured)} folder${res.measured === 1 ? '' : 's'}.` +
            (left > 0 ? ` ${formatCount(left)} are blocked even for administrators (System Integrity Protection).` : '')
        )
      }
    } catch (e) {
      setMessage(`Could not measure: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sheet-backdrop" onMouseDown={onClose}>
      <div className="sheet" role="dialog" aria-label="Folders that couldn’t be read" onMouseDown={(e) => e.stopPropagation()}>
        <h3>
          {formatCount(list?.length ?? 0)} folder{list?.length === 1 ? '' : 's'} couldn’t be read
        </h3>
        <p className="muted">
          {fda
            ? 'Full Disk Access is on. These folders belong to macOS or other users, so only an administrator can read them. MemView can measure their total size with your password. Their contents stay hidden.'
            : 'Some of these need Full Disk Access; others belong to macOS or other users and need administrator rights.'}
        </p>
        <div className="sheet-list">
          {list?.map((u) => (
            <button
              key={u.id}
              className="sheet-row"
              onClick={() => onShow(u.id)}
              title="Show in tree"
            >
              <span className="sheet-path">
                <bdi>{u.path}</bdi>
              </span>
              <span className={`sheet-reason${u.measured ? ' ok' : ''}`}>{reason(u, fda)}</span>
            </button>
          ))}
        </div>
        {message && <p className="sheet-message">{message}</p>}
        <div className="sheet-actions">
          {!fda && (
            <button className="btn" onClick={() => void api.openFullDiskAccess()}>
              Grant Full Disk Access…
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button
            className="btn primary"
            disabled={busy || pending === 0 || status.scanning}
            onClick={() => void measure()}
            title={status.scanning ? 'Available when the scan has finished' : undefined}
          >
            {busy ? 'Measuring…' : 'Measure as Administrator…'}
          </button>
        </div>
      </div>
    </div>
  )
}
