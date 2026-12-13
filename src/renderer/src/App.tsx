import { useCallback, useEffect, useRef, useState } from 'react'
import type { LargeFile, NodeRef, ScanStatus, VolumeInfo } from '@shared/types'
import { api } from './api'
import { formatBytes, formatCount, formatDuration, formatPercent } from './format'
import { useTree } from './useTree'
import { TreeTable } from './components/TreeTable'
import { SidePanel } from './components/SidePanel'
import { Welcome } from './components/Welcome'
import { UnreadableSheet } from './components/UnreadableSheet'
import { CleanupView } from './components/CleanupView'

type View = 'welcome' | 'scan'
type ScanTab = 'usage' | 'cleanup'

export default function App(): React.JSX.Element {
  const [view, setView] = useState<View>('welcome')
  const [status, setStatus] = useState<ScanStatus | null>(null)
  const [volume, setVolume] = useState<VolumeInfo | null>(null)
  const [dragging, setDragging] = useState(false)
  const [scrollToKey, setScrollToKey] = useState<string | null>(null)
  const [selectedLarge, setSelectedLarge] = useState<number | null>(null)
  const [showUnreadable, setShowUnreadable] = useState(false)
  const [tab, setTab] = useState<ScanTab>('usage')
  const tree = useTree(status)
  const treeRef = useRef(tree)
  treeRef.current = tree

  const startScan = useCallback((path: string) => {
    void api.startScan(path).then((started) => started && setView('scan'))
  }, [])

  // Status stream from the scanner.
  useEffect(() => {
    void api.status().then((s) => {
      if (s) {
        setStatus(s)
        setView('scan')
      }
    })
    return api.onStatus((s) => {
      setStatus(s)
      setView('scan')
    })
  }, [])

  useEffect(() => {
    if (status?.root) void api.volumeOf(status.root).then(setVolume)
  }, [status?.root, status?.scanning])

  const showInTree = useCallback(async (ref: NodeRef, dirId: number) => {
    const t = treeRef.current
    const anc = await api.ancestors(dirId)
    const open = ref.type === 'file' ? [...anc, dirId] : anc
    t.expand(open.filter((id) => !t.expanded.has(id)))
    const key = ref.type === 'file' ? `f${ref.id}` : `d${ref.id}`
    setTab('usage')
    t.setSelected(key)
    setScrollToKey(key)
  }, [])

  // Commands from the app menu and the native context menu.
  useEffect(
    () =>
      api.onCommand((cmd, arg) => {
        const t = treeRef.current
        if (cmd === 'home') {
          void api.stopScan()
          setView('welcome')
        } else if (cmd === 'collapse-all') {
          t.collapseAll()
          t.setSelected('d0')
        } else if (cmd === 'expand') {
          const m = /^d(\d+)$/.exec(t.selected)
          if (m) t.expand([Number(m[1])])
        } else if (cmd === 'show-in-tree') {
          const { ref, dirId } = arg as { ref: NodeRef; dirId: number }
          void showInTree(ref, dirId)
        }
      }),
    [showInTree]
  )

  // Drop a folder (or file) anywhere to scan it.
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) {
      const p = api.pathForFile(file)
      if (p) startScan(p)
    }
  }

  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      setDragging(true)
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget === e.target) setDragging(false)
    },
    onDrop
  }

  const selRow = tree.rows.find((r) => r.key === tree.selected)
  const scopeId = selRow ? (selRow.row.kind === 'dir' ? selRow.row.id : selRow.parentId) : 0
  const scopeRow = tree.rows.find((r) => r.key === `d${scopeId}`)
  const scopeName = scopeId === 0 || !scopeRow ? (status?.root ?? '') : scopeRow.row.kind === 'dir' ? scopeRow.row.name : ''

  const scanning = !!status?.scanning

  return (
    <div className={`app${dragging ? ' dragging' : ''}`} {...dropProps}>
      <header className="toolbar">
        <div className="toolbar-left">
          {view === 'scan' && (
            <button className="btn ghost" onClick={() => setView('welcome')} title="Start page (⇧⌘S)">
              ‹ Start
            </button>
          )}
          {view === 'scan' && status && (
            <div className="segmented toolbar-tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'usage'} onClick={() => setTab('usage')}>
                Disk Usage
              </button>
              <button role="tab" aria-selected={tab === 'cleanup'} onClick={() => setTab('cleanup')}>
                Cleanup
              </button>
            </div>
          )}
        </div>
        <div className="toolbar-title">
          {view === 'scan' && status ? (
            <>
              <span className="title-name">{status.root.split('/').filter(Boolean).pop() ?? status.root}</span>
              <span className="title-path">{status.root}</span>
            </>
          ) : (
            <span className="title-name">MemView</span>
          )}
        </div>
        <div className="toolbar-right">
          {view === 'scan' && status &&
            (scanning ? (
              <button className="btn" onClick={() => void api.stopScan()}>
                Stop
              </button>
            ) : (
              <button className="btn" onClick={() => startScan(status.root)} title="Rescan (⌘R)">
                Rescan
              </button>
            ))}
          <button
            className="btn primary"
            onClick={() => void api.chooseFolder().then((p) => p && startScan(p))}
            title="Scan a folder (⌘O)"
          >
            Scan Folder…
          </button>
        </div>
      </header>

      {view === 'welcome' || !status ? (
        <Welcome onScan={startScan} />
      ) : (
        <>
          <Summary status={status} volume={volume} />
          {tab === 'cleanup' ? (
            <CleanupView status={status} />
          ) : (
            <main className="split">
              <TreeTable
                tree={tree}
                scanning={scanning}
                scrollToKey={scrollToKey}
                onScrolled={() => setScrollToKey(null)}
              />
              <SidePanel
                scopeId={scopeId}
                scopeName={scopeName}
                status={status}
                selectedFile={selectedLarge}
                onSelectFile={(f: LargeFile) => setSelectedLarge(f.id)}
              />
            </main>
          )}
          <StatusBar status={status} onShowUnreadable={() => setShowUnreadable(true)} />
          {showUnreadable && (
            <UnreadableSheet
              status={status}
              onClose={() => setShowUnreadable(false)}
              onShow={(id) => {
                setShowUnreadable(false)
                void showInTree({ type: 'dir', id }, id)
              }}
            />
          )}
        </>
      )}
      {dragging && <div className="drop-hint">Drop a folder to scan it</div>}
    </div>
  )
}

function Summary({ status, volume }: { status: ScanStatus; volume: VolumeInfo | null }): React.JSX.Element {
  const used = volume ? volume.total - volume.free : 0
  const otherUsed = Math.max(0, used - status.bytes)
  return (
    <section className="summary">
      <div className="stat">
        <div className="stat-label">Size on disk</div>
        <div className="stat-value">{formatBytes(status.bytes)}</div>
      </div>
      <div className="stat">
        <div className="stat-label">Files</div>
        <div className="stat-value small">{formatCount(status.files)}</div>
      </div>
      <div className="stat">
        <div className="stat-label">Folders</div>
        <div className="stat-value small">{formatCount(status.dirs)}</div>
      </div>
      {volume && volume.total > 0 && (
        <div className="stat volume">
          <div className="stat-label">
            {volume.name} · {formatBytes(volume.free)} free of {formatBytes(volume.total)}
          </div>
          <div className="vol-meter" role="img" aria-label="Disk usage">
            <div
              className="vol-seg this"
              style={{ width: `${(Math.min(status.bytes, used) / volume.total) * 100}%` }}
              title={`This scan: ${formatBytes(status.bytes)}`}
            />
            <div
              className="vol-seg other"
              style={{ width: `${(otherUsed / volume.total) * 100}%` }}
              title={`Everything else: ${formatBytes(otherUsed)}`}
            />
          </div>
          <div className="vol-legend">
            <span>
              <i className="key this" /> This scan {formatPercent(status.bytes, volume.total)}
            </span>
            <span>
              <i className="key other" /> Other used {formatBytes(otherUsed)}
            </span>
            <span>
              <i className="key free" /> Free {formatBytes(volume.free)}
            </span>
          </div>
        </div>
      )}
    </section>
  )
}

function StatusBar({
  status,
  onShowUnreadable
}: {
  status: ScanStatus
  onShowUnreadable: () => void
}): React.JSX.Element {
  const [fda, setFda] = useState(true)
  useEffect(() => {
    void api.hasFullDiskAccess().then(setFda)
  }, [status.scanId])
  return (
    <footer className="statusbar">
      {status.scanning ? (
        <>
          <span className="spinner" aria-hidden />
          <span>
            Scanning… {formatCount(status.files)} files · {formatBytes(status.bytes)} ·{' '}
            {formatDuration(status.elapsedMs)}
          </span>
          <span className="current-path" title={status.currentPath}>
            <bdi>{status.currentPath}</bdi>
          </span>
        </>
      ) : (
        <span>
          {status.cancelled ? 'Scan stopped' : 'Scan complete'} · {formatCount(status.files)} files in{' '}
          {formatDuration(status.elapsedMs)}
        </span>
      )}
      {(status.errors > 0 || status.protectedSkipped > 0) && (
        <span className="errors">
          <span className="warn-icon" aria-hidden>
            !
          </span>
          {[
            status.protectedSkipped > 0 &&
              `${formatCount(status.protectedSkipped)} protected folder${status.protectedSkipped === 1 ? '' : 's'} skipped`,
            status.errors > 0 &&
              `${formatCount(status.errors)} folder${status.errors === 1 ? '' : 's'} couldn’t be read`
          ]
            .filter(Boolean)
            .join(' · ')}
          {status.errors > 0 && (
            <button className="link" onClick={onShowUnreadable}>
              Details…
            </button>
          )}
          {!fda && (
            <button className="link" onClick={() => void api.openFullDiskAccess()}>
              Grant Full Disk Access…
            </button>
          )}
        </span>
      )}
    </footer>
  )
}
