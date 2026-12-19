"use strict";

// Pure MP4 (ISO-BMFF / QuickTime) parser for extracting OBS chapter markers.
//
// OBS 30.2+ writes chapters into hybrid MP4/MOV files as a QuickTime-style
// chapter track: a disabled 'text' track whose samples are
//     uint16 length + UTF-8 title bytes + 12-byte 'encd' footer
// and whose timestamps are encoded as cumulative sample durations in the
// track's mdhd timescale. The final 'moov' (written at file finalization)
// is the one that carries the chapter track.
//
// A Nero-style 'chpl' atom (moov/udta/chpl) is parsed as a fallback for
// compatibility with other tools.
//
// This module is environment-agnostic: callers supply `readBytes(position,
// length)` returning a Uint8Array (possibly short at EOF) plus the file size.

function u16be(b, o) {
  return (b[o] << 8) | b[o + 1];
}

function u32be(b, o) {
  return (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
}

function u64be(b, o) {
  return u32be(b, o) * 4294967296 + u32be(b, o + 4);
}

function typeStr(b, o) {
  return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
}

function decodeUtf8(b, o, len) {
  const end = Math.min(o + len, b.length);
  let s = "";
  let i = o;
  while (i < end) {
    const c0 = b[i];
    if (c0 < 0x80) {
      s += String.fromCharCode(c0);
      i += 1;
    } else if ((c0 & 0xe0) === 0xc0 && i + 1 < end) {
      s += String.fromCharCode(((c0 & 0x1f) << 6) | (b[i + 1] & 0x3f));
      i += 2;
    } else if ((c0 & 0xf0) === 0xe0 && i + 2 < end) {
      s += String.fromCharCode(((c0 & 0x0f) << 12) | ((b[i + 1] & 0x3f) << 6) | (b[i + 2] & 0x3f));
      i += 3;
    } else if ((c0 & 0xf8) === 0xf0 && i + 3 < end) {
      const cp =
        ((c0 & 0x07) << 18) |
        ((b[i + 1] & 0x3f) << 12) |
        ((b[i + 2] & 0x3f) << 6) |
        (b[i + 3] & 0x3f);
      s += String.fromCodePoint(cp);
      i += 4;
    } else {
      i += 1;
    }
  }
  return s;
}

// Iterate sibling boxes inside a region. Box header is 8 bytes (or 16 when
// the 64-bit size field is used). `size === 0` means "to the end of parent".
async function* readBoxes(readBytes, offset, limitSize) {
  let pos = offset;
  const end = offset + limitSize;
  while (pos + 8 <= end) {
    const hdr = await readBytes(pos, 8);
    if (!hdr || hdr.length < 8) break;
    let size = u32be(hdr, 0);
    const type = typeStr(hdr, 4);
    let headerLen = 8;
    if (size === 1) {
      const ext = await readBytes(pos + 8, 8);
      if (!ext || ext.length < 8) break;
      size = u64be(ext, 0);
      headerLen = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerLen) break;
    if (pos + size > end) break;
    yield { type, offset: pos + headerLen, size: size - headerLen };
    pos += size;
  }
}

// Find the payload of the first box matching the given child path, e.g.
// ["mdia", "hdlr"]. Returns {type, offset, size} of the final box or null.
async function findBox(readBytes, offset, limitSize, path) {
  let cur = { offset, size: limitSize };
  for (const name of path) {
    let found = null;
    for await (const b of readBoxes(readBytes, cur.offset, cur.size)) {
      if (b.type === name) {
        found = b;
        break;
      }
    }
    if (!found) return null;
    cur = found;
  }
  return cur;
}

async function parseStts(readBytes, stbl) {
  const box = await findBox(readBytes, stbl.offset, stbl.size, ["stts"]);
  if (!box || box.size < 8) return [];
  const b = await readBytes(box.offset, box.size);
  if (!b || b.length < 8) return [];
  const count = u32be(b, 4);
  const out = [];
  for (let i = 0; i < count && 8 + i * 8 + 8 <= b.length; i++) {
    out.push({ count: u32be(b, 8 + i * 8), delta: u32be(b, 8 + i * 8 + 4) });
  }
  return out;
}

async function parseStsc(readBytes, stbl) {
  const box = await findBox(readBytes, stbl.offset, stbl.size, ["stsc"]);
  if (!box || box.size < 8) return [];
  const b = await readBytes(box.offset, box.size);
  if (!b || b.length < 8) return [];
  const count = u32be(b, 4);
  const out = [];
  for (let i = 0; i < count && 8 + i * 12 + 12 <= b.length; i++) {
    out.push({
      firstChunk: u32be(b, 8 + i * 12),
      samplesPerChunk: u32be(b, 8 + i * 12 + 4),
      sampleDescriptionIndex: u32be(b, 8 + i * 12 + 8),
    });
  }
  return out;
}

async function parseChunkOffsets(readBytes, stbl) {
  const stco = await findBox(readBytes, stbl.offset, stbl.size, ["stco"]);
  if (stco && stco.size >= 8) {
    const b = await readBytes(stco.offset, stco.size);
    if (b && b.length >= 8) {
      const count = u32be(b, 4);
      const out = [];
      for (let i = 0; i < count && 8 + i * 4 + 4 <= b.length; i++) {
        out.push(u32be(b, 8 + i * 4));
      }
      return out;
    }
  }
  const co64 = await findBox(readBytes, stbl.offset, stbl.size, ["co64"]);
  if (co64 && co64.size >= 8) {
    const b = await readBytes(co64.offset, co64.size);
    if (b && b.length >= 8) {
      const count = u32be(b, 4);
      const out = [];
      for (let i = 0; i < count && 8 + i * 8 + 8 <= b.length; i++) {
        out.push(u64be(b, 8 + i * 8));
      }
      return out;
    }
  }
  return [];
}

async function parseStsz(readBytes, stbl) {
  const box = await findBox(readBytes, stbl.offset, stbl.size, ["stsz"]);
  if (!box || box.size < 12) return { fixedSize: 0, sizes: null };
  const b = await readBytes(box.offset, box.size);
  if (!b || b.length < 12) return { fixedSize: 0, sizes: null };
  const sampleSize = u32be(b, 4);
  const sampleCount = u32be(b, 8);
  if (sampleSize !== 0) return { fixedSize: sampleSize, sizes: null };
  const sizes = [];
  for (let i = 0; i < sampleCount && 12 + i * 4 + 4 <= b.length; i++) {
    sizes.push(u32be(b, 12 + i * 4));
  }
  return { fixedSize: 0, sizes };
}

// Parse the OBS/FFmpeg QuickTime chapter text track inside a 'trak' box.
async function parseTextChapterTrack(readBytes, trak) {
  const mdhd = await findBox(readBytes, trak.offset, trak.size, ["mdia", "mdhd"]);
  if (!mdhd || mdhd.size < 20) return [];
  const mdhdBuf = await readBytes(mdhd.offset, mdhd.size);
  if (!mdhdBuf || mdhdBuf.length < 20) return [];
  const version = mdhdBuf[0];
  const timescale = version === 1 ? u32be(mdhdBuf, 20) : u32be(mdhdBuf, 12);
  if (!timescale) return [];

  const stbl = await findBox(readBytes, trak.offset, trak.size, ["mdia", "minf", "stbl"]);
  if (!stbl) return [];

  const stts = await parseStts(readBytes, stbl);
  const stsc = await parseStsc(readBytes, stbl);
  const chunkOffsets = await parseChunkOffsets(readBytes, stbl);
  const { fixedSize, sizes } = await parseStsz(readBytes, stbl);
  if (!stts.length || !stsc.length || !chunkOffsets.length) return [];

  let totalSamples = 0;
  for (const e of stts) totalSamples += e.count;
  if (!totalSamples) return [];

  // Resolve each sample's absolute file offset from stsc + stco/co64.
  const offsets = new Array(totalSamples);
  let idx = 0;
  for (let e = 0; e < stsc.length; e++) {
    const firstChunk = stsc[e].firstChunk;
    const lastChunk = e + 1 < stsc.length ? stsc[e + 1].firstChunk : chunkOffsets.length + 1;
    for (let c = firstChunk; c < lastChunk && c - 1 < chunkOffsets.length; c++) {
      let o = chunkOffsets[c - 1];
      const per = stsc[e].samplesPerChunk;
      for (let s = 0; s < per && idx < totalSamples; s++) {
        offsets[idx] = o;
        o += fixedSize ? fixedSize : sizes ? sizes[idx] : 0;
        idx++;
      }
    }
  }

  // Sample start times are the cumulative sum of stts deltas.
  const startTimes = new Array(totalSamples);
  let t = 0;
  let i = 0;
  for (const e of stts) {
    for (let k = 0; k < e.count && i < totalSamples; k++) {
      startTimes[i] = t;
      t += e.delta;
      i++;
    }
  }

  const chapters = [];
  for (let s = 0; s < totalSamples; s++) {
    const off = offsets[s];
    if (off === undefined) break;
    const size = fixedSize ? fixedSize : sizes ? sizes[s] : 0;
    if (!size) break;
    const sample = await readBytes(off, size);
    if (!sample || sample.length < 3) continue;
    const titleLen = u16be(sample, 0);
    const title = decodeUtf8(sample, 2, Math.min(titleLen, Math.max(sample.length - 2, 0)));
    chapters.push({
      timeSeconds: startTimes[s] / timescale,
      title: title.trim() || `Chapter ${s + 1}`,
    });
  }
  return chapters;
}

// Nero-style chapters: moov/udta/chpl. Version byte + 3 flag bytes, then a
// reserved byte (in some writers) and a uint32 count; each entry is
// uint64 start (100ns) + uint8 titleLen + UTF-8 title.
function tryChpl(b, countOffset) {
  if (b.length < countOffset + 4) return null;
  const count = u32be(b, countOffset);
  let p = countOffset + 4;
  const out = [];
  for (let i = 0; i < count; i++) {
    if (p + 9 > b.length) return null;
    const start100ns = u64be(b, p);
    const len = b[p + 8];
    if (p + 9 + len > b.length) return null;
    out.push({
      timeSeconds: start100ns / 1e7,
      title: decodeUtf8(b, p + 9, len).trim() || `Chapter ${i + 1}`,
    });
    p += 9 + len;
  }
  return out;
}

async function parseChpl(readBytes, chpl) {
  const b = await readBytes(chpl.offset, chpl.size);
  if (!b || b.length < 12) return [];
  // Different writers put the chapter count at different offsets after the
  // version/flags header (4 = FFmpeg, 5 = atldotnet, 8/9 = taglib variants).
  for (const off of [4, 5, 8, 9]) {
    const out = tryChpl(b, off);
    if (out) return out;
  }
  return [];
}

// OBS writes a synthetic "Start" placeholder chapter at time 0 when the first
// real chapter is later, and always appends a synthetic "Dummy" chapter at the
// end of the recording. These are stripped by default.
function isStartPlaceholder(low) {
  return (
    low === "start" ||
    low === "start chapter" ||
    low === "chapter start" ||
    low === "start of recording"
  );
}

function filterOBSChapters(chapters, includeStart) {
  const out = [];
  for (let i = 0; i < chapters.length; i++) {
    const title = chapters[i].title.trim();
    const low = title.toLowerCase();
    if (!title) continue; // empty / dummy-able
    if (low === "dummy") continue; // end-of-recording placeholder
    if (!includeStart && i === 0 && chapters[i].timeSeconds < 0.001 && isStartPlaceholder(low)) continue;
    out.push(chapters[i]);
  }
  return out;
}

// Main entry point. `readBytes` must be async (pos, len) => Uint8Array.
// Returns an array of { timeSeconds, title }.
// options.includeStart: keep the synthetic OBS "Start" marker at 0:00 (default false).
async function extractOBSChapters(readBytes, fileSize, options) {
  const includeStart = !!(options && options.includeStart);
  const moovs = [];
  for await (const b of readBoxes(readBytes, 0, fileSize)) {
    if (b.type === "moov") moovs.push(b);
  }
  if (!moovs.length) return [];

  // Hybrid MP4/MOV carries an empty leading moov and the real one at the end.
  const moov = moovs[moovs.length - 1];

  // 1) QuickTime chapter text track (OBS native muxer).
  const textTracks = [];
  for await (const trak of readBoxes(readBytes, moov.offset, moov.size)) {
    if (trak.type !== "trak") continue;
    const hdlr = await findBox(readBytes, trak.offset, trak.size, ["mdia", "hdlr"]);
    if (!hdlr || hdlr.size < 24) continue;
    const h = await readBytes(hdlr.offset, hdlr.size);
    if (!h || h.length < 24) continue;
    if (typeStr(h, 8) !== "text") continue;
    const name = decodeUtf8(h, 24, Math.max(h.length - 24, 0)).replace(/\0.*$/, "").toLowerCase();
    textTracks.push({ trak, handlerName: name });
  }

  let chosen = null;
  if (textTracks.length === 1) {
    chosen = textTracks[0].trak;
  } else if (textTracks.length > 1) {
    const obs =
      textTracks.find((t) => t.handlerName.includes("obs")) ||
      textTracks.find((t) => t.handlerName.includes("chapter"));
    chosen = (obs || textTracks[0]).trak;
  }

  if (chosen) {
    const chapters = await parseTextChapterTrack(readBytes, chosen);
    if (chapters.length) return filterOBSChapters(chapters, includeStart);
  }

  // 2) Nero chpl fallback.
  const chpl = await findBox(readBytes, moov.offset, moov.size, ["udta", "chpl"]);
  if (chpl) {
    const chapters = await parseChpl(readBytes, chpl);
    if (chapters.length) return chapters;
  }

  return [];
}

// Diagnostic version of extractOBSChapters: reports what the file contains so
// we can tell "no chapters present" apart from "parser can't read this file".
async function inspectOBSChapters(readBytes, fileSize) {
  const info = { moovCount: 0, textTracks: [], chosenTextTrack: null, qtChapterCount: 0, chplCount: 0 };
  const moovs = [];
  for await (const b of readBoxes(readBytes, 0, fileSize)) {
    if (b.type === "moov") moovs.push(b);
  }
  info.moovCount = moovs.length;
  if (!moovs.length) return info;

  const moov = moovs[moovs.length - 1];
  for await (const trak of readBoxes(readBytes, moov.offset, moov.size)) {
    if (trak.type !== "trak") continue;
    const hdlr = await findBox(readBytes, trak.offset, trak.size, ["mdia", "hdlr"]);
    if (!hdlr || hdlr.size < 24) continue;
    const h = await readBytes(hdlr.offset, hdlr.size);
    if (!h || h.length < 24) continue;
    const handlerType = typeStr(h, 8);
    const name = decodeUtf8(h, 24, Math.max(h.length - 24, 0)).replace(/\0.*$/, "").toLowerCase();
    if (handlerType !== "text") continue;
    const chapters = await parseTextChapterTrack(readBytes, trak);
    info.textTracks.push({ handlerName: name, handlerType, rawChapterCount: chapters.length });
  }

  if (info.textTracks.length === 1) {
    info.chosenTextTrack = 0;
    info.qtChapterCount = info.textTracks[0].rawChapterCount;
  } else if (info.textTracks.length > 1) {
    const obs = info.textTracks.findIndex((t) => t.handlerName.includes("obs"));
    const chap = obs >= 0 ? obs : info.textTracks.findIndex((t) => t.handlerName.includes("chapter"));
    info.chosenTextTrack = chap >= 0 ? chap : 0;
    info.qtChapterCount = info.textTracks[info.chosenTextTrack].rawChapterCount;
  }

  const chpl = await findBox(readBytes, moov.offset, moov.size, ["udta", "chpl"]);
  if (chpl) {
    const chapters = await parseChpl(readBytes, chpl);
    info.chplCount = chapters.length;
  }
  return info;
}

module.exports = { extractOBSChapters, inspectOBSChapters, decodeUtf8 };