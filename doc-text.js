"use strict";

/*
 * Seclusa MarkPad — local document text extraction (main process only).
 *
 * Reads plain text of any extension, plus best-effort text extraction from
 * .docx / .odt / .rtf / .doc / .pdf. Uses only Node built-ins: no network,
 * no external parsers, no dependencies. Formatting and images are discarded;
 * the result is plain text for MarkPad's editor.
 */

const zlib = require("node:zlib");

const MAX_TEXT_CHARS = 2000000;
const MAX_STREAM_BYTES = 8000000;
const MAX_DOCUMENT_BYTES = 16000000;

function u16(buf, off) {
  return buf.readUInt16LE(off);
}

function u32(buf, off) {
  return buf.readUInt32LE(off);
}

function decodeUtf16LE(buf) {
  return new TextDecoder("utf-16le").decode(buf);
}

function decodeUtf16BE(buf) {
  return new TextDecoder("utf-16be").decode(buf);
}

function decodeSingleByte(buf) {
  // TextDecoder uses ICU's windows-1252 mapping in both Node and Electron.
  try {
    return new TextDecoder("windows-1252").decode(buf);
  } catch (err) {
    return buf.toString("latin1");
  }
}

function cleanText(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const XML_ENTITIES = new Map([
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"]
]);

function decodeXmlEntities(text) {
  return text.replace(/&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g, (_m, hex, dec, named) => {
    if (named !== undefined) return XML_ENTITIES.get(named);
    const cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "";
    return String.fromCodePoint(cp);
  });
}

function looksLikeText(buf) {
  if (!buf.length) return true;
  let controls = 0;
  let nuls = 0;
  const sample = Math.min(buf.length, 8192);
  for (let i = 0; i < sample; i++) {
    const b = buf[i];
    if (b === 0) nuls++;
    else if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) controls++;
    else if (b === 0x7f) controls++;
  }
  return nuls / sample < 0.06 && controls / sample < 0.05;
}

function hasUtf16Bom(buf) {
  return buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff));
}

function decodePlainText(buf) {
  let text;
  if (hasUtf16Bom(buf)) {
    text = buf[0] === 0xff ? decodeUtf16LE(buf.subarray(2)) : decodeUtf16BE(buf.subarray(2));
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch (err) {
      if (!looksLikeText(buf)) throw new Error("That file is not a text document.");
      text = decodeSingleByte(buf);
    }
  }
  return text.replace(/\0/g, "").replace(/\r\n?/g, "\n");
}

/* ------------------------------------------------------------------- ZIP */

let crcTable = null;

function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function isDocxPart(name) {
  return name === "word/document.xml" || /^word\/(header|footer|footnotes|endnotes)\d*\.xml$/i.test(name);
}

function readZipEntries(buf, filter) {
  // Locate the end-of-central-directory record (comment may be up to 64 KiB).
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (u32(buf, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Could not read that document.");

  const needed = typeof filter === "function" ? filter : (name) => isDocxPart(name) || name === "content.xml";
  const count = u16(buf, eocd + 10);
  const cdSize = u32(buf, eocd + 12);
  const cdStart = u32(buf, eocd + 16);
  const cdEnd = cdStart + cdSize;
  if (cdEnd > eocd || eocd + 22 + u16(buf, eocd + 20) > buf.length) {
    throw new Error("Could not read that document (truncated ZIP directory).");
  }
  let pos = cdStart;
  const entries = new Map();
  let total = 0;
  let compressedTotal = 0;

  for (let i = 0; i < count; i++) {
    if (pos + 46 > cdEnd || u32(buf, pos) !== 0x02014b50) {
      throw new Error("Could not read that document (truncated ZIP directory).");
    }
    const flags = u16(buf, pos + 8);
    const method = u16(buf, pos + 10);
    const expectedCrc = u32(buf, pos + 16);
    const compSize = u32(buf, pos + 20);
    const uncompSize = u32(buf, pos + 24);
    const nameLen = u16(buf, pos + 28);
    const extraLen = u16(buf, pos + 30);
    const commentLen = u16(buf, pos + 32);
    const localOff = u32(buf, pos + 42);
    const next = pos + 46 + nameLen + extraLen + commentLen;
    if (next > cdEnd) throw new Error("Could not read that document (truncated ZIP directory).");
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
    pos = next;

    if (!needed(name)) continue;
    if (entries.has(name)) throw new Error("Could not read that document (duplicate ZIP entry: " + name + ").");
    if (flags & 1) throw new Error("Encrypted documents are not supported.");
    if (uncompSize > MAX_STREAM_BYTES || compSize > MAX_STREAM_BYTES ||
        total + uncompSize > MAX_DOCUMENT_BYTES || compressedTotal + compSize > MAX_DOCUMENT_BYTES) {
      throw new Error("That document is too large to extract (" + name + ").");
    }
    if (localOff + 30 > cdStart || u32(buf, localOff) !== 0x04034b50) {
      throw new Error("Could not read that document (damaged ZIP entry: " + name + ").");
    }
    const localNameLen = u16(buf, localOff + 26);
    const localExtraLen = u16(buf, localOff + 28);
    const start = localOff + 30 + localNameLen + localExtraLen;
    if (start + compSize > cdStart ||
        buf.toString("utf8", localOff + 30, localOff + 30 + localNameLen) !== name) {
      throw new Error("Could not read that document (damaged ZIP entry: " + name + ").");
    }
    const raw = buf.subarray(start, start + compSize);
    compressedTotal += compSize;
    let data;
    try {
      if (method === 0) data = Buffer.from(raw);
      else if (method === 8) {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, uncompSize) });
      } else {
        throw new Error("Unsupported ZIP compression.");
      }
    } catch (err) {
      if (err.code === "ERR_BUFFER_TOO_LARGE") {
        throw new Error("Could not read that document (invalid size or oversized ZIP entry: " + name + ").");
      }
      throw new Error("Could not read that document (damaged or unsupported ZIP entry: " + name + ").");
    }
    if (data.length !== uncompSize || crc32(data) !== expectedCrc) {
      throw new Error("Could not read that document (damaged ZIP entry: " + name + ").");
    }
    total += data.length;
    if (total > MAX_DOCUMENT_BYTES) throw new Error("That document is too large to extract.");
    entries.set(name, data);
  }
  if (pos !== cdEnd) throw new Error("Could not read that document (invalid ZIP directory).");
  return entries;
}

/* --------------------------------------------------------------- OOXML / ODF */

const DOCX_IGNORED = new Set(["w:del", "w:delText", "w:instrText", "w:moveFrom", "mc:Fallback", "w:pPr", "w:tabs"]);
const ODF_IGNORED = new Set(["text:deletion", "mc:Fallback", "office:binary-data"]);

function odfSpaceCount(tag) {
  let p = 0;
  while (p < tag.length) {
    while (p < tag.length && /\s/.test(tag[p])) p++;
    const start = p;
    while (p < tag.length && !/[\s=]/.test(tag[p])) p++;
    const attr = tag.slice(start, p);
    while (p < tag.length && /\s/.test(tag[p])) p++;
    if (tag[p] !== "=") {
      if (p === start) p++;
      continue;
    }
    p++;
    while (p < tag.length && /\s/.test(tag[p])) p++;
    const quote = tag[p];
    if (quote === '"' || quote === "'") {
      const end = tag.indexOf(quote, p + 1);
      if (end < 0) break;
      const value = tag.slice(p + 1, end);
      if ((attr === "text:c" || attr === "c") && /^\d+$/.test(value)) {
        return Math.min(Number(value) || 1, 32);
      }
      p = end + 1;
    } else {
      while (p < tag.length && !/\s/.test(tag[p])) p++;
    }
  }
  return 1;
}

function xmlToText(xml, odf) {
  const s = String(xml);
  const ignored = odf ? ODF_IGNORED : DOCX_IGNORED;
  const tagRe = /<\/?([^\s<>/]+)/y;
  const out = [];
  let ignoredName = "";
  let depth = 0;
  let i = 0;

  while (i < s.length) {
    const lt = s.indexOf("<", i);
    const textEnd = lt < 0 ? s.length : lt;
    if (textEnd > i && !depth) out.push(decodeXmlEntities(s.slice(i, textEnd)));
    if (lt < 0) break;

    if (s.startsWith("<!--", lt) || s.startsWith("<![CDATA[", lt)) {
      const cdata = s[lt + 1] === "[";
      const marker = cdata ? "]]>" : "-->";
      const start = lt + (cdata ? 9 : 4);
      const end = s.indexOf(marker, start);
      if (end < 0) break;
      if (cdata && !depth) out.push(s.slice(start, end));
      i = end + marker.length;
      continue;
    }

    const gt = s.indexOf(">", lt + 1);
    if (gt < 0) {
      if (!depth) out.push(decodeXmlEntities(s.slice(lt)));
      break;
    }
    i = gt + 1;
    if (gt === lt + 1) {
      if (!depth) out.push("<>");
      continue;
    }
    tagRe.lastIndex = lt;
    const m = tagRe.exec(s);
    const name = m && tagRe.lastIndex <= gt ? m[1] : "";
    const closing = s[lt + 1] === "/";
    const selfClosing = !closing && s[gt - 1] === "/";

    if (depth) {
      if (name === ignoredName) {
        if (closing) {
          depth--;
          if (!depth) ignoredName = "";
        } else if (!selfClosing) depth++;
      }
      continue;
    }
    if (!closing && ignored.has(name)) {
      if (!selfClosing) {
        ignoredName = name;
        depth = 1;
      }
      continue;
    }

    if (odf) {
      if (closing) {
        if (name === "text:p" || name === "text:h") out.push("\n");
      } else if (name === "text:s") out.push(" ".repeat(odfSpaceCount(s.slice(lt + 1, gt))));
      else if (name === "text:tab") out.push("\t");
      else if (name === "text:line-break") out.push("\n");
    } else if (closing) {
      if (name === "w:p") out.push("\n");
    } else if (name === "w:tab") out.push("\t");
    else if (name === "w:br" || name === "w:cr") out.push("\n");
  }
  return cleanText(out.join(""));
}

function ooxmlToText(xml) {
  return xmlToText(xml, false);
}

function odfToText(xml) {
  return xmlToText(xml, true);
}

function extractDocx(buf, entries) {
  if (!entries.has("word/document.xml")) throw new Error("Could not extract text from that .docx file.");
  const parts = ["word/document.xml"];
  for (const name of entries.keys()) {
    if (/^word\/(header|footer|footnotes|endnotes)\d*\.xml$/i.test(name)) parts.push(name);
  }
  const chunks = [];
  let total = 0;
  for (const part of parts) {
    const xml = entries.get(part);
    if (xml) {
      const text = ooxmlToText(xml.toString("utf8"));
      if (text) {
        total += text.length + (chunks.length ? 2 : 0);
        if (total > MAX_TEXT_CHARS) throw new Error("That file is too large (2 MB text limit).");
        chunks.push(text);
      }
    }
  }
  if (!chunks.length) throw new Error("Could not extract text from that .docx file.");
  return chunks.join("\n\n");
}

function extractOdt(buf, entries) {
  const xml = entries.get("content.xml");
  if (!xml) throw new Error("Could not extract text from that .odt file.");
  return odfToText(xml.toString("utf8"));
}

/* --------------------------------------------------------------------- RTF */

const IGNORED_RTF_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "objdata",
  "header", "footer", "headerl", "headerr", "headerf", "footerl", "footerr",
  "footerf", "footnote", "aftncn", "listtable", "listoverridetable",
  "revtbl", "rsidtbl", "generator", "themedata", "colorschememapping",
  "latentstyles", "datastore", "xmlnstbl", "fldinst", "mmathPr"
]);

function rtfEncoding(cp) {
  switch (cp) {
    case 65001: return "utf-8";
    case 932: return "shift_jis";
    case 936: return "gbk";
    case 949: return "euc-kr";
    case 950: return "big5";
    case 866: return "ibm866";
    case 874: return "windows-874";
    case 10000: return "macintosh";
    case 20866: return "koi8-r";
    case 21866: return "koi8-u";
    case 28591: return "windows-1252";
    case 28605: return "iso-8859-15";
    default:
      if (cp >= 1250 && cp <= 1258) return "windows-" + cp;
      if (cp >= 28592 && cp <= 28598) return "iso-8859-" + (cp - 28590);
      return "windows-1252";
  }
}

function extractRtf(buf) {
  const src = buf.toString("latin1");
  let out = "";
  let bytes = [];
  let encoding = "windows-1252";
  const decoders = new Map();
  const controlRe = /([a-zA-Z]+)(-?\d+)? ?/y;

  let rawUtf8 = false;
  if (/[\x80-\xff]/.test(src)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(buf);
      rawUtf8 = true;
    } catch (err) {
      rawUtf8 = false;
    }
  }

  const decode = (data, enc) => {
    try {
      if (!decoders.has(enc)) decoders.set(enc, new TextDecoder(enc));
      return decoders.get(enc).decode(data);
    } catch (err) {
      return decodeSingleByte(data);
    }
  };
  const flushHex = () => {
    if (bytes.length) {
      out += decode(Buffer.from(bytes), encoding);
      bytes = [];
    }
  };
  const stack = [];
  let skip = false;
  let uc = 1;
  let i = 0;

  const readControl = () => {
    controlRe.lastIndex = i;
    const m = controlRe.exec(src);
    if (m) i = controlRe.lastIndex;
    return m;
  };
  const consumeNewline = () => {
    const c = src[i++];
    if (c === "\r" && src[i] === "\n") i++;
  };

  const skipUnicodeFallback = () => {
    let remaining = uc;
    while (remaining > 0 && i < src.length) {
      const ch = src[i];
      if (ch === "{" || ch === "}") break;
      if (ch === "\r" || ch === "\n") {
        consumeNewline();
        continue;
      }
      if (ch === "\\") {
        i++;
        if (i >= src.length) break;
        const c = src[i];
        if (c === "'") {
          i = Math.min(src.length, i + 3);
        } else {
          const m = readControl();
          if (m) {
            const param = m[2] === undefined ? 0 : parseInt(m[2], 10);
            if (m[1] === "bin" && param > 0) i = Math.min(src.length, i + param);
          } else if (c === "\r" || c === "\n") {
            consumeNewline();
          } else {
            i++;
          }
        }
      } else {
        i++;
      }
      remaining--;
    }
  };

  const utf8SequenceLength = () => {
    const b = src.charCodeAt(i);
    let len = 0;
    if (b >= 0xc2 && b <= 0xdf) len = 2;
    else if (b >= 0xe0 && b <= 0xef) len = 3;
    else if (b >= 0xf0 && b <= 0xf4) len = 4;
    if (!len || i + len > src.length) return 0;
    for (let k = 1; k < len; k++) {
      const c = src.charCodeAt(i + k);
      if (c < 0x80 || c > 0xbf) return 0;
    }
    return len;
  };

  while (i < src.length) {
    if (out.length > MAX_TEXT_CHARS + 65536) throw new Error("That file is too large (2 MB text limit).");
    const ch = src[i];
    if (ch === "{") {
      flushHex();
      stack.push({ skip, uc, encoding });
      i++;
      continue;
    }
    if (ch === "}") {
      flushHex();
      const state = stack.pop();
      if (state) {
        skip = state.skip;
        uc = state.uc;
        encoding = state.encoding;
      } else skip = false;
      i++;
      continue;
    }
    if (ch === "\\") {
      if (src[i + 1] !== "'") flushHex();
      i++;
      if (i >= src.length) break;
      const c = src[i];
      if (c === "\r" || c === "\n") {
        consumeNewline();
        if (!skip) out += "\n";
        continue;
      }
      if (c === "'") {
        const hex = src.slice(i + 1, i + 3);
        if (!skip && /^[0-9a-fA-F]{2}$/.test(hex)) bytes.push(parseInt(hex, 16));
        i = Math.min(src.length, i + 3);
        continue;
      }
      const m = readControl();
      if (!m) {
        i++;
        if (c === "*") skip = true;
        else if (!skip) {
          if (c === "\\" || c === "{" || c === "}") out += c;
          else if (c === "~") out += " ";
        }
        continue;
      }
      const word = m[1];
      const param = m[2] === undefined ? null : parseInt(m[2], 10);
      if (word === "bin" && param > 0) {
        i = Math.min(src.length, i + param);
        continue;
      }
      if (word === "uc" && param !== null) {
        uc = Math.max(0, param);
        continue;
      }
      if (skip) continue;
      if (word === "ansicpg" && param !== null) encoding = rtfEncoding(param);
      else if (word === "mac") encoding = "macintosh";
      else if (word === "ansi") encoding = "windows-1252";
      else if (word === "u" && param !== null) {
        let cp = param;
        if (cp < 0) cp += 65536;
        if (cp > 0 && cp <= 0x10ffff) out += String.fromCodePoint(cp);
        skipUnicodeFallback();
      } else if (word === "par" || word === "line" || word === "sect" || word === "row") {
        out += "\n";
      } else if (word === "tab" || word === "cell") {
        out += "\t";
      } else if (word === "emdash") out += "—";
      else if (word === "endash") out += "–";
      else if (word === "lquote" || word === "rquote") out += "'";
      else if (word === "ldblquote" || word === "rdblquote") out += '"';
      else if (word === "bullet") out += "•";
      else if (IGNORED_RTF_DESTINATIONS.has(word)) skip = true;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (skip) {
      i++;
      continue;
    }
    if (ch === "\t") {
      flushHex();
      out += "\t";
      i++;
      continue;
    }
    const code = src.charCodeAt(i);
    if (rawUtf8 && code >= 0x80 && encoding === "windows-1252") {
      const len = utf8SequenceLength();
      if (len) {
        flushHex();
        out += Buffer.from(src.slice(i, i + len), "latin1").toString("utf8");
        i += len;
        continue;
      }
    }
    bytes.push(code & 0xff);
    i++;
  }
  flushHex();
  return cleanText(out);
}

/* -------------------------------------------------------- OLE2 / legacy .doc */

function readCfbStreams(buf) {
  if (buf.length < 512 || u32(buf, 0) !== 0xe011cfd0 || u32(buf, 4) !== 0xe11ab1a1) {
    throw new Error("Not an OLE2 document.");
  }
  const sectorShift = u16(buf, 0x1e);
  const miniSectorShift = u16(buf, 0x20);
  if (sectorShift < 7 || sectorShift > 12 || miniSectorShift < 4 || miniSectorShift > 10) {
    throw new Error("Unsupported OLE2 sector layout.");
  }
  const sectorSize = 1 << sectorShift;
  const miniSize = 1 << miniSectorShift;
  const numFat = u32(buf, 0x2c);
  const firstDir = u32(buf, 0x30);
  const cutoff = u32(buf, 0x38);
  const firstMiniFat = u32(buf, 0x3c);
  const numMiniFat = u32(buf, 0x40);
  const firstDifat = u32(buf, 0x44);
  const numDifat = u32(buf, 0x48);
  const maxSectors = Math.floor((buf.length - sectorSize) / sectorSize);

  if (numFat > maxSectors || numDifat > maxSectors || numMiniFat > maxSectors) {
    throw new Error("Invalid or truncated OLE2 document.");
  }

  const sectorData = (s) => {
    const off = (s + 1) * sectorSize;
    if (off + sectorSize > buf.length) throw new Error("Truncated OLE2 document.");
    return buf.subarray(off, off + sectorSize);
  };

  const fatSectors = [];
  const seenFat = new Set();
  const addFat = (s) => {
    if (s >= 0xfffffffa || fatSectors.length >= numFat) return;
    if (seenFat.has(s)) throw new Error("Invalid OLE2 document (repeated FAT sector).");
    seenFat.add(s);
    fatSectors.push(s);
  };
  for (let i = 0; i < 109 && i < numFat; i++) addFat(u32(buf, 0x4c + i * 4));

  let difat = firstDifat;
  const seenDifat = new Set();
  for (let d = 0; d < numDifat; d++) {
    if (seenDifat.has(difat)) throw new Error("Invalid OLE2 document (cyclic DIFAT).");
    seenDifat.add(difat);
    const sec = sectorData(difat);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per && fatSectors.length < numFat; i++) addFat(u32(sec, i * 4));
    difat = u32(sec, per * 4);
  }
  if (fatSectors.length !== numFat) throw new Error("Truncated OLE2 document.");

  const fat = [];
  for (const s of fatSectors) {
    const sec = sectorData(s);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(u32(sec, i * 4));
  }

  const chain = (start, table, unitSize, size = null) => {
    if (size !== null) {
      if (size > MAX_STREAM_BYTES) throw new Error("That document contains a stream that is too large.");
      if (size === 0) return [];
    }
    const required = size === null ? Infinity : Math.ceil(size / unitSize);
    const parts = [];
    const seen = new Set();
    let s = start;
    while (parts.length < required) {
      if (s === 0xfffffffe) {
        if (size !== null) throw new Error("Truncated OLE2 document.");
        break;
      }
      if (s === undefined || s >= 0xfffffffa || s >= table.length) {
        throw new Error("Truncated or invalid OLE2 document.");
      }
      if (seen.has(s)) throw new Error("Invalid OLE2 document (cyclic sector chain).");
      seen.add(s);
      parts.push(s);
      if ((parts.length - 1) * unitSize >= MAX_STREAM_BYTES || (parts.length - 1) * unitSize >= buf.length) {
        throw new Error("That document contains a stream that is too large.");
      }
      s = table[s];
    }
    return parts;
  };
  const concat = (indices, size, readSector) => {
    const out = Buffer.allocUnsafe(size);
    let written = 0;
    for (const idx of indices) {
      const sec = readSector(idx);
      const take = Math.min(sec.length, out.length - written);
      if (take <= 0) break;
      sec.copy(out, written, 0, take);
      written += take;
    }
    if (written !== out.length) throw new Error("Truncated OLE2 document.");
    return out;
  };

  const dirIndices = chain(firstDir, fat, sectorSize);
  const dirBytes = concat(dirIndices, dirIndices.length * sectorSize, sectorData);
  const entries = new Map();
  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const nameLen = u16(dirBytes, off + 64);
    if (nameLen < 2 || nameLen > 64) continue;
    const name = decodeUtf16LE(dirBytes.subarray(off, off + nameLen - 2));
    const type = dirBytes[off + 66];
    const start = u32(dirBytes, off + 116);
    const size = u32(dirBytes, off + 120);
    entries.set(name, { type, start, size });
  }

  const root = entries.get("Root Entry");
  if (!root) throw new Error("Missing OLE2 root entry.");
  const miniStream = concat(chain(root.start, fat, sectorSize, root.size), root.size, sectorData);
  const miniFat = [];
  if (numMiniFat) {
    const size = numMiniFat * sectorSize;
    const mfBytes = concat(chain(firstMiniFat, fat, sectorSize, size), size, sectorData);
    for (let i = 0; i + 4 <= mfBytes.length; i += 4) miniFat.push(u32(mfBytes, i));
  }

  return function getStream(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (e.size > MAX_STREAM_BYTES) throw new Error("That document contains a stream that is too large.");
    if (e.size < cutoff) {
      const miniIndices = chain(e.start, miniFat, miniSize, e.size);
      return concat(miniIndices, e.size, (idx) => {
        const off = idx * miniSize;
        if (off + miniSize > miniStream.length) {
          if (off < miniStream.length) return miniStream.subarray(off);
          throw new Error("Truncated OLE2 document.");
        }
        return miniStream.subarray(off, off + miniSize);
      });
    }
    return concat(chain(e.start, fat, sectorSize, e.size), e.size, sectorData);
  };
}

function stripDocFields(text) {
  const fields = [];
  const out = [];
  let hidden = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 0x13 && c !== 0x14 && c !== 0x15) continue;
    if (!hidden && i > start) out.push(text.slice(start, i));
    if (c === 0x13) {
      fields.push(true);
      hidden++;
    } else if (c === 0x14) {
      if (fields.length && fields[fields.length - 1]) {
        fields[fields.length - 1] = false;
        hidden--;
      }
    } else if (fields.length) {
      if (fields.pop()) hidden--;
    }
    start = i + 1;
  }
  if (!hidden && start < text.length) out.push(text.slice(start));
  return out.join("");
}

function extractLegacyDoc(buf) {
  const getStream = readCfbStreams(buf);
  const word = getStream("WordDocument");
  if (!word || word.length < 0x01aa) throw new Error("Could not extract text from that .doc file.");
  const flags = u16(word, 0x0a);
  if (flags & 0x0100) throw new Error("Encrypted .doc files are not supported.");
  const table = getStream((flags & 0x0200) ? "1Table" : "0Table");
  if (!table) throw new Error("Could not extract text from that .doc file.");
  const fcClx = u32(word, 0x01a2);
  const lcbClx = u32(word, 0x01a6);
  if (fcClx + lcbClx > table.length || lcbClx < 4) {
    throw new Error("Could not extract text from that .doc file.");
  }
  const clx = table.subarray(fcClx, fcClx + lcbClx);
  let pos = 0;
  while (pos < clx.length && clx[pos] === 0x01) {
    if (pos + 3 > clx.length) throw new Error("Could not extract text from that .doc file.");
    pos += 3 + u16(clx, pos + 1);
  }
  if (pos + 5 > clx.length || clx[pos] !== 0x02) {
    throw new Error("Could not extract text from that .doc file.");
  }
  const lcb = u32(clx, pos + 1);
  if (pos + 5 + lcb > clx.length) throw new Error("Truncated .doc file.");
  const plc = clx.subarray(pos + 5, pos + 5 + lcb);
  if (plc.length < 16 || (plc.length - 4) % 12 !== 0) {
    throw new Error("Could not extract text from that .doc file.");
  }
  const n = (plc.length - 4) / 12;
  const chunks = [];
  let total = 0;
  const pcdBase = 4 * (n + 1);
  for (let i = 0; i < n; i++) {
    const cpStart = u32(plc, i * 4);
    const cpEnd = u32(plc, (i + 1) * 4);
    if (cpEnd < cpStart) throw new Error("Invalid .doc file (decreasing text ranges).");
    const count = cpEnd - cpStart;
    total += count;
    if (total > MAX_TEXT_CHARS) throw new Error("That file is too large (2 MB text limit).");
    const fcRaw = u32(plc, pcdBase + i * 8 + 2);
    const compressed = !!(fcRaw & 0x40000000);
    const fc = fcRaw & 0x3fffffff;
    let piece;
    if (compressed) {
      const off = fc >> 1;
      const len = count;
      if (off + len > word.length) throw new Error("Truncated .doc file.");
      piece = decodeSingleByte(word.subarray(off, off + len));
    } else {
      const len = count * 2;
      if (fc + len > word.length) throw new Error("Truncated .doc file.");
      piece = decodeUtf16LE(word.subarray(fc, fc + len));
    }
    chunks.push(piece.replace(/[\x07\x0b\x0c]/g, "\t").replace(/\r/g, "\n"));
  }
  return cleanText(stripDocFields(chunks.join("")));
}

/* --------------------------------------------------------------------- PDF */

const MAX_PDF_WORK = 40000000;
const MAX_CMAP_ENTRIES = 100000;
const MAX_CMAP_VALUE_CHARS = 64;
const MAX_CMAP_CHARS = 1000000;

function createPdfBudget() {
  return { bytes: 0, work: 0, mappings: 0, mappingChars: 0, text: 0 };
}

function pdfWork(budget, amount = 1) {
  if (!budget) return;
  budget.work += amount;
  if (budget.work > MAX_PDF_WORK) throw new Error("That PDF file is too complex to extract.");
}

function pdfBytes(budget, amount) {
  budget.bytes += amount;
  if (budget.bytes > MAX_DOCUMENT_BYTES) throw new Error("That PDF file is too large to extract.");
}

function inflateMaybe(buf, budget = createPdfBudget()) {
  const remaining = MAX_DOCUMENT_BYTES - budget.bytes;
  if (remaining <= 0) throw new Error("That PDF file is too large to extract.");
  const limit = Math.min(MAX_STREAM_BYTES, remaining);
  const limitError = () => new Error("That PDF file contains a stream that is too large to extract.");
  pdfWork(budget, buf.length);
  try {
    const data = zlib.inflateSync(buf, { maxOutputLength: limit });
    pdfBytes(budget, data.length);
    return data;
  } catch (err) {
    if (err.code === "ERR_BUFFER_TOO_LARGE") throw limitError();
    if (budget.bytes > MAX_DOCUMENT_BYTES) throw err;
    pdfWork(budget, buf.length);
    try {
      const data = zlib.inflateRawSync(buf, { maxOutputLength: limit });
      pdfBytes(budget, data.length);
      return data;
    } catch (err2) {
      if (err2.code === "ERR_BUFFER_TOO_LARGE") throw limitError();
      if (budget.bytes > MAX_DOCUMENT_BYTES) throw err2;
      return null;
    }
  }
}

function isPdfSpaceCode(c) {
  return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
}

function isPdfDelimiter(c) {
  return c === "(" || c === ")" || c === "<" || c === ">" || c === "[" || c === "]" ||
    c === "{" || c === "}" || c === "/" || c === "%";
}

function pdfName(value) {
  return value && typeof value === "object" && typeof value.pdfName === "string" ? value.pdfName : null;
}

function isPdfRef(value) {
  return value !== null && typeof value === "object" && value.pdfRef !== undefined;
}

function createPdfReader(s, budget, start = 0) {
  let i = start;

  function skip() {
    const begin = i;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (isPdfSpaceCode(c)) i++;
      else if (c === 37) {
        i++;
        while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++;
      } else break;
    }
    pdfWork(budget, i - begin);
    return i;
  }

  function token() {
    skip();
    if (i >= s.length) return null;
    const begin = i;
    const c = s[i];
    let tok;
    if (c === "<" && s[i + 1] === "<") {
      i += 2;
      tok = { type: "<<" };
    } else if (c === ">" && s[i + 1] === ">") {
      i += 2;
      tok = { type: ">>" };
    } else if (c === "[" || c === "]") {
      i++;
      tok = { type: c };
    } else if (c === "(") {
      const str = pdfLiteralString(s, i + 1);
      i = str.next;
      tok = { type: "string" };
    } else if (c === "<") {
      const end = s.indexOf(">", i + 1);
      i = end < 0 ? s.length : end + 1;
      tok = { type: "string" };
    } else if (c === "/") {
      i++;
      const beginName = i;
      while (i < s.length && !isPdfSpaceCode(s.charCodeAt(i)) && !isPdfDelimiter(s[i])) i++;
      const name = s.slice(beginName, i).replace(/#([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
      tok = { type: "name", value: name };
    } else if (isPdfDelimiter(c)) {
      i++;
      tok = { type: "other" };
    } else {
      while (i < s.length && !isPdfSpaceCode(s.charCodeAt(i)) && !isPdfDelimiter(s[i])) i++;
      const word = s.slice(begin, i);
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) tok = { type: "number", value: Number(word), raw: word };
      else tok = { type: "word", value: word };
    }
    pdfWork(budget, i - begin + 1);
    return tok;
  }

  function read(depth = 0, first) {
    const tok = first === undefined ? token() : first;
    if (!tok) return undefined;
    if (depth > 64) throw new Error("That PDF file is too complex to extract.");
    if (tok.type === "<<") {
      const dict = new Map();
      while (true) {
        const key = token();
        if (!key || key.type === ">>") break;
        if (key.type === "word" && (key.value === "endobj" || key.value === "stream")) {
          i -= key.value.length;
          break;
        }
        if (key.type !== "name") continue;
        const next = token();
        if (!next) break;
        if (next.type === ">>") break;
        if (next.type === "word" && (next.value === "endobj" || next.value === "stream")) {
          i -= next.value.length;
          break;
        }
        dict.set(key.value, read(depth + 1, next));
      }
      return dict;
    }
    if (tok.type === "[") {
      const arr = [];
      while (true) {
        const next = token();
        if (!next || next.type === "]") break;
        if (next.type === "word" && next.value === "endobj") {
          i -= next.value.length;
          break;
        }
        arr.push(read(depth + 1, next));
      }
      return arr;
    }
    if (tok.type === "number") {
      if (/^\d+$/.test(tok.raw)) {
        const save = i;
        const gen = token();
        if (gen && gen.type === "number" && /^\d+$/.test(gen.raw)) {
          const r = token();
          if (r && r.type === "word" && r.value === "R") return { pdfRef: tok.value };
        }
        i = save;
      }
      return tok.value;
    }
    if (tok.type === "name") return { pdfName: tok.value };
    if (tok.type === "word") {
      if (tok.value === "true") return true;
      if (tok.value === "false") return false;
      if (tok.value === "null") return null;
      return { pdfWord: tok.value };
    }
    return null;
  }

  return {
    read: () => read(),
    skip,
    position: () => i
  };
}

function parseToUnicode(cmapText, budget = createPdfBudget()) {
  const map = new Map();
  const widths = new Set();
  map.widths = widths;
  let i = 0;

  function next() {
    while (i < cmapText.length) {
      const c = cmapText[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === "%") {
        while (i < cmapText.length && cmapText[i] !== "\n" && cmapText[i] !== "\r") i++;
        continue;
      }
      break;
    }
    if (i >= cmapText.length) return null;
    const begin = i;
    const c = cmapText[i++];
    let tok;
    if (c === "<") {
      const end = cmapText.indexOf(">", i);
      if (end < 0) {
        i = cmapText.length;
        tok = { type: "end" };
      } else {
        const raw = end - i <= 512 ? cmapText.slice(i, end).replace(/\s+/g, "") : null;
        i = end;
        i++;
        tok = { type: "hex", value: raw !== null && /^[0-9a-fA-F]*$/.test(raw) ? raw.toUpperCase() : null };
      }
    } else if (c === "[" || c === "]") {
      tok = { type: c };
    } else {
      while (i < cmapText.length && !/\s/.test(cmapText[i]) && !"<[]%".includes(cmapText[i])) i++;
      tok = { type: "word", value: cmapText.slice(begin, i) };
    }
    pdfWork(budget, i - begin + 1);
    return tok;
  }

  const hexValue = (tok) => tok && tok.type === "hex" ? tok.value : null;
  const validSource = (hex) => hex !== null && (hex.length === 2 || hex.length === 4);
  const hexToUtf16 = (hex) => {
    if (hex === null || hex.length % 4 || hex.length / 4 > MAX_CMAP_VALUE_CHARS) return null;
    return decodeUtf16BE(Buffer.from(hex, "hex"));
  };
  const add = (key, value) => {
    if (value === null || map.has(key)) return;
    budget.mappings++;
    budget.mappingChars += value.length;
    if (budget.mappings > MAX_CMAP_ENTRIES || budget.mappingChars > MAX_CMAP_CHARS) {
      throw new Error("That PDF file contains too many character mappings.");
    }
    map.set(key, value);
    widths.add(key.length / 2);
  };

  let tok;
  while ((tok = next())) {
    if (tok.type !== "word") continue;
    if (tok.value === "begincodespacerange") {
      while ((tok = next())) {
        if (tok.type === "word" && tok.value === "endcodespacerange") break;
        const lo = hexValue(tok);
        if (lo === null) continue;
        const hi = hexValue(next());
        if (validSource(lo) && hi !== null && hi.length === lo.length) widths.add(lo.length / 2);
      }
    } else if (tok.value === "beginbfchar") {
      while ((tok = next())) {
        if (tok.type === "word" && tok.value === "endbfchar") break;
        if (tok.type === "word" && /^beginbf/.test(tok.value)) break;
        const src = hexValue(tok);
        if (src === null) continue;
        const dst = next();
        if (dst && dst.type === "word" && dst.value === "endbfchar") break;
        if (validSource(src)) add(src, hexToUtf16(hexValue(dst)));
      }
    } else if (tok.value === "beginbfrange") {
      while ((tok = next())) {
        if (tok.type === "word" && tok.value === "endbfrange") break;
        const loHex = hexValue(tok);
        if (loHex === null) continue;
        const hiHex = hexValue(next());
        const dst = next();
        if (!dst) break;
        const destinations = [];
        if (dst.type === "[") {
          let item;
          while ((item = next()) && item.type !== "]") {
            if (item.type === "word" && item.value === "endbfrange") break;
            if (destinations.length <= 4096) destinations.push(hexValue(item));
          }
        }
        if (!validSource(loHex) || !validSource(hiHex) || loHex.length !== hiHex.length) continue;
        const lo = parseInt(loHex, 16);
        const hi = parseInt(hiHex, 16);
        if (hi < lo || hi - lo > 4096) continue;
        const base = dst.type === "hex" ? hexToUtf16(dst.value) : null;
        for (let c = lo; c <= hi; c++) {
          pdfWork(budget);
          const key = c.toString(16).toUpperCase().padStart(loHex.length, "0");
          if (dst.type === "[") {
            if (c - lo >= destinations.length) break;
            add(key, hexToUtf16(destinations[c - lo]));
          } else if (base) {
            const last = base.charCodeAt(base.length - 1) + c - lo;
            if (last <= 0xffff) add(key, base.slice(0, -1) + String.fromCharCode(last));
          }
        }
      }
    }
  }
  return map;
}

function pdfLiteralString(s, start) {
  // start points just after '('
  const bytes = [];
  let depth = 1;
  let i = start;
  while (i < s.length && depth > 0) {
    const c = s[i];
    if (c === "\\") {
      i++;
      if (i >= s.length) break;
      const e = s[i];
      if (e >= "0" && e <= "7") {
        let oct = e;
        for (let k = 0; k < 2 && i + 1 < s.length && s[i + 1] >= "0" && s[i + 1] <= "7"; k++) {
          i++;
          oct += s[i];
        }
        bytes.push(parseInt(oct, 8) & 0xff);
      } else if (e === "n") bytes.push(0x0a);
      else if (e === "r") bytes.push(0x0d);
      else if (e === "t") bytes.push(0x09);
      else if (e === "b") bytes.push(0x08);
      else if (e === "f") bytes.push(0x0c);
      else if (e === "\r") { if (s[i + 1] === "\n") i++; }
      else if (e !== "\n") bytes.push(e.charCodeAt(0) & 0xff);
      i++;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) { i++; break; }
    }
    bytes.push(c.charCodeAt(0) & 0xff);
    i++;
  }
  return { bytes: Buffer.from(bytes), next: i };
}

function decodePdfString(bytes, cmap) {
  if (!bytes.length) return "";
  if (!cmap || !cmap.size) {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return decodeUtf16BE(bytes.subarray(2));
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return decodeUtf16LE(bytes.subarray(2));
    return decodeSingleByte(bytes);
  }

  let widths = cmap.widths;
  if (!widths || !widths.size) {
    widths = new Set();
    for (const key of cmap.keys()) widths.add(key.length / 2);
  }
  const has1 = widths.has(1);
  const has2 = widths.has(2);
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    const key1 = has1 ? bytes.toString("hex", i, i + 1).toUpperCase() : "";
    const key2 = has2 && i + 1 < bytes.length ? bytes.toString("hex", i, i + 2).toUpperCase() : "";
    const val1 = has1 ? cmap.get(key1) : undefined;
    const val2 = key2 ? cmap.get(key2) : undefined;
    if (val2 !== undefined && (val1 === undefined || bytes[i] === 0)) {
      out.push(val2);
      i += 2;
    } else if (val1 !== undefined) {
      out.push(val1);
      i++;
    } else if (has2 && !has1 && i + 1 < bytes.length) {
      const cp = (bytes[i] << 8) | bytes[i + 1];
      if (bytes[i] === 0 && cp >= 0x20) out.push(String.fromCharCode(cp));
      else out.push(decodeSingleByte(bytes.subarray(i, i + 2)));
      i += 2;
    } else {
      out.push(decodeSingleByte(bytes.subarray(i, i + 1)));
      i++;
    }
  }
  return out.join("");
}

function extractPdfContent(content, cmap, context = null) {
  const budget = context ? context.budget : null;
  const fonts = context ? context.fonts : null;
  const state = context && context.state ? context.state : { cmap, lastY: null, graphics: [] };
  const out = [];
  let i = 0;
  const n = content.length;
  pdfWork(budget, n);
  const isDelim = (c) => "()<>[]{}/%".includes(c);
  const isSpace = (c) => /\s/.test(c);

  while (i < n) {
    const c = content[i];
    if (isSpace(c)) { i++; continue; }
    if (c === "%") {
      while (i < n && content[i] !== "\n" && content[i] !== "\r") i++;
      continue;
    }
    if (c === "(") {
      const str = pdfLiteralString(content, i + 1);
      out.push({ type: "str", value: str.bytes });
      i = str.next;
      continue;
    }
    if (c === "<" && content[i + 1] !== "<") {
      const end = content.indexOf(">", i + 1);
      if (end < 0) break;
      const hex = content.slice(i + 1, end).replace(/[^0-9a-fA-F]/g, "");
      out.push({ type: "str", value: Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex") });
      i = end + 1;
      continue;
    }
    if (c === "[") {
      out.push({ type: "arrayStart" });
      i++;
      continue;
    }
    if (c === "]") {
      out.push({ type: "arrayEnd" });
      i++;
      continue;
    }
    if (c === "/") {
      let j = i + 1;
      while (j < n && !isSpace(content[j]) && !isDelim(content[j])) j++;
      const name = content.slice(i + 1, j).replace(/#([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
      out.push({ type: "name", value: name });
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !isSpace(content[j]) && !isDelim(content[j])) j++;
    if (j === i) { i++; continue; }
    const tok = content.slice(i, j);
    i = j;
    if (/^[\d.+-]+$/.test(tok)) out.push({ type: "num", value: Number(tok) });
    else out.push({ type: "op", value: tok });
  }

  let text = "";
  let operands = [];
  let arrayDepth = 0;
  const append = (value) => {
    text += value;
    if (budget) {
      budget.text += value.length;
      if (budget.text > MAX_DOCUMENT_BYTES) throw new Error("That file is too large (2 MB text limit).");
    } else if (text.length > MAX_DOCUMENT_BYTES) {
      throw new Error("That file is too large (2 MB text limit).");
    }
  };
  const newline = () => {
    if (text && !text.endsWith("\n")) append("\n");
  };
  const space = () => {
    if (text && !/\s/.test(text[text.length - 1])) append(" ");
  };

  for (const t of out) {
    if (t.type === "str") {
      append(decodePdfString(t.value, state.cmap));
      continue;
    }
    if (t.type === "arrayStart") {
      arrayDepth++;
      continue;
    }
    if (t.type === "arrayEnd") {
      if (arrayDepth) arrayDepth--;
      continue;
    }
    if (t.type === "num" || t.type === "name") {
      if (arrayDepth) {
        if (t.type === "num" && t.value <= -100) space();
        continue;
      }
      operands.push(t);
      if (operands.length > 32) operands.shift();
      continue;
    }
    if (t.type === "op") {
      const op = t.value;
      if (op === "'" || op === '"' || op === "T*" || op === "Td" || op === "TD" || op === "BT" || op === "ET") {
        append("\n");
        if (op === "BT") state.lastY = null;
      } else if (op === "Tm") {
        const args = operands.slice(-6);
        if (args.length === 6 && args.every((a) => a.type === "num")) {
          const y = args[5].value;
          if (state.lastY !== null && Math.abs(y - state.lastY) > 0.5) newline();
          state.lastY = y;
        }
      } else if (op === "Tf") {
        const font = operands[operands.length - 2];
        if (font && font.type === "name") {
          if (fonts && fonts.has(font.value)) state.cmap = fonts.get(font.value);
          else state.cmap = cmap;
        }
      } else if (op === "q") {
        state.graphics.push({ cmap: state.cmap, lastY: state.lastY });
      } else if (op === "Q") {
        const saved = state.graphics.pop();
        if (saved) {
          state.cmap = saved.cmap;
          state.lastY = saved.lastY;
        }
      } else if (op === "Do" && context && context.draw) {
        const name = operands[operands.length - 1];
        if (name && name.type === "name") {
          const drawn = context.draw(name.value);
          if (drawn) {
            newline();
            append(drawn);
            newline();
          }
        }
      }
      operands = [];
      arrayDepth = 0;
    }
  }
  return cleanText(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""));
}

function extractPdf(buf) {
  if (buf.length < 8 || !buf.subarray(0, 1024).toString("latin1").includes("%PDF-")) {
    throw new Error("Could not extract text from that PDF file.");
  }
  const s = buf.toString("latin1");
  const budget = createPdfBudget();
  const objects = new Map();
  const objRe = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  let noEndStream = false;

  const objectFor = (v) => {
    let hops = 0;
    while (isPdfRef(v) && hops++ < 32) {
      const obj = objects.get(v.pdfRef);
      if (!obj) return null;
      if (!isPdfRef(obj.value)) return obj;
      v = obj.value;
    }
    return null;
  };
  const resolve = (v) => {
    if (!isPdfRef(v)) return v;
    const obj = objectFor(v);
    return obj ? obj.value : undefined;
  };
  const dictOf = (v) => {
    const value = resolve(v);
    return value instanceof Map ? value : null;
  };

  while ((m = objRe.exec(s))) {
    pdfWork(budget, m[0].length + 1);
    const id = Number(m[1]);
    const start = objRe.lastIndex;
    const reader = createPdfReader(s, budget, start);
    const value = reader.read();
    let pos = reader.skip();
    const obj = { id, value, raw: null, data: null, text: null, order: start };
    objects.set(id, obj);

    if (value instanceof Map && s.startsWith("stream", pos) &&
        (s[pos + 6] === "\r" || s[pos + 6] === "\n")) {
      pos += 6;
      if (s[pos] === "\r") pos++;
      if (s[pos] === "\n") pos++;
      const length = value.get("Length");
      let end = -1;
      let marker = -1;
      if (Number.isSafeInteger(length) && length >= 0 && pos + length <= s.length) {
        let p = pos + length;
        if (s[p] === "\r") p++;
        if (s[p] === "\n") p++;
        if (s.startsWith("endstream", p)) {
          end = pos + length;
          marker = p;
        }
      }
      if (marker < 0 && !noEndStream) {
        marker = s.indexOf("endstream", pos);
        if (marker < 0) noEndStream = true;
        else {
          end = marker;
          if (end > pos && s[end - 1] === "\n") end--;
          if (end > pos && s[end - 1] === "\r") end--;
        }
      }
      if (marker < 0) break;
      obj.raw = buf.subarray(pos, end);
      obj.isStream = true;
      objRe.lastIndex = marker + 9;
    } else {
      objRe.lastIndex = Math.max(start, reader.position());
    }
  }

  const streamFilter = (dict) => {
    if (!dict.has("Filter")) return "none";
    let filter = resolve(dict.get("Filter"));
    if (filter === null || filter === undefined) return "none";
    if (Array.isArray(filter)) {
      if (!filter.length) return "none";
      if (filter.length !== 1) return "unsupported";
      filter = resolve(filter[0]);
    }
    const name = pdfName(filter);
    return name === "FlateDecode" || name === "Fl" ? "flate" : "unsupported";
  };

  const decodeStream = (obj) => {
    if (!obj || !obj.isStream || obj.decoded) return;
    obj.decoded = true;
    const dict = obj.value;
    const type = pdfName(resolve(dict.get("Type")));
    const subtype = pdfName(resolve(dict.get("Subtype")));
    if (type === "Metadata" || type === "XRef" || type === "EmbeddedFile" ||
        subtype === "Image" || subtype === "Type1C" || subtype === "CIDFontType0C" ||
        subtype === "OpenType" || dict.has("Length1")) return;
    const filter = streamFilter(dict);
    if (filter === "unsupported") return;
    let data;
    if (filter === "flate") data = inflateMaybe(obj.raw, budget);
    else {
      if (obj.raw.length > MAX_STREAM_BYTES) throw new Error("That PDF file contains a stream that is too large to extract.");
      pdfBytes(budget, obj.raw.length);
      data = obj.raw;
    }
    if (!data) return;
    obj.data = data;
    obj.text = data.toString("latin1");
    pdfWork(budget, data.length);
  };

  const topLevel = Array.from(objects.values());
  for (const obj of topLevel) {
    if (!obj.isStream) continue;
    decodeStream(obj);
    if (!obj.data || pdfName(resolve(obj.value.get("Type"))) !== "ObjStm") continue;

    const first = resolve(obj.value.get("First"));
    const count = resolve(obj.value.get("N"));
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) ||
        first <= 0 || first > obj.data.length || count < 0) continue;
    const header = obj.data.subarray(0, first).toString("latin1").trim().split(/\s+/);
    const list = [];
    for (let k = 0; k + 1 < header.length && k / 2 < count; k += 2) {
      if (!/^\d+$/.test(header[k]) || !/^\d+$/.test(header[k + 1])) continue;
      const num = Number(header[k]);
      const off = Number(header[k + 1]);
      if (!Number.isSafeInteger(num) || !Number.isSafeInteger(off) || off < 0 || first + off >= obj.data.length) continue;
      list.push({ num, off });
    }
    list.sort((a, b) => a.off - b.off);
    for (let k = 0; k < list.length; k++) {
      const begin = first + list[k].off;
      const end = k + 1 < list.length ? first + list[k + 1].off : obj.data.length;
      const body = obj.data.toString("latin1", begin, end);
      pdfWork(budget, body.length + 1);
      const value = createPdfReader(body, budget).read();
      const id = list[k].num;
      const existing = objects.get(id);
      if (existing && existing !== obj && existing.order > obj.order) continue;
      objects.set(id, { id, value, raw: null, data: null, text: null, order: obj.order });
    }
    obj.text = null;
    obj.data = null;
  }

  return finishPdf(s, objects, budget, resolve, objectFor, dictOf);
}

function finishPdf(s, objects, budget, resolve, objectFor, dictOf) {
  const cmapCache = new Map();
  const fontCache = new Map();
  const resourceCache = new Map();
  const globalMap = new Map();
  globalMap.widths = new Set();

  for (const obj of objects.values()) {
    if (obj.text === null || obj.text === undefined) continue;
    if (obj.text.includes("beginbfchar") || obj.text.includes("beginbfrange")) {
      const map = parseToUnicode(obj.text, budget);
      cmapCache.set(obj, map);
      for (const [key, value] of map) {
        if (!globalMap.has(key)) globalMap.set(key, value);
      }
      for (const width of map.widths) globalMap.widths.add(width);
    }
  }

  const fontMap = (fontValue) => {
    const font = dictOf(fontValue);
    if (!font) return globalMap;
    if (fontCache.has(font)) return fontCache.get(font);
    let result = null;
    const toUnicode = objectFor(font.get("ToUnicode"));
    if (toUnicode && cmapCache.has(toUnicode)) result = cmapCache.get(toUnicode);
    if (!result && !font.has("ToUnicode")) {
      const subtype = pdfName(resolve(font.get("Subtype")));
      if (subtype === "Type0" && globalMap.size) result = globalMap;
    }
    fontCache.set(font, result);
    return result;
  };

  const getFonts = (resourcesValue) => {
    const resources = dictOf(resourcesValue);
    if (!resources) return null;
    if (resourceCache.has(resources)) return resourceCache.get(resources);
    const fonts = new Map();
    const fontDict = dictOf(resources.get("Font"));
    if (fontDict) {
      for (const [name, value] of fontDict) {
        pdfWork(budget);
        fonts.set(name, fontMap(value));
      }
    }
    resourceCache.set(resources, fonts);
    return fonts;
  };

  let root;
  let trailer = 0;
  while ((trailer = s.indexOf("trailer", trailer)) >= 0) {
    trailer += 7;
    const dict = createPdfReader(s, budget, trailer).read();
    if (dict instanceof Map && dict.has("Root")) root = dict.get("Root");
  }
  if (root === undefined) {
    for (const obj of objects.values()) {
      if (obj.value instanceof Map && pdfName(obj.value.get("Type")) === "XRef" && obj.value.has("Root")) {
        root = obj.value.get("Root");
      }
    }
  }
  let catalog = dictOf(root);
  if (!catalog || !catalog.has("Pages")) {
    catalog = null;
    for (const obj of objects.values()) {
      if (obj.value instanceof Map && pdfName(obj.value.get("Type")) === "Catalog" && obj.value.has("Pages")) {
        catalog = obj.value;
      }
    }
  }

  const pages = [];
  if (catalog) {
    const stack = [{ node: catalog.get("Pages"), resources: undefined }];
    const seen = new Set();
    while (stack.length) {
      pdfWork(budget);
      const item = stack.pop();
      const obj = objectFor(item.node);
      const node = obj ? obj.value : item.node;
      if (!(node instanceof Map)) continue;
      if (seen.has(node)) continue;
      seen.add(node);
      const resources = node.has("Resources") ? node.get("Resources") : item.resources;
      const kids = resolve(node.get("Kids"));
      if (Array.isArray(kids)) {
        for (let k = kids.length - 1; k >= 0; k--) stack.push({ node: kids[k], resources });
      } else if (pdfName(node.get("Type")) === "Page" || node.has("Contents")) {
        pages.push({ node, resources });
      }
    }
  }

  const activeForms = new Set();
  let drawForms = true;

  const render = (obj, resources, state) => {
    if (!obj || typeof obj.text !== "string" || cmapCache.has(obj)) return "";
    const fonts = getFonts(resources);
    const context = {
      budget,
      fonts,
      state: state || { cmap: globalMap, lastY: null, graphics: [] },
      draw: !drawForms ? null : (name) => {
        const res = dictOf(resources);
        const xobjects = res ? dictOf(res.get("XObject")) : null;
        if (!xobjects || !xobjects.has(name)) return "";
        const form = objectFor(xobjects.get(name));
        if (!form || typeof form.text !== "string" || activeForms.has(form) || activeForms.size >= 16) return "";
        if (pdfName(resolve(form.value.get("Subtype"))) !== "Form") return "";
        activeForms.add(form);
        try {
          const formResources = form.value.has("Resources") ? form.value.get("Resources") : resources;
          return render(form, formResources, null);
        } finally {
          activeForms.delete(form);
        }
      }
    };
    return extractPdfContent(obj.text, globalMap, context);
  };

  const contentObjects = (value) => {
    const result = [];
    if (isPdfRef(value)) {
      const obj = objectFor(value);
      if (!obj) return result;
      if (obj.isStream) {
        result.push(obj);
        return result;
      }
      value = obj.value;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        pdfWork(budget);
        const obj = objectFor(item);
        if (obj && obj.isStream) result.push(obj);
      }
    }
    return result;
  };

  const parts = [];
  let total = 0;
  const addPart = (text) => {
    if (!text) return;
    total += text.length + (parts.length ? 2 : 0);
    if (total > MAX_TEXT_CHARS) throw new Error("That file is too large (2 MB text limit).");
    parts.push(text);
  };

  for (const page of pages) {
    const state = { cmap: globalMap, lastY: null, graphics: [] };
    const pageParts = [];
    for (const obj of contentObjects(page.node.get("Contents"))) {
      const text = render(obj, page.resources, state);
      if (text) pageParts.push(text);
    }
    addPart(pageParts.join("\n\n"));
  }

  if (!parts.length) {
    budget.text = 0;
    drawForms = false;
    for (const obj of objects.values()) {
      if (typeof obj.text !== "string" || cmapCache.has(obj)) continue;
      if (/BT\b|Tj\b|TJ\b/.test(obj.text)) {
        const resources = obj.value instanceof Map && obj.value.has("Resources") ? obj.value.get("Resources") : undefined;
        addPart(render(obj, resources, null));
      }
    }
  }

  const text = cleanText(parts.join("\n\n"));
  if (!text) throw new Error("Could not extract text from that PDF file (it may be a scanned image).");
  return text;
}

/* -------------------------------------------------------------------- entry */

function extractDocumentText(buf, filename) {
  if (!Buffer.isBuffer(buf)) throw new Error("Could not read that file.");
  if (buf.length > MAX_TEXT_CHARS) throw new Error("That file is too large (2 MB text limit).");
  const name = String(filename || "");
  const ext = (name.match(/\.([^.]+)$/) || ["", ""])[1].toLowerCase();
  if (!hasUtf16Bom(buf) && !looksLikeText(buf) && !["docx", "dotx", "docm", "odt", "ott", "rtf", "doc", "pdf"].includes(ext)) {
    throw new Error("That file is not a text document.");
  }

  let text = "";
  let isPlain = false;
  if (ext === "rtf" || buf.subarray(0, 5).toString("latin1") === "{\\rtf") {
    text = extractRtf(buf);
  } else if (ext === "pdf" || buf.subarray(0, 5).toString("latin1") === "%PDF-") {
    text = extractPdf(buf);
  } else if (ext === "docx" || ext === "dotx" || ext === "docm" ||
             (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && /\bword\/document\.xml\b/.test(buf.toString("latin1", 0, Math.min(buf.length, 4096))))) {
    text = extractDocx(buf, readZipEntries(buf, isDocxPart));
  } else if (ext === "odt" || ext === "ott") {
    text = extractOdt(buf, readZipEntries(buf, (entry) => entry === "content.xml"));
  } else if (ext === "doc") {
    text = extractLegacyDoc(buf);
  } else {
    isPlain = true;
  }

  const result = text === undefined || isPlain ? decodePlainText(buf) : cleanText(text);
  if (result.length > MAX_TEXT_CHARS) throw new Error("That file is too large (2 MB text limit).");
  return { text: result, format: ext || "text" };
}

module.exports = {
  extractDocumentText,
  readZipEntries,
  readCfbStreams,
  ooxmlToText,
  odfToText,
  extractRtf,
  extractLegacyDoc,
  extractPdf,
  decodePlainText,
  looksLikeText,
  cleanText,
  MAX_TEXT_CHARS
};
