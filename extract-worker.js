"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isMainThread, parentPort, workerData } = require("node:worker_threads");
const { extractDocumentText } = require("./doc-text");

const MAX_OPEN_BYTES = 2000000;
const MAX_PROJECT_BYTES = 12000000 + 65536;
const TOO_LARGE = "That file is too large (2 MB text limit).";

function readBounded(arg, limit) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
  const fd = fs.openSync(arg, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    if (stat.size > limit) throw new Error(TOO_LARGE);
    let buf = Buffer.allocUnsafe(Math.min(limit + 1, Math.max(1, stat.size + 1)));
    let total = 0;
    while (total <= limit) {
      if (total === buf.length) {
        const grown = Buffer.allocUnsafe(Math.min(limit + 1, Math.max(buf.length * 2, 65536)));
        buf.copy(grown, 0, 0, total);
        buf = grown;
      }
      let count;
      try {
        count = fs.readSync(fd, buf, total, buf.length - total, null);
      } catch (err) {
        if (err.code === "EINTR") continue;
        throw err;
      }
      if (count === 0) break;
      total += count;
    }
    if (total > limit) throw new Error(TOO_LARGE);
    return buf.subarray(0, total);
  } finally {
    fs.closeSync(fd);
  }
}

function extractProject(buf) {
  let text;
  let project;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
    project = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    throw new Error(TOO_LARGE);
  }
  if (!project || typeof project !== "object" || Array.isArray(project) ||
      project.app !== "MarkPad" || typeof project.text !== "string" ||
      project.text.length > MAX_OPEN_BYTES) {
    throw new Error(TOO_LARGE);
  }
  return text;
}

function loadFile(arg) {
  let buf;
  try {
    const limit = /\.json$/i.test(arg) ? MAX_PROJECT_BYTES : MAX_OPEN_BYTES;
    buf = readBounded(arg, limit);
    if (!buf) return null;
  } catch (err) {
    return { error: err && err.message === TOO_LARGE ? TOO_LARGE : "Could not read that file." };
  }
  try {
    const text = buf.length > MAX_OPEN_BYTES && /\.json$/i.test(arg)
      ? extractProject(buf)
      : extractDocumentText(buf, path.basename(arg)).text;
    return { name: path.basename(arg), path: arg, text: text };
  } catch (err) {
    const message = err && typeof err.message === "string" ? err.message : "";
    const safe = /^(Could not |That (file|document|PDF) |Not an? |Unsupported |Missing |Truncated |Invalid |Encrypted )/.test(message);
    return { error: safe ? message : "Could not read that file." };
  }
}

module.exports = { loadFile };

if (!isMainThread && workerData && typeof workerData.markpadFile === "string") {
  parentPort.postMessage(loadFile(workerData.markpadFile));
}
