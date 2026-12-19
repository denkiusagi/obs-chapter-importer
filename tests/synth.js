"use strict";

// Builds synthetic MP4 files that mimic OBS's hybrid MP4 chapter-track layout
// so the parser can be validated offline (no Premiere Pro / OBS needed).
//
// QT chapter text track (matching OBS / FFmpeg):
//   - 'text' handler track named "OBS Chapter Handler"
//   - samples: uint16 length + UTF-8 title + 12-byte 'encd' footer
//   - timestamps encoded as cumulative sample durations (mdhd timescale)

const TEXT_FOOTER = Buffer.from([0x00, 0x00, 0x00, 0x0c, 0x65, 0x6e, 0x63, 0x64, 0x00, 0x00, 0x01, 0x00]); // 'encd'

function u16(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v >>> 0, 0);
  return b;
}

function u32(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function u64be(hi, lo) {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(hi >>> 0, 0);
  b.writeUInt32BE(lo >>> 0, 4);
  return b;
}

function box(type, payload) {
  const b = Buffer.alloc(8 + payload.length);
  b.writeUInt32BE(8 + payload.length, 0);
  b.write(type, 4, "ascii");
  payload.copy(b, 8);
  return b;
}

function fullBox(type, version, payload) {
  const h = Buffer.alloc(4);
  h.writeUInt32BE(version << 24, 0);
  return box(type, Buffer.concat([h, payload]));
}

function chapterSample(title) {
  const titleBytes = Buffer.from(title, "utf8");
  return Buffer.concat([u16(titleBytes.length), titleBytes, TEXT_FOOTER]);
}

const TEXT_STUB_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x01, // displayFlags
  0x00, 0x00, // justification
  0x00, 0x00, 0x00, 0x00, // bgColour
  0x00, 0x00, 0x00, 0x00, // BoxRecord top/left
  0x00, 0x00, 0x00, 0x00, // BoxRecord bottom/right
  0x00, 0x00, 0x00, 0x00, // StyleRecord start/end char
  0x00, 0x01, // fontID
  0x00, 0x00, // style flags + size
  0x00, 0x00, 0x00, 0x00, // fgColour
  0x00, 0x00, 0x00, 0x0d, // FontTableBox size
  0x66, 0x74, 0x61, 0x62, // 'ftab'
  0x00, 0x01, // entry count
  0x00, 0x01, // font ID
  0x00, // font name length
]);

function buildFtyp() {
  return box("ftyp", Buffer.concat([Buffer.from("isom", "ascii"), u32(0), Buffer.from("isomiso4obs1", "ascii")]));
}

function buildVideoTrak(timescale) {
  const tkhd = fullBox(
    "tkhd",
    0,
    Buffer.concat([u32(1), u32(0), u32(0), u32(0), u32(0), u32(0), u32(0), Buffer.alloc(36), u32(0), u32(0)])
  );
  const mdhd = fullBox("mdhd", 0, Buffer.concat([u32(0), u32(0), u32(timescale), u32(1000), u16(0), u16(0)]));
  const hdlr = fullBox(
    "hdlr",
    0,
    Buffer.concat([u32(0), Buffer.from("vide", "ascii"), Buffer.alloc(12), Buffer.from("OBS Video Handler\0", "ascii")])
  );
  const vmhd = fullBox("vmhd", 0, Buffer.concat([u16(0), u16(0), u16(0), u16(0), u16(0)]));
  const dref = fullBox("dref", 0, u32(1));
  const dinf = box("dinf", dref);
  const stsd = fullBox("stsd", 0, u32(1));
  const stts = fullBox("stts", 0, Buffer.concat([u32(1), u32(1), u32(1000)]));
  const stsc = fullBox("stsc", 0, Buffer.concat([u32(1), u32(1), u32(1), u32(1)]));
  const stsz = fullBox("stsz", 0, Buffer.concat([u32(0), u32(0)]));
  const stco = fullBox("stco", 0, Buffer.concat([u32(1), u32(0)]));
  const stbl = box("stbl", Buffer.concat([stsd, stts, stsc, stsz, stco]));
  const minf = box("minf", Buffer.concat([vmhd, dinf, stbl]));
  const mdia = box("mdia", Buffer.concat([mdhd, hdlr, minf]));
  return box("trak", Buffer.concat([tkhd, mdia]));
}

function buildChapterTrak(chunkOffset, timescale, totalDuration, sttsEntries, sampleSizes) {
  const tkhd = fullBox(
    "tkhd",
    0,
    Buffer.concat([u32(0x00000007), u32(2), u32(0), u32(0), u32(0), u32(0), u32(0), Buffer.alloc(36), u32(0), u32(0)])
  );
  const mdhd = fullBox(
    "mdhd",
    0,
    Buffer.concat([u32(0), u32(0), u32(timescale), u32(totalDuration), u16(0), u16(0)])
  );
  const hdlr = fullBox(
    "hdlr",
    0,
    Buffer.concat([u32(0), Buffer.from("text", "ascii"), Buffer.alloc(12), Buffer.from("OBS Chapter Handler\0", "ascii")])
  );
  const nmhd = fullBox("nmhd", 0, Buffer.alloc(0));
  const dref = fullBox("dref", 0, u32(1));
  const dinf = box("dinf", dref);
  const stsd = fullBox("stsd", 0, Buffer.concat([u32(1), box("text", TEXT_STUB_HEADER)]));
  let sttsPayload = u32(sttsEntries.length);
  for (const e of sttsEntries) sttsPayload = Buffer.concat([sttsPayload, u32(e.count), u32(e.delta)]);
  const stts = fullBox("stts", 0, sttsPayload);
  const stsc = fullBox("stsc", 0, Buffer.concat([u32(1), u32(1), u32(sampleSizes.length), u32(1)]));
  const stsz = fullBox("stsz", 0, Buffer.concat([u32(0), u32(sampleSizes.length), ...sampleSizes.map(u32)]));
  const stco = fullBox("stco", 0, Buffer.concat([u32(1), u32(chunkOffset)]));
  const stbl = box("stbl", Buffer.concat([stsd, stts, stsc, stsz, stco]));
  const minf = box("minf", Buffer.concat([nmhd, dinf, stbl]));
  const mdia = box("mdia", Buffer.concat([mdhd, hdlr, minf]));
  return box("trak", Buffer.concat([tkhd, mdia]));
}

// chapters: [{ timeSeconds, title }]
// Mirrors the real OBS layout: a synthetic "Start" chapter is prepended at 0:00
// when the first real chapter is later, and a synthetic "Dummy" chapter is
// always appended at the end of the recording.
function buildTestMp4(chapters) {
  const timescale = 1000;
  const startTicks = chapters.map((c) => Math.round(c.timeSeconds * timescale));
  const lastRealTick = startTicks.length ? startTicks[startTicks.length - 1] : 0;
  const totalDuration = lastRealTick + 1000; // 1s tail before the end marker

  const allTicks = [];
  if (startTicks.length && startTicks[0] > 0) allTicks.push(0); // "Start" placeholder
  allTicks.push(...startTicks);
  allTicks.push(totalDuration); // "Dummy" end marker

  const allTitles = [];
  if (startTicks.length && startTicks[0] > 0) allTitles.push("Start");
  allTitles.push(...chapters.map((c) => c.title));
  allTitles.push("Dummy");

  const samples = allTitles.map((t) => chapterSample(t));
  const sampleSizes = samples.map((s) => s.length);
  const mdatPayload = Buffer.concat(samples.length ? samples : [Buffer.alloc(0)]);
  const mdat = box("mdat", mdatPayload);

  // OBS computes each sample's duration as the gap to the next sample's DTS;
  // the final sample reuses the previous gap.
  const sttsEntries = [];
  for (let i = 0; i < allTicks.length; i++) {
    const delta =
      i + 1 < allTicks.length
        ? allTicks[i + 1] - allTicks[i]
        : i > 0
          ? allTicks[i] - allTicks[i - 1]
          : 0;
    sttsEntries.push({ count: 1, delta });
  }

  const mvhd = fullBox(
    "mvhd",
    0,
    Buffer.concat([
      u32(0),
      u32(0),
      u32(timescale),
      u32(totalDuration),
      u32(0x00010000),
      u16(0x0100),
      Buffer.alloc(10),
      Buffer.alloc(36),
      Buffer.alloc(24),
      u32(3),
    ])
  );

  const buildMoov = (chunkOffset) => {
    const chapterTrak = buildChapterTrak(chunkOffset, timescale, totalDuration, sttsEntries, sampleSizes);
    return box("moov", Buffer.concat([mvhd, buildVideoTrak(timescale), chapterTrak]));
  };

  const ftyp = buildFtyp();
  const placeholder = buildMoov(0); // size is independent of stco value
  const chunkOffset = ftyp.length + placeholder.length + 8; // 8 = mdat header
  const moov = buildMoov(chunkOffset);
  return Buffer.concat([ftyp, moov, mdat]);
}

// Nero chpl fallback test file.
function buildChplMp4(chapters) {
  let payload = Buffer.concat([Buffer.from([0x01, 0x00, 0x00, 0x00]), u32(chapters.length)]);
  for (const c of chapters) {
    const title = Buffer.from(c.title, "utf8");
    const ticks = Math.round(c.timeSeconds * 1e7);
    payload = Buffer.concat([payload, u64be(Math.floor(ticks / 4294967296), ticks >>> 0), Buffer.from([title.length]), title]);
  }
  const udta = box("udta", box("chpl", payload));
  const timescale = 1000;
  const mvhd = fullBox(
    "mvhd",
    0,
    Buffer.concat([u32(0), u32(0), u32(timescale), u32(60000), u32(0x00010000), u16(0x0100), Buffer.alloc(10), Buffer.alloc(36), Buffer.alloc(24), u32(2)])
  );
  const moov = box("moov", Buffer.concat([mvhd, udta]));
  return Buffer.concat([buildFtyp(), moov]);
}

module.exports = { buildTestMp4, buildChplMp4 };