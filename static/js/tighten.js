/*
 * MarkPad — local "rough ideas -> clean Markdown" converter.
 *
 * No network, no AI, no dependencies. Deterministic rules that turn ramble
 * into compact Markdown so an AI (or a person) reads it with fewer tokens.
 * Everything stays on this device.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MarkTighten = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var LEAD_FILLER = /^(?:basically|actually|honestly|you know|i mean|also|to be honest|the thing is|if you ask me|i was thinking|i want to|i'd like to|we should probably)\s*[,\-:]?\s+/i;
  var TIGHTEN_FILLER = /\b(?:basically|actually|honestly|you know|i mean|at the end of the day|to be honest)\b/gi;
  var INLINE_FILLER = /\b(?:basically|actually|literally|honestly|you know|i mean|i think|i guess|i feel like|kind of|kinda|sort of|at the end of the day|to be honest|if you ask me|as far as i know|the thing is|really|very|just|simply|pretty much|sorta)\b/gi;
  var COMPRESS = [
    [/\bin order to\b/gi, "to"],
    [/\bdue to the fact that\b/gi, "because"],
    [/\bfor the purpose of\b/gi, "for"],
    [/\bat this point in time\b/gi, "now"],
    [/\ba lot of\b|\ba bunch of\b|\ba large number of\b/gi, "many"],
    [/\beach and every\b/gi, "every"],
    [/\bneed to be able to\b/gi, "can"],
    [/\bwith the ability to\b/gi, "can"],
    [/\bthe fact that\b/gi, "that"],
    [/\b(?:and on like that|and stuff like that|and so on)\b/gi, ""],
    [/\betc(?:\s+etc)+\b/gi, "etc"],
    [/\byou will also need to\b|\byou will need to\b|\byou need to\b/gi, "need to"]
  ];
  var BULLET = /^\s*(?:[-*+•]|\d+[.)])\s+/;
  var HEADING = /^\s*#{1,6}\s+/;
  var ACTION = /^(?:todo|fix|add|make|build|create|remove|change|update|check|test|need to|should|must|let'?s|design|write|include|use|move|set|keep|look|convert|show|save|open|export|import|give|put|take|turn|cut|trim|strip|split)\b/i;

  function normalize(text) {
    return String(text == null ? "" : text)
      .replace(/\u0000/g, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "  ")
      .trim();
  }

  function collapseSpaces(s) {
    return s.replace(/[ \u00a0]+/g, " ").trim();
  }

  function isBullet(line) {
    return BULLET.test(line);
  }

  function stripBullet(line) {
    return line.replace(BULLET, "").trim();
  }

  function isHeading(line) {
    return HEADING.test(line);
  }

  function wordCount(text) {
    var t = normalize(text);
    return t ? t.split(/\s+/).length : 0;
  }

  function charCount(text) {
    return String(text == null ? "" : text).replace(/\r\n?/g, "\n").length;
  }

  // Rough local heuristic (~4 chars per token). Not a real tokenizer, no network.
  function tokenEstimate(text) {
    var c = charCount(text);
    return c === 0 ? 0 : Math.ceil(c / 4);
  }

  function looksLikeHeading(line) {
    if (line.indexOf("\u0000") !== -1) return false;
    if (isHeading(line)) return true;
    if (line.length > 60 || !/:$/.test(line)) return false;
    return line.split(/\s+/).length <= 8;
  }

  function looksLikeTitle(line) {
    if (line.indexOf("\u0000") !== -1 || isHeading(line) || isBullet(line)) return false;
    if (line.length > 55 || /[.!?,;:]$/.test(line)) return false;
    if (line.split(/\s+/).length > 7) return false;
    return /^[A-Za-z0-9 /&()+'\-]+$/.test(line);
  }

  function cleanLine(line, mode) {
    var s = collapseSpaces(line);
    if (!s) return "";
    if (isHeading(s) || /^```/.test(s)) return s;
    var bullet = isBullet(s);
    var body = bullet ? stripBullet(s) : s;
    var original = body;

    for (var i = 0; i < 4; i++) {
      var next = body.replace(LEAD_FILLER, "").trim();
      if (next === body) break;
      body = next;
    }
    body = body.replace(mode === "outline" ? INLINE_FILLER : TIGHTEN_FILLER, " ")
      .replace(/\s{2,}/g, " ").trim();
    if (mode === "outline") {
      body = body.replace(/\b(?:the|a|an)\s+/gi, "").replace(/\s{2,}/g, " ").trim();
    }
    for (var c = 0; c < COMPRESS.length; c++) {
      body = body.replace(COMPRESS[c][0], COMPRESS[c][1]).replace(/\s{2,}/g, " ").trim();
    }
    if (mode === "outline") {
      body = body.replace(/\s+(?:so|and|but|that|which|where|while|because|to|of)$/i, "").trim();
    }
    body = body.replace(/([,;:!?])\s*\1+/g, "$1").replace(/\s+([,;:!?])/g, "$1").replace(/\s+\.(?=\s|$)/g, ".");
    if (body && /^[a-z]/.test(body)) {
      body = body.charAt(0).toUpperCase() + body.slice(1);
    }
    body = body.replace(/[\s,;:-]+$/g, "").trim();
    if (!body) body = original;
    if (bullet) return "- " + body;
    return body;
  }

  function dedupe(lines) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var key = line.toLowerCase().replace(/\s+/g, " ").trim();
      if (!key || key.indexOf("\u0000f") !== -1) { out.push(line); continue; }
      if (key.length > 25 && seen[key]) continue;
      if (key.length > 25) seen[key] = true;
      out.push(line);
    }
    return out;
  }

  var ABBR = /(?:^|\s)(?:e\.g|i\.e|eg|ie|vs|mr|mrs|ms|dr|no)\.$/i;

  function splitSentences(line) {
    var parts = [];
    var current = "";
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      current += ch;
      if (/[.!?]/.test(ch) && i + 1 < line.length && /\s/.test(line.charAt(i + 1))) {
        var j = i + 1;
        while (j < line.length && /\s/.test(line.charAt(j))) j++;
        if (j < line.length && /[A-Za-z0-9]/.test(line.charAt(j)) && !ABBR.test(current.slice(-12).trim())) {
          parts.push(current.trim());
          current = "";
        }
      }
    }
    if (current.trim()) parts.push(current.trim());
    return parts.length ? parts : [line];
  }

  function splitAt(text, isBreak) {
    var parts = [];
    var current = "";
    for (var i = 0; i < text.length; i++) {
      if (isBreak(text, i)) {
        if (current.trim()) parts.push(current.trim());
        current = "";
        var ch = text.charAt(i);
        if (!/\s/.test(ch) && /\s/.test(text.charAt(i + 1) || "")) i++;
      } else {
        current += text.charAt(i);
      }
    }
    if (current.trim()) parts.push(current.trim());
    return parts.length ? parts : [text.trim()];
  }

  function splitClauses(line, limit) {
    var words = "and|but|so|while|where|which|because|that";
    var mid = new RegExp("\\s+(?:" + words + ")\\s+", "i");
    var sentences = splitSentences(line);
    var out = [];
    function push(part) {
      part = String(part || "").trim();
      if (!part) return;
      if (out.length && part.length < 18 && out[out.length - 1].length + part.length < limit + 40) {
        out[out.length - 1] += " " + part;
      } else {
        out.push(part);
      }
    }
    for (var i = 0; i < sentences.length; i++) {
      var s = sentences[i];
      if (s.length <= limit) { push(s); continue; }
      var chunks = /[;,]/.test(s)
        ? splitAt(s, function (t, idx) {
            return (t.charAt(idx) === ";" || t.charAt(idx) === ",") &&
              idx + 1 < t.length && /\s/.test(t.charAt(idx + 1));
          })
        : [s];
      for (var j = 0; j < chunks.length; j++) {
        var c = chunks[j];
        if (c.length <= limit || !mid.test(c)) { push(c); continue; }
        var sub = splitAt(c, function (t, idx) {
          if (!/\s/.test(t.charAt(idx))) return false;
          var m = /^(and|but|so)\s+/i.exec(t.slice(idx + 1, idx + 8));
          if (!m) return false;
          if (/^(?:and|but)$/i.test(m[1]) && (idx < 20 || t.length - idx < 40)) return false;
          return true;
        });
        for (var k = 0; k < sub.length; k++) push(sub[k]);
      }
    }
    return out;
  }

  function toPoints(lines, mode) {
    var limit = mode === "outline" ? 75 : 95;
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line) {
        if (mode === "tighten" && out.length && out[out.length - 1] !== "") out.push("");
        continue;
      }
      if (line.indexOf("\u0000F") !== -1 || isHeading(line) || /^```/.test(line)) { out.push(line); continue; }
      if (isBullet(line)) { out.push(cleanLine(line, mode)); continue; }
      if (looksLikeHeading(line) && !/[.!?]$/.test(line)) {
        out.push("## " + cleanLine(line.replace(/:$/, ""), mode).replace(/^#+\s*/, ""));
        continue;
      }

      var parts = splitClauses(line, limit);
      for (var j = 0; j < parts.length; j++) {
        var cleaned = cleanLine(parts[j], mode);
        if (!cleaned) continue;
        if (mode === "outline") {
          out.push("- " + cleaned.replace(/^[-*+]\s+/, ""));
        } else if (ACTION.test(cleaned) || cleaned.length < 120) {
          out.push("- " + cleaned.replace(/^[-*+]\s+/, ""));
        } else {
          out.push(cleaned);
        }
      }
    }
    return out;
  }

  function extractFences(raw) {
    var lines = raw.split("\n");
    var fences = [];
    var out = [];
    var inFence = false;
    var fenceLength = 0;
    var buf = [];
    var tag = "";
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      var opening = !inFence ? /^\s*(`{3,})/.exec(l) : null;
      if (opening) {
        inFence = true;
        fenceLength = opening[1].length;
        tag = "\u0000F" + fences.length + "\u0000";
        fences.push("");
        buf = [l];
        out.push(tag);
        continue;
      }
      if (inFence) {
        buf.push(l);
        var closing = /^\s*(`{3,})\s*$/.exec(l);
        if (closing && closing[1].length >= fenceLength) {
          fences[fences.length - 1] = buf.join("\n");
          inFence = false;
          buf = [];
        }
        continue;
      }
      l = l.replace(/\t/g, "  ").replace(/`[^`\n]+`/g, function (match) {
        var marker = "\u0000I" + fences.length + "\u0000";
        fences.push(match);
        return marker;
      });
      out.push(l);
    }
    if (inFence) fences[fences.length - 1] = buf.join("\n");
    return { text: out.join("\n"), fences: fences };
  }

  function restoreFences(text, fences) {
    return text.replace(/\u0000[FI](\d+)\u0000/g, function (_, n) {
      var value = fences[Number(n)];
      return value === undefined ? "" : value;
    });
  }

  function prepare(text) {
    return String(text == null ? "" : text).replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim();
  }

  function finish(raw, lines, mode, fences) {
    var out = dedupe(lines).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    out = restoreFences(out, fences || []);
    if (out) out += "\n";
    return { output: out, mode: mode, stats: statsFor(raw, out) };
  }

  function tighten(text) {
    var raw = normalize(text);
    if (!raw) return { output: "", mode: "tighten", stats: statsFor("", "") };
    var extracted = extractFences(prepare(text));
    var paras = extracted.text.split(/\n{2,}/);
    var lines = [];
    for (var i = 0; i < paras.length; i++) {
      var pLines = paras[i].split("\n").map(function (l) { return l.trim(); }).filter(Boolean);
      if (!pLines.length) continue;
      if (pLines.length === 1 && isHeading(pLines[0])) {
        lines.push(pLines[0]);
        continue;
      }
      if (pLines.length === 1 && (looksLikeHeading(pLines[0]) || looksLikeTitle(pLines[0])) && !isBullet(pLines[0])) {
        lines.push("## " + cleanLine(pLines[0], "tighten").replace(/^#+\s*/, "").replace(/:$/, ""));
        continue;
      }
      for (var j = 0; j < pLines.length; j++) {
        var l = pLines[j];
        if (/^```/.test(l) || l.indexOf("\u0000F") !== -1) { lines.push(l); continue; }
        lines.push(cleanLine(l, "tighten"));
      }
      lines.push("");
    }
    return finish(raw, toPoints(lines, "tighten"), "tighten", extracted.fences);
  }

  function outline(text) {
    var raw = normalize(text);
    if (!raw) return { output: "", mode: "outline", stats: statsFor("", "") };
    var extracted = extractFences(prepare(text));
    var paras = extracted.text.split(/\n{2,}/);
    var lines = [];
    var hasHeading = false;

    for (var i = 0; i < paras.length; i++) {
      var pLines = paras[i].split("\n").map(function (l) { return l.trim(); }).filter(Boolean);
      if (!pLines.length) continue;
      if (pLines.length === 1 && isHeading(pLines[0])) {
        lines.push(pLines[0]);
        hasHeading = true;
        continue;
      }
      if (pLines.length === 1 && (looksLikeHeading(pLines[0]) || looksLikeTitle(pLines[0])) && !isBullet(pLines[0])) {
        lines.push("## " + cleanLine(pLines[0], "outline").replace(/^#+\s*/, "").replace(/:$/, ""));
        hasHeading = true;
        continue;
      }
      if (!hasHeading && i === 0 && pLines.length === 1 && pLines[0].length < 55 &&
          !isBullet(pLines[0]) && pLines[0].indexOf("\u0000F") === -1) {
        lines.push("## " + cleanLine(pLines[0], "outline").replace(/^#+\s*/, "").replace(/:$/, ""));
        hasHeading = true;
        continue;
      }
      for (var j = 0; j < pLines.length; j++) {
        var l = pLines[j];
        if (/^```/.test(l) || l.indexOf("\u0000F") !== -1) { lines.push(l); continue; }
        if (isHeading(l)) { hasHeading = true; lines.push(cleanLine(l, "outline")); continue; }
        lines.push(cleanLine(l, "outline"));
      }
    }
    if (!hasHeading && lines.length) lines.unshift("## Notes");
    return finish(raw, toPoints(lines, "outline"), "outline", extracted.fences);
  }

  function statsFor(input, output) {
    var inChars = charCount(input);
    var outChars = charCount(output);
    var inTokens = tokenEstimate(input);
    var outTokens = tokenEstimate(output);
    var savedChars = Math.max(0, inChars - outChars);
    var savedTokens = Math.max(0, inTokens - outTokens);
    return {
      inputChars: inChars,
      outputChars: outChars,
      inputWords: wordCount(input),
      outputWords: wordCount(output),
      inputTokens: inTokens,
      outputTokens: outTokens,
      savedChars: savedChars,
      savedTokens: savedTokens,
      savedPercent: inTokens > 0 ? Math.round((savedTokens / inTokens) * 100) : 0
    };
  }

  return {
    normalize: normalize,
    tighten: tighten,
    outline: outline,
    statsFor: statsFor,
    tokenEstimate: tokenEstimate,
    wordCount: wordCount,
    charCount: charCount
  };
});
