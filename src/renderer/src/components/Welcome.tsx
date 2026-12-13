import { useEffect, useState } from 'react'
import type { VolumeInfo } from '@shared/types'
import { api } from '../api'
import { formatBytes, formatPercent } from '../format'
import { FolderIcon } from './Icons'
import logo from '../logo.svg'
import { AccessBanner } from './AccessBanner'

export function Welcome({ onScan }: { onScan: (path: string) => void }): React.JSX.Element {
  const [volumes, setVolumes] = useState<VolumeInfo[]>([])
  const [home, setHome] = useState('')

  useEffect(() => {
    void api.listVolumes().then(setVolumes)
    void api.homeDir().then(setHome)
  }, [])

  const choose = async (): Promise<void> => {
    const p = await api.chooseFolder()
    if (p) onScan(p)
  }

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <img className="welcome-logo" src={logo} width={88} height={88} alt="" />
        <h1>What’s taking up space?</h1>
        <p className="muted">Pick a disk or folder to scan. You can also drop a folder anywhere on this window.</p>
        <AccessBanner />

        <h2>Disks</h2>
        <div className="cards">
          {volumes.map((v) => {
            const used = v.total - v.free
            return (
              <button key={v.path} className="card" onClick={() => onScan(v.path)}>
                <div className="card-title">
                  <DiskIcon />
                  <span>{v.name}</span>
                </div>
                <div className="meter" aria-label={`${formatPercent(used, v.total)} used`}>
                  <div className="meter-used" style={{ width: `${(used / v.total) * 100}%` }} />
                </div>
                <div className="card-sub">
                  <span>{formatBytes(used)} used</span>
                  <span className="muted">{formatBytes(v.free)} free of {formatBytes(v.total)}</span>
                </div>
              </button>
            )
          })}
        </div>

        <h2>Folders</h2>
        <div className="cards">
          {home && (
            <button className="card" onClick={() => onScan(home)}>
              <div className="card-title">
                <FolderIcon />
                <span>Home</span>
              </div>
              <div className="card-sub muted">{home}</div>
            </button>
          )}
          <button className="card dashed" onClick={() => void choose()}>
            <div className="card-title">
              <FolderIcon />
              <span>Choose Folder…</span>
            </div>
            <div className="card-sub muted">⌘O</div>
          </button>
        </div>
      </div>
    </div>
  )
}

function DiskIcon(): React.JSX.Element {
  return (
    <svg className="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <rect x="1.5" y="4" width="13" height="8" rx="2" fill="var(--file)" stroke="var(--file-stroke)" />
      <circle cx="11.5" cy="8" r="1" fill="var(--text-secondary)" />
    </svg>
  )
}
