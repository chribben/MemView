import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { NodeRef } from '@shared/types'
import { api } from '../api'
import { formatBytes, formatCount, formatDate, formatPercent } from '../format'
import type { FlatRow, SortKey, TreeState } from '../useTree'
import { Chevron, FileIcon, FolderIcon } from './Icons'

const ROW_H = 24
const INDENT = 16
const OVERSCAN = 8

const COLUMNS: { key: SortKey | 'pct'; label: string; className: string }[] = [
  { key: 'name', label: 'Name', className: 'col-name' },
  { key: 'pct', label: '% of Parent', className: 'col-pct' },
  { key: 'size', label: 'Size', className: 'col-num' },
  { key: 'files', label: 'Files', className: 'col-num col-count' },
  { key: 'dirs', label: 'Folders', className: 'col-num col-count' },
  { key: 'mtime', label: 'Last Modified', className: 'col-date' }
]

export function refOf(r: FlatRow): NodeRef | null {
  if (r.row.kind === 'dir') return { type: 'dir', id: r.row.id }
  if (r.row.kind === 'file') return { type: 'file', id: r.row.id }
  return null
}

interface Props {
  tree: TreeState
  scanning: boolean
  scrollToKey: string | null
  onScrolled: () => void
}

export function TreeTable({ tree, scanning, scrollToKey, onScrolled }: Props): React.JSX.Element {
  const { rows, expanded, selected, setSelected, sort, setSort, toggle, expand, collapse } = tree
  const bodyRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(600)

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const selIndex = rows.findIndex((r) => r.key === selected)

  const scrollIntoView = (index: number): void => {
    const el = bodyRef.current
    if (!el || index < 0) return
    const top = index * ROW_H
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight
  }

  // Requested from outside ("Show in Tree"): scroll once the row exists.
  useEffect(() => {
    if (!scrollToKey) return
    const i = rows.findIndex((r) => r.key === scrollToKey)
    if (i < 0) return
    const el = bodyRef.current
    if (el) el.scrollTop = Math.max(0, i * ROW_H - el.clientHeight / 3)
    onScrolled()
  }, [rows, scrollToKey, onScrolled])

  const select = (index: number): void => {
    const r = rows[Math.max(0, Math.min(rows.length - 1, index))]
    if (!r) return
    setSelected(r.key)
    scrollIntoView(rows.indexOf(r))
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    const cur = rows[selIndex]
    switch (e.key) {
      case 'ArrowDown':
        select(selIndex + 1)
        break
      case 'ArrowUp':
        select(selIndex - 1)
        break
      case 'Home':
        select(0)
        break
      case 'End':
        select(rows.length - 1)
        break
      case 'PageDown':
        select(selIndex + Math.floor(height / ROW_H) - 1)
        break
      case 'PageUp':
        select(selIndex - Math.floor(height / ROW_H) + 1)
        break
      case 'ArrowRight':
        if (cur?.row.kind === 'dir' && cur.row.hasChildren) {
          if (!expanded.has(cur.row.id)) expand([cur.row.id])
          else select(selIndex + 1)
        }
        break
      case 'ArrowLeft':
        if (cur?.row.kind === 'dir' && expanded.has(cur.row.id) && cur.parentId !== -1) collapse(cur.row.id)
        else if (cur && cur.parentId >= 0) select(rows.findIndex((r) => r.key === `d${cur.parentId}`))
        break
      case 'Backspace':
        if (e.metaKey && cur) {
          const ref = refOf(cur)
          if (ref) {
            const parentKey = `d${cur.parentId}`
            void api.trash(ref).then((ok) => ok && setSelected(parentKey))
          }
        }
        break
      default:
        return
    }
    e.preventDefault()
  }

  const onContextMenu = (e: MouseEvent, r: FlatRow): void => {
    e.preventDefault()
    setSelected(r.key)
    const ref = refOf(r)
    if (ref) void api.contextMenu(ref, null)
  }

  const onDoubleClick = (r: FlatRow): void => {
    if (r.row.kind === 'dir') toggle(r.row.id)
    else if (r.row.kind === 'file') void api.reveal({ type: 'file', id: r.row.id })
  }

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_H) + OVERSCAN)
  const visible = rows.slice(first, last)

  return (
    <div className="tree" role="treegrid" aria-label="Folder tree">
      <div className="tree-head" role="row">
        {COLUMNS.map((c) => {
          const active = c.key === sort.key
          const sortable = c.key !== 'pct'
          return (
            <div
              key={c.key}
              role="columnheader"
              className={`${c.className}${sortable ? ' sortable' : ''}${active ? ' active' : ''}`}
              aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
              onClick={() => {
                if (!sortable) return
                const key = c.key as SortKey
                setSort(active ? { key, desc: !sort.desc } : { key, desc: key !== 'name' })
              }}
            >
              {c.label}
              {active && <span className="sort-arrow">{sort.desc ? '▾' : '▴'}</span>}
            </div>
          )
        })}
      </div>
      <div
        className="tree-body"
        ref={bodyRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
          {visible.map((r, i) => (
            <Row
              key={r.key}
              r={r}
              top={(first + i) * ROW_H}
              selected={r.key === selected}
              expanded={r.row.kind === 'dir' && expanded.has(r.row.id)}
              scanning={scanning}
              onSelect={() => setSelected(r.key)}
              onToggle={() => r.row.kind === 'dir' && toggle(r.row.id)}
              onDoubleClick={() => onDoubleClick(r)}
              onContextMenu={(e) => onContextMenu(e, r)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

interface RowProps {
  r: FlatRow
  top: number
  selected: boolean
  expanded: boolean
  scanning: boolean
  onSelect: () => void
  onToggle: () => void
  onDoubleClick: () => void
  onContextMenu: (e: MouseEvent) => void
}

function Row({ r, top, selected, expanded, scanning, ...h }: RowProps): React.JSX.Element {
  const { row, depth, parentSize } = r
  const share = parentSize > 0 ? row.size / parentSize : 0
  const isDir = row.kind === 'dir'
  const canExpand = isDir && row.hasChildren
  const dim = row.kind === 'more' || (row.kind === 'file' && row.hardlink) || (isDir && !!row.skipped)

  const name = row.kind === 'more' ? `${formatCount(row.count)} smaller files` : row.name
  let note: string | null = null
  if (isDir && row.measured) note = 'Size measured as administrator · contents hidden'
  else if (isDir && row.error) note = row.error === 'EPERM' || row.error === 'EACCES' ? 'No access' : row.error
  else if (isDir && row.skipped === 'Protected by macOS') note = 'Protected by macOS · right-click to scan'
  else if (isDir && row.skipped) note = row.skipped
  else if (row.kind === 'file' && row.hardlink) note = 'hard link, counted elsewhere'
  else if (row.kind === 'file' && row.symlink) note = 'alias'

  return (
    <div
      role="row"
      aria-selected={selected}
      aria-expanded={canExpand ? expanded : undefined}
      aria-level={depth + 1}
      className={`tree-row${selected ? ' selected' : ''}${dim ? ' dim' : ''}`}
      style={{ top, height: ROW_H }}
      onMouseDown={h.onSelect}
      onDoubleClick={h.onDoubleClick}
      onContextMenu={h.onContextMenu}
    >
      <div className="col-name" style={{ paddingLeft: 6 + depth * INDENT }}>
        <span
          className={`chev${canExpand ? '' : ' hidden'}${expanded ? ' open' : ''}`}
          onMouseDown={(e) => {
            e.stopPropagation()
            h.onSelect()
            if (canExpand) h.onToggle()
          }}
        >
          <Chevron />
        </span>
        {row.kind === 'file' ? <FileIcon /> : row.kind === 'dir' ? <FolderIcon warn={!!row.error && !row.measured} /> : <FileIcon />}
        <span className="name" title={row.kind === 'more' ? undefined : row.name}>
          {name}
        </span>
        {note && <span className="note">{note}</span>}
      </div>
      <div className="col-pct">
        <div className="pct-track">
          <div className="pct-fill" style={{ width: `${Math.min(100, share * 100)}%` }} />
        </div>
        <span className="pct-text">{depth === 0 ? '100%' : formatPercent(row.size, parentSize)}</span>
      </div>
      <div className={`col-num${scanning && isDir ? ' live' : ''}`}>{formatBytes(row.size)}</div>
      <div className="col-num col-count">
        {row.kind === 'dir' ? formatCount(row.files) : row.kind === 'more' ? formatCount(row.count) : ''}
      </div>
      <div className="col-num col-count">{row.kind === 'dir' ? formatCount(row.dirs) : ''}</div>
      <div className="col-date">{row.kind === 'more' ? '' : formatDate(row.mtime)}</div>
    </div>
  )
}
