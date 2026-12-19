# OBS Chapter Importer for Premiere Pro

Automatically imports **OBS chapter markers** from hybrid MP4/MOV recordings into Adobe Premiere Pro as **source-level clip markers** — visible in the Source Monitor and Markers panel. Works for single and bulk imports.

|                           Panel                            |                               Imported markers                                |
| :--------------------------------------------------------: | :---------------------------------------------------------------------------: |
| ![OBS Chapter Importer panel](assets/readme/plugin_ui.png) | ![Imported chapter markers in Premiere Pro](assets/readme/marker_example.png) |

## Features

- Detects newly imported OBS recordings and adds chapter markers automatically
- Bulk support — **Scan project now** processes every eligible clip in the project
- Configurable marker type (Comment, Chapter, Segmentation) and color
- Optional OBS "Start" marker at 0:00
- Reads MP4/MOV metadata directly — media files are never modified

## Requirements

- **Premiere Pro 26.x**
- **OBS 30.2+** recording in **Hybrid MP4** (or Hybrid MOV on OBS 32+) with chapter markers enabled
  - Enable via OBS **Settings → Hotkeys → Add chapter marker**

## Installation

### GitHub Release (recommended)

1. Download the latest `.ccx` from the [Releases page](https://github.com/denkiusagi/obs-chapter-importer/releases/latest).
2. Double-click the `.ccx` to install it through Creative Cloud (accept the unsigned-plugin prompt if shown).
3. Restart Premiere Pro, then open **Window → Extensions → OBS Chapter Importer**.

### Build from source

1. Clone the repository.
2. Build the bundle with PowerShell:

   ```powershell
   .\build-ccx.ps1
   ```

   This produces `dist\OBSChapterImporter-<version>.ccx` (for example `dist\OBSChapterImporter-0.1.0.ccx`).
3. Install the `.ccx` the same way as above.

## Usage

1. Open the panel from **Window → Extensions → OBS Chapter Importer** and dock it.
2. Import your OBS recordings into the project — chapter markers are added to newly imported clips automatically.
3. Use **Scan project now** to re-check every clip in the project.
4. Markers live on the **source clip**. Open the clip in the Source Monitor or the Markers panel to view them.

> Markers are source-level, not timeline-level. This is intentional.

## Development

Architecture, parser tests, build notes, and troubleshooting are documented in [`AGENTS.md`](AGENTS.md).
