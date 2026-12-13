export function Chevron(): React.JSX.Element {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
      <path d="M3.5 1.5 7 5l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function FolderIcon({ warn = false }: { warn?: boolean }): React.JSX.Element {
  return (
    <svg className="icon folder" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <path d="M1.5 4.2c0-.8.6-1.4 1.4-1.4h3.3l1.4 1.5h5.5c.8 0 1.4.6 1.4 1.4v6.6c0 .8-.6 1.4-1.4 1.4H2.9c-.8 0-1.4-.6-1.4-1.4z" fill="var(--folder)" />
      <path d="M1.5 6h13v5.9c0 .8-.6 1.4-1.4 1.4H2.9c-.8 0-1.4-.6-1.4-1.4z" fill="var(--folder-front)" />
      {warn && <circle cx="12.5" cy="11.5" r="3" fill="var(--critical)" stroke="var(--surface)" strokeWidth="1" />}
      {warn && <path d="M12.5 10v1.8M12.5 13v.01" stroke="#fff" strokeWidth="1.1" strokeLinecap="round" />}
    </svg>
  )
}

export function FileIcon(): React.JSX.Element {
  return (
    <svg className="icon file" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <path d="M3.5 1.5h6l3 3v10h-9z" fill="var(--file)" stroke="var(--file-stroke)" strokeWidth="1" strokeLinejoin="round" />
      <path d="M9.5 1.5v3h3" fill="none" stroke="var(--file-stroke)" strokeWidth="1" strokeLinejoin="round" />
    </svg>
  )
}
