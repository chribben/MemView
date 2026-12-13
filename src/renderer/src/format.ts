// macOS reports sizes in decimal units (1 GB = 1000^3 bytes), so we do too.
const UNITS = ['KB', 'MB', 'GB', 'TB', 'PB']

export function formatBytes(n: number): string {
  if (n < 1000) return `${Math.round(n)} bytes`
  let v = n / 1000
  let i = 0
  while (v >= 1000 && i < UNITS.length - 1) {
    v /= 1000
    i++
  }
  return `${v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0)} ${UNITS[i]}`
}

const countFmt = new Intl.NumberFormat()
export const formatCount = (n: number): string => countFmt.format(n)

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export const formatDate = (ms: number): string => (ms > 0 ? dateFmt.format(ms) : '—')

export function formatPercent(part: number, whole: number): string {
  if (whole <= 0) return '0%'
  const p = (part / whole) * 100
  if (p > 0 && p < 0.1) return '<0.1%'
  return `${p.toFixed(p < 10 ? 1 : 0)}%`
}

export function formatDuration(ms: number): string {
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)} s`
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`
}

export const extLabel = (ext: string): string => (ext ? `.${ext}` : 'No extension')
