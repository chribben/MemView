# MemView

A disk space analyzer for macOS, in the spirit of TreeSize. Built with Electron, React and TypeScript.

## Download

**[⬇ Download MemView for Mac](https://github.com/chribben/MemView/releases/latest/download/MemView-universal.dmg)**

It works on every Mac with Apple silicon (M1 or later) or an Intel processor, running **macOS 13 Ventura or later**.

### Installing

1. Open the downloaded **MemView-universal.dmg** and drag **MemView** into the **Applications** folder.
2. Open MemView from Applications. macOS says it can't verify that MemView is free of malware. Click **Done**.
3. Open **System Settings › Privacy & Security** and scroll down to **Security**. Next to "MemView was blocked to protect your Mac", click **Open Anyway**. Confirm with your password or Touch ID, then click **Open Anyway** once more.

You only need to do this once for each new version. macOS asks because MemView isn't signed with a paid Apple Developer certificate; nothing is wrong with the download.

<details>
<summary>Still won't open?</summary>

Open the **Terminal** app, paste this line, and press Return. Then open MemView again.

```sh
xattr -dr com.apple.quarantine /Applications/MemView.app
```

</details>

**Tip:** to scan everything without permission popups, give MemView **Full Disk Access** (see [below](#full-disk-access-no-more-permission-popups)). After installing a new version, turn the switch off and on again.

![MemView after scanning the whole disk: folder tree with size bars, and file types on the right](docs/screenshot.png)

## Features

- **Folder tree** sorted by size, with a "% of parent" bar, size, file and folder counts, and the most recent modification date. The tree updates live while scanning.
- **File types**: disk space grouped by extension for the selected folder.
- **Largest files**: the 200 biggest files under the selected folder.
- **Cleanup suggestions** (the Cleanup tab): space you can probably reclaim, grouped by how safe it is to remove. **Safe** covers app caches, logs, Xcode DerivedData, package manager caches and the Trash. **Rebuildable** covers `node_modules`, virtual environments and Rust `target` folders in projects untouched for 90+ days, plus Xcode device support files. **Re-downloadable** covers installers in Downloads, AI models and Android system images. **Review** covers iPhone backups, Xcode archives, virtual machines and large files not changed for a year. Each group explains what it is and what happens after removal. Docker and iOS simulators get their own cleanup commands instead of deletion. Selected items go to the Trash after one confirmation. The rules live in `src/main/cleanup.ts`.
- **File actions** from the right-click menu: Open, Reveal in Finder, Copy Path, Show in Tree, Rescan This Folder, Scan as New Root, and Move to Trash (⌘⌫). Totals update right away.
- Sizes are **allocated space on disk** (blocks × 512), the same measure as `du` and Finder. Hard-linked files are counted once.
- Scanning `/` skips `/System/Volumes/Data`, because APFS firmlinks would otherwise count `/Users`, `/Applications` and other folders twice. Other mounted volumes are not entered.
- Supports light and dark mode, keyboard navigation (arrow keys, Home/End, Page Up/Down), and drag and drop of a folder onto the window or the Dock icon.

## Develop

```sh
npm install        # also downloads the Electron binary
npm run dev        # run with hot reload
npm run typecheck
```

## Build

```sh
npm run dist       # creates dist/MemView-universal.dmg (Apple silicon + Intel, ad-hoc signed)
```

## Releasing a new version

```sh
npm version 0.2.0          # updates package.json, commits and tags v0.2.0
git push --follow-tags     # the Release workflow builds the DMG and publishes a GitHub Release
```

The workflow lives in `.github/workflows/release.yml`. Running it by hand (Actions › Release › Run workflow) only builds the DMG and attaches it to the run, without publishing anything. The text above the generated changelog comes from `.github/release-notes.md`.

The app is ad-hoc signed, not with an Apple Developer ID, which is why users must click **Open Anyway** once. With a Developer ID ($99/year), set `CSC_LINK`/`CSC_KEY_PASSWORD` and the notarization secrets in the workflow, remove `"identity": "-"` and turn on `hardenedRuntime`. After that the app opens with a plain double-click.

## Full Disk Access (no more permission popups)

macOS asks for permission before any app reads Desktop, Documents, Downloads, iCloud Drive or another app's data. It shows one popup per folder, and one per app for app data. An app can't grant itself these permissions. Only the user can, or a company's device management (MDM) can.

The fix is to turn on **Full Disk Access** once: System Settings › Privacy & Security › Full Disk Access › MemView, then reopen the app. MemView checks for it without causing a popup:

- The start page shows a banner with a shortcut to that settings pane while access is missing.
- Before a scan that would enter protected folders, MemView asks once: **Skip Protected Folders**, **Scan Anyway** (macOS will prompt), or **Open System Settings…**. Tick "Remember my choice" to stop being asked. The banner has an "Ask again" link to reset it.
- Skipped folders appear in the tree as "Protected by macOS". Right-click one and choose **Scan This Folder** to read just that folder.

### "Folders couldn't be read" even with Full Disk Access

Full Disk Access lifts macOS privacy protection, but it doesn't give the app administrator rights. Folders owned by `root` or other users stay unreadable to a normal app. Examples are `/private/var/db`, `/private/var/folders/…` belonging to system users, and `/System/Library/Templates`. Click **Details…** in the status bar to see the list. **Measure as Administrator…** asks for your password once and runs `du` as root to fill in their sizes; their contents stay hidden. A few folders are protected by System Integrity Protection and stay unreadable even then.

During development, macOS assigns the permission to the app that runs `npm run dev` (Terminal or Visual Studio Code), so grant it there.

The build is ad-hoc signed, so macOS recognises the app by a fingerprint of the whole bundle, and that fingerprint changes with every version. After installing an update, turn MemView's Full Disk Access switch off and on again. If that doesn't help, remove MemView from the list with **–** and add it again. A Developer ID signature would make the grant survive updates.

## Layout

| Path | Contents |
| --- | --- |
| `src/main/scanner.worker.ts` | Worker thread that walks the disk and keeps the tree in memory (files in typed arrays), and answers queries |
| `src/main/cleanup.ts` | The list of cleanup suggestion rules (known locations and patterns) |
| `src/main/index.ts` | Main process: window, menus, IPC, Trash/Finder actions |
| `src/preload/index.ts` | Exposes a small, typed API to the renderer (`window.memview`) |
| `src/renderer/src/` | React UI: virtualized tree table, side panel, start page |
| `src/shared/types.ts` | Types shared across processes |
