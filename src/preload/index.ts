import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { MemViewApi, MenuCommand, ScanStatus } from '../shared/types'

const invoke =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args)

const api: MemViewApi = {
  listVolumes: invoke('listVolumes'),
  homeDir: invoke('homeDir'),
  chooseFolder: invoke('chooseFolder'),
  startScan: invoke('startScan'),
  stopScan: invoke('stopScan'),
  status: invoke('status'),
  volumeOf: invoke('volumeOf'),
  children: invoke('children'),
  dirInfo: invoke('dirInfo'),
  ancestors: invoke('ancestors'),
  extStats: invoke('extStats'),
  largestFiles: invoke('largestFiles'),
  contextMenu: invoke('contextMenu'),
  trash: invoke('trash'),
  reveal: invoke('reveal'),
  openFullDiskAccess: invoke('openFullDiskAccess'),
  hasFullDiskAccess: invoke('hasFullDiskAccess'),
  unreadable: invoke('unreadable'),
  measureAsAdmin: invoke('measureAsAdmin'),
  cleanup: invoke('cleanup'),
  trashMany: invoke('trashMany'),
  copyText: invoke('copyText'),
  showPath: invoke('showPath'),
  protectedChoice: invoke('protectedChoice'),
  setProtectedChoice: invoke('setProtectedChoice'),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  onStatus(cb) {
    const h = (_e: IpcRendererEvent, s: ScanStatus): void => cb(s)
    ipcRenderer.on('status', h)
    return () => ipcRenderer.removeListener('status', h)
  },
  onCommand(cb) {
    const h = (_e: IpcRendererEvent, cmd: MenuCommand, arg?: unknown): void => cb(cmd, arg)
    ipcRenderer.on('command', h)
    return () => ipcRenderer.removeListener('command', h)
  }
}

contextBridge.exposeInMainWorld('memview', api)
