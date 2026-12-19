# OBS Chapter Importer for Premiere Pro

Automatically imports **OBS chapter markers** from hybrid MP4/MOV recordings into
Adobe Premiere Pro as **source-level clip markers** — the ones you see in the
Source Monitor and the Markers panel. Works for single and bulk imports.

## Requirements

- Premiere Pro **26.x**
- OBS **30.2+**, recording format **Hybrid MP4** (or Hybrid MOV on OBS 32+),
  with chapter markers enabled (Settings → Hotkeys → "Add chapter marker")

## Install

### Option A — development load via UXP Developer Tool

1. Install the **UXP Developer Tool** from
   [developer.adobe.com/uxp](https://developer.adobe.com/uxp).
2. Open it → **Add Plugin** → select the `plugin/` folder in this repo.
3. In Premiere Pro: **Window → Extensions → OBS Chapter Importer**.

### Option B — installable `.ccx` bundle

1. Build the bundle: `.\build-ccx.ps1` (Windows) → produces
   `dist\OBSChapterImporter.ccx`.
2. Double-click the `.ccx` to install it through Creative Cloud (you may see an
   "unsigned plugin" warning).

## Usage

Open the panel, dock it, and import your OBS recordings — newly imported clips
get their markers automatically. **Scan project now** re-checks every clip in
the project.

Markers are added to the **source** clip, so open the clip in the Source Monitor
or the Markers panel to see them.

---

Developer and project details (architecture, testing, troubleshooting, build
notes) live in [`AGENTS.md`](AGENTS.md).