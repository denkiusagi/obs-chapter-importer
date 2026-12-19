# AGENTS.md — OBS Chapter Importer for Premiere Pro

Working documentation for developers and AI agents. End-user docs are in
[`README.md`](README.md).

## Overview

A **UXP panel plugin** for Adobe Premiere Pro 26.x that watches the active
project and imports **OBS chapter markers** from hybrid MP4/MOV recordings as
**source-level clip markers** on the corresponding clip (visible in the Source
Monitor / Markers panel). It parses the MP4 box tree directly (chunked,
positioned reads — the media file is never written), then creates markers with
Premiere's official `Markers` API.

## Project layout

```
plugin/           UXP plugin (load this folder in UXP Developer Tool)
  index.html      Panel UI (HTML/CSS)
  index.js        Panel logic (watcher, parser glue, marker creation)
  parser.js       Environment-agnostic MP4/OBS chapter parser
  manifest.json   Plugin manifest (id, permissions, panel entrypoint)
  icons/          Panel/plugin icons (SVG)
tests/            Node-based tests (no Premiere needed)
  synth.js        Builds synthetic OBS-style MP4s (QT chapter track + chpl)
  parse_test.cjs  Parser self-tests
  cli.cjs         Dump chapters from a real recording: node tests/cli.cjs file.mp4
build-ccx.ps1     Packages plugin/ into dist/OBSChapterImporter.ccx (ZIP)
dist/             Build artifacts (gitignored)
```

## Build & verify

```bash
node tests/parse_test.cjs          # parser self-tests (synthetic OBS files)
node tests/cli.cjs "path.mp4"      # dump chapters from a real file
.\build-ccx.ps1                    # rebuild dist/OBSChapterImporter.ccx
node --check plugin/index.js       # syntax check (index.js uses UXP requires, so
                                   # only --check is safe in plain Node)
```

Always run the parser tests after touching `parser.js`. The tests cover: real
OBS QT chapter-track layout (incl. "Start"/"Dummy" placeholders), `includeStart`
option, first-chapter-at-zero, empty chapters, chpl fallback, and UTF-8 titles.

## How the plugin works

1. **Watcher** (`index.js`): auto mode diff-scan the project on every scan,
   processing only *newly imported* mp4/mov clips (clips already present when
   the panel loads are seeded into `knownItems` and NOT auto-processed). Manual
   **Scan project now** re-checks every clip. Auto runs on Premiere project
   events (OPENED / ACTIVATED / DIRTY) plus a lightweight 3s poll.
2. **Parser** (`parser.js`): `extractOBSChapters(readBytes, fileSize, opts)`
   scans top-level atoms, takes the **last** `moov` (hybrid MP4 has an empty
   leading moov and the real one at the end), finds the QuickTime `text`
   chapter track (hdlr handler `text`, "OBS Chapter Handler"), resolves sample
   offsets from `stts`/`stsc`/`stco`/`co64`/`stsz`, and reads each sample
   (`uint16 len + UTF-8 title + 12-byte 'encd' footer`). Timestamps are the
   cumulative `stts` deltas in the `mdhd` timescale (OBS uses 1000).
   - Strips synthetic placeholders: OBS prepends a "Start" chapter at 0:00 when
     the first real chapter is later (kept if `includeStart`), and always
     appends a "Dummy" chapter at the end.
   - Falls back to a Nero `moov/udta/chpl` atom (count offset tolerant:
     tries 4/5/8/9) for compatibility with other tools.
   - `inspectOBSChapters(...)` is a diagnostic variant returning what the file
     contains (moov count, text tracks, chapter counts).
3. **Markers** (`index.js`): one `Markers.createAddMarkerAction(...)` per
   chapter, committed in a single `project.executeTransaction(...)`. Changing
   the configured color and re-scanning re-colors existing chapter markers
   (matched by title). Clips that already have markers are never re-marked.

## Critical UXP implementation gotchas

- **`project.lockedAccess()` does NOT await async callbacks.** The correct
  pattern (from Adobe's samples): read/build actions *outside* the lock, then
  fire `executeTransaction` **synchronously inside** a synchronous
  `lockedAccess` callback, capture the returned promise, and `await` it
  afterwards. Calling `await project.lockedAccess(async () => {...})` silently
  returns 0 markers.
- Marker reads (`ppro.Markers.getMarkers(clip)` / `getMarkers()`) work outside
  the lock; only `executeTransaction` requires it.
- `clip.getMediaFilePath()` returns the source path; normalize backslashes and
  allow a `file:///` fallback for UXP `fs`.
- Media files are read with `require("fs")` chunked positioned reads
  (`fs.open`, `fs.read(fd, buffer, 0, length, position)`, `fs.lstat`,
  `fs.close`) — never whole-file reads (recordings can be many GB).
- The debug log writes to **`plugin-data:/obs-chapter-importer-debug.log`** (a
  machine-independent UXP path) — never hardcode `D:/...`/`C:/...` paths; the
  plugin must work when installed via Creative Cloud on any machine.
- Settings persist via `localStorage` under a **versioned key**
  (`...settings.vN`). Bump the key to force fresh defaults.

## Install / load for development

1. Install **UXP Developer Tool** (UDT) from developer.adobe.com/uxp.
2. UDT → **Add Plugin** → select the folder containing `manifest.json`
   (`plugin/`).
3. Enable **Developer Mode** in Premiere: Settings → Plugins → *Enable
   developer mode*, then restart Premiere (without this, UDT reports
   "No applications are connected to the service").
4. UDT → **Load** next to the plugin; in Premiere, **Window → Extensions →
   OBS Chapter Importer**. Dock it and save the workspace to auto-open it on
   every launch.
5. Optional auto-load in dev: tick **Always load** in UDT.

## Distribution

- Build the `.ccx` with `build-ccx.ps1` (it's a ZIP with `manifest.json` at the
  root; inspect with any zip tool).
- Install without the Creative Cloud UI/AGS prompt via **UPIA**:
  `"C:\Program Files\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe" /install <path>.ccx`
  (remove with `/remove`, list with `/list all`).
- **Bump `manifest.json` `version` before reinstalling** (same-version
  re-installs may be skipped).
- Manifest: `host.app` = `premierepro`, `minVersion` = `26.0.0`,
  `manifestVersion` = 5, `requiredPermissions.localFileSystem` = `fullAccess`
  (needed to read arbitrary media paths).

## Troubleshooting

- **"No OBS chapters found"** for a file → it isn't a finalized Hybrid
  MP4/MOV, has no chapter markers, or isn't readable by the parser. Confirm
  with `node tests/cli.cjs <file>`.
- **Markers on clip but not timeline** → intended; markers are source-level.
- **Watcher not firing** → the panel must be open/docked (the watcher only runs
  while the panel is loaded).
- **"Requires locked access"** → a project mutation ran outside
  `lockedAccess()` (see the gotcha above).
- **0 markers added** → `lockedAccess` async-callback mistake (see gotcha) or
  the clip already has markers (dedupe).
- **Duplicate panel / broken UI** → same plugin ID both installed (`.ccx`/UPIA)
  and loaded in UDT dev mode. Keep only one.

## Git hygiene

- `dist/`, `*.log`, and `copied-log.txt` are gitignored (build artifacts/dev
  output). Tests and `plugin/` are the source of truth.