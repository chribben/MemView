// Cleanup suggestions: a deliberately short, curated list of places on macOS
// that are known to be safe (or safe-ish) to remove, matched against the
// scanned tree. Nothing is suggested just for being large or cache-like:
// every rule names a specific location or a specific, verifiable pattern.

import type { CleanupGroup, CleanupItem, CleanupLevel } from '../shared/types'

/** Read-only view of the scanner's in-memory tree. */
export interface TreeView {
  rootPath: string
  dirCount: number
  dirName(id: number): string
  dirParent(id: number): number
  dirChildren(id: number): number[]
  dirSize(id: number): number
  dirMtime(id: number): number
  dirAlive(id: number): boolean
  dirPath(id: number): string
  dirFiles(id: number): number[] // live files directly in the folder
  fileCount: number
  fileParent(i: number): number // -1 when deleted
  fileName(i: number): string
  fileSize(i: number): number
  fileMtime(i: number): number
}

const DAY = 24 * 60 * 60 * 1000
const STALE_PROJECT_DAYS = 90 // a project untouched this long has "unused" dependencies
const OLD_FILE_DAYS = 365
const MIN_ITEM = 1_000_000 // ignore items under 1 MB
const MIN_VM_FILE = 500_000_000
const MIN_OLD_FILE = 1_000_000_000

interface GroupDef {
  title: string
  level: CleanupLevel
  why: string
  restore: string
  warning?: string
  action?: CleanupGroup['action']
  command?: string
}

const GROUPS: Record<string, GroupDef> = {
  caches: {
    title: 'App caches',
    level: 'safe',
    why: 'Temporary data apps keep to work faster (~/Library/Caches and the caches of Electron and Chromium apps).',
    restore: 'Apps rebuild them as needed. They may feel slower for a while.',
    warning: 'Quit an app before removing its cache.'
  },
  logs: {
    title: 'Logs and diagnostic reports',
    level: 'safe',
    why: 'Log files and crash reports in ~/Library/Logs.',
    restore: 'Nothing is lost except the history of past problems.'
  },
  'xcode-build': {
    title: 'Xcode build data',
    level: 'safe',
    why: 'DerivedData holds intermediate build products and indexes; simulator caches hold generated files.',
    restore: 'Xcode recreates them on the next build, which takes longer once.'
  },
  'package-caches': {
    title: 'Package manager caches',
    level: 'safe',
    why: 'Downloaded copies of packages kept by npm, Yarn, pnpm, Bun, pip, Gradle, Maven, Cargo and Go.',
    restore: 'Packages are downloaded again the next time a project needs them.'
  },
  'project-deps': {
    title: 'Dependencies of inactive projects',
    level: 'rebuild',
    why: `node_modules, Python virtual environments and Rust build output in projects with no changes for ${STALE_PROJECT_DAYS} days or more.`,
    restore: 'Run npm install, recreate the virtual environment, or rebuild when you work on the project again.'
  },
  'device-support': {
    title: 'Xcode device support files',
    level: 'rebuild',
    why: 'Debug symbols Xcode copies from each iPhone, Watch or Apple TV version you have connected.',
    restore: 'Xcode copies them again when a device with that OS version is connected.'
  },
  installers: {
    title: 'Installers in Downloads',
    level: 'download',
    why: 'Disk images and installer packages (.dmg, .pkg) in your Downloads folder. Once an app is installed, they are no longer needed.',
    restore: 'Download them again from the vendor if you ever need them.'
  },
  models: {
    title: 'AI models',
    level: 'download',
    why: 'Models downloaded by Hugging Face, Ollama or LM Studio.',
    restore: 'Download them again in the tool that uses them (this can take a while for large models).'
  },
  'android-images': {
    title: 'Android emulator system images',
    level: 'download',
    why: 'Operating system images for Android emulators, one per Android version and device type.',
    restore: 'Download them again in Android Studio › SDK Manager. Emulators that use a removed image stop working until then.'
  },
  'ios-backups': {
    title: 'iPhone and iPad backups',
    level: 'review',
    why: 'Local device backups made by Finder.',
    restore: 'A deleted backup cannot be restored. Keep at least the latest backup of each device you use.',
    warning: 'Only remove backups of devices you no longer have or that are backed up to iCloud.'
  },
  'xcode-archives': {
    title: 'Xcode archives',
    level: 'review',
    why: 'Archived app builds, used to submit apps and to symbolicate crash reports.',
    restore: 'Cannot be recreated exactly. Keep archives of releases you still support.'
  },
  vms: {
    title: 'Virtual machines and disk images',
    level: 'review',
    why: 'Virtual machine bundles and disk images (UTM, Parallels, VMware, Android emulators, Colima, Lima, Podman).',
    restore: 'Removing a virtual machine deletes everything inside it.',
    warning: 'Prefer deleting virtual machines from the app or tool that created them.'
  },
  'old-large': {
    title: 'Large files not changed in a year',
    level: 'review',
    why: `Files over 1 GB in your own folders (not app data in ~/Library) that have not been modified for ${OLD_FILE_DAYS} days or more.`,
    restore: 'Gone for good once the Trash is emptied. Check each one before removing it.'
  },
  docker: {
    title: 'Docker disk image',
    level: 'review',
    why: 'Docker Desktop keeps all images, containers and volumes in a single disk image.',
    restore: 'Pruning removes stopped containers, unused networks, dangling images and build cache.',
    warning: 'Never delete Docker.raw by hand. Use Docker’s own cleanup. Adding --volumes would also delete data volumes.',
    action: 'command',
    command: 'docker system prune'
  },
  simulators: {
    title: 'iOS simulators',
    level: 'review',
    why: 'Simulator devices created by Xcode, including ones for runtimes that are no longer installed.',
    restore: 'Removes only simulators whose runtime is gone. Others can be deleted in Xcode › Devices and Simulators.',
    action: 'command',
    command: 'xcrun simctl delete unavailable'
  },
  trash: {
    title: 'Trash',
    level: 'safe',
    why: 'Items you already moved to the Trash still take up space.',
    restore: 'Emptying the Trash deletes them permanently.',
    action: 'show'
  }
}

/** Exact locations, relative to the home folder. `children`: each entry inside is its own item. */
const LOCATIONS: { rel: string; group: string; children?: boolean }[] = [
  { rel: 'Library/Caches', group: 'caches', children: true },
  { rel: 'Library/Containers/com.apple.mail/Data/Library/Mail Downloads', group: 'caches' },
  { rel: 'Library/Logs', group: 'logs', children: true },
  { rel: 'Library/Developer/Xcode/DerivedData', group: 'xcode-build', children: true },
  { rel: 'Library/Developer/CoreSimulator/Caches', group: 'xcode-build' },
  { rel: '.npm/_cacache', group: 'package-caches' },
  { rel: '.cache/yarn', group: 'package-caches' },
  { rel: 'Library/pnpm/store', group: 'package-caches' },
  { rel: '.pnpm-store', group: 'package-caches' },
  { rel: '.bun/install/cache', group: 'package-caches' },
  { rel: '.cache/pip', group: 'package-caches' },
  { rel: '.gradle/caches', group: 'package-caches' },
  { rel: '.m2/repository', group: 'package-caches' },
  { rel: '.cargo/registry/cache', group: 'package-caches' },
  { rel: 'go/pkg/mod/cache/download', group: 'package-caches' },
  { rel: 'Library/Developer/Xcode/iOS DeviceSupport', group: 'device-support', children: true },
  { rel: 'Library/Developer/Xcode/watchOS DeviceSupport', group: 'device-support', children: true },
  { rel: 'Library/Developer/Xcode/tvOS DeviceSupport', group: 'device-support', children: true },
  { rel: '.cache/huggingface/hub', group: 'models', children: true },
  { rel: '.ollama/models', group: 'models' },
  { rel: '.lmstudio/models', group: 'models', children: true },
  { rel: '.cache/lm-studio/models', group: 'models', children: true },
  { rel: 'Library/Android/sdk/system-images', group: 'android-images', children: true },
  { rel: 'Library/Application Support/MobileSync/Backup', group: 'ios-backups', children: true },
  { rel: 'Library/Developer/Xcode/Archives', group: 'xcode-archives', children: true },
  { rel: 'Library/Developer/CoreSimulator/Devices', group: 'simulators' },
  { rel: '.Trash', group: 'trash' }
]

const DOCKER_RAW = 'Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw'

// Chromium/Electron cache folders inside ~/Library/Application Support/<App>/…
const APP_CACHE_NAMES = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'CachedData',
  'CacheStorage',
  'DawnCache',
  'DawnGraphiteCache',
  'GrShaderCache',
  'ShaderCache'
])
const APP_CACHE_MAX_DEPTH = 4 // levels below Application Support

const VM_BUNDLE = /\.(utm|pvm|vmwarevm|avd)$/i
const VM_FILE = /\.(qcow2|vdi|vmdk|vhdx)$/i
const INSTALLER = /\.(dmg|pkg|mpkg)$/i

function vmHint(path: string): string | undefined {
  if (path.includes('/.colima/')) return 'Colima VM: remove with “colima delete”.'
  if (path.includes('/.lima/')) return 'Lima VM: remove with “limactl delete <name>”.'
  if (path.includes('/containers/podman/machine/')) return 'Podman machine: remove with “podman machine rm”.'
  if (path.includes('/.android/avd/')) return 'Android emulator: delete it in Android Studio › Device Manager.'
  if (/\.utm$/i.test(path)) return 'UTM virtual machine: delete it in UTM.'
  if (/\.pvm$/i.test(path)) return 'Parallels virtual machine: remove it in Parallels Desktop.'
  return undefined
}

function ago(ms: number, now: number): string {
  const days = Math.floor((now - ms) / DAY)
  if (days < 60) return `${days} days`
  if (days < 730) return `${Math.round(days / 30)} months`
  return `${Math.floor(days / 365)} years`
}

export function findCleanup(t: TreeView, home: string, now = Date.now()): CleanupGroup[] {
  const items = new Map<string, CleanupItem[]>()
  const claimed = new Uint8Array(t.dirCount) // folders already suggested (or containing suggestions)
  const claimedFiles = new Set<number>()
  const homeSlash = home.endsWith('/') ? home : home + '/'

  const add = (group: string, item: CleanupItem): void => {
    if (item.size < MIN_ITEM && group !== 'trash') return
    let list = items.get(group)
    if (!list) items.set(group, (list = []))
    list.push(item)
  }
  const dirItem = (id: number, name?: string, detail?: string): CleanupItem => ({
    ref: { type: 'dir', id },
    dirId: id,
    name: name ?? t.dirName(id),
    path: t.dirPath(id),
    size: t.dirSize(id),
    mtime: t.dirMtime(id),
    detail
  })
  const fileItem = (i: number, detail?: string): CleanupItem => {
    const dir = t.fileParent(i)
    const p = t.dirPath(dir)
    return {
      ref: { type: 'file', id: i },
      dirId: dir,
      name: t.fileName(i),
      path: (p.endsWith('/') ? p : p + '/') + t.fileName(i),
      size: t.fileSize(i),
      mtime: t.fileMtime(i),
      detail
    }
  }

  /** Folder id for an absolute path, or -1 if it is not in the scanned tree. */
  const findDir = (abs: string): number => {
    const root = t.rootPath
    let rest: string
    if (abs === root) return 0
    if (root === '/') rest = abs.slice(1)
    else if (abs.startsWith(root + '/')) rest = abs.slice(root.length + 1)
    else return -1
    let cur = 0
    for (const name of rest.split('/')) {
      const next = t.dirChildren(cur).find((c) => t.dirName(c) === name)
      if (next === undefined) return -1
      cur = next
    }
    return t.dirAlive(cur) ? cur : -1
  }
  const markSubtree = (id: number): void => {
    const stack = [id]
    while (stack.length) {
      const cur = stack.pop()!
      claimed[cur] = 1
      for (const c of t.dirChildren(cur)) stack.push(c)
    }
  }

  // 1. Exact locations.
  for (const loc of LOCATIONS) {
    const id = findDir(home + '/' + loc.rel)
    if (id < 0 || claimed[id]) continue
    if (loc.children) {
      for (const c of t.dirChildren(id)) add(loc.group, dirItem(c))
      for (const f of t.dirFiles(id)) add(loc.group, fileItem(f))
    } else {
      add(loc.group, dirItem(id, loc.rel.startsWith('.') ? '~/' + loc.rel : t.dirName(id)))
    }
    markSubtree(id)
  }
  const dockerDir = findDir(home + '/' + DOCKER_RAW.replace(/\/[^/]+$/, ''))
  if (dockerDir >= 0) {
    for (const f of t.dirFiles(dockerDir)) {
      if (t.fileName(f) === 'Docker.raw') {
        add('docker', fileItem(f))
        claimedFiles.add(f)
      }
    }
  }

  // 2. Walk the home folder (or the scanned folder, if it is not inside home)
  //    for project dependencies, app caches and virtual machines.
  //    Outside home (e.g. an external drive) only the project and VM patterns
  //    apply, and the file checks below are skipped.
  const homeId = findDir(home)
  const rootUnderHome = t.rootPath.startsWith(homeSlash)
  const underHome = homeId >= 0 || rootUnderHome
  const start = homeId >= 0 ? homeId : 0
  const inHome = new Uint8Array(t.dirCount) // walked folders inside home, for the file checks below
  const inDownloads = new Uint8Array(t.dirCount)
  const inPrivate = new Uint8Array(t.dirCount) // ~/Library, hidden folders, app bundles
  const appSupport = findDir(home + '/Library/Application Support')

  // A "private" folder (~/Library, hidden folders in home, app bundles) never
  // holds user projects. Work out where the walk starts if it is below home.
  const relSegments = homeId < 0 && rootUnderHome ? t.rootPath.slice(homeSlash.length).split('/') : []
  const startPrivate =
    (relSegments.length > 0 && (relSegments[0] === 'Library' || relSegments[0].startsWith('.'))) ||
    t.rootPath.split('/').some((seg) => seg.endsWith('.app'))
  const startDownloads = relSegments[0] === 'Downloads'

  if (start >= 0) {
    // [folder, private?, depth below Application Support (-1: not inside), in Downloads?]
    const stack: [number, boolean, number, boolean][] = [[start, startPrivate, -1, startDownloads]]
    while (stack.length) {
      const [id, priv, appDepth, downloads] = stack.pop()!
      if (claimed[id]) continue
      if (underHome) inHome[id] = 1
      if (priv) inPrivate[id] = 1
      if (downloads) inDownloads[id] = 1
      const name = t.dirName(id)
      const path = t.dirPath(id)

      if (appDepth > 0 && APP_CACHE_NAMES.has(name)) {
        const seg = path.slice(t.dirPath(appSupport).length + 1).split('/')
        const label = seg.length > 2 ? `${seg[0]} › … › ${seg[seg.length - 1]}` : seg.join(' › ')
        add('caches', dirItem(id, label))
        markSubtree(id)
        continue
      }
      if (VM_BUNDLE.test(name)) {
        add('vms', dirItem(id, undefined, vmHint(path)))
        markSubtree(id)
        continue
      }
      if (!priv && id !== start) {
        const project = t.dirParent(id)
        const siblingFiles = (): string[] => t.dirFiles(project).map((f) => t.fileName(f))
        let kind: string | null = null
        if (name === 'node_modules' && siblingFiles().includes('package.json')) kind = 'npm'
        else if ((name === '.venv' || name === 'venv') && t.dirFiles(id).some((f) => t.fileName(f) === 'pyvenv.cfg'))
          kind = 'python'
        else if (name === 'target' && siblingFiles().includes('Cargo.toml')) kind = 'rust'
        if (kind) {
          // Latest change in the project, ignoring the dependency folder itself.
          let last = 0
          for (const f of t.dirFiles(project)) last = Math.max(last, t.fileMtime(f))
          for (const c of t.dirChildren(project)) if (c !== id) last = Math.max(last, t.dirMtime(c))
          if (last === 0) last = t.dirMtime(id) // nothing else in the folder: go by the dependencies
          if (now - last >= STALE_PROJECT_DAYS * DAY) {
            add('project-deps', dirItem(id, `${t.dirName(project)} › ${name}`, `Project unchanged for ${ago(last, now)}`))
          }
          markSubtree(id) // never look inside dependencies
          continue
        }
      }

      for (const c of t.dirChildren(id)) {
        const cn = t.dirName(c)
        const atHomeTop = id === homeId
        const childPriv = priv || cn.endsWith('.app') || (atHomeTop && (cn === 'Library' || cn.startsWith('.')))
        const childApp = c === appSupport ? 0 : appDepth >= 0 && appDepth < APP_CACHE_MAX_DEPTH ? appDepth + 1 : -1
        const childDownloads = downloads || (atHomeTop && cn === 'Downloads')
        stack.push([c, childPriv, childApp, childDownloads])
      }
    }
  }

  // 3. Files: installers in Downloads, VM disk images, large old files.
  for (let i = 0; i < t.fileCount; i++) {
    const p = t.fileParent(i)
    if (p < 0 || claimed[p] || !inHome[p] || claimedFiles.has(i)) continue
    const name = t.fileName(i)
    const size = t.fileSize(i)
    if (inDownloads[p] && INSTALLER.test(name)) {
      add('installers', fileItem(i))
    } else if (size >= MIN_VM_FILE && VM_FILE.test(name)) {
      const item = fileItem(i)
      item.detail = vmHint(item.path)
      add('vms', item)
    } else if (!inPrivate[p] && size >= MIN_OLD_FILE && now - t.fileMtime(i) >= OLD_FILE_DAYS * DAY) {
      add('old-large', fileItem(i, `Not modified for ${ago(t.fileMtime(i), now)}`))
    }
  }

  const order: CleanupLevel[] = ['safe', 'rebuild', 'download', 'review']
  const groups: CleanupGroup[] = []
  for (const [id, list] of items) {
    const def = GROUPS[id]
    const total = list.reduce((s, it) => s + it.size, 0)
    if (total < MIN_ITEM) continue
    list.sort((a, b) => b.size - a.size)
    groups.push({
      id,
      title: def.title,
      level: def.level,
      why: def.why,
      restore: def.restore,
      warning: def.warning,
      action: def.action ?? 'trash',
      command: def.command,
      items: list,
      total
    })
  }
  groups.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level) || b.total - a.total)
  return groups
}
