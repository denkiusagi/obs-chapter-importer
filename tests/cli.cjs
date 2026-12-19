"use strict";

// CLI helper: dump OBS chapter markers from a real MP4/MOV file.
//   node tests/cli.cjs "path\to\recording.mp4"

const fs = require("fs");
const { extractOBSChapters } = require("../plugin/parser.js");

const file = process.argv[2];
if (!file) {
  console.error("usage: node tests/cli.cjs <file.mp4|file.mov>");
  process.exit(1);
}

const fd = fs.openSync(file, "r");
const size = fs.statSync(file).size;
const readBytes = async (pos, len) => {
  const buf = Buffer.alloc(len);
  const n = fs.readSync(fd, buf, 0, len, pos);
  return new Uint8Array(buf.buffer, buf.byteOffset, n);
};

function fmt(sec) {
  const ms = Math.round((sec % 1) * 1000);
  const s = Math.floor(sec) % 60;
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  return (
    String(h).padStart(2, "0") +
    ":" +
    String(m).padStart(2, "0") +
    ":" +
    String(s).padStart(2, "0") +
    "." +
    String(ms).padStart(3, "0")
  );
}

extractOBSChapters(readBytes, size)
  .then((chapters) => {
    fs.closeSync(fd);
    if (!chapters || !chapters.length) {
      console.log("No OBS chapter markers found in " + file);
      return;
    }
    for (const c of chapters) {
      console.log(fmt(c.timeSeconds) + "  " + c.title);
    }
    console.log("\n" + chapters.length + " chapter marker(s) found in " + file);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });