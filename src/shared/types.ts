// Types shared by the scanner worker, the main process and the renderer.

export type NodeRef = { type: 'dir' | 'file'; id: number }

export interface DirRow {
  kind: 'dir'
  id: number
  name: string
  size: number // allocated bytes, whole subtree
  files: number // files in subtree
  dirs: number // folders in subtree (excluding itself)
  mtime: number // latest modification in subtree (ms)
  hasChildren: boolean
  error?: string // e.g. EPERM when the folder could not be read
  measured?: boolean // unreadable, but its size was measured as administrator
  skipped?: string // reason the folder was not descended into
}

export interface FileRow {
  kind: 'file'
  id: number
  name: string
  size: number
  mtime: number
  hardlink?: boolean // additional link to an inode already counted elsewhere
  symlink?: boolean
}

export interface MoreRow {
  kind: 'more'
  parent: number
  count: number
  size: number
}

export type ChildRow = DirRow | FileRow | MoreRow

export interface ScanStatus {
  scanId: number // a new id for every scan started from scratch
  root: string
  scanning: boolean
  cancelled: boolean
  files: number
  dirs: number
  bytes: number
  errors: number // folders that could not be read (and were not measured as administrator)
  protectedSkipped: number // macOS-protected folders skipped to avoid permission popups
  currentPath: string
  elapsedMs: number
  version: number // increments whenever the tree changes
}

export interface ExtStat {
  ext: string // '' = no extension
  bytes: number
  count: number
}

export interface LargeFile {
  id: number
  dirId: number
  name: string
  dir: string // folder, relative to the queried scope
  size: number
  mtime: number
}

export interface UnreadableDir {
  id: number
  path: string
  code: string // EACCES: Unix permissions (root/other users), EPERM: blocked by macOS
  measured: boolean
}

// ------------------------------------------------------------- cleanup -----

/** How sure we are that removing something is harmless, from most to least. */
export type CleanupLevel = 'safe' | 'rebuild' | 'download' | 'review'

export interface CleanupItem {
  ref: NodeRef
  dirId: number // the folder itself, or the file's folder (for "Show in Tree")
  name: string
  path: string // full path
  size: number
  mtime: number
  detail?: string
}

export interface CleanupGroup {
  id: string
  title: string
  level: CleanupLevel
  why: string // what it is and why it is (probably) safe
  restore: string // what happens after removal
  warning?: string
  /** trash: items can be moved to the Trash; command: use the tool's own command; show: open in Finder */
  action: 'trash' | 'command' | 'show'
  command?: string
  items: CleanupItem[]
  total: number
}

export interface VolumeInfo {
  name: string
  path: string
  total: number
  free: number
}

/** What to do with macOS-protected folders when the app lacks Full Disk Access. */
export type ProtectedChoice = 'ask' | 'skip' | 'scan'

export type MenuCommand = 'home' | 'show-in-tree' | 'expand' | 'collapse-all'

export interface MemViewApi {
  listVolumes(): Promise<VolumeInfo[]>
  homeDir(): Promise<string>
  chooseFolder(): Promise<string | null>
  startScan(path: string): Promise<boolean> // false if the user cancelled
  stopScan(): Promise<void>
  status(): Promise<ScanStatus | null>
  volumeOf(path: string): Promise<VolumeInfo | null>
  children(ids: number[]): Promise<Record<number, ChildRow[]>>
  dirInfo(id: number): Promise<DirRow | null>
  ancestors(id: number): Promise<number[]>
  extStats(dirId: number): Promise<ExtStat[]>
  largestFiles(dirId: number, limit: number): Promise<LargeFile[]>
  contextMenu(ref: NodeRef, scopeId: number | null): Promise<void>
  trash(ref: NodeRef): Promise<boolean>
  reveal(ref: NodeRef): Promise<void>
  openFullDiskAccess(): Promise<void>
  hasFullDiskAccess(): Promise<boolean>
  cleanup(): Promise<CleanupGroup[]>
  /** Moves several items to the Trash after one confirmation; null if cancelled. */
  trashMany(refs: NodeRef[], totalBytes: number): Promise<{ trashed: number; failed: string[] } | null>
  copyText(text: string): Promise<void>
  showPath(path: string): Promise<void>
  unreadable(): Promise<UnreadableDir[]>
  /** Measures unreadable folders with `du` as root; null if cancelled. */
  measureAsAdmin(): Promise<{ measured: number } | null>
  protectedChoice(): Promise<ProtectedChoice>
  setProtectedChoice(choice: ProtectedChoice): Promise<void>
  pathForFile(file: File): string
  onStatus(cb: (s: ScanStatus) => void): () => void
  onCommand(cb: (cmd: MenuCommand, arg?: unknown) => void): () => void
}
