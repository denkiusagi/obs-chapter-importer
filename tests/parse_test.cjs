"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const { buildTestMp4, buildChplMp4 } = require("./synth.js");
const { extractOBSChapters } = require("../plugin/parser.js");

function makeReadBytes(fd) {
  return async (pos, len) => {
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, pos);
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  };
}

async function parseBuffer(fileBuf, options) {
  const tmp = path.join(os.tmpdir(), "obs_chapter_test_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + ".mp4");
  fs.writeFileSync(tmp, fileBuf);
  const fd = fs.openSync(tmp, "r");
  try {
    const size = fs.statSync(tmp).size;
    return await extractOBSChapters(makeReadBytes(fd), size, options);
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(tmp);
  }
}

(async () => {
  // 1) OBS-style QT chapter text track (real layout: Start placeholder + real chapters + Dummy end marker)
  const chapters = [
    { timeSeconds: 5.0, title: "Intro" },
    { timeSeconds: 10.5, title: "Gameplay Part 1" },
    { timeSeconds: 23.75, title: "Death & Retry" },
    { timeSeconds: 42.0, title: "Unnamed 4" },
  ];
  const got = await parseBuffer(buildTestMp4(chapters));
  assert.strictEqual(got.length, 4, `expected 4 chapters, got ${got.length}`);
  got.forEach((c, i) => {
    assert.ok(
      Math.abs(c.timeSeconds - chapters[i].timeSeconds) < 0.001,
      `chapter ${i}: time ${c.timeSeconds} != ${chapters[i].timeSeconds}`
    );
    assert.strictEqual(c.title, chapters[i].title, `chapter ${i}: title mismatch`);
  });
  console.log("QT chapter track test PASSED (Start/Dummy placeholders stripped):");
  got.forEach((c) => console.log(`  ${c.timeSeconds}s  "${c.title}"`));

  // 1b) includeStart option keeps the synthetic "Start" marker at 0:00
  const withStart = await parseBuffer(buildTestMp4(chapters), { includeStart: true });
  assert.strictEqual(withStart.length, 5, `expected 5 chapters with Start, got ${withStart.length}`);
  assert.strictEqual(withStart[0].title, "Start");
  assert.ok(Math.abs(withStart[0].timeSeconds) < 0.001);
  console.log("includeStart option test PASSED");

  // 2) Nero chpl fallback
  const chpl = await parseBuffer(
    buildChplMp4([
      { timeSeconds: 1.25, title: "One" },
      { timeSeconds: 9.5, title: "Two" },
    ])
  );
  assert.strictEqual(chpl.length, 2);
  assert.ok(Math.abs(chpl[0].timeSeconds - 1.25) < 0.001);
  assert.ok(Math.abs(chpl[1].timeSeconds - 9.5) < 0.001);
  assert.strictEqual(chpl[1].title, "Two");
  console.log("chpl fallback test PASSED");

  // 3) Empty chapter list -> only Start + Dummy placeholders remain, both stripped
  const none = await parseBuffer(buildTestMp4([]));
  assert.strictEqual(none.length, 0);
  console.log("empty-chapters test PASSED");

  // 3b) First real chapter at 0:00 -> OBS does NOT insert a Start placeholder
  const atZero = await parseBuffer(
    buildTestMp4([
      { timeSeconds: 0.0, title: "Intro at zero" },
      { timeSeconds: 4.0, title: "Second" },
    ])
  );
  assert.strictEqual(atZero.length, 2);
  assert.strictEqual(atZero[0].title, "Intro at zero");
  assert.ok(Math.abs(atZero[0].timeSeconds) < 0.001);
  console.log("first-chapter-at-zero test PASSED");

  // 4) Unicode titles (UTF-8 multibyte)
  const unicode = await parseBuffer(
    buildTestMp4([
      { timeSeconds: 0.0, title: "Bonjour" },
      { timeSeconds: 3.0, title: "日本語チャプター" },
      { timeSeconds: 7.0, title: "Emoji 🎬 ok" },
    ])
  );
  assert.strictEqual(unicode.length, 3);
  assert.strictEqual(unicode[1].title, "日本語チャプター");
  assert.strictEqual(unicode[2].title, "Emoji 🎬 ok");
  assert.ok(Math.abs(unicode[1].timeSeconds - 3.0) < 0.001);
  console.log("unicode-title test PASSED");

  console.log("\nAll parser tests passed.");
})().catch((e) => {
  console.error("TEST FAILURE:", e);
  process.exit(1);
});