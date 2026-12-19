"use strict";

// OBS Chapter Importer — Premiere Pro UXP panel.
//
// Auto mode: watches the active project for *newly imported* OBS hybrid
// MP4/MOV clips (diffed against the set of clips already seen) and creates
// source-level markers on those clips. Manual "Scan project now" re-checks
// every clip in the project.
//
// Markers are added at the source level (visible in the Source Monitor and the
// Markers panel). The media file itself is only ever opened read-only.

const ppro = require("premierepro");
const fs = require("fs");
const { extractOBSChapters, inspectOBSChapters } = require("./parser.js");

const SETTINGS_KEY = "com.obs.chapterimporter.settings.v3";

// Premiere marker color palette (index -> approximate hex), used for the
// color swatch shown next to the color dropdown.
const MARKER_COLORS = {
  "-1": "#9E9E9E", // Default
  0: "#00A651", // Green
  1: "#E53935", // Red
  2: "#8E44AD", // Purple
  3: "#F57C00", // Orange
  4: "#FDD835", // Yellow
  5: "#FFFFFF", // White
  6: "#1976D2", // Blue
  7: "#00ACC1", // Cyan
};

// Debug log written to the plugin's own data folder (machine-independent and
// writable once the plugin is installed via Creative Cloud). Used only for
// support/diagnostics.
const DEBUG_LOG = "plugin-data:/obs-chapter-importer-debug.log";

let debugChain = Promise.resolve();
function debugLog(msg) {
  const line = "[" + new Date().toISOString() + "] " + msg + "\n";
  debugChain = debugChain.then(async () => {
    try {
      await fs.writeFile(DEBUG_LOG, line, { flag: "a" });
    } catch {}
  });
}

const DEFAULT_SETTINGS = {
  autoWatch: true,
  markerType: "Comment", // Comment | Chapter | Segmentation
  colorIndex: 3, // default marker color = Orange
  includeStart: false,
};

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    return Object.assign({}, DEFAULT_SETTINGS, s);
  } catch {
    return Object.assign({}, DEFAULT_SETTINGS);
  }
}

function saveSettings(s) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {}
}

// ---------------------------------------------------------------------------
// File access (UXP fs, chunked positioned reads — the file is never written)
// ---------------------------------------------------------------------------

function normPath(p) {
  if (!p) return p;
  let s = String(p).replace(/\\/g, "/");
  if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
  return s;
}

function fsCandidates(path) {
  const out = [path];
  if (!/^file:/.test(path)) out.push("file:///" + path.replace(/^\/+/, ""));
  return out;
}

async function statOf(path) {
  let lastErr = null;
  for (const c of fsCandidates(path)) {
    try {
      return await fs.lstat(c);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function openRead(path) {
  let lastErr = null;
  for (const c of fsCandidates(path)) {
    try {
      return await fs.open(c, "r");
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function readBytesAt(fd, position, length) {
  const buffer = new ArrayBuffer(length);
  const { bytesRead } = await fs.read(fd, buffer, 0, length, position);
  return new Uint8Array(buffer, 0, bytesRead);
}

async function extractChaptersFromPath(path) {
  const fd = await openRead(path);
  try {
    const st = await statOf(path);
    const size = st.size;
    return await extractOBSChapters((pos, len) => readBytesAt(fd, pos, len), size, {
      includeStart: loadSettings().includeStart,
    });
  } finally {
    try {
      await fs.close(fd);
    } catch {}
  }
}

async function inspectPath(path) {
  const fd = await openRead(path);
  try {
    const st = await statOf(path);
    return await inspectOBSChapters((pos, len) => readBytesAt(fd, pos, len), st.size);
  } finally {
    try {
      await fs.close(fd);
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// Project / clip helpers
// ---------------------------------------------------------------------------

async function activeProject() {
  try {
    return await ppro.Project.getActiveProject();
  } catch {
    return null;
  }
}

async function collectClipItems(root) {
  const out = [];
  let items = [];
  try {
    items = await root.getItems();
  } catch {
    return out;
  }
  for (const item of items) {
    try {
      const pi = ppro.ProjectItem.cast(item);
      let clip = null;
      let folder = null;
      try {
        clip = ppro.ClipProjectItem.cast(pi);
      } catch {}
      try {
        folder = ppro.FolderItem.cast(pi);
      } catch {}
      if (clip) {
        out.push(clip);
      } else if (folder) {
        out.push(...(await collectClipItems(folder)));
      }
    } catch {}
  }
  return out;
}

// Media path for a clip, normalized and filtered to mp4/mov (null otherwise).
async function clipMediaPath(clip) {
  try {
    const p = await clip.getMediaFilePath();
    if (!p || !/\.(mp4|mov)$/i.test(p)) return null;
    return normPath(p);
  } catch {
    return null;
  }
}

async function itemIdOf(clip) {
  try {
    if (clip.getId) return String(await clip.getId());
  } catch {}
  try {
    if (clip.name) return String(clip.name);
  } catch {}
  return "?";
}

function clipKey(path, itemId) {
  return path + "|" + itemId;
}

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------

async function existingMarkerCount(clip) {
  // Marker reads work without a lock (only executeTransaction needs it).
  try {
    const markers = await ppro.Markers.getMarkers(clip);
    const arr = await markers.getMarkers();
    return arr ? arr.length : 0;
  } catch {
    return -1; // unknown
  }
}

function markerTypeConstant(name) {
  try {
    const c = ppro.Marker["MARKER_TYPE_" + String(name).toUpperCase()];
    return c !== undefined ? c : name;
  } catch {
    return name;
  }
}

async function addMarkers(clip, chapters, settings) {
  const project = await clip.getProject();
  const type = markerTypeConstant(settings.markerType);
  // Reading/building actions works outside the lock; only executeTransaction
  // must be fired inside lockedAccess(). Premiere's lockedAccess does NOT
  // await async callbacks, so keep this callback synchronous and await the
  // transaction promise afterwards (matches the official samples).
  const markers = await ppro.Markers.getMarkers(clip);

  let txnPromise = null;
  let actionCount = 0;
  project.lockedAccess(() => {
    const actions = chapters.map((c) =>
      markers.createAddMarkerAction(
        c.title,
        type,
        ppro.TickTime.createWithSeconds(c.timeSeconds),
        ppro.TickTime.TIME_ZERO,
        ""
      )
    );
    actionCount = actions.length;
    if (actions.length) {
      txnPromise = project.executeTransaction(
        (compoundAction) => {
          for (const a of actions) compoundAction.addAction(a);
        },
        "Import OBS chapter markers"
      );
    }
  });
  if (txnPromise) await txnPromise;
  return actionCount;
}

async function setMarkerColors(clip, chapters, colorIndex) {
  try {
    const project = await clip.getProject();
    const markers = await ppro.Markers.getMarkers(clip);
    const arr = await markers.getMarkers();
    const wanted = new Set(chapters.map((c) => c.title));
    const toColor = [];
    for (const m of arr) {
      let name = null;
      try {
        name = await m.getName();
      } catch {}
      if (name !== null && wanted.has(name)) toColor.push(m);
    }
    if (!toColor.length) return 0;
    let txnPromise = null;
    project.lockedAccess(() => {
      const actions = toColor.map((m) => m.createSetColorByIndexAction(colorIndex));
      txnPromise = project.executeTransaction(
        (compoundAction) => {
          for (const a of actions) compoundAction.addAction(a);
        },
        "Color OBS chapter markers"
      );
    });
    if (txnPromise) await txnPromise;
    return toColor.length;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Per-clip processing
// ---------------------------------------------------------------------------

async function processClip(clip, settings) {
  const path = await clipMediaPath(clip);
  if (!path) return null;

  let chapters = [];
  try {
    chapters = await extractChaptersFromPath(path);
  } catch (e) {
    debugLog("PARSE_ERR " + path + " :: " + ((e && e.message) || e));
    return { path, error: String((e && e.message) || e) };
  }
  debugLog("CHAPTERS " + path + " :: " + (chapters ? chapters.length : 0));
  if (!chapters || !chapters.length) {
    try {
      const info = await inspectPath(path);
      logOnce(
        path,
        `No OBS chapters in ${path}  (moov=${info.moovCount}, textTracks=${JSON.stringify(info.textTracks)}, qtChapters=${info.qtChapterCount}, chpl=${info.chplCount})`,
        "info"
      );
    } catch (e) {
      logOnce(path, `No OBS chapters in ${path} (inspect failed: ${(e && e.message) || e})`, "info");
    }
    return null;
  }

  const existing = await existingMarkerCount(clip);
  debugLog("EXISTING " + path + " :: " + existing);
  if (existing < 0) {
    debugLog("EXISTING_ERR " + path);
    return null;
  }

  if (existing === 0) {
    let added = 0;
    try {
      added = await addMarkers(clip, chapters, settings);
      if (settings.colorIndex >= 0) await setMarkerColors(clip, chapters, settings.colorIndex);
    } catch (e) {
      debugLog("ADD_ERR " + path + " :: " + ((e && e.message) || e));
      return { path, error: String((e && e.message) || e) };
    }
    const verify = await existingMarkerCount(clip);
    debugLog("ADDED " + path + " :: added=" + added + " verify=" + verify);
    return { path, added, count: chapters.length };
  }

  // Clip already has markers (imported earlier). Re-apply the configured color
  // to markers that match the OBS chapter titles, so changing the color and
  // re-scanning updates them.
  if (settings.colorIndex >= 0) {
    const recolored = await setMarkerColors(clip, chapters, settings.colorIndex);
    debugLog("RECOLOR " + path + " :: recolored=" + recolored);
    return { path, recolored, count: chapters.length };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Scan drivers
// ---------------------------------------------------------------------------

let knownItems = new Set(); // clip keys already seen by the auto-watcher
let lastSeenCount = -1;

// Seed the watcher with the clips already in the project, so pre-existing
// clips are NOT treated as "newly imported".
async function seedKnownItems() {
  const project = await activeProject();
  if (!project) return;
  const root = await project.getRootItem();
  const clips = await collectClipItems(root);
  lastSeenCount = clips.length;
  for (const clip of clips) {
    const path = await clipMediaPath(clip);
    if (!path) continue;
    knownItems.add(clipKey(path, await itemIdOf(clip)));
  }
  debugLog("SEED knownItems=" + knownItems.size + " clips=" + clips.length);
}

// Auto path: only process clips added since the last scan.
async function scanForNew(settings) {
  if (!settings.autoWatch) return;
  const project = await activeProject();
  if (!project) {
    setStatus("No active project. Open a project to start.");
    return;
  }
  const root = await project.getRootItem();
  const clips = await collectClipItems(root);
  if (clips.length === lastSeenCount) return; // nothing structurally new
  lastSeenCount = clips.length;

  const current = new Map();
  for (const clip of clips) {
    const path = await clipMediaPath(clip);
    if (!path) continue;
    current.set(clipKey(path, await itemIdOf(clip)), clip);
  }

  let addedCount = 0;
  let coloredCount = 0;
  let errorCount = 0;
  for (const [key, clip] of current) {
    if (knownItems.has(key)) continue;
    knownItems.add(key); // never retried by auto; manual scan covers failures
    const res = await processClip(clip, settings);
    if (!res) continue;
    if (res.error) {
      errorCount++;
      log("err", `Failed ${res.path}: ${res.error}`);
    } else if (res.added > 0) {
      addedCount++;
      log("ok", `${res.added} marker(s) added to ${res.path}`);
    } else if (res.recolored > 0) {
      coloredCount++;
      log("ok", `Re-colored ${res.recolored} marker(s) on ${res.path}`);
    }
  }
  debugLog("SCAN_NEW added=" + addedCount + " recolored=" + coloredCount + " errors=" + errorCount);
  setStatus(
    errorCount
      ? `Auto: ${addedCount} marked, ${coloredCount} recolored, ${errorCount} error(s).`
      : addedCount || coloredCount
        ? `Auto: ${addedCount} marked, ${coloredCount} recolored.`
        : "Auto: no new clips."
  );
}

// Manual path: re-check every clip in the project.
async function scanAll(settings) {
  const project = await activeProject();
  if (!project) {
    setStatus("No active project. Open a project to start.");
    return;
  }
  const root = await project.getRootItem();
  const clips = await collectClipItems(root);
  lastSeenCount = clips.length;
  let addedCount = 0;
  let coloredCount = 0;
  let errorCount = 0;
  for (const clip of clips) {
    const path = await clipMediaPath(clip);
    if (!path) continue;
    knownItems.add(clipKey(path, await itemIdOf(clip)));
    const res = await processClip(clip, settings);
    if (!res) continue;
    if (res.error) {
      errorCount++;
      log("err", `Failed ${res.path}: ${res.error}`);
    } else if (res.added > 0) {
      addedCount++;
      log("ok", `${res.added} marker(s) added to ${res.path}`);
    } else if (res.recolored > 0) {
      coloredCount++;
      log("ok", `Re-colored ${res.recolored} marker(s) on ${res.path}`);
    }
  }
  debugLog("SCAN_ALL added=" + addedCount + " recolored=" + coloredCount + " errors=" + errorCount + " clips=" + clips.length);
  setStatus(
    errorCount
      ? `Scanned ${clips.length} clip(s): ${addedCount} marked, ${coloredCount} recolored, ${errorCount} error(s).`
      : addedCount || coloredCount
        ? `Scanned ${clips.length} clip(s): ${addedCount} marked, ${coloredCount} recolored.`
        : `Scanned ${clips.length} clip(s): nothing new to add.`
  );
}

// ---------------------------------------------------------------------------
// Auto-trigger: project events + a lightweight poll while the panel is open
// ---------------------------------------------------------------------------

let scanTimer = null;
let pollTimer = null;

function scheduleScan() {
  if (!loadSettings().autoWatch) return;
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scanForNew(loadSettings());
  }, 1200);
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    scanForNew(loadSettings());
  }, 3000);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

try {
  ppro.EventManager.addGlobalEventListener(ppro.Constants.ProjectEvent.OPENED, scheduleScan);
  ppro.EventManager.addGlobalEventListener(ppro.Constants.ProjectEvent.ACTIVATED, scheduleScan);
  ppro.EventManager.addGlobalEventListener(ppro.Constants.ProjectEvent.DIRTY, scheduleScan);
} catch {}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

function $(id) {
  return document.getElementById(id);
}

function setStatus(msg) {
  const el = $("status");
  if (el) el.textContent = msg;
}

function log(kind, msg) {
  const el = $("log");
  if (!el) return;
  const line = document.createElement("div");
  line.className = kind || "";
  line.textContent = "[" + new Date().toLocaleTimeString() + "] " + msg;
  el.appendChild(line);
  while (el.childNodes.length > 100) el.removeChild(el.firstChild);
  el.scrollTop = el.scrollHeight;
}

// Log a given message only once per session, to keep the panel quiet when the
// same clip is re-examined on every scan.
const loggedFiles = new Set();
function logOnce(key, msg, kind) {
  if (loggedFiles.has(key)) return;
  loggedFiles.add(key);
  log(kind || "info", msg);
}

async function updateColorSwatch(colorIndex) {
  const swatch = $("colorSwatch");
  if (!swatch) return;
  const color = MARKER_COLORS[colorIndex] || MARKER_COLORS["-1"];
  swatch.style.background = color;
  swatch.style.borderColor = color === "#FFFFFF" ? "#888888" : "rgba(128,128,128,0.4)";
}

function initUI() {
  const settings = loadSettings();

  // Extra safety: force mouse text selection on the log even if the host
  // injects user-select:none.
  try {
    document.body.style.userSelect = "text";
    document.body.style.webkitUserSelect = "text";
    const logEl = $("log");
    if (logEl) {
      logEl.style.userSelect = "text";
      logEl.style.webkitUserSelect = "text";
    }
  } catch {}

  $("autoWatch").checked = settings.autoWatch;
  $("markerType").value = settings.markerType;
  $("colorIndex").value = String(settings.colorIndex);
  $("includeStart").checked = !!settings.includeStart;
  updateColorSwatch(settings.colorIndex);

  $("autoWatch").addEventListener("change", () => {
    const s = loadSettings();
    s.autoWatch = $("autoWatch").checked;
    saveSettings(s);
    setStatus(s.autoWatch ? "Auto-watch is on (new imports only)." : "Auto-watch is off.");
  });

  $("markerType").addEventListener("change", () => {
    const s = loadSettings();
    s.markerType = $("markerType").value;
    saveSettings(s);
  });

  $("colorIndex").addEventListener("change", () => {
    const s = loadSettings();
    s.colorIndex = parseInt($("colorIndex").value, 10);
    saveSettings(s);
    updateColorSwatch(s.colorIndex);
  });

  $("includeStart").addEventListener("change", () => {
    const s = loadSettings();
    s.includeStart = $("includeStart").checked;
    saveSettings(s);
  });

  // Manual button: check EVERYTHING.
  $("scanNow").addEventListener("click", () => {
    log("info", "Manual scan of all clips...");
    scanAll(loadSettings());
  });

  // Reset: forget what the watcher has seen, then re-check everything.
  $("reset").addEventListener("click", () => {
    knownItems.clear();
    lastSeenCount = -1;
    log("info", "Tracking reset. Re-checking all clips...");
    scanAll(loadSettings());
  });

  const clearBtn = $("clearLog");
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      const el = $("log");
      if (el) el.innerHTML = "";
    });
  }

  startPolling();
  setStatus("Ready. New imports will be auto-marked; 'Scan project now' checks everything.");
  debugLog("INIT settings=" + JSON.stringify(loadSettings()));

  (async () => {
    await seedKnownItems();
    await scanForNew(loadSettings());
  })();
}

window.addEventListener("error", (e) => {
  debugLog("WINDOW_ERROR :: " + String((e && e.message) || e));
});
window.addEventListener("unhandledrejection", (e) => {
  debugLog("UNHANDLED_REJECTION :: " + String((e && e.reason) || e));
});

initUI();