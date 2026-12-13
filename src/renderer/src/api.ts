import type { MemViewApi } from '@shared/types'

declare global {
  interface Window {
    memview: MemViewApi
  }
}

export const api: MemViewApi = window.memview
