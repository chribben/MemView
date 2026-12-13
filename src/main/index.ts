import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  shell,
  type MenuItemConstructorOptions
} from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import createScannerWorker from './scanner.worker?nodeWorker'
import type { Worker } from 'node:worker_threads'
import type {
  MenuCommand,
  NodeRef,
  ProtectedChoice,
  ScanStatus,
  UnreadableDir,
  VolumeInfo
} from '../shared/types'

let win: BrowserWindow | null = null

// ------------------------------------------------------------ scanner -----

class Scanner {
  private worker: Worker
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  last: ScanStatus | null = null

  constructor(
    readonly root: string,
    readonly skip: string[],
    onStatus: (s: ScanStatus) => void
  ) {
    this.worker = createScannerWorker({ workerData: { root, skip, home: os.homedir(), scanId: ++scanCounter } })
    this.worker.on('message', (msg) => {
      if (msg.event === 'status') {
        this.last = msg.data
        onStatus(msg.data)
        return
      }
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error))
      else p.resolve(msg.result)
    })
    this.worker.on('error', (err) => console.error('scanner worker error', err))
  }

  call<T>(method: string, ...params: unknown[]): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.worker.postMessage({ id, method, params })
    })
  }

  dispose(): void {
    for (const p of this.pending.values()) p.reject(new Error('Scan closed'))
    this.pending.clear()
    void this.worker.terminate()
  }
}

let scanner: Scanner | null = null
let scanCounter = 0

function send(channel: string, ...args: unknown[]): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

function sendCommand(cmd: MenuCommand, arg?: unknown): void {
  send('command', cmd, arg)
}

function startScan(root: string, skip: string[]): void {
  scanner?.dispose()
  scanner = new Scanner(root, skip, (s) => send('status', s))
  app.addRecentDocument(root)
  win?.setRepresentedFilename(root)
  win?.setTitle(path.basename(root) || root)
}

// ------------------------------------------------- macOS privacy (TCC) -----
//
// macOS asks the user before an app reads these folders, one popup per folder
// (and, for app data, one per app). Full Disk Access covers all of them.
// Only the user can grant it: apps cannot give themselves permissions.

const PROTECTED: { rel: string; label: string }[] = [
  { rel: 'Desktop', label: 'Desktop' },
  { rel: 'Documents', label: 'Documents' },
  { rel: 'Downloads', label: 'Downloads' },
  { rel: 'Library/Mobile Documents', label: 'iCloud Drive' },
  { rel: 'Library/Containers', label: 'other apps’ data' },
  { rel: 'Library/Group Containers', label: 'other apps’ data' }
]

const FDA_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'

/** Probes a file only Full Disk Access can open; fails silently, never prompts. */
function hasFullDiskAccess(): boolean {
  try {
    const tccDb = path.join(os.homedir(), 'Library/Application Support/com.apple.TCC/TCC.db')
    fs.closeSync(fs.openSync(tccDb, 'r'))
    return true
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return code !== 'EPERM' && code !== 'EACCES'
  }
}

/** Protected folders that a scan of `root` would walk into. Choosing one of
 *  them as the root is consent, so it is not listed. */
function protectedUnder(root: string): { path: string; label: string }[] {
  const prefix = root.endsWith('/') ? root : root + '/'
  return PROTECTED.map((p) => ({ path: path.join(os.homedir(), p.rel), label: p.label })).filter(
    (p) => p.path.startsWith(prefix) && fs.existsSync(p.path)
  )
}

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

function loadProtectedChoice(): ProtectedChoice {
  try {
    const c = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).protectedChoice
    return c === 'skip' || c === 'scan' ? c : 'ask'
  } catch {
    return 'ask'
  }
}

function saveProtectedChoice(choice: ProtectedChoice): void {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
  fs.writeFileSync(settingsFile(), JSON.stringify({ protectedChoice: choice }, null, 2))
}

function joinLabels(labels: string[]): string {
  const u = [...new Set(labels)]
  return u.length <= 1 ? (u[0] ?? '') : `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`
}

/**
 * Entry point for every new scan. Without Full Disk Access, asks once whether
 * to skip the protected folders instead of letting macOS show a popup for each.
 */
async function requestScan(root: string): Promise<boolean> {
  let skip: string[] = []
  const guarded = hasFullDiskAccess() ? [] : protectedUnder(root)
  if (guarded.length > 0) {
    let choice = loadProtectedChoice()
    if (scanner && scanner.root === root && choice === 'ask') {
      // A rescan keeps the earlier decision.
      choice = scanner.skip.length > 0 ? 'skip' : 'scan'
    }
    if (choice === 'ask') {
      const devNote = app.isPackaged
        ? ''
        : '\n\nDevelopment build: grant it to the app that runs “npm run dev” (Terminal or Visual Studio Code).'
      const { response, checkboxChecked } = await dialog.showMessageBox(win!, {
        type: 'info',
        message: 'Skip folders protected by macOS?',
        detail:
          `MemView doesn’t have Full Disk Access, so macOS will ask for permission before it reads ` +
          `${joinLabels(guarded.map((g) => g.label))}: one popup per folder, and one for each app’s data.\n\n` +
          `Turn on Full Disk Access for MemView once in System Settings to scan everything without popups. ` +
          `You may need to quit and reopen MemView afterwards.` +
          devNote,
        buttons: ['Skip Protected Folders', 'Scan Anyway', 'Open System Settings…', 'Cancel'],
        defaultId: 0,
        cancelId: 3,
        checkboxLabel: 'Remember my choice'
      })
      if (response === 3) return false
      if (response === 2) {
        void shell.openExternal(FDA_SETTINGS_URL)
        return false
      }
      choice = response === 0 ? 'skip' : 'scan'
      if (checkboxChecked) saveProtectedChoice(choice)
    }
    if (choice === 'skip') skip = guarded.map((g) => g.path)
  }
  startScan(root, skip)
  return true
}

// ------------------------------------------------ administrator sizes -----
//
// Full Disk Access does not make the app root: folders owned by root or other
// users (e.g. /private/var/db) stay unreadable. With the user's password, `du`
// run as root can at least measure their size. Contents are not listed.

function runAsAdmin(shellCommand: string, prompt: string): Promise<string> {
  const quote = (s: string): string => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
  const script = `do shell script ${quote(shellCommand)} with prompt ${quote(prompt)} with administrator privileges without altering line endings`
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-e', script], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout)
    )
  })
}

async function measureAsAdmin(): Promise<{ measured: number } | null> {
  const s = requireScanner()
  if (s.last?.scanning) return { measured: 0 }
  const todo = (await s.call<UnreadableDir[]>('unreadable')).filter((u) => !u.measured)
  if (todo.length === 0) return { measured: 0 }

  // Paths go through a NUL-separated file, so no path is ever parsed by a shell.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memview-'))
  const listFile = path.join(tmp, 'paths')
  fs.writeFileSync(listFile, todo.map((u) => u.path).join('\0') + '\0')
  let out: string
  try {
    // du exits non-zero when System Integrity Protection blocks even root; keep partial output.
    out = await runAsAdmin(
      `/usr/bin/xargs -0 /usr/bin/du -skx < '${listFile}' 2>/dev/null; true`,
      `MemView wants to measure ${todo.length} folders that only an administrator can read.`
    )
  } catch (e) {
    if (/-128|User canceled/i.test(String((e as Error).message))) return null
    throw e
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const idByPath = new Map(todo.map((u) => [u.path, u.id]))
  const items: { id: number; bytes: number }[] = []
  for (const line of out.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const id = idByPath.get(line.slice(tab + 1))
    const kb = Number(line.slice(0, tab))
    if (id !== undefined && Number.isFinite(kb)) items.push({ id, bytes: kb * 1024 })
  }
  const measured = await s.call<number>('applyMeasured', items)
  return { measured }
}

function requireScanner(): Scanner {
  if (!scanner) throw new Error('No scan')
  return scanner
}

// ------------------------------------------------------------ volumes -----

function statVolume(p: string, name: string): VolumeInfo | null {
  try {
    const s = fs.statfsSync(p)
    return { name, path: p, total: s.blocks * s.bsize, free: s.bavail * s.bsize }
  } catch {
    return null
  }
}

function listVolumes(): VolumeInfo[] {
  const out: VolumeInfo[] = []
  const rootDev = fs.statSync('/').dev
  let rootName = 'Macintosh HD'
  const others: VolumeInfo[] = []
  for (const name of safeReaddir('/Volumes')) {
    const p = path.join('/Volumes', name)
    try {
      const lst = fs.lstatSync(p)
      if (lst.isSymbolicLink()) {
        if (fs.realpathSync(p) === '/') rootName = name
        continue
      }
      if (fs.statSync(p).dev === rootDev) continue
    } catch {
      continue
    }
    const v = statVolume(p, name)
    if (v && v.total > 0) others.push(v)
  }
  const root = statVolume('/', rootName)
  if (root) out.push(root)
  return out.concat(others)
}

function volumeOf(p: string): VolumeInfo | null {
  const m = /^\/Volumes\/([^/]+)/.exec(p)
  if (m) {
    try {
      if (!fs.lstatSync(`/Volumes/${m[1]}`).isSymbolicLink()) return statVolume(`/Volumes/${m[1]}`, m[1])
    } catch {
      /* fall through */
    }
  }
  return listVolumes()[0] ?? null
}

function safeReaddir(p: string): string[] {
  try {
    return fs.readdirSync(p)
  } catch {
    return []
  }
}

// ------------------------------------------------------------ actions -----

async function chooseFolder(): Promise<string | null> {
  const res = await dialog.showOpenDialog(win!, {
    title: 'Choose a folder to scan',
    properties: ['openDirectory', 'treatPackageAsDirectory', 'showHiddenFiles']
  })
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0]
}

async function openAndScan(): Promise<void> {
  const p = await chooseFolder()
  if (p) await requestScan(p)
}

function formatBytes(n: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000
    i++
  }
  return i === 0 ? `${n} bytes` : `${n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0)} ${units[i]}`
}

async function trash(ref: NodeRef): Promise<boolean> {
  const s = requireScanner()
  if (s.last?.scanning) {
    await dialog.showMessageBox(win!, {
      type: 'info',
      message: 'Please wait for the scan to finish',
      detail: 'Items can be moved to the Trash once scanning is complete.'
    })
    return false
  }
  if (ref.type === 'dir' && ref.id === 0) return false
  const p = await s.call<string>('path', ref)
  const size =
    ref.type === 'dir'
      ? ((await s.call<{ size: number } | null>('dirInfo', ref.id))?.size ?? 0)
      : null
  const { response } = await dialog.showMessageBox(win!, {
    type: 'warning',
    buttons: ['Move to Trash', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `Move “${path.basename(p)}” to the Trash?`,
    detail: `${p}${size !== null ? `\n${formatBytes(size)}` : ''}\n\nThe space is freed when you empty the Trash.`
  })
  if (response !== 0) return false
  try {
    await shell.trashItem(p)
  } catch (e) {
    dialog.showErrorBox('Could not move to Trash', `${p}\n\n${(e as Error).message}`)
    return false
  }
  await s.call('remove', ref)
  return true
}

/** Moves cleanup suggestions to the Trash after a single confirmation. */
async function trashMany(
  refs: NodeRef[],
  totalBytes: number
): Promise<{ trashed: number; failed: string[] } | null> {
  const s = requireScanner()
  if (s.last?.scanning || refs.length === 0) return null
  const items = refs.filter((r) => !(r.type === 'dir' && r.id === 0))
  const paths = await Promise.all(items.map((r) => s.call<string>('path', r)))
  const home = os.homedir()
  const short = (p: string): string => (p.startsWith(home + '/') ? '~' + p.slice(home.length) : p)
  const shown = paths.slice(0, 6).map(short).join('\n')
  const more = paths.length > 6 ? `\n…and ${paths.length - 6} more` : ''
  const { response } = await dialog.showMessageBox(win!, {
    type: 'warning',
    buttons: ['Move to Trash', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `Move ${paths.length} item${paths.length === 1 ? '' : 's'} (${formatBytes(totalBytes)}) to the Trash?`,
    detail: `${shown}${more}\n\nThe space is freed when you empty the Trash.`
  })
  if (response !== 0) return null

  let trashed = 0
  const failed: string[] = []
  for (let i = 0; i < items.length; i++) {
    try {
      await shell.trashItem(paths[i])
      await s.call('remove', items[i])
      trashed++
    } catch (e) {
      failed.push(`${short(paths[i])}: ${(e as Error).message}`)
    }
  }
  if (failed.length > 0) {
    void dialog.showMessageBox(win!, {
      type: 'warning',
      message: `${failed.length} item${failed.length === 1 ? '' : 's'} could not be moved to the Trash`,
      detail: failed.slice(0, 10).join('\n') + (failed.length > 10 ? `\n…and ${failed.length - 10} more` : '')
    })
  }
  return { trashed, failed }
}

async function reveal(ref: NodeRef): Promise<void> {
  shell.showItemInFolder(await requireScanner().call<string>('path', ref))
}

async function rescanFolder(id: number): Promise<void> {
  const s = requireScanner()
  if (s.last?.scanning) return
  try {
    await s.call('rescan', id)
  } catch (e) {
    dialog.showErrorBox('Could not rescan', (e as Error).message)
  }
}

/** `scopeId`: the file's folder when the menu is opened outside the tree (adds "Show in Tree"). */
async function showContextMenu(ref: NodeRef, scopeId: number | null): Promise<void> {
  const s = requireScanner()
  const p = await s.call<string>('path', ref)
  const scanning = !!s.last?.scanning
  const isRoot = ref.type === 'dir' && ref.id === 0
  const items: MenuItemConstructorOptions[] = [
    { label: 'Open', click: () => void shell.openPath(p) },
    { label: 'Reveal in Finder', click: () => shell.showItemInFolder(p) },
    { label: 'Copy Path', click: () => clipboard.writeText(p) }
  ]
  if (scopeId !== null) {
    items.push({ label: 'Show in Tree', click: () => sendCommand('show-in-tree', { ref, dirId: scopeId }) })
  }
  if (ref.type === 'dir') {
    const info = await s.call<{ skipped?: string } | null>('dirInfo', ref.id)
    items.push(
      { type: 'separator' },
      {
        label: info?.skipped ? 'Scan This Folder' : 'Rescan This Folder',
        enabled: !scanning,
        click: () => void rescanFolder(ref.id)
      },
      { label: 'Scan as New Root', enabled: !isRoot, click: () => void requestScan(p) }
    )
  }
  items.push(
    { type: 'separator' },
    {
      label: 'Move to Trash',
      enabled: !scanning && !isRoot,
      accelerator: 'CmdOrCtrl+Backspace',
      click: () => void trash(ref)
    }
  )
  Menu.buildFromTemplate(items).popup({ window: win! })
}

// --------------------------------------------------------------- menus -----

function buildAppMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        { label: 'Scan Folder…', accelerator: 'CmdOrCtrl+O', click: () => void openAndScan() },
        { label: 'Scan Home Folder', accelerator: 'CmdOrCtrl+Shift+H', click: () => void requestScan(os.homedir()) },
        { role: 'recentDocuments', submenu: [{ role: 'clearRecentDocuments' }] },
        { type: 'separator' },
        {
          label: 'Rescan',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (scanner && !scanner.last?.scanning) void requestScan(scanner.root)
          }
        },
        { label: 'Stop Scan', accelerator: 'CmdOrCtrl+.', click: () => void scanner?.call('stop') },
        { type: 'separator' },
        { label: 'Start Page', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendCommand('home') },
        { type: 'separator' },
        { role: 'close' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Expand Selected Folder', accelerator: 'CmdOrCtrl+Right', click: () => sendCommand('expand') },
        { label: 'Collapse All', accelerator: 'CmdOrCtrl+Left', click: () => sendCommand('collapse-all') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : ([{ role: 'toggleDevTools' }] as MenuItemConstructorOptions[]))
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ----------------------------------------------------------------- ipc -----

function registerIpc(): void {
  ipcMain.handle('listVolumes', () => listVolumes())
  ipcMain.handle('homeDir', () => os.homedir())
  ipcMain.handle('chooseFolder', () => chooseFolder())
  ipcMain.handle('startScan', (_e, p: string) => {
    let root = p
    try {
      if (!fs.statSync(p).isDirectory()) root = path.dirname(p)
    } catch {
      /* let the scanner report the error */
    }
    return requestScan(root)
  })
  ipcMain.handle('stopScan', () => scanner?.call('stop'))
  ipcMain.handle('status', () => scanner?.call('status') ?? null)
  ipcMain.handle('volumeOf', (_e, p: string) => volumeOf(p))
  ipcMain.handle('children', (_e, ids: number[]) => requireScanner().call('children', ids))
  ipcMain.handle('dirInfo', (_e, id: number) => requireScanner().call('dirInfo', id))
  ipcMain.handle('ancestors', (_e, id: number) => requireScanner().call('ancestors', id))
  ipcMain.handle('extStats', (_e, id: number) => requireScanner().call('extStats', id))
  ipcMain.handle('largestFiles', (_e, id: number, limit: number) =>
    requireScanner().call('largestFiles', id, limit)
  )
  ipcMain.handle('contextMenu', (_e, ref: NodeRef, scopeId: number | null) => showContextMenu(ref, scopeId))
  ipcMain.handle('trash', (_e, ref: NodeRef) => trash(ref))
  ipcMain.handle('reveal', (_e, ref: NodeRef) => reveal(ref))
  ipcMain.handle('openFullDiskAccess', () => shell.openExternal(FDA_SETTINGS_URL))
  ipcMain.handle('hasFullDiskAccess', () => hasFullDiskAccess())
  ipcMain.handle('unreadable', () => requireScanner().call('unreadable'))
  ipcMain.handle('measureAsAdmin', () => measureAsAdmin())
  ipcMain.handle('cleanup', () => requireScanner().call('cleanup'))
  ipcMain.handle('trashMany', (_e, refs: NodeRef[], total: number) => trashMany(refs, total))
  ipcMain.handle('copyText', (_e, text: string) => clipboard.writeText(text))
  ipcMain.handle('showPath', (_e, p: string) => {
    // Folders only: opening a file from here could launch it.
    if (!fs.statSync(p).isDirectory()) throw new Error('Not a folder')
    return shell.openPath(p)
  })
  ipcMain.handle('protectedChoice', () => loadProtectedChoice())
  ipcMain.handle('setProtectedChoice', (_e, c: ProtectedChoice) => saveProtectedChoice(c))
}

// ------------------------------------------------------------- window -----

function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 960,
    minHeight: 560,
    title: 'MemView',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 17 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#f6f6f6',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    win = null
    scanner?.dispose()
    scanner = null
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

app.on('open-file', (e, p) => {
  // Dropping a folder on the Dock icon, or picking a recent document.
  e.preventDefault()
  const go = (): void => void requestScan(p)
  if (win) go()
  else app.once('browser-window-created', () => setTimeout(go, 500))
})

app.whenReady().then(() => {
  // Packaged builds get their icon from the bundle; in development, set it here.
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../../build/icon.png'))
  registerIpc()
  buildAppMenu()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => app.quit())
