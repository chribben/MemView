import { useEffect, useRef, useState } from 'react'
import type { ExtStat, LargeFile, ScanStatus } from '@shared/types'
import { api } from '../api'
import { extLabel, formatBytes, formatCount, formatDate, formatPercent } from '../format'
import { FileIcon } from './Icons'

// Categorical slots in fixed order (validated palette); anything past slot 7
// folds into "Other", which is neutral gray.
const SLOTS = 7
const slotColor = (i: number): string => (i < SLOTS ? `var(--series-${i + 1})` : 'var(--series-other)')

type Tab = 'types' | 'largest'

interface Props {
  scopeId: number
  scopeName: string
  status: ScanStatus
  selectedFile: number | null
  onSelectFile: (f: LargeFile) => void
}

export function SidePanel({ scopeId, scopeName, status, selectedFile, onSelectFile }: Props): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('types')
  const [types, setTypes] = useState<ExtStat[] | null>(null)
  const [largest, setLargest] = useState<LargeFile[] | null>(null)
  const last = useRef(0)

  // Recompute when the scope changes, and as the scan progresses (every 2 s
  // while scanning, since it walks every file in memory).
  useEffect(() => {
    let cancelled = false
    const since = Date.now() - last.current
    const wait = status.scanning ? Math.max(150, 2000 - since) : 150
    const t = setTimeout(async () => {
      last.current = Date.now()
      if (tab === 'types') {
        const res = await api.extStats(scopeId)
        if (!cancelled) setTypes(res)
      } else {
        const res = await api.largestFiles(scopeId, 200)
        if (!cancelled) setLargest(res)
      }
    }, wait)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [scopeId, tab, status.version, status.scanning, status.scanId])

  return (
    <aside className="side">
      <div className="side-head">
        <div className="segmented" role="tablist">
          <button role="tab" aria-selected={tab === 'types'} onClick={() => setTab('types')}>
            File Types
          </button>
          <button role="tab" aria-selected={tab === 'largest'} onClick={() => setTab('largest')}>
            Largest Files
          </button>
        </div>
        <div className="scope" title={scopeName}>
          in <strong>{scopeName}</strong>
        </div>
      </div>
      {tab === 'types' ? (
        <FileTypes stats={types} />
      ) : (
        <LargestFiles files={largest} selected={selectedFile} onSelect={onSelectFile} />
      )}
    </aside>
  )
}

function FileTypes({ stats }: { stats: ExtStat[] | null }): React.JSX.Element {
  const [hover, setHover] = useState<number | null>(null)
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null)
  if (!stats) return <div className="side-empty">Loading…</div>
  if (stats.length === 0) return <div className="side-empty">No files</div>

  const total = stats.reduce((s, e) => s + e.bytes, 0)
  const head = stats.slice(0, SLOTS)
  const otherBytes = stats.slice(SLOTS).reduce((s, e) => s + e.bytes, 0)
  const otherCount = stats.slice(SLOTS).reduce((s, e) => s + e.count, 0)
  const segments = head
    .map((e, i) => ({ label: extLabel(e.ext), bytes: e.bytes, count: e.count, slot: i }))
    .concat(otherBytes > 0 ? [{ label: 'Other', bytes: otherBytes, count: otherCount, slot: SLOTS }] : [])
    .filter((s) => s.bytes > 0)
  const hovered = segments.find((s) => s.slot === hover)

  return (
    <div className="types">
      <div
        className="stack"
        onMouseLeave={() => {
          setHover(null)
          setTip(null)
        }}
      >
        {segments.map((s) => (
          <div
            key={s.slot}
            className={`stack-seg${hover !== null && hover !== s.slot ? ' faded' : ''}`}
            style={{ flexGrow: s.bytes, background: slotColor(s.slot) }}
            onMouseMove={(e) => {
              const box = e.currentTarget.parentElement!.getBoundingClientRect()
              setHover(s.slot)
              setTip({ x: e.clientX - box.left, y: 0 })
            }}
          />
        ))}
        {hovered && tip && (
          <div className="tooltip" style={{ left: tip.x }}>
            <div className="tooltip-title">
              <span className="swatch" style={{ background: slotColor(hovered.slot) }} />
              {hovered.label}
            </div>
            <div>
              {formatBytes(hovered.bytes)} · {formatPercent(hovered.bytes, total)}
            </div>
            <div className="muted">{formatCount(hovered.count)} files</div>
          </div>
        )}
      </div>
      <div className="list-head types-grid">
        <span>Type</span>
        <span className="num">Size</span>
        <span>Share</span>
        <span className="num">Files</span>
      </div>
      <div className="list-body">
        {stats.slice(0, 200).map((e, i) => {
          const slot = Math.min(i, SLOTS)
          return (
            <div
              key={e.ext}
              className={`list-row types-grid${hover === slot && i < SLOTS ? ' hl' : ''}`}
              onMouseEnter={() => i < SLOTS && setHover(i)}
              onMouseLeave={() => setHover(null)}
            >
              <span className="type-name">
                <span className="swatch" style={{ background: slotColor(slot) }} />
                {extLabel(e.ext)}
              </span>
              <span className="num">{formatBytes(e.bytes)}</span>
              <span className="share">
                <span className="share-track">
                  <span
                    className="share-fill"
                    style={{ width: `${(e.bytes / (stats[0].bytes || 1)) * 100}%`, background: slotColor(slot) }}
                  />
                </span>
                <span className="share-text">{formatPercent(e.bytes, total)}</span>
              </span>
              <span className="num muted">{formatCount(e.count)}</span>
            </div>
          )
        })}
        {stats.length > 200 && <div className="list-foot">and {stats.length - 200} more types</div>}
      </div>
    </div>
  )
}

function LargestFiles({
  files,
  selected,
  onSelect
}: {
  files: LargeFile[] | null
  selected: number | null
  onSelect: (f: LargeFile) => void
}): React.JSX.Element {
  if (!files) return <div className="side-empty">Loading…</div>
  if (files.length === 0) return <div className="side-empty">No files</div>
  const max = files[0].size || 1
  return (
    <div className="list-body largest">
      {files.map((f, i) => (
        <div
          key={f.id}
          className={`large-row${selected === f.id ? ' selected' : ''}`}
          onMouseDown={() => onSelect(f)}
          onDoubleClick={() => void api.reveal({ type: 'file', id: f.id })}
          onContextMenu={(e) => {
            e.preventDefault()
            onSelect(f)
            void api.contextMenu({ type: 'file', id: f.id }, f.dirId)
          }}
          title={`${f.dir}/${f.name}`}
        >
          <span className="rank">{i + 1}</span>
          <FileIcon />
          <span className="large-main">
            <span className="large-name">{f.name}</span>
            <span className="large-dir">
              <bdi>{f.dir === '.' ? 'In this folder' : f.dir}</bdi>
            </span>
          </span>
          <span className="large-size">
            <span className="num">{formatBytes(f.size)}</span>
            <span className="share-track small">
              <span className="share-fill" style={{ width: `${(f.size / max) * 100}%` }} />
            </span>
            <span className="large-date">{formatDate(f.mtime)}</span>
          </span>
        </div>
      ))}
    </div>
  )
}
