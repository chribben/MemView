import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChildRow, DirRow, ScanStatus } from '@shared/types'
import { api } from './api'

export type SortKey = 'name' | 'size' | 'files' | 'dirs' | 'mtime'
export interface Sort {
  key: SortKey
  desc: boolean
}

export interface FlatRow {
  key: string
  row: ChildRow
  depth: number
  parentId: number // -1 for the root row
  parentSize: number
}

export const rowKey = (row: ChildRow): string =>
  row.kind === 'dir' ? `d${row.id}` : row.kind === 'file' ? `f${row.id}` : `m${row.parent}`

function compare(a: ChildRow, b: ChildRow, sort: Sort): number {
  if (a.kind === 'more') return 1
  if (b.kind === 'more') return -1
  let r = 0
  switch (sort.key) {
    case 'name':
      r = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
      return sort.desc ? -r : r
    case 'files':
      r = (a.kind === 'dir' ? a.files : 1) - (b.kind === 'dir' ? b.files : 1)
      break
    case 'dirs':
      r = (a.kind === 'dir' ? a.dirs : 0) - (b.kind === 'dir' ? b.dirs : 0)
      break
    case 'mtime':
      r = a.mtime - b.mtime
      break
    default:
      r = a.size - b.size
  }
  if (r === 0) r = b.name.localeCompare(a.name)
  return sort.desc ? -r : r
}

/**
 * Tree state for the scan view: which folders are expanded, their cached
 * children, the flattened list of visible rows and the selection.
 */
export function useTree(status: ScanStatus | null) {
  const [root, setRoot] = useState<DirRow | null>(null)
  const [childMap, setChildMap] = useState<Map<number, ChildRow[]>>(() => new Map())
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set([0]))
  const [selected, setSelected] = useState<string>('d0')
  const [sort, setSort] = useState<Sort>({ key: 'size', desc: true })

  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const lastRefresh = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const fetchChildren = useCallback(async (ids: number[]) => {
    if (ids.length === 0) return
    const res = await api.children(ids)
    setChildMap((prev) => {
      const next = new Map(prev)
      for (const id of ids) next.set(id, res[id] ?? [])
      return next
    })
  }, [])

  const refreshAll = useCallback(async () => {
    lastRefresh.current = Date.now()
    const [info] = await Promise.all([api.dirInfo(0), fetchChildren([...expandedRef.current])])
    setRoot(info)
  }, [fetchChildren])

  // A new scan root resets the tree.
  useEffect(() => {
    setChildMap(new Map())
    setExpanded(new Set([0]))
    setSelected('d0')
    setRoot(null)
  }, [status?.scanId])

  // Refresh visible data when the scanner reports changes; at most every
  // 400 ms while scanning, immediately otherwise.
  useEffect(() => {
    if (!status) return
    const since = Date.now() - lastRefresh.current
    const wait = status.scanning ? Math.max(0, 400 - since) : 0
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void refreshAll(), wait)
  }, [status?.version, status?.scanning, status?.scanId, refreshAll])

  useEffect(() => () => clearTimeout(timer.current), [])

  const expand = useCallback(
    (ids: number[]) => {
      setExpanded((prev) => {
        const next = new Set(prev)
        ids.forEach((id) => next.add(id))
        return next
      })
      void fetchChildren(ids)
    },
    [fetchChildren]
  )

  const collapse = useCallback((id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }, [])

  const toggle = useCallback(
    (id: number) => (expandedRef.current.has(id) ? collapse(id) : expand([id])),
    [collapse, expand]
  )

  const collapseAll = useCallback(() => setExpanded(new Set([0])), [])

  const rows = useMemo<FlatRow[]>(() => {
    if (!root) return []
    const out: FlatRow[] = [{ key: 'd0', row: root, depth: 0, parentId: -1, parentSize: root.size }]
    const walk = (dir: DirRow, depth: number): void => {
      if (!expanded.has(dir.id)) return
      const kids = childMap.get(dir.id)
      if (!kids) return
      const sorted = [...kids].sort((a, b) => compare(a, b, sort))
      for (const k of sorted) {
        out.push({ key: rowKey(k), row: k, depth, parentId: dir.id, parentSize: dir.size })
        if (k.kind === 'dir') walk(k, depth + 1)
      }
    }
    walk(root, 1)
    return out
  }, [root, childMap, expanded, sort])

  return {
    root,
    rows,
    expanded,
    selected,
    setSelected,
    sort,
    setSort,
    expand,
    collapse,
    toggle,
    collapseAll,
    refreshAll
  }
}

export type TreeState = ReturnType<typeof useTree>
