// Scanner worker: walks a directory tree and keeps the whole result in memory,
// answering queries from the main process while (and after) it scans.
//
// Memory layout: folders are plain objects (there are far fewer of them),
// files live in growable typed-array columns. Files of one folder are always
// stored contiguously, because a folder's entries are appended in a single
// synchronous loop once all of its lstat calls have finished.

import { parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import { findCleanup, type TreeView } from './cleanup'
import type {
  ChildRow,
  DirRow,
  ExtStat,
  FileRow,
  LargeFile,
  NodeRef,
  ScanStatus,
  UnreadableDir
} from '../shared/types'

const MAX_DIRS_IN_FLIGHT = 48
const LSTAT_CHUNK = 512
const FILE_ROW_CAP = 2000 // files listed per folder before collapsing into a "more" row
const STATUS_INTERVAL_MS = 200

const FLAG_HARDLINK = 1
const FLAG_SYMLINK = 2

interface Dir {
  name: string
  parent: number
  children: number[]
  fileStart: number
  fileCount: number
  entryBytes: number // blocks of the folder entry itself
  entryMtime: number
  size: number
  files: number
  dirs: number
  mtime: number
  error?: string
  measured?: boolean // size of an unreadable folder filled in by an administrator `du`
  skipped?: string
  deleted?: boolean
}

// ---------------------------------------------------------------- storage --

let cap = 1 << 16
let fileLen = 0
let fName: string[] = []
let fParent = new Int32Array(cap) // -1 = deleted
let fSize = new Float64Array(cap)
let fMtime = new Float64Array(cap)
let fExt = new Int32Array(cap)
let fFlags = new Uint8Array(cap)

function grow(): void {
  cap *= 2
  const p = new Int32Array(cap)
  p.set(fParent)
  fParent = p
  const s = new Float64Array(cap)
  s.set(fSize)
  fSize = s
  const m = new Float64Array(cap)
  m.set(fMtime)
  fMtime = m
  const e = new Int32Array(cap)
  e.set(fExt)
  fExt = e
  const f = new Uint8Array(cap)
  f.set(fFlags)
  fFlags = f
}

const dirs: Dir[] = []
const extNames: string[] = []
const extIds = new Map<string, number>()

function extId(name: string): number {
  const dot = name.lastIndexOf('.')
  let ext = ''
  if (dot > 0 && dot < name.length - 1) {
    ext = name.slice(dot + 1).toLowerCase()
    if (ext.length > 12 || /\s/.test(ext)) ext = ''
  }
  let id = extIds.get(ext)
  if (id === undefined) {
    id = extNames.length
    extNames.push(ext)
    extIds.set(ext, id)
  }
  return id
}

// Hard-linked files are counted once. Key = exact dev:ino (as bigint text:
// APFS system-volume inodes exceed 2^53 and would collide as doubles).
// Value = file index.
const seenFiles = new Map<string, number>()

// ------------------------------------------------------------- scan state --

const rootPath: string = workerData.root
const scanId: number = workerData.scanId
// Through APFS firmlinks, /Users, /Applications, … are the same folders as
// /System/Volumes/Data/Users etc. Scanning from / would count them twice.
const excluded = new Map<string, string>(
  rootPath === '/' ? [['/System/Volumes/Data', 'Same data as / (APFS firmlinks)']] : []
)
// Folders macOS guards with a permission popup (Desktop, Documents, …), skipped
// when the user chose not to be asked. They can still be scanned one by one.
const PROTECTED_REASON = 'Protected by macOS'
for (const p of (workerData.skip as string[] | undefined) ?? []) excluded.set(p, PROTECTED_REASON)
let protectedSkipped = 0
let rootDev = 0
let scanning = false
let cancelled = false
let errors = 0
let version = 0
let currentPath = ''
let startedAt = Date.now()
let elapsedMs = 0
let queue: { id: number; path: string }[] = []
let inFlight = 0
let statusTimer: NodeJS.Timeout | null = null

function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : dir + '/' + name
}

function dirPath(id: number): string {
  const parts: string[] = []
  let cur = id
  while (cur > 0) {
    parts.push(dirs[cur].name)
    cur = dirs[cur].parent
  }
  let p = dirs[0].name
  for (let i = parts.length - 1; i >= 0; i--) p = joinPath(p, parts[i])
  return p
}

function refPath(ref: NodeRef): string {
  if (ref.type === 'dir') return dirPath(ref.id)
  return joinPath(dirPath(fParent[ref.id]), fName[ref.id])
}

/** Apply a change to a folder and every ancestor. */
function bumpUp(id: number, bytes: number, files: number, nDirs: number, mtime: number): void {
  let cur = id
  while (cur >= 0) {
    const d = dirs[cur]
    d.size += bytes
    d.files += files
    d.dirs += nDirs
    if (mtime > d.mtime) d.mtime = mtime
    cur = d.parent
  }
}

function newDir(name: string, parent: number, entryBytes: number, mtime: number): number {
  dirs.push({
    name,
    parent,
    children: [],
    fileStart: 0,
    fileCount: 0,
    entryBytes,
    entryMtime: mtime,
    size: entryBytes,
    files: 0,
    dirs: 0,
    mtime
  })
  return dirs.length - 1
}

function errCode(e: unknown): string {
  return (e as NodeJS.ErrnoException)?.code ?? 'ERROR'
}

async function inodeKey(path: string, st: fs.Stats): Promise<string> {
  try {
    const big = await fs.promises.lstat(path, { bigint: true })
    return big.dev + ':' + big.ino
  } catch {
    return st.dev + ':' + st.ino
  }
}

async function scanDir(id: number, path: string): Promise<void> {
  currentPath = path
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(path, { withFileTypes: true })
  } catch (e) {
    dirs[id].error = errCode(e)
    errors++
    version++
    return
  }
  const stats: (fs.Stats | null)[] = new Array(entries.length)
  for (let i = 0; i < entries.length; i += LSTAT_CHUNK) {
    const chunk = entries.slice(i, i + LSTAT_CHUNK)
    const res = await Promise.all(
      chunk.map((e) => fs.promises.lstat(joinPath(path, e.name)).catch(() => null))
    )
    for (let j = 0; j < res.length; j++) stats[i + j] = res[j]
  }
  // Exact inode keys for hard-linked files, resolved before the synchronous
  // loop below so this folder's files stay contiguous in storage.
  const linkKeys = new Map<number, string>()
  await Promise.all(
    stats.map((st, i) =>
      st && st.nlink > 1 && !st.isDirectory() && !st.isSymbolicLink()
        ? inodeKey(joinPath(path, entries[i].name), st).then((k) => linkKeys.set(i, k))
        : null
    )
  )
  const d = dirs[id]
  if (d.deleted) return

  let bytes = 0
  let fileCount = 0
  let dirCount = 0
  let mtime = 0
  const fileStart = fileLen

  for (let i = 0; i < entries.length; i++) {
    const st = stats[i]
    if (!st) continue
    const name = entries[i].name
    const alloc = st.blocks * 512
    if (st.isDirectory()) {
      const childPath = joinPath(path, name)
      const child = newDir(name, id, alloc, st.mtimeMs)
      d.children.push(child)
      dirCount++
      bytes += alloc
      if (st.mtimeMs > mtime) mtime = st.mtimeMs
      const reason = excluded.get(childPath)
      if (reason) {
        dirs[child].skipped = reason
        if (reason === PROTECTED_REASON) protectedSkipped++
      } else if (st.dev !== rootDev) {
        dirs[child].skipped = 'Another volume'
      } else {
        queue.push({ id: child, path: childPath })
      }
    } else {
      if (fileLen === cap) grow()
      const f = fileLen++
      let flags = st.isSymbolicLink() ? FLAG_SYMLINK : 0
      let size = alloc
      const key = linkKeys.get(i)
      if (key !== undefined) {
        const prev = seenFiles.get(key)
        if (prev !== undefined && fParent[prev] >= 0) {
          flags |= FLAG_HARDLINK
          size = 0
        } else {
          seenFiles.set(key, f)
        }
      }
      fName.push(name)
      fParent[f] = id
      fSize[f] = size
      fMtime[f] = st.mtimeMs
      fExt[f] = extId(name)
      fFlags[f] = flags
      bytes += size
      fileCount++
      if (st.mtimeMs > mtime) mtime = st.mtimeMs
    }
  }
  d.fileStart = fileStart
  d.fileCount = fileCount
  bumpUp(id, bytes, fileCount, dirCount, mtime)
  version++
}

function pump(): void {
  while (!cancelled && inFlight < MAX_DIRS_IN_FLIGHT && queue.length > 0) {
    const job = queue.pop()!
    inFlight++
    scanDir(job.id, job.path)
      .catch(() => {})
      .finally(() => {
        inFlight--
        pump()
      })
  }
  if (inFlight === 0 && (queue.length === 0 || cancelled)) finish()
}

function startSession(jobs: { id: number; path: string }[]): void {
  scanning = true
  cancelled = false
  startedAt = Date.now()
  queue = jobs
  statusTimer = setInterval(postStatus, STATUS_INTERVAL_MS)
  postStatus()
  pump()
}

function finish(): void {
  if (!scanning) return
  if (cancelled) {
    for (const job of queue) dirs[job.id].skipped = 'Scan stopped'
    queue = []
  }
  scanning = false
  elapsedMs = Date.now() - startedAt
  currentPath = ''
  if (statusTimer) clearInterval(statusTimer)
  statusTimer = null
  version++
  postStatus()
}

function status(): ScanStatus {
  const r = dirs[0]
  return {
    scanId,
    root: rootPath,
    scanning,
    cancelled,
    files: r?.files ?? 0,
    dirs: r?.dirs ?? 0,
    bytes: r?.size ?? 0,
    errors,
    protectedSkipped,
    currentPath,
    elapsedMs: scanning ? Date.now() - startedAt : elapsedMs,
    version
  }
}

function postStatus(): void {
  parentPort!.postMessage({ event: 'status', data: status() })
}

// ---------------------------------------------------------------- queries --

function dirRow(id: number): DirRow {
  const d = dirs[id]
  return {
    kind: 'dir',
    id,
    name: d.name,
    size: d.size,
    files: d.files,
    dirs: d.dirs,
    mtime: d.mtime,
    hasChildren: d.children.length > 0 || d.fileCount > 0,
    error: d.error,
    measured: d.measured,
    skipped: d.skipped
  }
}

function fileRow(i: number): FileRow {
  const row: FileRow = { kind: 'file', id: i, name: fName[i], size: fSize[i], mtime: fMtime[i] }
  if (fFlags[i] & FLAG_HARDLINK) row.hardlink = true
  if (fFlags[i] & FLAG_SYMLINK) row.symlink = true
  return row
}

function children(id: number): ChildRow[] {
  const d = dirs[id]
  if (!d || d.deleted) return []
  const rows: ChildRow[] = d.children.map(dirRow)
  const idx: number[] = []
  for (let i = d.fileStart; i < d.fileStart + d.fileCount; i++) if (fParent[i] === id) idx.push(i)
  if (idx.length > FILE_ROW_CAP) {
    idx.sort((a, b) => fSize[b] - fSize[a])
    let rest = 0
    for (let k = FILE_ROW_CAP; k < idx.length; k++) rest += fSize[idx[k]]
    for (let k = 0; k < FILE_ROW_CAP; k++) rows.push(fileRow(idx[k]))
    rows.push({ kind: 'more', parent: id, count: idx.length - FILE_ROW_CAP, size: rest })
  } else {
    for (const i of idx) rows.push(fileRow(i))
  }
  return rows
}

/** Flags every folder in the subtree of `scope`; null means "everything". */
function subtreeMask(scope: number): Uint8Array | null {
  if (scope === 0) return null
  const mask = new Uint8Array(dirs.length)
  const stack = [scope]
  while (stack.length) {
    const id = stack.pop()!
    mask[id] = 1
    for (const c of dirs[id].children) stack.push(c)
  }
  return mask
}

function extStats(scope: number): ExtStat[] {
  if (!dirs[scope] || dirs[scope].deleted) return []
  const mask = subtreeMask(scope)
  const bytes = new Float64Array(extNames.length)
  const counts = new Float64Array(extNames.length)
  for (let i = 0; i < fileLen; i++) {
    const p = fParent[i]
    if (p < 0 || (mask && !mask[p])) continue
    bytes[fExt[i]] += fSize[i]
    counts[fExt[i]]++
  }
  const out: ExtStat[] = []
  for (let e = 0; e < extNames.length; e++) {
    if (counts[e] > 0) out.push({ ext: extNames[e], bytes: bytes[e], count: counts[e] })
  }
  out.sort((a, b) => b.bytes - a.bytes)
  return out.slice(0, 500)
}

function largestFiles(scope: number, limit: number): LargeFile[] {
  if (!dirs[scope] || dirs[scope].deleted) return []
  const mask = subtreeMask(scope)
  // `top` is kept sorted ascending by size; top[0] is the current threshold.
  const top: number[] = []
  for (let i = 0; i < fileLen; i++) {
    const p = fParent[i]
    if (p < 0 || (mask && !mask[p])) continue
    const s = fSize[i]
    if (top.length === limit && s <= fSize[top[0]]) continue
    let lo = 0
    let hi = top.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (fSize[top[mid]] < s) lo = mid + 1
      else hi = mid
    }
    top.splice(lo, 0, i)
    if (top.length > limit) top.shift()
  }
  const scopePath = dirPath(scope)
  return top.reverse().map((i) => {
    const full = dirPath(fParent[i])
    let rel = full.slice(scopePath.length).replace(/^\//, '')
    if (rel === '') rel = '.'
    return { id: i, dirId: fParent[i], name: fName[i], dir: rel, size: fSize[i], mtime: fMtime[i] }
  })
}

const treeView: TreeView = {
  get rootPath() {
    return rootPath
  },
  get dirCount() {
    return dirs.length
  },
  dirName: (id) => dirs[id].name,
  dirParent: (id) => dirs[id].parent,
  dirChildren: (id) => dirs[id].children,
  dirSize: (id) => dirs[id].size,
  dirMtime: (id) => dirs[id].mtime,
  dirAlive: (id) => !!dirs[id] && !dirs[id].deleted,
  dirPath,
  dirFiles: (id) => {
    const d = dirs[id]
    const out: number[] = []
    for (let i = d.fileStart; i < d.fileStart + d.fileCount; i++) if (fParent[i] === id) out.push(i)
    return out
  },
  get fileCount() {
    return fileLen
  },
  fileParent: (i) => fParent[i],
  fileName: (i) => fName[i],
  fileSize: (i) => fSize[i],
  fileMtime: (i) => fMtime[i]
}

/** Folders that could not be read, with the error code. */
function unreadable(): UnreadableDir[] {
  const out: UnreadableDir[] = []
  for (let id = 0; id < dirs.length; id++) {
    const d = dirs[id]
    if (d.error && !d.deleted) out.push({ id, path: dirPath(id), code: d.error, measured: d.measured ?? false })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * Fills in sizes of unreadable folders measured by an administrator `du`
 * (bytes include the folder entry itself). Their contents stay unlisted.
 */
function applyMeasured(items: { id: number; bytes: number }[]): number {
  let n = 0
  for (const { id, bytes } of items) {
    const d = dirs[id]
    if (!d || d.deleted || !d.error || d.measured) continue
    bumpUp(id, Math.max(0, bytes - d.entryBytes), 0, 0, 0)
    d.measured = true
    errors--
    n++
  }
  version++
  postStatus()
  return n
}

function ancestors(id: number): number[] {
  const out: number[] = []
  let cur = dirs[id]?.parent ?? -1
  while (cur >= 0) {
    out.unshift(cur)
    cur = dirs[cur].parent
  }
  return out
}

// ---------------------------------------------------------- modifications --

/** Marks a folder's contents (files and subfolders, recursively) as deleted. */
function dropContents(id: number): void {
  const stack = [id]
  while (stack.length) {
    const cur = stack.pop()!
    const d = dirs[cur]
    for (let i = d.fileStart; i < d.fileStart + d.fileCount; i++) {
      if (fParent[i] === cur) fParent[i] = -1
    }
    for (const c of d.children) {
      const cd = dirs[c]
      cd.deleted = true
      if (cd.skipped === PROTECTED_REASON) protectedSkipped--
      if (cd.error && !cd.measured) errors--
      stack.push(c)
    }
  }
}

/** Recomputes the "latest modified" date of a folder and its ancestors. */
function refreshMtimeUp(id: number): void {
  let cur = id
  while (cur >= 0) {
    const d = dirs[cur]
    let m = d.entryMtime
    for (let i = d.fileStart; i < d.fileStart + d.fileCount; i++) {
      if (fParent[i] === cur && fMtime[i] > m) m = fMtime[i]
    }
    for (const c of d.children) if (dirs[c].mtime > m) m = dirs[c].mtime
    d.mtime = m
    cur = d.parent
  }
}

function remove(ref: NodeRef): void {
  if (ref.type === 'file') {
    const p = fParent[ref.id]
    if (p < 0) return
    fParent[ref.id] = -1
    bumpUp(p, -fSize[ref.id], -1, 0, 0)
    refreshMtimeUp(p)
  } else {
    const d = dirs[ref.id]
    if (!d || d.deleted || ref.id === 0) return
    bumpUp(d.parent, -d.size, -d.files, -(d.dirs + 1), 0)
    const siblings = dirs[d.parent].children
    siblings.splice(siblings.indexOf(ref.id), 1)
    dropContents(ref.id)
    d.deleted = true
    if (d.error && !d.measured) errors--
    if (d.skipped === PROTECTED_REASON) protectedSkipped--
    refreshMtimeUp(d.parent)
  }
  version++
  postStatus()
}

function rescan(id: number): void {
  if (scanning) throw new Error('A scan is already running')
  const d = dirs[id]
  if (!d || d.deleted) throw new Error('Folder no longer exists')
  if (d.parent >= 0) bumpUp(d.parent, -(d.size - d.entryBytes), -d.files, -d.dirs, 0)
  dropContents(id)
  if (d.error && !d.measured) errors--
  d.measured = undefined
  d.children = []
  d.fileCount = 0
  d.size = d.entryBytes
  d.files = 0
  d.dirs = 0
  d.mtime = d.entryMtime
  d.error = undefined
  if (d.skipped === PROTECTED_REASON) protectedSkipped--
  d.skipped = undefined
  if (d.parent >= 0) refreshMtimeUp(d.parent)
  startSession([{ id, path: dirPath(id) }])
}

// --------------------------------------------------------------- protocol --

const handlers: Record<string, (...args: never[]) => unknown> = {
  status,
  children: (ids: number[]) => {
    const out: Record<number, ChildRow[]> = {}
    for (const id of ids) out[id] = children(id)
    return out
  },
  dirInfo: (id: number) => (dirs[id] && !dirs[id].deleted ? dirRow(id) : null),
  ancestors,
  unreadable,
  cleanup: () => findCleanup(treeView, workerData.home as string),
  applyMeasured,
  extStats,
  largestFiles,
  path: refPath,
  remove,
  rescan,
  stop: () => {
    cancelled = true
  }
}

parentPort!.on('message', (msg: { id: number; method: string; params: unknown[] }) => {
  try {
    const fn = handlers[msg.method] as (...a: unknown[]) => unknown
    if (!fn) throw new Error('Unknown method ' + msg.method)
    parentPort!.postMessage({ id: msg.id, result: fn(...msg.params) })
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: (e as Error).message ?? String(e) })
  }
})

// Root folder: follow a symlink if the user picked one.
try {
  const st = fs.statSync(rootPath)
  rootDev = st.dev
  newDir(rootPath, -1, st.blocks * 512, st.mtimeMs)
  startSession([{ id: 0, path: rootPath }])
} catch (e) {
  newDir(rootPath, -1, 0, 0)
  dirs[0].error = errCode(e)
  errors = 1
  postStatus()
}
