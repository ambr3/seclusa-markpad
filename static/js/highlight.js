/*
 * MarkPad — dependency-free syntax colouring and safe Markdown preview.
 *
 * Every function returns escaped HTML built only from allow-listed span/element
 * tags. User text never reaches innerHTML unescaped, and preview links are
 * rendered as text (never clickable), so nothing can phone home.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MarkHighlight = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function span(cls, text) {
    return '<span class="t-' + cls + '">' + escapeHtml(text) + "</span>";
  }

  var LANGS = {
    javascript: [
      { cls: "comment", re: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
      { cls: "string", re: /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
      { cls: "keyword", re: /\b(?:const|let|var|function|return|if|else|for|while|do|class|extends|new|import|export|default|async|await|try|catch|finally|throw|typeof|instanceof|switch|case|break|continue|delete|in|of|this|super|yield|static|get|set|void|debugger)\b/g },
      { cls: "bool", re: /\b(?:true|false|null|undefined|NaN|Infinity)\b/g },
      { cls: "number", re: /\b(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g },
      { cls: "fn", re: /\b[A-Za-z_$][\w$]*(?=\s*\()/g },
      { cls: "type", re: /\b[A-Z][A-Za-z0-9_$]*\b/g },
      { cls: "op", re: /[=+\-*/%<>!&|^~?:]+/g }
    ],
    css: [
      { cls: "comment", re: /\/\*[\s\S]*?\*\//g },
      { cls: "string", re: /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
      { cls: "keyword", re: /@[A-Za-z-]+|\b(?:important|inherit|initial|unset|none|auto)\b/g },
      { cls: "prop", re: /[-A-Za-z]+(?=\s*:)/g },
      { cls: "color", re: /#[0-9a-fA-F]{3,8}\b/g },
      { cls: "number", re: /\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg|fr)?\b/g },
      { cls: "fn", re: /\b[A-Za-z-]+(?=\()/g }
    ],
    html: [
      { cls: "comment", re: /<!--[\s\S]*?-->/g },
      { cls: "keyword", re: /<!DOCTYPE[^>]*>/gi },
      { cls: "tag", re: /<\/?[A-Za-z][\w:-]*/g },
      { cls: "prop", re: /\b[A-Za-z_:][\w:.-]*(?=\s*=)/g },
      { cls: "string", re: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g },
      { cls: "color", re: /&[A-Za-z0-9#]+;/g }
    ],
    json: [
      { cls: "prop", re: /"(?:\\.|[^"\\\n])*"(?=\s*:)/g },
      { cls: "string", re: /"(?:\\.|[^"\\\n])*"/g },
      { cls: "bool", re: /\b(?:true|false|null)\b/g },
      { cls: "number", re: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g },
      { cls: "op", re: /[{}\[\]:,]/g }
    ],
    python: [
      { cls: "comment", re: /#[^\n]*/g },
      { cls: "string", re: /"""[\s\S]*?"""|'''[\s\S]*?'''|[rRuUbBfF]?"(?:\\.|[^"\\\n])*"|[rRuUbBfF]?'(?:\\.|[^'\\\n])*'/g },
      { cls: "keyword", re: /\b(?:def|class|return|if|elif|else|for|while|in|not|and|or|is|import|from|as|try|except|finally|raise|with|yield|pass|break|continue|global|nonlocal|lambda|assert|del|async|await)\b/g },
      { cls: "bool", re: /\b(?:True|False|None|self|cls)\b/g },
      { cls: "number", re: /\b(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g },
      { cls: "fn", re: /\b[A-Za-z_][\w]*(?=\s*\()/g },
      { cls: "type", re: /\b[A-Z][A-Za-z0-9_]*\b/g },
      { cls: "op", re: /[=+\-*/%<>!&|^~]+/g }
    ],
    bash: [
      { cls: "comment", re: /#[^\n]*/g },
      { cls: "string", re: /"(?:\\.|[^"\\\n])*"|'[^'\n]*'/g },
      { cls: "keyword", re: /\b(?:if|then|else|elif|fi|for|in|do|done|while|until|case|esac|function|return|export|local|source|echo|cd|ls|mkdir|rm|cp|mv|cat|grep|sed|awk|sudo|git|npm|python3?|node)\b/g },
      { cls: "type", re: /\$[A-Za-z_][\w]*|\$\{[^}]+\}|\$[0-9@*#?]/g },
      { cls: "prop", re: /(?:^|\s)--?[A-Za-z][\w-]*/g },
      { cls: "number", re: /\b\d+\b/g }
    ],
    markdown: [
      { cls: "fence", re: /^```[^\n]*$/gm },
      { cls: "heading", re: /^#{1,6}[ \t]+[^\n]*/gm },
      { cls: "string", re: /`[^`\n]+`/g },
      { cls: "keyword", re: /^[-*+]\s+|^\d+[.)]\s+|^\s*>\s?|^---+$/gm },
      { cls: "type", re: /\*\*[^*\n]+\*\*|__[^_\n]+__/g },
      { cls: "fn", re: /\[[^\]\n]+\]\([^)\n]*\)/g }
    ]
  };

  var ALIASES = {
    js: "javascript", mjs: "javascript", ts: "javascript", jsx: "javascript", tsx: "javascript",
    md: "markdown", markdown: "markdown",
    sh: "bash", shell: "bash", zsh: "bash",
    py: "python",
    stylesheet: "css",
    html5: "html", xml: "html"
  };

  function resolveLang(lang) {
    var key = String(lang || "plain").toLowerCase().trim();
    if (Object.prototype.hasOwnProperty.call(ALIASES, key)) key = ALIASES[key];
    return Object.prototype.hasOwnProperty.call(LANGS, key) ? key : null;
  }

  var patterns = Object.create(null);

  // Scan source once with a combined ordered alternation: earliest match wins,
  // and rule order breaks ties (comments before strings, etc.).
  function tokenize(source, lang) {
    var rules = LANGS[lang];
    if (!rules) return escapeHtml(source);
    if (!patterns[lang]) {
      var parts = [];
      for (var i = 0; i < rules.length; i++) parts.push("(" + rules[i].re.source + ")");
      patterns[lang] = new RegExp(parts.join("|"), lang === "html" ? "gim" : "gm");
    }
    var master = patterns[lang];
    master.lastIndex = 0;
    var out = "";
    var last = 0;
    var m;
    while ((m = master.exec(source)) !== null) {
      if (m.index > last) out += escapeHtml(source.slice(last, m.index));
      var matched = "";
      var cls = "";
      for (var r = 0; r < rules.length; r++) {
        if (m[r + 1] !== undefined) { matched = m[r + 1]; cls = rules[r].cls; break; }
      }
      if (cls) out += span(cls, matched);
      else out += escapeHtml(matched);
      last = master.lastIndex;
      if (matched.length === 0) master.lastIndex++;
    }
    if (last < source.length) out += escapeHtml(source.slice(last));
    return out;
  }

  function code(source, lang) {
    var clean = String(source == null ? "" : source).replace(/\u0000/g, "");
    var resolved = resolveLang(lang);
    return resolved ? tokenize(clean, resolved) : escapeHtml(clean);
  }

  // ----------------------------------------------------------- Markdown preview

  function safeLinkTarget(url) {
    var u = String(url || "").trim();
    if (/^(https?:|mailto:)/i.test(u)) return u;
    if (!u || /^(?:\/\/|\\\\)/.test(u)) return "";
    var decoded = u.replace(/&amp;/g, "&");
    if (/^[a-z][a-z0-9+.-]*:/i.test(decoded)) return "";
    if (/[\u0000-\u0020]/.test(decoded)) return "";
    return u;
  }

  function inline(text) {
    // text is already HTML-escaped
    var codes = [];
    function keep(html) {
      codes.push(html);
      return "\u0000C" + (codes.length - 1) + "\u0000";
    }
    var s = text.replace(/`([^`\n]+)`/g, function (_, c) {
      return keep('<span class="t-string">' + c + "</span>");
    });
    // links rendered as text, never clickable
    var out = "";
    var pos = 0;
    var search = 0;
    while (search < s.length) {
      var open = s.indexOf("[", search);
      if (open < 0) break;
      var close = open + 1;
      while (close < s.length && s[close] !== "]" && s[close] !== "\n") close++;
      if (close >= s.length) break;
      if (s[close] === "\n") { search = close + 1; continue; }
      if (close > open + 1 && s[close + 1] === "(") {
        var end = close + 2;
        while (end < s.length && s[end] !== ")" && s[end] !== "\n") end++;
        if (end < s.length && s[end] === ")") {
          var label = s.slice(open + 1, close);
          var safe = safeLinkTarget(s.slice(close + 2, end));
          out += s.slice(pos, open);
          out += keep('<span class="md-link">' + formatInline(label) + ' <span class="md-url">(' +
            (safe || "link removed") + ")</span></span>");
          pos = end + 1;
          search = pos;
          continue;
        }
        if (end >= s.length) break;
        search = end + 1;
        continue;
      }
      search = close + 1;
    }
    s = out + s.slice(pos);
    s = formatInline(s);
    return s.replace(/\u0000C(\d+)\u0000/g, function (_, n) {
      return (codes[Number(n)] || "").replace(/\u0000C(\d+)\u0000/g, function (__, m) {
        return codes[Number(m)] || "";
      });
    });
  }

  function formatInline(text) {
    return text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])/gu, "$1<strong>$2</strong>")
      .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/(^|[^\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/gu, "$1<em>$2</em>");
  }

  function renderMarkdown(source) {
    var lines = String(source == null ? "" : source)
      .replace(/\u0000/g, "")
      .replace(/\r\n?/g, "\n")
      .split("\n");
    var out = [];
    var para = [];
    var list = null;
    var quote = [];
    var inFence = false;
    var fenceLength = 0;
    var fenceLang = "";
    var fenceBody = [];

    function flushPara() {
      if (para.length) { out.push("<p>" + inline(para.join("<br>")) + "</p>"); para = []; }
    }
    function flushList() {
      if (list) { out.push("</" + list + ">"); list = null; }
    }
    function flushQuote() {
      if (quote.length) { out.push("<blockquote>" + inline(quote.join("<br>")) + "</blockquote>"); quote = []; }
    }
    function flushAll() { flushPara(); flushList(); flushQuote(); }

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var line = raw.trim();

      var fence = /^(`{3,})(.*)$/.exec(line);
      if (fence) {
        if (!inFence) {
          flushAll();
          inFence = true;
          fenceLength = fence[1].length;
          fenceLang = fence[2].trim();
          fenceBody = [];
          continue;
        }
        if (fence[1].length >= fenceLength && !fence[2].trim()) {
          out.push('<pre class="md-code"><code>' + code(fenceBody.join("\n"), fenceLang) + "</code></pre>");
          inFence = false;
          fenceLang = "";
          fenceBody = [];
          continue;
        }
      }
      if (inFence) { fenceBody.push(raw); continue; }

      if (!line) {
        if (list) {
          var next = i + 1;
          while (next < lines.length && !lines[next].trim()) next++;
          var nextLine = next < lines.length ? lines[next].trim() : "";
          if ((list === "ol" && /^\d+[.)]\s+(.+)$/.test(nextLine)) ||
              (list === "ul" && /^[-*+]\s+(.+)$/.test(nextLine))) continue;
        }
        flushAll();
        continue;
      }

      var h = /^(#{1,6})\s+(.+)$/.exec(line);
      if (h) {
        flushAll();
        var level = Math.min(h[1].length + 1, 6); // H1 in doc -> H2 in preview
        out.push("<h" + level + ">" + inline(escapeHtml(h[2])) + "</h" + level + ">");
        continue;
      }

      if (/^(?:---+|\*\*\*+|___+)$/.test(line)) { flushAll(); out.push("<hr>"); continue; }

      var q = /^>\s?(.*)$/.exec(line);
      if (q) {
        flushPara(); flushList();
        quote.push(escapeHtml(q[1]));
        continue;
      }
      flushQuote();

      var ul = /^[-*+]\s+(.+)$/.exec(line);
      var ol = /^\d+[.)]\s+(.+)$/.exec(line);
      if (ul || ol) {
        flushPara();
        var want = ul ? "ul" : "ol";
        if (list !== want) {
          flushList();
          var startNumber = ol ? parseInt(line, 10) : 1;
          out.push(want === "ol" && Number.isSafeInteger(startNumber) && startNumber !== 1
            ? '<ol start="' + startNumber + '">' : "<" + want + ">");
          list = want;
        }
        out.push("<li>" + inline(escapeHtml((ul || ol)[1])) + "</li>");
        continue;
      }
      flushList();
      para.push(escapeHtml(line));
    }
    if (inFence) {
      out.push('<pre class="md-code"><code>' + code(fenceBody.join("\n"), fenceLang) + "</code></pre>");
    }
    flushAll();
    return out.join("\n");
  }

  return {
    escape: escapeHtml,
    code: code,
    renderMarkdown: renderMarkdown,
    langs: Object.keys(LANGS),
    resolveLang: resolveLang
  };
});
