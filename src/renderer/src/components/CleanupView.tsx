import { useEffect, useMemo, useRef, useState } from 'react'
import type { CleanupGroup, CleanupItem, CleanupLevel, ScanStatus } from '@shared/types'
import { api } from '../api'
import { formatAge, formatBytes, formatCount } from '../format'
import { Chevron, FileIcon, FolderIcon } from './Icons'

const LEVELS: { level: CleanupLevel; label: string; hint: string }[] = [
  { level: 'safe', label: 'Safe', hint: 'Recreated automatically' },
  { level: 'rebuild', label: 'Rebuildable', hint: 'Restored by reinstalling or rebuilding' },
  { level: 'download', label: 'Re-downloadable', hint: 'Can be downloaded again' },
  { level: 'review', label: 'Review', hint: 'Check each one before removing' }
]
const levelLabel = (l: CleanupLevel): string => LEVELS.find((x) => x.level === l)!.label

const COLLAPSED_ROWS = 4
const itemKey = (it: CleanupItem): string => `${it.ref.type}${it.ref.id}`

function shortPath(p: string, home: string): string {
  return home && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p
}

export function CleanupView({ status }: { status: ScanStatus }): React.JSX.Element {
  const [groups, setGroups] = useState<CleanupGroup[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [home, setHome] = useState('')

  useEffect(() => {
    void api.homeDir().then(setHome)
  }, [])

  // Recompute after the scan finishes and whenever the tree changes (e.g. after trashing).
  useEffect(() => {
    if (status.scanning) return
    const t = setTimeout(() => {
      void api.cleanup().then((g) => {
        setGroups(g)
        const live = new Set(g.flatMap((x) => x.items.map(itemKey)))
        setSelected((prev) => new Set([...prev].filter((k) => live.has(k))))
      })
    }, 200)
    return () => clearTimeout(t)
  }, [status.scanning, status.version, status.scanId])

  const allItems = useMemo(() => {
    const m = new Map<string, CleanupItem>()
    for (const g of groups ?? []) if (g.action === 'trash') for (const it of g.items) m.set(itemKey(it), it)
    return m
  }, [groups])

  const selectedItems = [...selected].map((k) => allItems.get(k)).filter((x): x is CleanupItem => !!x)
  const selectedBytes = selectedItems.reduce((s, it) => s + it.size, 0)

  const toggle = (keys: string[], on: boolean): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      keys.forEach((k) => (on ? next.add(k) : next.delete(k)))
      return next
    })

  const trashSelected = async (): Promise<void> => {
    setBusy(true)
    try {
      await api.trashMany(
        selectedItems.map((it) => it.ref),
        selectedBytes
      )
    } finally {
      setBusy(false)
    }
  }

  if (status.scanning) {
    return (
      <div className="cleanup-empty">
        <span className="spinner" aria-hidden /> Suggestions appear when the scan has finished.
      </div>
    )
  }
  if (!groups) return <div className="cleanup-empty">Looking for files you can remove…</div>

  const byLevel = LEVELS.map((l) => {
    const gs = groups.filter((g) => g.level === l.level)
    return { ...l, total: gs.reduce((s, g) => s + g.total, 0), groups: gs.length }
  })

  return (
    <div className="cleanup">
      <div className="cleanup-top">
        <div className="level-tiles">
          {byLevel.map((l) => (
            <div key={l.level} className="level-tile" title={l.hint}>
              <span className={`level-badge lvl-${l.level}`}>{l.label}</span>
              <span className="level-total">{formatBytes(l.total)}</span>
              <span className="level-hint">{l.hint}</span>
            </div>
          ))}
        </div>
        <div className="cleanup-actions">
          <span className="selection-text">
            {selectedItems.length > 0
              ? `${formatCount(selectedItems.length)} selected · ${formatBytes(selectedBytes)}`
              : 'Nothing selected'}
          </span>
          <button
            className="btn"
            onClick={() =>
              toggle(
                groups.filter((g) => g.level === 'safe' && g.action === 'trash').flatMap((g) => g.items.map(itemKey)),
                true
              )
            }
          >
            Select All Safe
          </button>
          <button className="btn" disabled={selected.size === 0} onClick={() => setSelected(new Set())}>
            Clear
          </button>
          <button
            className="btn primary"
            disabled={selectedItems.length === 0 || busy}
            onClick={() => void trashSelected()}
          >
            {busy ? 'Moving…' : 'Move to Trash…'}
          </button>
        </div>
      </div>

      <div className="cleanup-list">
        {groups.length === 0 && <div className="cleanup-empty">No suggestions for this folder.</div>}
        {groups.map((g) => (
          <GroupCard
            key={g.id}
            group={g}
            home={home}
            selected={selected}
            open={expanded.has(g.id)}
            onOpen={(open) =>
              setExpanded((prev) => {
                const next = new Set(prev)
                if (open) next.add(g.id)
                else next.delete(g.id)
                return next
              })
            }
            onToggle={toggle}
          />
        ))}
        <p className="cleanup-foot muted">
          Suggestions come from a fixed list of known locations and patterns. Moving items to the Trash does not
          free space until you empty the Trash.
        </p>
      </div>
    </div>
  )
}

interface CardProps {
  group: CleanupGroup
  home: string
  selected: Set<string>
  open: boolean
  onOpen: (open: boolean) => void
  onToggle: (keys: string[], on: boolean) => void
}

function GroupCard({ group: g, home, selected, open, onOpen, onToggle }: CardProps): React.JSX.Element {
  const keys = g.items.map(itemKey)
  const nSel = keys.filter((k) => selected.has(k)).length
  const selectable = g.action === 'trash'
  const rows = open ? g.items : g.items.slice(0, COLLAPSED_ROWS)

  return (
    <section className="group-card">
      <header className="group-head">
        {selectable && (
          <TriCheckbox
            checked={nSel === keys.length && keys.length > 0}
            indeterminate={nSel > 0 && nSel < keys.length}
            onChange={(on) => onToggle(keys, on)}
            label={`Select all in ${g.title}`}
          />
        )}
        <h3>{g.title}</h3>
        <span className={`level-badge lvl-${g.level}`}>{levelLabel(g.level)}</span>
        <span className="group-total">{formatBytes(g.total)}</span>
      </header>
      <div className="group-text">
        <p>{g.why}</p>
        <p className="muted">{g.restore}</p>
        {g.warning && (
          <p className="group-warning">
            <span className="warn-icon" aria-hidden>
              !
            </span>
            {g.warning}
          </p>
        )}
        {g.action === 'command' && g.command && (
          <div className="command">
            <code>{g.command}</code>
            <button className="btn" onClick={() => void api.copyText(g.command!)}>
              Copy Command
            </button>
          </div>
        )}
        {g.action === 'show' && g.items[0] && (
          <div className="command">
            <button className="btn" onClick={() => void api.showPath(g.items[0].path)}>
              Show in Finder
            </button>
          </div>
        )}
      </div>
      {g.action !== 'show' && (
        <div className="group-items">
          {rows.map((it) => (
            <ItemRow
              key={itemKey(it)}
              item={it}
              home={home}
              selectable={selectable}
              checked={selected.has(itemKey(it))}
              onCheck={(on) => onToggle([itemKey(it)], on)}
            />
          ))}
          {g.items.length > COLLAPSED_ROWS && (
            <button className="link group-more" onClick={() => onOpen(!open)}>
              <span className={`chev${open ? ' open' : ''}`}>
                <Chevron />
              </span>
              {open ? 'Show fewer' : `Show all ${formatCount(g.items.length)} items`}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function ItemRow({
  item: it,
  home,
  selectable,
  checked,
  onCheck
}: {
  item: CleanupItem
  home: string
  selectable: boolean
  checked: boolean
  onCheck: (on: boolean) => void
}): React.JSX.Element {
  return (
    <div
      className={`clean-row${checked ? ' checked' : ''}`}
      onContextMenu={(e) => {
        e.preventDefault()
        void api.contextMenu(it.ref, it.dirId)
      }}
      onClick={(e) => {
        if (selectable && !(e.target as HTMLElement).closest('input')) onCheck(!checked)
      }}
    >
      {selectable ? (
        <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={it.name} />
      ) : (
        <span />
      )}
      {it.ref.type === 'dir' ? <FolderIcon /> : <FileIcon />}
      <span className="clean-main">
        <span className="clean-name">{it.name}</span>
        <span className="clean-path" title={it.path}>
          <bdi>{it.detail ? `${it.detail} · ${shortPath(it.path, home)}` : shortPath(it.path, home)}</bdi>
        </span>
      </span>
      <span className="clean-age">{formatAge(it.mtime)}</span>
      <span className="clean-size">{formatBytes(it.size)}</span>
    </div>
  )
}

function TriCheckbox({
  checked,
  indeterminate,
  onChange,
  label
}: {
  checked: boolean
  indeterminate: boolean
  onChange: (on: boolean) => void
  label: string
}): React.JSX.Element {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
    />
  )
}
