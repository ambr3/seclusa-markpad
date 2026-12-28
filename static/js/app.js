/*
 * MarkPad — UI wiring.
 *
 * Everything stays local: no network calls, no analytics, no third-party code.
 * Generated HTML for syntax colouring and preview comes only from MarkHighlight,
 * which escapes all user text before inserting allow-listed tags.
 */
(function () {
  "use strict";

  var Store = window.Store;
  var Tighten = window.MarkTighten;
  var Highlight = window.MarkHighlight;

  var MAX_IMPORT_CHARS = 2000000;
  var MAX_PROJECT_BYTES = 12000000 + 65536;
  var MAX_DOCS = Store.MAX_DOCS || 50;
  var MAX_TITLE_CHARS = 160;
  var LIVE_RENDER_LIMIT = 150000;

  var tabsState = Store.getTabs();
  var openDocs = tabsState.items;
  var doc = null;
  var activeId = tabsState.activeId;
  var settings = Store.getSettings();
  var convertMode = "tighten";
  var lastResult = null;
  var undoText = null;
  var saveTimer = null;
  var toastTimer = null;
  var renderQueued = false;
  var storageWarned = false;
  var undoMode = null;
  var undoApplied = null;
  var dirty = false;
  var docsFailed = false;
  var settingsFailed = false;
  var openSequence = 0;
  var gutterKey = "";
  var measureKey = "";

  function $(id) { return document.getElementById(id); }

  function own(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  }

  function normalizeText(text) {
    return text.replace(/\u0000/g, "").replace(/\r\n?/g, "\n");
  }

  function makeId() {
    return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function newDoc() {
    return {
      id: makeId(),
      key: "",
      title: "Untitled",
      text: "",
      mode: "markdown",
      language: "javascript"
    };
  }

  function resetConversion() {
    lastResult = null;
    ["ideasStats", "ideasOutput"].forEach(function (id) {
      var node = $(id);
      if (node) node.textContent = "";
    });
    ["btnApply", "btnCopyMd", "btnDownloadMd"].forEach(function (id) {
      var node = $(id);
      if (node) node.disabled = true;
    });
  }

  function setActive(item) {
    doc = item;
    activeId = item.id;
    undoText = null;
    undoMode = null;
    undoApplied = null;
    var undo = $("btnUndo");
    if (undo) undo.disabled = true;
    resetConversion();
  }

  function isBlankDoc(d) {
    return !!d && !d.key && d.text === "" && (d.title === "Untitled" || d.title === "") &&
      d.mode === "markdown";
  }

  function canAddDoc() {
    if (openDocs.length < MAX_DOCS) return true;
    toast("You can keep up to " + MAX_DOCS + " files open. Close one first.");
    return false;
  }

  setActive(openDocs.filter(function (d) { return d.id === activeId; })[0] || openDocs[0]);

  function toast(message) {
    var node = $("toast");
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { node.hidden = true; }, 2800);
  }

  function saveState(pending, failed) {
    $("saveDot").classList.toggle("pending", !!pending && !failed);
    $("saveDot").classList.toggle("failed", !!failed);
    $("saveState").textContent = failed ? "Not saved locally" : pending ? "Saving…" : "Saved locally";
    if (failed && !storageWarned) {
      storageWarned = true;
      toast("Could not save locally — export a copy.");
    } else if (!failed && !pending) {
      storageWarned = false;
    }
  }

  function flushSave() {
    window.clearTimeout(saveTimer);
    saveTimer = null;
    var ok = Store.setTabs({ items: openDocs, activeId: activeId });
    docsFailed = !ok;
    dirty = !ok;
    if (settingsFailed) {
      var a = Store.setSettings(settings);
      var b = Store.setTheme(settings.theme);
      settingsFailed = !(a && b);
    }
    saveState(false, docsFailed || settingsFailed);
    return ok;
  }

  function reportSettings(ok) {
    settingsFailed = !ok;
    if (!ok) saveState(false, true);
    else if (!docsFailed && !dirty) saveState(false, false);
  }

  function persist() {
    dirty = true;
    saveState(true, docsFailed || settingsFailed);
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushSave, 250);
  }

  function safeFilename(name, ext) {
    var base = String(name || "Untitled")
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/\s+/g, " ")
      .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
      .trim()
      .slice(0, 80) || "Untitled";
    return base + ext;
  }

  function download(filename, text, mime) {
    var url = null;
    try {
      var blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
      url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      return true;
    } catch (err) {
      if (url) URL.revokeObjectURL(url);
      toast("Could not download the file.");
      return false;
    }
  }

  function copyText(text, okMessage) {
    if (!text) { toast("Nothing to copy."); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { toast(okMessage || "Copied."); },
        function () { toast("Clipboard blocked — use Save instead."); }
      );
    } else {
      toast("Clipboard unavailable — use Save instead.");
    }
  }

  // ---------------------------------------------------------------- rendering

  function highlightMode() {
    if (doc.mode === "code") return doc.language === "plain" ? "plain" : doc.language;
    if (doc.mode === "markdown") return "markdown";
    return "plain";
  }

  function render() {
    if (renderQueued) return;
    renderQueued = true;
    var run = function () { renderQueued = false; renderNow(); };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run);
    else window.setTimeout(run, 0);
  }

  function renderNow() {
    var text = $("editor").value;
    var lang = highlightMode();
    if (text.length > LIVE_RENDER_LIMIT) $("highlightCode").textContent = text;
    else $("highlightCode").innerHTML = Highlight.code(text, lang);

    var lineTexts = text.split("\n");
    var lines = lineTexts.length;
    var gutter = $("gutter");
    var shown = Math.min(lines, 20000);
    var nextGutterKey = shown + ":" + lines;
    if (nextGutterKey !== gutterKey) {
      var frag = document.createDocumentFragment();
      for (var i = 1; i <= shown; i++) {
        var d = document.createElement("div");
        d.textContent = String(i);
        frag.appendChild(d);
      }
      if (lines > shown) {
        var more = document.createElement("div");
        more.textContent = "+" + (lines - shown);
        frag.appendChild(more);
      }
      gutter.textContent = "";
      gutter.appendChild(frag);
      gutterKey = nextGutterKey;
      measureKey = "";
    }
    alignGutter(text, lineTexts, shown);
    syncScroll();

    var words = Tighten.wordCount(text);
    var chars = text.length;
    var tokens = Tighten.tokenEstimate(text);
    $("statLines").textContent = lines + (lines === 1 ? " line" : " lines");
    $("statWords").textContent = words + (words === 1 ? " word" : " words");
    $("statChars").textContent = chars + " chars";
    $("statTokens").textContent = "~" + tokens + " tokens";

    if (settings.pane === "preview" && doc.mode === "markdown") {
      var body = $("preview");
      if (text.length > LIVE_RENDER_LIMIT) {
        body.textContent = "Live preview is paused for very large documents.";
      } else if (!text.trim()) {
        body.innerHTML = '<p class="empty-note">Nothing to preview yet.</p>';
      } else {
        body.innerHTML = Highlight.renderMarkdown(text);
      }
    }
  }

  var measure = document.createElement("div");
  measure.className = "line-measure";
  measure.setAttribute("aria-hidden", "true");
  $("editorStack").appendChild(measure);

  function alignGutter(text, lineTexts, shown) {
    var gutter = $("gutter");
    var ta = $("editor");
    var width = ta.clientWidth;
    var key = [settings.wrap, settings.fontSize, width, shown, text].join("\u0001");
    if (key === measureKey) return;
    measureKey = key;
    var basePadding = 22;
    var scrollbar = Math.max(0, ta.offsetWidth - ta.clientWidth);
    $("highlight").style.paddingRight = (basePadding + scrollbar) + "px";
    if (!settings.wrap || text.length > LIVE_RENDER_LIMIT || !width) {
      for (var j = 0; j < shown; j++) {
        if (gutter.children[j].style.height) gutter.children[j].style.height = "";
      }
      measure.textContent = "";
      return;
    }
    measure.style.width = width + "px";
    var frag = document.createDocumentFragment();
    for (var i = 0; i < shown; i++) {
      var line = document.createElement("div");
      line.textContent = lineTexts[i];
      frag.appendChild(line);
    }
    measure.textContent = "";
    measure.appendChild(frag);
    var heights = [];
    for (var k = 0; k < shown; k++) heights.push(measure.children[k].getBoundingClientRect().height);
    for (var n = 0; n < shown; n++) {
      var value = heights[n] ? heights[n] + "px" : "";
      if (gutter.children[n].style.height !== value) gutter.children[n].style.height = value;
    }
    measure.textContent = "";
  }

  function syncScroll() {
    var ta = $("editor");
    $("highlight").scrollTop = ta.scrollTop;
    $("highlight").scrollLeft = ta.scrollLeft;
    $("gutter").scrollTop = ta.scrollTop;
  }

  function applyModeUI() {
    var labels = { markdown: "Markup", code: "Code", plain: "Plain" };
    var hints = {
      markdown: "Markdown with live preview · local only",
      code: "Syntax colouring · choose a language · local only",
      plain: "Plain text · no formatting · local only"
    };
    document.querySelectorAll("[data-mode]").forEach(function (btn) {
      btn.setAttribute("aria-selected", btn.getAttribute("data-mode") === doc.mode ? "true" : "false");
    });
    $("langWrap").classList.toggle("hidden", doc.mode !== "code");
    $("modeHint").textContent = hints[doc.mode];
    var langOpt = $("langSelect").selectedIndex >= 0
      ? $("langSelect").options[$("langSelect").selectedIndex].text
      : "Plain text";
    $("statusMode").textContent = labels[doc.mode] +
      (doc.mode === "code" ? " · " + langOpt : "");
    applyFileTypeUI();
    $("tabPreview").classList.toggle("hidden", doc.mode !== "markdown");
    setPane(settings.pane, true);
  }

  function visiblePane() {
    return settings.pane === "preview" && doc.mode !== "markdown" ? "none" : settings.pane;
  }

  function setPane(which, silent) {
    if (!silent) {
      var changed = settings.pane !== which;
      settings.pane = which;
      if (changed) reportSettings(Store.setSettings({ pane: which }));
    }
    if (which === "preview" && doc.mode !== "markdown") which = "none";
    $("workspace").classList.toggle("pane-closed", which === "none");
    $("previewBody").classList.toggle("hidden", which !== "preview");
    $("ideasBody").classList.toggle("hidden", which !== "ideas");
    $("btnPane").textContent = which === "none" ? "Show panel" : "Hide panel";
    $("tabPreview").setAttribute("aria-selected", which === "preview" ? "true" : "false");
    $("tabIdeas").setAttribute("aria-selected", which === "ideas" ? "true" : "false");
    if (which === "none") $("btnIdeas").classList.remove("btn-accent");
    else $("btnIdeas").classList.toggle("btn-accent", which === "ideas");
    if (!silent) render();
  }

  function applyPreferencesUI() {
    document.documentElement.setAttribute("data-theme", settings.theme);
    $("fontSize").value = String(settings.fontSize);
    document.documentElement.setAttribute("data-fs", String(settings.fontSize));
    $("editorStack").parentElement.classList.toggle("no-wrap", !settings.wrap);
    $("editor").classList.toggle("no-wrap", !settings.wrap);
    $("highlight").classList.toggle("no-wrap", !settings.wrap);
  }

  var displayedDoc = null;

  function applySettingsUI() {
    applyPreferencesUI();
    var allowedLangs = { javascript: 1, html: 1, css: 1, json: 1, python: 1, bash: 1, markdown: 1, plain: 1 };
    if (!own(allowedLangs, doc.language)) doc.language = "javascript";
    $("langSelect").value = doc.language;
    $("docTitle").value = doc.title;
    var editor = $("editor");
    if (displayedDoc !== doc) {
      var fresh = editor.cloneNode(false);
      fresh.value = doc.text;
      editor.replaceWith(fresh);
      bindEditor(fresh);
      displayedDoc = doc;
    } else if (editor.value !== doc.text) {
      editor.value = doc.text;
    }
    applyModeUI();
    setPane(settings.pane, true);
    // The visible text lives in the highlight layer; the textarea itself is
    // transparent. Always repaint both on any programmatic document change.
    render();
    renderFileList();
  }

  // ------------------------------------------------------------- Ideas -> MD

  function setConvertMode(mode) {
    convertMode = mode;
    $("btnTighten").setAttribute("aria-pressed", mode === "tighten" ? "true" : "false");
    $("btnOutline").setAttribute("aria-pressed", mode === "outline" ? "true" : "false");
    $("convertHint").textContent = mode === "tighten"
      ? "Tighten cleans filler and formats your notes while keeping your voice."
      : "Outline extracts compact headings and bullet points — shortest for AI context.";
  }

  function runConvert() {
    var text = $("editor").value;
    if (!text.trim()) {
      lastResult = null;
      $("ideasStats").textContent = "";
      $("ideasOutput").textContent = "Write or paste rough ideas in the editor first.";
      ["btnApply", "btnCopyMd", "btnDownloadMd"].forEach(function (id) { $(id).disabled = true; });
      return;
    }
    if (text.length > LIVE_RENDER_LIMIT) {
      resetConversion();
      $("ideasOutput").textContent = "Ideas → MD is paused for documents over 150,000 characters.";
      return;
    }
    var result;
    try {
      result = convertMode === "outline" ? Tighten.outline(text) : Tighten.tighten(text);
    } catch (err) {
      resetConversion();
      $("ideasOutput").textContent = "Could not convert this document.";
      return;
    }
    result.source = text;
    result.docId = doc.id;
    lastResult = result;
    updateResult(result);
  }

  function statCard(label, value, good) {
    var box = document.createElement("div");
    box.className = "stat-card";
    var k = document.createElement("span");
    k.className = "k";
    k.textContent = label;
    var v = document.createElement("span");
    v.className = "v" + (good ? " good" : "");
    v.textContent = value;
    box.appendChild(k);
    box.appendChild(v);
    return box;
  }

  function updateResult(result) {
    var s = result.stats;
    $("ideasOutput").textContent = result.output;
    var stats = $("ideasStats");
    stats.textContent = "";
    stats.appendChild(statCard("Before", "~" + s.inputTokens + " tokens"));
    stats.appendChild(statCard("After", "~" + s.outputTokens + " tokens"));
    if (s.outputTokens > s.inputTokens) {
      var extra = s.outputTokens - s.inputTokens;
      stats.appendChild(statCard("Increase", "~" + extra + " tokens", false));
    } else {
      stats.appendChild(statCard("Saved", "~" + s.savedTokens + " tokens (" + s.savedPercent + "%)", s.savedTokens > 0));
    }
    stats.appendChild(statCard("Characters", s.inputChars + " → " + s.outputChars));
    ["btnApply", "btnCopyMd", "btnDownloadMd"].forEach(function (id) { $(id).disabled = false; });
    updateApplyState();
  }

  function updateApplyState() {
    $("btnApply").disabled = !lastResult || lastResult.docId !== doc.id ||
      lastResult.source !== $("editor").value;
  }

  function replaceEditorText(text) {
    var ta = $("editor");
    ta.focus();
    ta.select();
    var done = false;
    try {
      done = text === "" ? document.execCommand("delete", false) : document.execCommand("insertText", false, text);
    } catch (err) {
      done = false;
    }
    if (!done || ta.value !== text) ta.value = text;
  }

  function applyResult() {
    if (!lastResult) return;
    if (lastResult.docId !== doc.id || lastResult.source !== $("editor").value) {
      toast("The document changed. Convert it again before applying.");
      updateApplyState();
      return;
    }
    if (lastResult.output.length > MAX_IMPORT_CHARS) {
      toast("That document is too large (2 MB text limit).");
      return;
    }
    var before = $("editor").value;
    var beforeMode = doc.mode;
    var result = lastResult;
    replaceEditorText(result.output);
    undoText = before;
    undoMode = beforeMode;
    undoApplied = result.output;
    $("btnUndo").disabled = false;
    if (doc.mode === "code") doc.mode = "markdown";
    doc.text = result.output;
    result.source = result.output;
    applyModeUI();
    updateApplyState();
    render();
    persist();
    toast("Applied Markdown to the editor — Undo is available.");
  }

  // ------------------------------------------------------------------- files

  var FILE_TYPES = {
    md: "MD", markdown: "MD", mdown: "MD", mkd: "MD",
    txt: "TXT", text: "TXT", log: "LOG", csv: "CSV", tsv: "TSV",
    json: "JSON", jsonl: "JSONL", xml: "XML", html: "HTML", htm: "HTML",
    css: "CSS", js: "JS", mjs: "JS", cjs: "JS", jsx: "JSX", ts: "TS",
    py: "PY", sh: "SH", bash: "SH", sql: "SQL",
    yaml: "YAML", yml: "YAML", toml: "TOML", ini: "INI",
    diff: "DIFF", patch: "DIFF", tex: "TEX", ics: "ICS", vcf: "VCF"
  };
  var EXTRACTED_TYPES = {
    docx: 1, dotx: 1, docm: 1, odt: 1, ott: 1, rtf: 1, doc: 1, pdf: 1
  };

  function fileTypeInfo(filename) {
    var name = String(filename || "");
    var ext = (name.match(/\.([^.]+)$/) || ["", ""])[1].toLowerCase();
    if (!ext) return { label: "TEXT", extracted: false };
    if (own(EXTRACTED_TYPES, ext)) return { label: ext.toUpperCase(), extracted: true };
    if (own(FILE_TYPES, ext)) return { label: own(FILE_TYPES, ext), extracted: false };
    var clean = ext.replace(/[^a-z0-9]/g, "").slice(0, 6).toUpperCase();
    return { label: clean || "TEXT", extracted: false };
  }

  function fileTypeFromKey(key) {
    var k = String(key || "");
    if (!k) return { label: "", extracted: false };
    var name = k.indexOf("name:") === 0 ? k.slice(5) : k.replace(/^.*[\\/]/, "");
    return fileTypeInfo(name);
  }

  function applyFileTypeUI() {
    var info = fileTypeFromKey(doc.key);
    var label = info.label || (doc.mode === "code" ? "CODE" : doc.mode === "plain" ? "TEXT" : "MD");
    var badge = $("fileTypeBadge");
    badge.textContent = label;
    badge.classList.toggle("extracted", !!info.extracted);
    badge.title = info.extracted
      ? label + " — text extracted locally; formatting, images and tables are not preserved"
      : info.label ? "File type: " + label : "New document · " + label;
  }

  var CODE_EXTS = {
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
    html: "html", htm: "html", css: "css", json: "json",
    py: "python", sh: "bash", bash: "bash", md: "markdown", markdown: "markdown"
  };

  function loadTextFile(filename, content, key) {
    if (typeof content !== "string") { toast("Could not read that file."); return false; }
    var name = String(filename || "Untitled");
    var isJson = /\.json$/i.test(name);
    if (content.length > (isJson ? MAX_PROJECT_BYTES : MAX_IMPORT_CHARS)) {
      toast("That file is too large (2 MB text limit).");
      return false;
    }
    var dot = name.lastIndexOf(".");
    var base = dot > 0 ? name.slice(0, dot) : name;
    var opened = {
      title: base.slice(0, MAX_TITLE_CHARS) || "Untitled",
      text: content,
      mode: "plain",
      language: "javascript"
    };
    if (isJson) {
      var isProject = false;
      try {
        var data = JSON.parse(content);
        if (data && typeof data === "object" && !Array.isArray(data) && typeof data.text === "string" &&
            data.app === "MarkPad" && (data.version === undefined || data.version === 1)) {
          isProject = true;
          opened.title = typeof data.title === "string" && data.title.trim()
            ? data.title.slice(0, MAX_TITLE_CHARS) : opened.title;
          opened.text = data.text;
          opened.mode = data.mode === "code" || data.mode === "plain" || data.mode === "markdown" ? data.mode : "markdown";
          opened.language = typeof data.language === "string" ? data.language : "javascript";
        }
      } catch (err) {
        // A regular .json document — open its raw text below.
      }
      if (!isProject) {
        opened.mode = "code";
        opened.language = "json";
      }
    } else {
      var ext = (name.match(/\.([^.]+)$/) || ["", ""])[1].toLowerCase();
      if (ext === "md" || ext === "markdown" || ext === "mdown" || ext === "mkd") {
        opened.mode = "markdown";
      } else if (own(CODE_EXTS, ext)) {
        opened.mode = "code";
        opened.language = own(CODE_EXTS, ext);
      }
    }
    if (opened.text.length > MAX_IMPORT_CHARS) {
      toast("That file is too large (2 MB text limit).");
      return false;
    }
    opened.text = normalizeText(opened.text);
    var fileKey = typeof key === "string" && key ? key : "name:" + name;
    var target = null;
    var existing = null;
    for (var i = 0; i < openDocs.length; i++) {
      if (openDocs[i].key === fileKey) {
        if (!existing) existing = openDocs[i];
        if (normalizeText(openDocs[i].text) === opened.text) { target = openDocs[i]; break; }
      }
    }
    var separate = false;
    if (!target && existing) {
      var openCopy = window.confirm('"' + (existing.title || "Untitled") +
        '" is already open with different content. Open this version as a separate copy?\n\nCancel keeps your existing document.');
      if (!openCopy) {
        setActive(existing);
        applySettingsUI();
        persist();
        toast("Kept your existing document.");
        return true;
      }
      separate = true;
    }
    if (!target) {
      var reuse = isBlankDoc(doc) ? doc : null;
      if (!reuse && !canAddDoc()) return false;
      target = {
        id: makeId(),
        key: fileKey,
        title: opened.title,
        text: opened.text,
        mode: opened.mode,
        language: opened.language
      };
      if (reuse) openDocs.splice(openDocs.indexOf(reuse), 1, target);
      else openDocs.push(target);
    }
    setActive(target);
    applySettingsUI();
    persist();
    toast(separate ? "Opened a separate copy of " + doc.title : "Opened " + doc.title);
    return true;
  }

  window.MarkPadToast = toast;

  window.MarkPadOpenFile = function (payload) {
    try {
      var data = typeof payload === "string" ? JSON.parse(payload) : payload;
      if (data && data.error) { toast(data.error); return true; }
      if (!data || typeof data.name !== "string") return false;
      openSequence++;
      return loadTextFile(data.name, data.text, typeof data.path === "string" ? data.path : "");
    } catch (err) {
      toast("Could not open that file.");
      return false;
    }
  };

  function openFile(file) {
    if (!file) return;
    var sequence = ++openSequence;
    var name = String(file.name || "Untitled");
    var ext = (name.match(/\.([^.]+)$/) || ["", ""])[1].toLowerCase();
    if (own(EXTRACTED_TYPES, ext)) {
      toast("Open " + ext.toUpperCase() + " documents with right-click → Open With → Seclusa MarkPad.");
      return;
    }
    if (file.size > (ext === "json" ? MAX_PROJECT_BYTES : MAX_IMPORT_CHARS)) {
      toast("That file is too large (2 MB text limit).");
      return;
    }
    Promise.resolve().then(function () { return file.arrayBuffer(); }).then(function (buf) {
      if (sequence !== openSequence) return;
      var bytes = new Uint8Array(buf);
      var text;
      if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
        text = new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be", { fatal: true }).decode(bytes);
      } else {
        var controls = 0;
        var nuls = 0;
        var sample = Math.min(bytes.length, 8192);
        for (var i = 0; i < sample; i++) {
          var b = bytes[i];
          if (b === 0) nuls++;
          else if ((b < 32 && b !== 9 && b !== 10 && b !== 13 && b !== 12) || b === 127) controls++;
        }
        if (sample && (controls / sample >= 0.05 || nuls / sample >= 0.06)) {
          toast("That file is not a text document.");
          return;
        }
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch (err) {
          text = new TextDecoder("windows-1252").decode(bytes);
        }
      }
      if (text.slice(0, 5) === "{\\rtf") {
        toast("Open RTF documents with right-click → Open With → Seclusa MarkPad.");
        return;
      }
      loadTextFile(name, text);
    }).catch(function () {
      if (sequence === openSequence) toast("Could not read that file.");
    });
  }

  // ------------------------------------------------------------ open files drawer

  function renderFileList() {
    var list = $("fileList");
    $("fileCount").textContent = String(openDocs.length);
    if ($("fileDrawer").classList.contains("hidden")) return;
    list.textContent = "";
    var frag = document.createDocumentFragment();
    for (var i = 0; i < openDocs.length; i++) {
      var item = openDocs[i];
      var li = document.createElement("li");
      li.className = "file-item" + (item.id === activeId ? " active" : "");

      var open = document.createElement("button");
      open.type = "button";
      open.className = "file-open";
      open.setAttribute("data-open-id", item.id);
      var name = document.createElement("span");
      name.className = "file-name";
      name.textContent = item.title || "Untitled";
      var meta = document.createElement("span");
      meta.className = "file-meta";
      var typeLabel = fileTypeFromKey(item.key).label;
      var modeLabel = item.mode === "code" ? "Code" : item.mode === "plain" ? "Plain" : "Markdown";
      var lineCount = 1;
      for (var c = item.text.indexOf("\n"); c !== -1; c = item.text.indexOf("\n", c + 1)) lineCount++;
      meta.textContent = (typeLabel ? typeLabel + " · " : "") +
        modeLabel + " · " + lineCount + (lineCount === 1 ? " line" : " lines");
      open.appendChild(name);
      open.appendChild(meta);

      var close = document.createElement("button");
      close.type = "button";
      close.className = "file-close";
      close.setAttribute("data-close-id", item.id);
      close.setAttribute("aria-label", "Close " + (item.title || "Untitled"));
      close.textContent = "×";

      li.appendChild(open);
      li.appendChild(close);
      frag.appendChild(li);
    }
    list.appendChild(frag);
    $("fileCount").textContent = String(openDocs.length);
  }

  function toggleDrawer(show) {
    var open = show === undefined ? $("fileDrawer").classList.contains("hidden") : show;
    $("fileDrawer").classList.toggle("hidden", !open);
    $("fileDrawerBackdrop").classList.toggle("hidden", !open);
    $("btnFiles").setAttribute("aria-expanded", open ? "true" : "false");
    if (open) renderFileList();
    else $("btnFiles").focus();
  }

  function switchDoc(id) {
    var next = null;
    for (var i = 0; i < openDocs.length; i++) {
      if (openDocs[i].id === id) { next = openDocs[i]; break; }
    }
    if (!next) return;
    openSequence++;
    if (next !== doc) setActive(next);
    applySettingsUI();
    persist();
    toggleDrawer(false);
    $("editor").focus();
  }

  function closeDoc(id) {
    var index = -1;
    for (var i = 0; i < openDocs.length; i++) {
      if (openDocs[i].id === id) { index = i; break; }
    }
    if (index < 0) return;
    var closing = openDocs[index];
    if (closing.text !== "" && !window.confirm('Close "' + (closing.title || "Untitled") +
        '"? This removes MarkPad\'s local copy. Save a copy or export first if you need to keep your edits.')) return;
    openSequence++;
    openDocs.splice(index, 1);
    if (id === activeId) {
      var next = openDocs[index] || openDocs[index - 1] || newDoc();
      if (!openDocs.length) openDocs.push(next);
      setActive(next);
    }
    applySettingsUI();
    persist();
  }

  // ------------------------------------------------------------------- events

  var releaseTab = false;

  function editRange(ta, start, end, replacement, selectStart, selectEnd) {
    var before = ta.value;
    var expected = before.slice(0, start) + replacement + before.slice(end);
    if (expected.length > MAX_IMPORT_CHARS && expected.length > before.length) {
      toast("That document is too large (2 MB text limit).");
      return;
    }
    ta.focus();
    ta.setSelectionRange(start, end);
    var done = false;
    try {
      if (replacement === "" && start !== end) done = document.execCommand("delete", false);
      else if (replacement !== "") done = document.execCommand("insertText", false, replacement);
      else done = true;
    } catch (err) {
      done = false;
    }
    if (!done || ta.value !== expected) ta.value = expected;
    ta.setSelectionRange(selectStart, selectEnd);
    doc.text = ta.value;
    updateApplyState();
    render();
    persist();
  }

  function bindEditor(editor) {
    editor.addEventListener("beforeinput", function (e) {
      if (!e.inputType || e.inputType.indexOf("insert") !== 0) return;
      var inserted = e.data;
      if (inserted == null && e.dataTransfer) inserted = e.dataTransfer.getData("text/plain");
      if (inserted == null && (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph")) inserted = "\n";
      if (typeof inserted !== "string") return;
      var length = editor.value.length - (editor.selectionEnd - editor.selectionStart) + inserted.length;
      if (length > MAX_IMPORT_CHARS && length > editor.value.length) {
        e.preventDefault();
        toast("That document is too large (2 MB text limit).");
      }
    });
    editor.addEventListener("paste", function (e) {
      if (!e.clipboardData) return;
      var pasted = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
      var length = editor.value.length - (editor.selectionEnd - editor.selectionStart) + pasted.length;
      if (length > MAX_IMPORT_CHARS && length > editor.value.length) {
        e.preventDefault();
        toast("That paste would make the document too large (2 MB text limit).");
      }
    });
    editor.addEventListener("input", function () {
      if (editor.value.length > MAX_IMPORT_CHARS && editor.value.length > doc.text.length) {
        var previous = doc.text;
        editor.value = previous;
        toast("That document is too large (2 MB text limit).");
        render();
        return;
      }
      doc.text = editor.value;
      updateApplyState();
      render();
      persist();
    });
    editor.addEventListener("scroll", syncScroll);
    editor.addEventListener("blur", function () { releaseTab = false; });
    editor.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        releaseTab = true;
        return;
      }
      if (e.key !== "Tab") {
        releaseTab = false;
        return;
      }
      if (releaseTab) {
        releaseTab = false;
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (doc.mode !== "code" && doc.mode !== "markdown") return;
      e.preventDefault();
      var ta = e.target;
      var start = ta.selectionStart;
      var end = ta.selectionEnd;
      var v = ta.value;
      if (start === end && !e.shiftKey) {
        editRange(ta, start, end, "  ", start + 2, start + 2);
        return;
      }
      var lineStart = start === 0 ? 0 : v.lastIndexOf("\n", start - 1) + 1;
      var lineEnd = end;
      if (e.shiftKey && start === end) {
        lineEnd = v.indexOf("\n", end);
        if (lineEnd < 0) lineEnd = v.length;
      }
      var selected = v.slice(lineStart, lineEnd);
      var changed;
      if (e.shiftKey) {
        changed = selected.replace(/(^|\n)(?: {1,2}|\t)/g, "$1");
      } else {
        changed = selected.replace(/(^|\n)(?!$)/g, "$1  ");
      }
      if (changed === selected) return;
      if (start === end) {
        var removed = Math.min(start - lineStart, selected.length - changed.length);
        editRange(ta, lineStart, lineEnd, changed, start - removed, start - removed);
      } else {
        editRange(ta, lineStart, lineEnd, changed, lineStart, lineStart + changed.length);
      }
    });
  }

  $("docTitle").addEventListener("input", function () {
    doc.title = $("docTitle").value.slice(0, MAX_TITLE_CHARS);
    persist();
  });

  function setMode(mode) {
    doc.mode = mode;
    applyModeUI();
    persist();
    render();
    $("editor").focus();
  }

  document.querySelectorAll("[data-mode]").forEach(function (btn) {
    btn.addEventListener("click", function () { setMode(btn.getAttribute("data-mode")); });
  });

  $("langSelect").addEventListener("change", function () {
    doc.language = $("langSelect").value;
    applyModeUI();
    render();
    persist();
  });

  function togglePane() {
    setPane(visiblePane() === "none" ? (doc.mode === "markdown" ? "preview" : "ideas") : "none");
  }
  function toggleIdeas() {
    setPane(settings.pane === "ideas" ? "none" : "ideas");
    if (settings.pane === "ideas" && lastResult === null) runConvert();
  }
  function toggleWrap() {
    settings.wrap = !settings.wrap;
    reportSettings(Store.setSettings({ wrap: settings.wrap }));
    applyPreferencesUI();
    render();
  }
  function toggleTheme() {
    settings.theme = settings.theme === "dark" ? "light" : "dark";
    reportSettings(Store.setTheme(settings.theme));
    applyPreferencesUI();
  }

  $("btnPane").addEventListener("click", togglePane);
  $("tabPreview").addEventListener("click", function () { setPane("preview"); });
  $("tabIdeas").addEventListener("click", function () {
    setPane("ideas");
    if (lastResult === null || lastResult.source !== $("editor").value) {
      if ($("editor").value.trim() || lastResult !== null) runConvert();
    }
  });
  $("btnClosePane").addEventListener("click", function () { setPane("none"); });
  $("btnIdeas").addEventListener("click", toggleIdeas);
  $("btnTighten").addEventListener("click", function () {
    setConvertMode("tighten");
    if ($("editor").value.trim()) runConvert();
  });
  $("btnOutline").addEventListener("click", function () {
    setConvertMode("outline");
    if ($("editor").value.trim()) runConvert();
  });
  $("btnConvert").addEventListener("click", runConvert);
  $("btnApply").addEventListener("click", applyResult);
  $("btnCopyMd").addEventListener("click", function () {
    if (lastResult) copyText(lastResult.output, "Markdown copied.");
  });
  $("btnDownloadMd").addEventListener("click", function () {
    if (lastResult) download(safeFilename(doc.title, ".md"), lastResult.output, "text/markdown;charset=utf-8");
  });
  $("btnUndo").addEventListener("click", function () {
    if (undoText === null) return;
    if ($("editor").value !== undoApplied &&
        !window.confirm("Undo the conversion and discard the edits you made after applying it?")) return;
    var previous = undoText;
    var previousMode = undoMode;
    replaceEditorText(previous);
    doc.text = previous;
    if (previousMode) doc.mode = previousMode;
    undoText = null;
    undoMode = null;
    undoApplied = null;
    $("btnUndo").disabled = true;
    applyModeUI();
    updateApplyState();
    render();
    persist();
    toast("Undid the applied Markdown.");
  });

  function newDocument() {
    if (!canAddDoc()) return;
    openSequence++;
    var fresh = newDoc();
    openDocs.push(fresh);
    setActive(fresh);
    applySettingsUI();
    persist();
    $("editor").focus();
  }
  function pickFile() {
    $("fileInput").value = "";
    $("fileInput").click();
  }
  function saveCopy() {
    var ext = "";
    var key = String(doc.key || "");
    var name = key.indexOf("name:") === 0 ? key.slice(5) : key.replace(/^.*[\\/]/, "");
    var dot = name.lastIndexOf(".");
    if (dot > 0) {
      var original = name.slice(dot + 1);
      var lower = original.toLowerCase();
      if (!own(EXTRACTED_TYPES, lower) && /^[a-z0-9_-]{1,16}$/i.test(lower)) ext = "." + original;
    }
    if (key && /\.json$/i.test(name) && doc.mode !== "code") {
      ext = doc.mode === "plain" ? ".txt" : ".md";
    }
    if (!ext) {
      var extensions = { javascript: ".js", html: ".html", css: ".css", json: ".json", python: ".py", bash: ".sh", markdown: ".md", plain: ".txt" };
      if (doc.mode === "code") ext = own(extensions, doc.language) || ".txt";
      else if (doc.mode === "plain") ext = ".txt";
      else ext = ".md";
    }
    var lowerExt = ext.toLowerCase();
    var mime = lowerExt === ".json"
      ? "application/json;charset=utf-8"
      : lowerExt === ".md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8";
    download(safeFilename(doc.title, ext), $("editor").value, mime);
  }
  function copyDocument() {
    copyText($("editor").value, "Document copied.");
  }
  function exportProject() {
    var project = { app: "MarkPad", version: 1, title: doc.title, text: doc.text, mode: doc.mode, language: doc.language };
    var json = JSON.stringify(project, null, 2);
    if (new Blob([json]).size > MAX_IMPORT_CHARS) json = JSON.stringify(project);
    download(safeFilename(doc.title, ".json"), json, "application/json;charset=utf-8");
  }
  function clearAllData() {
    if (!window.confirm("Clear all Seclusa MarkPad data saved on this device? Export first — this cannot be undone.")) return;
    window.clearTimeout(saveTimer);
    saveTimer = null;
    openSequence++;
    var cleared = Store.clearAll();
    openDocs = [newDoc()];
    setActive(openDocs[0]);
    settings = cleared ? Store.getSettings() : { theme: "dark", pane: "preview", fontSize: 14, wrap: true };
    dirty = false;
    docsFailed = !cleared;
    settingsFailed = false;
    applySettingsUI();
    showRecovery();
    saveState(false, !cleared);
    toast(cleared ? "Local data cleared." : "Could not clear all local data. Some saved data remains.");
  }

  $("fileInput").addEventListener("change", function () {
    openFile($("fileInput").files[0]);
  });
  $("btnFiles").addEventListener("click", function () { toggleDrawer(); });
  $("btnCloseDrawer").addEventListener("click", function () { toggleDrawer(false); });
  $("fileDrawerBackdrop").addEventListener("click", function () { toggleDrawer(false); });
  $("fileList").addEventListener("click", function (e) {
    var close = e.target.closest("[data-close-id]");
    if (close) { closeDoc(close.getAttribute("data-close-id")); return; }
    var open = e.target.closest("[data-open-id]");
    if (open) switchDoc(open.getAttribute("data-open-id"));
  });

  $("fontSize").addEventListener("input", function () {
    settings.fontSize = Number($("fontSize").value);
    reportSettings(Store.setSettings({ fontSize: settings.fontSize }));
    document.documentElement.setAttribute("data-fs", String(settings.fontSize));
    render();
  });

  // Called by the native File/Edit/View/Help menu in main.js. No IPC or preload.
  window.MarkPadCommand = function (command) {
    switch (command) {
      case "new": newDocument(); return true;
      case "open": pickFile(); return true;
      case "save": saveCopy(); return true;
      case "copy": copyDocument(); return true;
      case "export": exportProject(); return true;
      case "clear": clearAllData(); return true;
      case "mode-markdown": setMode("markdown"); return true;
      case "mode-code": setMode("code"); return true;
      case "mode-plain": setMode("plain"); return true;
      case "panel": togglePane(); return true;
      case "ideas": toggleIdeas(); return true;
      case "wrap": toggleWrap(); return true;
      case "theme": toggleTheme(); return true;
      case "about": toggleAbout(true); return true;
      default: return false;
    }
  };

  function toggleAbout(show) {
    $("aboutBackdrop").classList.toggle("hidden", !show);
    if (show && !$("licenseText").textContent && window.MarkPadLicense) {
      $("licenseText").textContent = window.MarkPadLicense;
    }
    if (show) $("btnCloseAbout").focus();
    else $("editor").focus();
  }
  $("btnCloseAbout").addEventListener("click", function () { toggleAbout(false); });
  $("aboutBackdrop").addEventListener("click", function (e) {
    if (e.target === $("aboutBackdrop")) toggleAbout(false);
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !$("aboutBackdrop").classList.contains("hidden")) {
      e.preventDefault();
      toggleAbout(false);
      return;
    }
    if (e.key === "Escape" && !$("fileDrawer").classList.contains("hidden")) {
      e.preventDefault();
      toggleDrawer(false);
    }
  });

  window.addEventListener("pagehide", function () {
    if (dirty) flushSave();
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden" && dirty) flushSave();
  });

  if (window.ResizeObserver) {
    var lastWidth = -1;
    new ResizeObserver(function () {
      var width = $("editor").clientWidth;
      if (width !== lastWidth) {
        lastWidth = width;
        render();
      }
    }).observe($("editorStack"));
  } else {
    window.addEventListener("resize", render);
  }

  function showRecovery() {
    var existing = $("btnRecovery");
    var recovered = Store.getRecovery();
    if (!recovered.length) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    var button = document.createElement("button");
    button.type = "button";
    button.id = "btnRecovery";
    button.className = "btn btn-sm";
    button.textContent = "Download recovered data";
    button.title = "Some saved data could not be read. Download a copy to recover it.";
    button.addEventListener("click", function () {
      download("MarkPad-recovered-data.json", JSON.stringify(Store.getRecovery(), null, 2), "application/json;charset=utf-8");
    });
    document.querySelector(".status-left").appendChild(button);
  }

  applySettingsUI();
  showRecovery();
  if (Store.hasRecovery()) {
    toast("Some saved data could not be read. Use Download recovered data to keep a copy.");
  }
  if (!Store.isPersistent()) {
    saveState(false, true);
  } else {
    try {
      if (window.localStorage.getItem("markpad.doc") !== null) flushSave();
    } catch (err) {
      saveState(false, true);
    }
  }
})();
